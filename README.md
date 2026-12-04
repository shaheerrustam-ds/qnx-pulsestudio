# QNX PulseStudio

[![QNX SDP 8.0](https://img.shields.io/badge/QNX%20SDP-8.0-00A8E8?style=flat-square)](https://www.qnx.com/)
[![Target](https://img.shields.io/badge/Target-QEMU%20x86__64-10B981?style=flat-square)](#step-by-step-build--run-guide)
[![Backend](https://img.shields.io/badge/Backend-FastAPI%20%2B%20Gemini%202.5-6366F1?style=flat-square)](#api--websocket-reference)
[![Frontend](https://img.shields.io/badge/Frontend-Next.js%2015%20%2B%20Tailwind-0F172A?style=flat-square)](#step-by-step-build--run-guide)
[![License: MIT](https://img.shields.io/badge/License-MIT-F59E0B?style=flat-square)](LICENSE)

**Real-Time Microkernel IPC Profiler, Chaos Engineering Studio, and AI Root-Cause Co-Pilot for QNX SDP 8.0.**

Safety-critical automotive ADAS and robotics systems rely on deterministic microsecond deadlines, yet a single misconfigured mutex (`PTHREAD_PRIO_NONE`) can trigger unbounded **Priority Inversion**—silently starving a high-priority braking control loop behind medium-priority background compute. **QNX PulseStudio** runs a native QNX SDP 8.0 target daemon (`qnx_pulse_daemon`) that profiles real `MsgSend`/`MsgReply` IPC latency with hardware `ClockCycles()`, exposes live kernel thread snapshots via both a custom `/dev/pulse` Resource Manager and `/proc/<pid>/as`, streams 5 Hz telemetry to a FastAPI + SQLite + Gemini 2.5 Flash backend, and renders an aerospace-grade Next.js 15 mission-control cockpit where engineers can inject Priority Inversion live, diagnose the exact kernel root cause, and deploy `PTHREAD_PRIO_INHERIT` remediation in one click.

---

## System Architecture

```mermaid
flowchart LR
    subgraph QNX["QNX SDP 8.0 Neutrino Microkernel (QEMU x86_64)"]
        direction TB
        W["adas_workload / qnx_pulse_daemon\nCPU 0 Pinned (ThreadCtl _NTO_TCTL_RUNMASK)\nP61 IPC Server ↔ P60 Brake Loop ↔ P30 Worker ↔ P10 Logger"]
        PROC["/proc/<pid>/as Inspector\nDCMD_PROC_TIDSTATUS\nDCMD_PROC_MAPDEBUG_BASE"]
        RM["Custom Resource Manager\n/dev/pulse (resmgr_attach)\ncat /dev/pulse → Live JSON"]
        TCP["Non-Blocking TCP Server\n0.0.0.0:9090 (5 Hz JSON + Live Commands)"]
        W --> PROC
        PROC --> RM
        PROC --> TCP
    end

    subgraph HOST["Host Backend (Python FastAPI • :8000)"]
        direction TB
        BR["qnx_bridge.py\nAsync TCP Bridge + 60-Frame Determinism Score"]
        DB["db.py (SQLite)\npulsestudio.db Before/After Ledger"]
        AI["ai_diagnostician.py\nGemini 2.5 Flash + Deterministic Fallback\nGrounded in /proc States & C Source"]
        WS["REST API & WebSocket\n/ws/telemetry • /api/command • /api/ai/diagnose"]
        BR --> WS
        DB --> WS
        AI --> WS
    end

    subgraph UI["Mission-Control Cockpit (Next.js 15 • :3000)"]
        direction TB
        OSC["Microsecond Jitter Oscilloscope\nRecharts 5 Hz Stream + 2500 µs Deadline"]
        TOPO["Live IPC & Priority Topology\nReal Thread States & Mutex Contention"]
        DECK["Chaos Control Deck & AI Co-Pilot\n1-Click FIX + RESET + Auto-Verify"]
        LEDGER["Benchmark Ledger & /proc Inspector\nSQLite Comparison + Live TIDs"]
    end

    TCP -- "TCP :9090 (JSON Frames & Control)" --> BR
    WS -- "WS /ws/telemetry & REST :8000" --> UI
```

---

## QNX Technologies Used

QNX PulseStudio is engineered directly on native QNX Neutrino RTOS APIs (compiled with `qcc -Vgcc_ntox86_64 -O2 -Wall -Wextra`):

| QNX Technology / API | Where Used | Role in PulseStudio |
| --- | --- | --- |
| **QNX SDP 8.0 & `qcc -Vgcc_ntox86_64`** | [`qnx-target/Makefile`](qnx-target/Makefile) | Cross-compiles standalone `adas_workload` and continuous `qnx_pulse_daemon` (`-lsocket`) with zero warnings. |
| **Native QNX Synchronous IPC** (`ChannelCreate`, `ConnectAttach`, `MsgSend`, `MsgReceive`, `MsgReply`) | [`adas_workload.c`](qnx-target/src/adas_workload.c), [`qnx_pulse_daemon.c`](qnx-target/src/qnx_pulse_daemon.c) | Models a real Prio-60 ADAS brake controller communicating deterministically with a Prio-61 actuator server. |
| **Hardware Cycle Counter** (`ClockCycles()`, `SYSPAGE_ENTRY(qtime)->cycles_per_sec`) | [`qnx_pulse_daemon.c`](qnx-target/src/qnx_pulse_daemon.c) | Measures exact microsecond end-to-end lock + IPC latency and drives CPU-bound chaos spins. |
| **Deterministic CPU Affinity** (`ThreadCtl(_NTO_TCTL_RUNMASK, ...)`) | [`adas_workload.c`](qnx-target/src/adas_workload.c), [`qnx_pulse_daemon.c`](qnx-target/src/qnx_pulse_daemon.c) | Pins all four real-time workload threads to CPU 0 (`0x1`) for repeatable single-core preemption behavior. |
| **Real-Time Scheduling Policies** (`SCHED_FIFO`, `SCHED_RR`, `PTHREAD_EXPLICIT_SCHED`) | [`qnx_pulse_daemon.c`](qnx-target/src/qnx_pulse_daemon.c) | Enforces strict priority tiers: Prio 61 (`ipc_actuator_server`), Prio 60 (`brake_control_loop`), Prio 30 (`sensor_fusion_worker`), Prio 10 (`telemetry_logger`). |
| **Priority Inheritance Remediation** (`PTHREAD_PRIO_NONE` vs `PTHREAD_PRIO_INHERIT`) | [`qnx_pulse_daemon.c`](qnx-target/src/qnx_pulse_daemon.c) | Dynamically switches between two shared-bus mutexes at runtime to inject and remediate Priority Inversion without restarting. |
| **Custom QNX Resource Manager** (`dispatch_create`, `iofunc_func_init`, `iofunc_attr_init`, `resmgr_attach`, `read`/`read64`) | [`qnx_pulse_daemon.c`](qnx-target/src/qnx_pulse_daemon.c) | Mounts `/dev/pulse` as a character device so `cat /dev/pulse` inside QNX outputs a live JSON telemetry snapshot with clean EOF. |
| **Live `/proc` Microkernel Inspection** (`/proc/<pid>/as`, `DCMD_PROC_TIDSTATUS`, `DCMD_PROC_MAPDEBUG_BASE`, `pthread_getname_np`) | [`qnx_pulse_daemon.c`](qnx-target/src/qnx_pulse_daemon.c) | Reads live kernel TIDs, effective vs. real priorities (`priority` vs `real_priority`), and exact thread states (`STATE_MUTEX`, `STATE_RECEIVE`, `STATE_READY`, `STATE_RUNNING`, `STATE_NANOSLEEP`). |

---

## Verified Live Benchmarks (QNX SDP 8.0 on QEMU x86_64)

Measured live on QNX 8.0 QEMU x86_64 with `brake_control_loop` (Prio 60, 50 ms period, **2,500 µs hard deadline**), `sensor_fusion_worker` (Prio 30, 20 ms CPU burn), and `telemetry_logger` (Prio 10, 1.2 ms mutex hold):

| Mode | Mutex Protocol | Typical Avg Latency | Typical P99 Latency | Max Spike | Deadline Misses (>2500 µs) | Determinism Score |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| **NORMAL** (Baseline) | Uncontended | ~100–250 µs | ~250–500 µs | < 800 µs | **0** | **100 / 100** |
| **CHAOS** (Priority Inversion) | `PTHREAD_PRIO_NONE` | ~7,000–12,000 µs | ~18,000–21,000 µs | > 20,000 µs | **Continuous breaches** | **0–25 / 100** |
| **FIX** (Remediated) | `PTHREAD_PRIO_INHERIT` | ~150–600 µs | ~900–1,400 µs | < 1,600 µs | **0 (100% compliant)** | **100 / 100** |

> Switching from `CHAOS` (`PTHREAD_PRIO_NONE`) to `FIX` (`PTHREAD_PRIO_INHERIT`) eliminates **>90% of tail P99 latency** and restores **0 deadline misses / 100 Determinism Score** live on QNX 8.0 without stopping the workload.

---

## Repository Structure

```text
qnx-pulsestudio/
├── qnx-target/                  # Native QNX SDP 8.0 C applications
│   ├── Makefile                 # Builds adas_workload & qnx_pulse_daemon via qcc
│   ├── include/
│   │   └── pulse_protocol.h     # Shared constants, thread snapshot & telemetry structs
│   └── src/
│       ├── adas_workload.c      # Standalone 50-iteration CLI benchmark (normal/chaos/fix)
│       └── qnx_pulse_daemon.c   # Continuous RT daemon + /proc inspector + /dev/pulse + TCP :9090
├── host-backend/                # Python FastAPI host bridge & AI Co-Pilot
│   ├── main.py                  # REST API & WebSocket server (:8000)
│   ├── qnx_bridge.py            # Async TCP client (:9090), ring buffer & determinism score
│   ├── ai_diagnostician.py      # Gemini 2.5 Flash + deterministic QNX rule fallback
│   ├── db.py                    # SQLite Before/After benchmark ledger (pulsestudio.db)
│   ├── requirements.txt
│   └── .env.example
├── host-frontend/               # Next.js 15 + TypeScript + Tailwind + Recharts UI (:3000)
│   └── src/
│       ├── app/page.tsx
│       ├── types/telemetry.ts
│       └── components/          # TopStatusBar, KpiStrip, JitterOscilloscope, IpcTopology,
│                                # ChaosControlDeck, BenchmarkLedger, ThreadInspector
├── codelab/
│   └── README.md                # 30-min hands-on QNX SDP 8.0 tutorial (Bonus Codelab)
├── DEMO_SCRIPT.md               # 2m45s hackathon video recording script
└── LICENSE                      # MIT License
```

---

## Step-by-Step Build & Run Guide

### Prerequisites
- **QNX SDP 8.0** installed on Windows (e.g., `C:\Users\User\qnx800\qnxsdp-env.bat`)
- **QEMU (`qemu-system-x86_64`)** with a QNX SDP 8.0 x86_64 Quick Start image
- **Python 3.10+** and **Node.js 20+**
- Optional: `GEMINI_API_KEY` in `host-backend/.env` (if unset, the AI Co-Pilot seamlessly runs its deterministic QNX rules fallback)

### 1. Boot QNX SDP 8.0 on QEMU (PowerShell-Safe Command)
Launch QEMU with port forwarding for both SSH (`2222 -> 22`) and PulseStudio TCP telemetry (`9090 -> 9090`). Always quote `-netdev` in PowerShell so commas are not parsed as arrays:

```powershell
qemu-system-x86_64 `
  -m 1024 `
  -smp 2 `
  -drive "file=C:\path\to\qnx800-x86_64.img,format=raw,if=ide" `
  -netdev "user,id=net0,hostfwd=tcp::2222-:22,hostfwd=tcp::9090-:9090" `
  -device "e1000,netdev=net0" `
  -nographic
```

Configure a convenient SSH alias in `~/.ssh/config`:

```sshconfig
Host qnx
    HostName 127.0.0.1
    Port 2222
    User root
```

### 2. Cross-Compile Native QNX 8.0 Binaries
From `C:\qnx-pulsestudio`, load the QNX SDP 8.0 environment and compile both `build/adas_workload` and `build/qnx_pulse_daemon`:

```powershell
cmd /c "call C:\Users\User\qnx800\qnxsdp-env.bat && cd /d C:\qnx-pulsestudio\qnx-target && make clean && make"
```

### 3. Deploy & Launch `qnx_pulse_daemon` on QNX 8.0
Stop any previous instance, copy the binary over `scp`, and launch:

```powershell
ssh qnx "slay -f qnx_pulse_daemon 2>/dev/null; true"
scp qnx-target/build/qnx_pulse_daemon qnx:/tmp/qnx_pulse_daemon
ssh qnx "chmod +x /tmp/qnx_pulse_daemon && /tmp/qnx_pulse_daemon"
```

*(If your QEMU launch did not include `hostfwd=tcp::9090-:9090`, forward port 9090 over SSH instead: `ssh -L 9090:127.0.0.1:9090 qnx "chmod +x /tmp/qnx_pulse_daemon && /tmp/qnx_pulse_daemon"`.)*

Verify the custom `/dev/pulse` Resource Manager in another terminal:

```powershell
ssh qnx "uname -a && cat /dev/pulse"
```

### 4. Start the FastAPI Host Backend (`:8000`)
```powershell
cd C:\qnx-pulsestudio\host-backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
Copy-Item .env.example .env   # Optional: add your GEMINI_API_KEY
.\.venv\Scripts\uvicorn.exe main:app --reload --port 8000
```

Verify health at **http://127.0.0.1:8000/api/health** (`"qnx_connected": true`).

### 5. Start the Next.js 15 Mission-Control Cockpit (`:3000`)
```powershell
cd C:\qnx-pulsestudio
npm install --prefix host-frontend
npm run dev --prefix host-frontend
```

Open **http://localhost:3000** in your browser.

---

## API & WebSocket Reference

| Endpoint | Method / Protocol | Purpose |
| --- | --- | --- |
| `/api/health` | `GET` | Backend status, QNX TCP connection state, active mode, frame count |
| `/api/telemetry/latest` | `GET` | Latest enriched telemetry frame + rolling 300-frame history |
| `/api/command` | `POST` | Sends `{"command": "NORMAL" \| "CHAOS" \| "FIX" \| "RESET"}` to QNX `:9090` |
| `/api/benchmarks/snapshot` | `POST` | Saves current live metrics to SQLite (`{"label": "CHAOS Inversion"}`) |
| `/api/benchmarks` | `GET` / `DELETE` | Lists or clears saved Before/After SQLite benchmark snapshots |
| `/api/ai/diagnose` | `POST` | Runs Gemini 2.5 Flash (or deterministic fallback) on live `/proc` state + C source |
| `/ws/telemetry` | `WebSocket` | Streams 5 Hz QNX JSON frames + `determinism_score` + `qnx_connected` |

---

## Bonus Codelab, Demo Script & License

- **Hands-On Tutorial (30 min):** [Codelab: Profiling Real-Time Priority Inversion and Building a `/dev/pulse` Resource Manager on QNX SDP 8.0](codelab/README.md)
- **Hackathon Video Script (2m 45s):** [DEMO_SCRIPT.md](DEMO_SCRIPT.md)
- **License:** Released under the [MIT License](LICENSE).
