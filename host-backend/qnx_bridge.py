from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from collections import deque
from typing import Any

from fastapi import WebSocket

logger = logging.getLogger("qnx_bridge")

VALID_COMMANDS = {"NORMAL", "CHAOS", "FIX", "RESET"}


DEADLINE_US = 2500.0
SCORE_WINDOW_FRAMES = 60


def compute_determinism_score(
    recent_p99_us: float,
    recent_misses: int,
    current_us: float = 0.0,
) -> int:
    """Compute a responsive 0-100 determinism score from the rolling last 60 frames.

    Uses only recent rolling P99 latency and recent frames exceeding 2500 us so
    old cumulative deadline misses never hold the score down after FIX recovery.
    """
    score = 100.0

    # Penalize rolling 60-frame tail latency (recent_p99_us)
    if recent_p99_us > 15000.0:
        score -= 55.0
    elif recent_p99_us > 8000.0:
        score -= 40.0 + ((recent_p99_us - 8000.0) / 7000.0) * 15.0
    elif recent_p99_us > DEADLINE_US:
        score -= 20.0 + ((recent_p99_us - DEADLINE_US) / 5500.0) * 20.0
    elif recent_p99_us > 1500.0:
        score -= ((recent_p99_us - 1500.0) / 1000.0) * 8.0

    # Penalize immediate live spike if current_us breaches deadline
    if current_us > DEADLINE_US:
        score -= min(15.0, (current_us - DEADLINE_US) / 1000.0)

    # Penalize recent deadline breaches in the 60-frame window
    if recent_misses > 0:
        score -= min(30.0, recent_misses * 2.5)

    return max(0, min(100, int(round(score))))


class QNXBridge:
    """Async TCP telemetry & control bridge between QNX 8.0 target and FastAPI."""

    def __init__(
        self,
        host: str | None = None,
        port: int | None = None,
        history_size: int = 300,
        reconnect_delay_s: float = 2.0,
    ) -> None:
        self.host: str = host or os.getenv("QNX_HOST", "127.0.0.1")
        self.port: int = int(port or os.getenv("QNX_PORT", "9090"))
        self.reconnect_delay_s: float = reconnect_delay_s

        self.connected: bool = False
        self.history: deque[dict[str, Any]] = deque(maxlen=history_size)
        self._recent_latencies: deque[float] = deque(maxlen=SCORE_WINDOW_FRAMES)
        self.latest_frame: dict[str, Any] | None = None
        self.total_frames: int = 0

        self._reader: asyncio.StreamReader | None = None
        self._writer: asyncio.StreamWriter | None = None
        self._write_lock = asyncio.Lock()
        self._ws_clients: set[WebSocket] = set()
        self._task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()

    async def start(self) -> None:
        if self._task is None or self._task.done():
            self._stop_event.clear()
            self._task = asyncio.create_task(self._run_loop(), name="qnx-tcp-bridge")

    async def stop(self) -> None:
        self._stop_event.set()
        await self._close_tcp()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _close_tcp(self) -> None:
        was_connected = self.connected
        self.connected = False
        writer = self._writer
        self._reader = None
        self._writer = None
        if writer is not None:
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:
                pass
        if was_connected:
            await self._broadcast_status()

    async def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                logger.info("Connecting to QNX target at %s:%d ...", self.host, self.port)
                reader, writer = await asyncio.wait_for(
                    asyncio.open_connection(self.host, self.port, limit=1024 * 1024),
                    timeout=3.0,
                )
                self._reader = reader
                self._writer = writer
                self.connected = True
                logger.info("Connected to QNX target at %s:%d", self.host, self.port)

                while not self._stop_event.is_set():
                    raw_line = await reader.readline()
                    if not raw_line:
                        logger.warning("QNX target closed TCP connection.")
                        break
                    self._handle_raw_line(raw_line)
                    if self.latest_frame is not None:
                        await self.broadcast(self.latest_frame)

            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.warning(
                    "QNX TCP connection unavailable (%s:%d): %s. Retrying in %.1fs...",
                    self.host,
                    self.port,
                    exc,
                    self.reconnect_delay_s,
                )
            finally:
                await self._close_tcp()

            if not self._stop_event.is_set():
                try:
                    await asyncio.wait_for(
                        self._stop_event.wait(),
                        timeout=self.reconnect_delay_s,
                    )
                except asyncio.TimeoutError:
                    pass

    def _handle_raw_line(self, raw_line: bytes) -> None:
        text = raw_line.decode("utf-8", errors="replace").strip()
        if not text:
            return
        try:
            payload: dict[str, Any] = json.loads(text)
        except json.JSONDecodeError as exc:
            logger.debug("Ignoring malformed JSON from QNX: %s", exc)
            return

        mode = str(payload.get("mode", "NORMAL"))
        current_us = float(payload.get("current_us", 0.0))
        avg_us = float(payload.get("avg_us", 0.0))
        p99_us = float(payload.get("p99_us", 0.0))
        max_us = float(payload.get("max_us", 0.0))
        deadline_misses = int(payload.get("deadline_misses", 0))

        self._recent_latencies.append(current_us)
        recent_sorted = sorted(self._recent_latencies)
        n_recent = len(recent_sorted)
        recent_p99_us = recent_sorted[int((n_recent - 1) * 0.99)] if n_recent > 0 else 0.0
        recent_misses = sum(1 for v in recent_sorted if v > DEADLINE_US)

        enriched: dict[str, Any] = {
            **payload,
            "mode": mode,
            "current_us": current_us,
            "avg_us": avg_us,
            "p99_us": p99_us,
            "max_us": max_us,
            "deadline_misses": deadline_misses,
            "kernel_boosts_detected": int(payload.get("kernel_boosts_detected", 0)),
            "external_probes": list(payload.get("external_probes") or []),
            "determinism_score": compute_determinism_score(
                recent_p99_us=recent_p99_us,
                recent_misses=recent_misses,
                current_us=current_us,
            ),
            "qnx_connected": True,
        }

        self.latest_frame = enriched
        self.history.append(enriched)
        self.total_frames += 1

    async def send_command(self, cmd: str) -> None:
        normalized = cmd.strip().upper()
        if normalized not in VALID_COMMANDS:
            raise ValueError(
                f"Invalid command '{cmd}'. Must be one of: {', '.join(sorted(VALID_COMMANDS))}"
            )

        async with self._write_lock:
            if not self.connected or self._writer is None:
                raise ConnectionError(
                    f"Not connected to QNX target at {self.host}:{self.port}"
                )
            self._writer.write(f"{normalized}\n".encode("ascii"))
            await self._writer.drain()
            if normalized == "RESET":
                self._recent_latencies.clear()
            logger.info("Sent command '%s' to QNX target", normalized)

    async def register_ws(self, ws: WebSocket) -> None:
        await ws.accept()
        self._ws_clients.add(ws)
        # Immediately hydrate new client with latest snapshot or disconnect notice
        if self.latest_frame is not None:
            initial = {**self.latest_frame, "qnx_connected": self.connected}
        else:
            initial = {
                "timestamp_ms": int(time.time() * 1000),
                "mode": "NORMAL",
                "cycles_per_sec": 0,
                "current_us": 0.0,
                "avg_us": 0.0,
                "p99_us": 0.0,
                "max_us": 0.0,
                "deadline_misses": 0,
                "ipc_msgs_total": 0,
                "kernel_boosts_detected": 0,
                "threads": [],
                "external_probes": [],
                "determinism_score": 100,
                "qnx_connected": self.connected,
            }
        try:
            await ws.send_json(initial)
        except Exception:
            self._ws_clients.discard(ws)

    def unregister_ws(self, ws: WebSocket) -> None:
        self._ws_clients.discard(ws)

    async def broadcast(self, message: dict[str, Any]) -> None:
        if not self._ws_clients:
            return
        stale: list[WebSocket] = []
        for ws in list(self._ws_clients):
            try:
                await ws.send_json(message)
            except Exception:
                stale.append(ws)
        for ws in stale:
            self._ws_clients.discard(ws)

    async def _broadcast_status(self) -> None:
        if self.latest_frame is not None:
            status_frame = {**self.latest_frame, "qnx_connected": self.connected}
            await self.broadcast(status_frame)

    def get_history(self) -> list[dict[str, Any]]:
        return list(self.history)
