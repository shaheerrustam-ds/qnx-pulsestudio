#!/usr/bin/env python3
"""Headless CI/CD Real-Time Determinism Gate for QNX PulseStudio (QNX SDP 8.0).

Connects directly to qnx_pulse_daemon over TCP (default 127.0.0.1:9090),
executes an automated NORMAL -> CHAOS -> FIX verification sequence, prints a
pass/fail summary table, and exits 0 (PASS) or 1 (FAIL) for CI/CD pipelines.
"""
from __future__ import annotations

import argparse
import json
import socket
import sys
import time
from dataclasses import dataclass
from typing import Any


@dataclass
class PhaseResult:
    phase: str
    mode: str
    avg_us: float
    p99_us: float
    max_us: float
    misses: int
    boosts: int
    passed: bool
    note: str


def send_cmd(sock: socket.socket, cmd: str) -> None:
    sock.sendall(f"{cmd.strip().upper()}\n".encode("ascii"))


def collect_phase(
    sock: socket.socket,
    reader: Any,
    target_mode: str,
    duration_s: float,
    settle_s: float = 0.25,
) -> dict[str, Any]:
    send_cmd(sock, target_mode)

    # Drain incoming frames during the settle window so any in-flight mutex lock
    # completes and no pre-RESET buffered frames leak into the measurement window.
    settle_deadline = time.monotonic() + max(0.0, settle_s)
    while time.monotonic() < settle_deadline:
        line = reader.readline()
        if not line:
            raise ConnectionError("QNX target closed TCP telemetry connection.")

    send_cmd(sock, "RESET")

    deadline = time.monotonic() + duration_s
    last_frame: dict[str, Any] | None = None

    while time.monotonic() < deadline:
        line = reader.readline()
        if not line:
            raise ConnectionError("QNX target closed TCP telemetry connection.")
        text = line.strip()
        if not text:
            continue
        try:
            frame = json.loads(text)
        except json.JSONDecodeError:
            continue
        if str(frame.get("mode", "")).upper() == target_mode:
            last_frame = frame

    if last_frame is None:
        raise RuntimeError(f"Did not receive any telemetry frames in {target_mode} mode.")
    return last_frame


def run_ci_gate(
    host: str,
    port: int,
    max_p99: float,
    max_misses: int,
    phase_seconds: float,
    settle_seconds: float = 1.0,
) -> int:
    print(f"[CI-GATE] Connecting to QNX SDP 8.0 target at {host}:{port} ...")
    try:
        sock = socket.create_connection((host, port), timeout=5.0)
        sock.settimeout(5.0)
    except OSError as exc:
        print(f"[CI-GATE] FAIL: Unable to connect to {host}:{port}: {exc}")
        return 1

    results: list[PhaseResult] = []
    try:
        reader = sock.makefile("r", encoding="utf-8", errors="replace")

        # Phase 1: NORMAL Baseline
        f_norm = collect_phase(sock, reader, "NORMAL", phase_seconds)
        norm_ok = (
            float(f_norm.get("p99_us", 0.0)) <= max_p99
            and int(f_norm.get("deadline_misses", 0)) <= max_misses
        )
        results.append(
            PhaseResult(
                phase="1. Baseline",
                mode="NORMAL",
                avg_us=float(f_norm.get("avg_us", 0.0)),
                p99_us=float(f_norm.get("p99_us", 0.0)),
                max_us=float(f_norm.get("max_us", 0.0)),
                misses=int(f_norm.get("deadline_misses", 0)),
                boosts=int(f_norm.get("kernel_boosts_detected", 0)),
                passed=norm_ok,
                note="Deterministic baseline" if norm_ok else "Baseline exceeded threshold",
            )
        )

        # Phase 2: CHAOS Priority Inversion Reproduction
        f_chaos = collect_phase(sock, reader, "CHAOS", phase_seconds)
        chaos_p99 = float(f_chaos.get("p99_us", 0.0))
        chaos_max = float(f_chaos.get("max_us", 0.0))
        chaos_reproduced = chaos_p99 > max_p99 or chaos_max > max_p99
        results.append(
            PhaseResult(
                phase="2. Fault Inject",
                mode="CHAOS",
                avg_us=float(f_chaos.get("avg_us", 0.0)),
                p99_us=chaos_p99,
                max_us=chaos_max,
                misses=int(f_chaos.get("deadline_misses", 0)),
                boosts=int(f_chaos.get("kernel_boosts_detected", 0)),
                passed=chaos_reproduced,
                note="Inversion reproduced" if chaos_reproduced else "Fault did not trigger",
            )
        )

        # Phase 3: FIX Priority Inheritance Remediation
        # Wait settle_seconds after FIX so any in-flight CHAOS mutex lock drains before RESET
        f_fix = collect_phase(sock, reader, "FIX", phase_seconds, settle_s=settle_seconds)
        fix_p99 = float(f_fix.get("p99_us", 0.0))
        fix_misses = int(f_fix.get("deadline_misses", 0))
        fix_ok = fix_p99 <= max_p99 and fix_misses <= max_misses
        results.append(
            PhaseResult(
                phase="3. Remediation",
                mode="FIX",
                avg_us=float(f_fix.get("avg_us", 0.0)),
                p99_us=fix_p99,
                max_us=float(f_fix.get("max_us", 0.0)),
                misses=fix_misses,
                boosts=int(f_fix.get("kernel_boosts_detected", 0)),
                passed=fix_ok,
                note="PRIO_INHERIT compliant" if fix_ok else "Exceeded RT budget",
            )
        )

        # Restore target cleanly to NORMAL
        send_cmd(sock, "NORMAL")
        time.sleep(0.15)
        send_cmd(sock, "RESET")
    except Exception as exc:
        print(f"[CI-GATE] FAIL: Runtime error during verification: {exc}")
        return 1
    finally:
        sock.close()

    # Print clean summary table
    header = (
        f"{'Phase':<16} | {'Mode':<6} | {'Avg (us)':>10} | {'P99 (us)':>10} | "
        f"{'Max (us)':>10} | {'Misses':>6} | {'Boosts':>6} | {'Status':<6}"
    )
    sep = "-" * len(header)
    print("\nQNX PulseStudio — CI/CD Real-Time Determinism Gate")
    print(f"Policy: P99 <= {max_p99:.1f} us | Deadline Misses <= {max_misses}")
    print(sep)
    print(header)
    print(sep)
    for r in results:
        status = "PASS" if r.passed else "FAIL"
        print(
            f"{r.phase:<16} | {r.mode:<6} | {r.avg_us:>10.2f} | {r.p99_us:>10.2f} | "
            f"{r.max_us:>10.2f} | {r.misses:>6d} | {r.boosts:>6d} | {status:<6}"
        )
    print(sep)

    chaos_res = results[1]
    fix_res = results[2]
    if chaos_res.p99_us > 0:
        reduction = ((chaos_res.p99_us - fix_res.p99_us) / chaos_res.p99_us) * 100.0
        print(
            f"P99 Reduction (CHAOS -> FIX): {reduction:.1f}% "
            f"({chaos_res.p99_us:.1f} us -> {fix_res.p99_us:.1f} us) | "
            f"Kernel Boosts Verified: {fix_res.boosts}"
        )

    all_passed = all(r.passed for r in results)
    print(f"GATE VERDICT: {'PASS (exit 0)' if all_passed else 'FAIL (exit 1)'}")
    return 0 if all_passed else 1


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Headless CI/CD Real-Time Determinism Gate for QNX PulseStudio."
    )
    parser.add_argument("--host", default="127.0.0.1", help="QNX target TCP host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=9090, help="QNX target TCP port (default: 9090)")
    parser.add_argument(
        "--max-p99",
        type=float,
        default=2500.0,
        help="Maximum allowed P99 latency in microseconds (default: 2500)",
    )
    parser.add_argument(
        "--max-misses",
        type=int,
        default=0,
        help="Maximum allowed deadline misses in NORMAL/FIX phases (default: 0)",
    )
    parser.add_argument(
        "--phase-seconds",
        type=float,
        default=5.0,
        help="Sampling window per phase in seconds (default: 5.0)",
    )
    parser.add_argument(
        "--settle",
        type=float,
        default=1.0,
        help="Seconds to settle after sending FIX before RESET and sampling (default: 1.0)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    return run_ci_gate(
        host=args.host,
        port=args.port,
        max_p99=args.max_p99,
        max_misses=args.max_misses,
        phase_seconds=args.phase_seconds,
        settle_seconds=args.settle,
    )


if __name__ == "__main__":
    sys.exit(main())
