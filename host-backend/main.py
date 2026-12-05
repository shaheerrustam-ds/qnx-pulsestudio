from __future__ import annotations

import asyncio
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Literal

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

load_dotenv(Path(__file__).resolve().parent / ".env", override=True)

from ai_diagnostician import diagnose_qnx_state  # noqa: E402
from db import clear_snapshots, init_db, insert_snapshot, list_snapshots  # noqa: E402
from qnx_bridge import QNXBridge  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("pulsestudio.main")

bridge = QNXBridge()


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    await bridge.start()
    logger.info("QNX PulseStudio backend started (target %s:%d)", bridge.host, bridge.port)
    try:
        yield
    finally:
        await bridge.stop()
        logger.info("QNX PulseStudio backend stopped.")


app = FastAPI(
    title="QNX PulseStudio Backend",
    description="Real-time QNX SDP 8.0 telemetry bridge, benchmark logger, and AI kernel diagnostician.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class CommandRequest(BaseModel):
    command: Literal["NORMAL", "CHAOS", "FIX", "RESET"]
    settle_reset: bool = False
    settle_seconds: float = Field(default=1.0, ge=0.0, le=5.0)


class SnapshotRequest(BaseModel):
    label: str | None = Field(default=None, max_length=120)


@app.get("/api/health")
async def get_health() -> dict[str, Any]:
    latest_mode = bridge.latest_frame.get("mode") if bridge.latest_frame else None
    return {
        "status": "ok",
        "qnx_connected": bridge.connected,
        "qnx_host": bridge.host,
        "qnx_port": bridge.port,
        "latest_mode": latest_mode,
        "frames_received": bridge.total_frames,
        "history_size": len(bridge.history),
    }


@app.get("/api/telemetry/latest")
async def get_latest_telemetry() -> dict[str, Any]:
    return {
        "qnx_connected": bridge.connected,
        "latest": bridge.latest_frame,
        "history": bridge.get_history(),
    }


@app.post("/api/command")
async def post_command(body: CommandRequest) -> dict[str, Any]:
    try:
        await bridge.send_command(body.command)
        if body.command == "FIX" and body.settle_reset:
            await asyncio.sleep(body.settle_seconds)
            await bridge.send_command("RESET")
    except ConnectionError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {
        "status": "sent",
        "command": body.command,
        "settle_reset": bool(body.command == "FIX" and body.settle_reset),
        "qnx_connected": bridge.connected,
    }


@app.post("/api/benchmarks/snapshot")
async def create_benchmark_snapshot(body: SnapshotRequest | None = None) -> dict[str, Any]:
    frame = bridge.latest_frame
    if frame is None:
        raise HTTPException(
            status_code=503,
            detail="No live QNX telemetry received yet to snapshot.",
        )

    mode = str(frame.get("mode", "NORMAL"))
    custom_label = (body.label.strip() if body and body.label else "")
    label = custom_label or f"{mode} Snapshot"

    saved = insert_snapshot(
        label=label,
        mode=mode,
        avg_us=float(frame.get("avg_us", 0.0)),
        p99_us=float(frame.get("p99_us", 0.0)),
        max_us=float(frame.get("max_us", 0.0)),
        deadline_misses=int(frame.get("deadline_misses", 0)),
        ipc_msgs_total=int(frame.get("ipc_msgs_total", 0)),
    )
    return {"status": "saved", "snapshot": saved}


@app.get("/api/benchmarks")
async def get_benchmarks() -> dict[str, Any]:
    return {"benchmarks": list_snapshots()}


@app.delete("/api/benchmarks")
async def delete_benchmarks() -> dict[str, Any]:
    deleted = clear_snapshots()
    return {"status": "cleared", "deleted": deleted}


@app.post("/api/ai/diagnose")
async def post_ai_diagnose() -> dict[str, Any]:
    return await diagnose_qnx_state(bridge.latest_frame)


@app.websocket("/ws/telemetry")
async def ws_telemetry(websocket: WebSocket) -> None:
    await bridge.register_ws(websocket)
    try:
        while True:
            # Keep connection alive; optionally allow clients to send control commands over WS
            text = await websocket.receive_text()
            cmd = text.strip().upper()
            if cmd in {"NORMAL", "CHAOS", "FIX", "RESET"}:
                try:
                    await bridge.send_command(cmd)
                except Exception as exc:
                    logger.warning("WS command '%s' failed: %s", cmd, exc)
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        bridge.unregister_ws(websocket)
