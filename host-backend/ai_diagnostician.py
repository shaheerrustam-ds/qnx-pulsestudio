from __future__ import annotations

import asyncio
import json
import logging
import os
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

logger = logging.getLogger("ai_diagnostician")

DAEMON_SRC_PATH = (
    Path(__file__).resolve().parent.parent / "qnx-target" / "src" / "qnx_pulse_daemon.c"
)

DEFAULT_C_PATCH_DIFF = """--- a/qnx-target/src/qnx_pulse_daemon.c
+++ b/qnx-target/src/qnx_pulse_daemon.c
@@ -106,7 +106,7 @@
 static pthread_mutex_t *get_active_bus_mutex(pulse_mode_t mode) {
-    return (mode == PULSE_MODE_FIX) ? &g_bus_mutex_inherit : &g_bus_mutex_none;
+    /* Enforce POSIX/QNX Priority Inheritance unconditionally on shared RT bus */
+    (void)mode;
+    return &g_bus_mutex_inherit;
 }
@@ -668,7 +668,7 @@
-    if (init_bus_mutex(&g_bus_mutex_none, PTHREAD_PRIO_NONE) != 0 ||
+    if (init_bus_mutex(&g_bus_mutex_none, PTHREAD_PRIO_INHERIT) != 0 ||
         init_bus_mutex(&g_bus_mutex_inherit, PTHREAD_PRIO_INHERIT) != 0) {"""


class DiagnosisResponse(BaseModel):
    source: Literal["gemini-2.5-flash", "deterministic-rules-fallback"]
    severity: Literal["HEALTHY", "WARNING", "CRITICAL"]
    summary: str = Field(description="Crisp 2-sentence engineering diagnosis")
    root_cause: str = Field(
        description="Specific QNX scheduling/IPC explanation citing exact TIDs, priorities, and kernel states"
    )
    qnx_mechanism: str = Field(
        description="Relevant QNX Neutrino RTOS mechanism (e.g., POSIX/QNX Priority Inheritance)"
    )
    recommended_command: Literal["FIX", "NORMAL", "NONE"]
    c_patch_diff: str = Field(
        description="Unified C diff showing PTHREAD_PRIO_NONE -> PTHREAD_PRIO_INHERIT"
    )


class _GeminiDiagnosisSchema(BaseModel):
    severity: Literal["HEALTHY", "WARNING", "CRITICAL"]
    summary: str
    root_cause: str
    qnx_mechanism: str
    recommended_command: Literal["FIX", "NORMAL", "NONE"]
    c_patch_diff: str


def _extract_relevant_c_excerpt() -> str:
    """Read mutex initialization and RT workload scheduling sections from qnx_pulse_daemon.c."""
    if not DAEMON_SRC_PATH.exists():
        return "// qnx_pulse_daemon.c source file not found"

    try:
        lines = DAEMON_SRC_PATH.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return "// Unable to read qnx_pulse_daemon.c"

    markers = (
        "get_active_bus_mutex",
        "Component A: Continuous Real-Time ADAS Workload",
        "init_bus_mutex(",
    )
    snippets: list[str] = []
    seen_ranges: list[tuple[int, int]] = []

    for idx, line in enumerate(lines):
        if any(m in line for m in markers):
            start = max(0, idx - 2)
            end = min(len(lines), idx + 95 if "Component A" in line else idx + 20)
            if any(not (end < s or start > e) for s, e in seen_ranges):
                continue
            seen_ranges.append((start, end))
            numbered = [f"{i + 1:4d}: {lines[i]}" for i in range(start, end)]
            snippets.append("\n".join(numbered))

    return "\n\n// ---\n\n".join(snippets) if snippets else "\n".join(lines[:120])


def _find_thread(threads: list[dict[str, Any]], name_substr: str) -> dict[str, Any] | None:
    for t in threads:
        if name_substr in str(t.get("name", "")):
            return t
    return None


def _fmt_thread(t: dict[str, Any] | None, fallback_name: str, fallback_prio: int) -> str:
    if not t:
        return f"{fallback_name} (Prio {fallback_prio})"
    tid = t.get("tid", "?")
    prio = t.get("priority", fallback_prio)
    rprio = t.get("real_priority", prio)
    state = t.get("state", "UNKNOWN")
    if prio != rprio:
        return f"{t.get('name', fallback_name)} [TID {tid}, eff_prio={prio} boosted from real_prio={rprio}, {state}]"
    return f"{t.get('name', fallback_name)} [TID {tid}, prio={prio}, {state}]"


def _deterministic_fallback(telemetry: dict[str, Any] | None) -> dict[str, Any]:
    """Rule-based QNX microkernel diagnostician when GEMINI_API_KEY is unset or unavailable."""
    if not telemetry:
        return DiagnosisResponse(
            source="deterministic-rules-fallback",
            severity="WARNING",
            summary=(
                "No live telemetry frames have been received from qnx_pulse_daemon yet. "
                "Verify that the QNX SDP 8.0 target daemon is running and port 9090 is reachable."
            ),
            root_cause=(
                "TCP bridge has not received a /proc or ClockCycles() telemetry frame from "
                "qnx_pulse_daemon on 127.0.0.1:9090, so kernel thread states cannot be inspected."
            ),
            qnx_mechanism="QNX Native IPC (MsgSend/MsgReceive) & /proc DCMD_PROC_TIDSTATUS",
            recommended_command="NONE",
            c_patch_diff=DEFAULT_C_PATCH_DIFF,
        ).model_dump()

    mode = str(telemetry.get("mode", "NORMAL")).upper()
    current_us = float(telemetry.get("current_us", 0.0))
    avg_us = float(telemetry.get("avg_us", 0.0))
    p99_us = float(telemetry.get("p99_us", 0.0))
    max_us = float(telemetry.get("max_us", 0.0))
    misses = int(telemetry.get("deadline_misses", 0))
    threads = telemetry.get("threads", []) or []

    t_ipc = _find_thread(threads, "ipc_actuator")
    t_brake = _find_thread(threads, "brake_control")
    t_sensor = _find_thread(threads, "sensor_fusion")
    t_logger = _find_thread(threads, "telemetry_logger")

    brake_desc = _fmt_thread(t_brake, "brake_control_loop", 60)
    ipc_desc = _fmt_thread(t_ipc, "ipc_actuator_server", 61)
    sensor_desc = _fmt_thread(t_sensor, "sensor_fusion_worker", 30)
    logger_desc = _fmt_thread(t_logger, "telemetry_logger", 10)

    if mode == "CHAOS" or (current_us > 2500.0 and mode != "FIX"):
        return DiagnosisResponse(
            source="deterministic-rules-fallback",
            severity="CRITICAL",
            summary=(
                f"Unbounded Priority Inversion detected in CHAOS mode: brake loop latency spiked to "
                f"{max_us:.1f} us (p99={p99_us:.1f} us, current={current_us:.1f} us, {misses} deadline misses >2500 us). "
                "Immediate remediation via QNX Priority Inheritance (PTHREAD_PRIO_INHERIT) is required."
            ),
            root_cause=(
                f"On CPU 0, {logger_desc} acquires g_bus_mutex_none (configured with PTHREAD_PRIO_NONE) for 1.2 ms, "
                f"then gets preempted by medium-priority {sensor_desc} burning 20 ms of CPU. "
                f"When critical {brake_desc} blocks in STATE_MUTEX before calling MsgSend() to {ipc_desc}, "
                "the QNX Neutrino scheduler cannot boost the Prio-10 mutex owner, starving the Prio-60 ADAS brake loop."
            ),
            qnx_mechanism="POSIX/QNX Priority Inheritance (PTHREAD_PRIO_INHERIT)",
            recommended_command="FIX",
            c_patch_diff=DEFAULT_C_PATCH_DIFF,
        ).model_dump()

    if mode == "FIX":
        is_draining = p99_us > 2500.0 and current_us <= 2500.0
        severity: Literal["HEALTHY", "WARNING", "CRITICAL"] = (
            "WARNING" if (current_us > 2500.0 or is_draining) else "HEALTHY"
        )
        summary = (
            f"Priority Inheritance remediation is active in FIX mode with live brake latency at {current_us:.1f} us "
            f"(avg={avg_us:.1f} us, p99={p99_us:.1f} us). "
            + (
                "Historical CHAOS spikes remain in the rolling p99 window; send RESET to clear accumulated counters."
                if is_draining
                else "Critical Prio-60 brake control meets its 2500 us real-time deadline despite active CPU contention."
            )
        )
        return DiagnosisResponse(
            source="deterministic-rules-fallback",
            severity=severity,
            summary=summary,
            root_cause=(
                f"Switching to g_bus_mutex_inherit (PTHREAD_PRIO_INHERIT) causes the QNX Neutrino microkernel "
                f"to dynamically boost {logger_desc} to effective priority 60 whenever {brake_desc} contends on the mutex. "
                f"This immediately preempts {sensor_desc}, bounding lock wait time so MsgSend() to {ipc_desc} completes deterministically."
            ),
            qnx_mechanism="POSIX/QNX Priority Inheritance (PTHREAD_PRIO_INHERIT)",
            recommended_command="NONE",
            c_patch_diff=DEFAULT_C_PATCH_DIFF,
        ).model_dump()

    # NORMAL mode
    severity_normal: Literal["HEALTHY", "WARNING", "CRITICAL"] = (
        "HEALTHY" if current_us <= 2500.0 else "WARNING"
    )
    return DiagnosisResponse(
        source="deterministic-rules-fallback",
        severity=severity_normal,
        summary=(
            f"QNX ADAS brake loop is operating deterministically in NORMAL mode at {current_us:.1f} us "
            f"(avg={avg_us:.1f} us, p99={p99_us:.1f} us, {misses} deadline misses). "
            "No mutex contention or priority inversion is currently present on CPU 0."
        ),
        root_cause=(
            f"Critical {brake_desc} acquires the uncontended bus mutex and completes synchronous QNX IPC "
            f"MsgSend()/MsgReply() with {ipc_desc} in sub-millisecond time while {sensor_desc} and {logger_desc} remain idle."
        ),
        qnx_mechanism="QNX Neutrino Priority-Driven Preemptive Scheduling (SCHED_FIFO) & Synchronous IPC",
        recommended_command="NONE",
        c_patch_diff=DEFAULT_C_PATCH_DIFF,
    ).model_dump()


def _call_gemini_sync(api_key: str, telemetry: dict[str, Any], c_excerpt: str) -> dict[str, Any]:
    from google import genai
    from google.genai import types

    client = genai.Client(api_key=api_key)

    compact_telemetry = {
        "mode": telemetry.get("mode"),
        "cycles_per_sec": telemetry.get("cycles_per_sec"),
        "current_us": telemetry.get("current_us"),
        "avg_us": telemetry.get("avg_us"),
        "p99_us": telemetry.get("p99_us"),
        "max_us": telemetry.get("max_us"),
        "deadline_misses": telemetry.get("deadline_misses"),
        "ipc_msgs_total": telemetry.get("ipc_msgs_total"),
        "determinism_score": telemetry.get("determinism_score"),
        "threads": (telemetry.get("threads") or [])[:16],
    }

    prompt = (
        "You are a Principal QNX Neutrino RTOS (SDP 8.0) real-time kernel diagnostician.\n"
        "Analyze the live QNX microkernel telemetry snapshot and C source excerpt below.\n"
        "Cite exact thread names, TIDs, priorities (priority vs real_priority), and QNX kernel states "
        "(e.g., STATE_MUTEX, STATE_RECEIVE, STATE_READY, STATE_RUNNING, STATE_NANOSLEEP) from the telemetry.\n"
        "Rules:\n"
        "- Deadline threshold is 2500 us.\n"
        "- If mode is CHAOS or severe priority inversion (>2500 us) is active without FIX, set severity='CRITICAL' and recommended_command='FIX', citing max_us and p99_us as the spike magnitude (e.g., spiked to max_us with p99=p99_us and current=current_us).\n"
        "- If mode is FIX and current_us <= 2500 us, set severity='HEALTHY' (or 'WARNING' if p99_us is still >2500 us) and recommended_command='NONE'.\n"
        "- If mode is NORMAL and current_us <= 2500 us, set severity='HEALTHY' and recommended_command='NONE'.\n"
        "- Always provide a crisp 2-sentence summary and a unified C patch diff showing PTHREAD_PRIO_NONE -> PTHREAD_PRIO_INHERIT.\n\n"
        f"LIVE QNX TELEMETRY JSON:\n{json.dumps(compact_telemetry, indent=2)}\n\n"
        f"RELEVANT C SOURCE (qnx-target/src/qnx_pulse_daemon.c):\n```c\n{c_excerpt}\n```"
    )

    response = client.models.generate_content(
        model="gemini-2.5-flash",
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=_GeminiDiagnosisSchema,
            temperature=0.2,
        ),
    )

    raw_text = response.text or ""
    parsed = _GeminiDiagnosisSchema.model_validate_json(raw_text)
    result = DiagnosisResponse(
        source="gemini-2.5-flash",
        severity=parsed.severity,
        summary=parsed.summary,
        root_cause=parsed.root_cause,
        qnx_mechanism=parsed.qnx_mechanism,
        recommended_command=parsed.recommended_command,
        c_patch_diff=parsed.c_patch_diff or DEFAULT_C_PATCH_DIFF,
    )
    return result.model_dump()


async def diagnose_qnx_state(telemetry: dict[str, Any] | None) -> dict[str, Any]:
    """Run Gemini 2.5 Flash root-cause diagnosis, falling back cleanly to deterministic rules."""
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not api_key or not telemetry:
        return _deterministic_fallback(telemetry)

    c_excerpt = _extract_relevant_c_excerpt()
    try:
        return await asyncio.to_thread(_call_gemini_sync, api_key, telemetry, c_excerpt)
    except Exception as exc:
        logger.warning("Gemini diagnosis failed (%s); falling back to deterministic rules.", exc)
        return _deterministic_fallback(telemetry)
