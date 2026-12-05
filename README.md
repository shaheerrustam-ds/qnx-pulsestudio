# QNX PulseStudio

[![QNX SDP 8.0](https://img.shields.io/badge/QNX%20SDP-8.0-00A8E8?style=flat-square)](https://www.qnx.com/)
[![Target](https://img.shields.io/badge/Target-QEMU%20x86__64-10B981?style=flat-square)](#step-by-step-build--run-guide)
[![Backend](https://img.shields.io/badge/Backend-FastAPI%20%2B%20Gemini%203.5%20Flash%20Lite-6366F1?style=flat-square)](#api--websocket-reference)
[![Frontend](https://img.shields.io/badge/Frontend-Next.js%2015%20%2B%20Tailwind-0F172A?style=flat-square)](#step-by-step-build--run-guide)
[![License: MIT](https://img.shields.io/badge/License-MIT-F59E0B?style=flat-square)](LICENSE)

**Real-Time Microkernel IPC Profiler, Chaos Engineering Studio, and AI Root-Cause Co-Pilot for QNX SDP 8.0.**

Safety-critical automotive ADAS and robotics systems rely on deterministic microsecond deadlines, yet a single misconfigured mutex (`PTHREAD_PRIO_NONE`) can trigger unbounded **Priority Inversion**—silently starving a high-priority braking control loop behind medium-priority background compute. **QNX PulseStudio** runs a native QNX SDP 8.0 target daemon (`qnx_pulse_daemon`) that profiles real `MsgSend`/`MsgReply` IPC latency with hardware `ClockCycles()`, exposes live kernel thread snapshots via both a custom `/dev/pulse` Resource Manager and `/proc/<pid>/as`, streams 5 Hz telemetry to a FastAPI + SQLite + Gemini 3.5 Flash Lite (`gemini-3.5-flash-lite`) backend, and renders an aerospace-grade Next.js 15 mission-control cockpit where engineers can inject Priority Inversion live, diagnose the exact kernel root cause, and deploy `PTHREAD_PRIO_INHERIT` remediation in one click.

---

## Live QNX 8.0 Proof

### 1. Priority Inversion Chaos Mode + Live `gemini-3.5-flash-lite` Root-Cause Diagnosis
![Priority Inversion Chaos Mode and Live gemini-3.5-flash-lite Root-Cause Diagnosis](docs/dashboard-chaos.png)

### 2. `PTHREAD_PRIO_INHERIT` Remediation + 683 Verified Kernel Boosts + External `/dev/pulse` Probes
![PTHREAD_PRIO_INHERIT Remediation with 683 Verified Kernel Boosts and External /dev/pulse Probes](docs/dashboard-fix.png)

### 3. 97.1% P99 Latency Reduction Ledger + 32-Thread Live `/proc` Inspector
![97.1% P99 Latency Reduction Ledger and 32-Thread Live /proc Inspector](docs/benchmark-ledger.png)

### 4. Headless `ci_gate.py` CI/CD Determinism Gate — 95.1% P99 Reduction, 0 Misses, `PASS (exit 0)`
![Headless ci_gate.py CI/CD Determinism Gate Passing with 95.1% P99 Reduction and 0 Misses](docs/ci-gate-pass.png)

---

## System Architecture

```mermaid
flowchart LR
    subgraph QNX["QNX SDP 8.0 Neutrino Microkernel (QEMU x86_64)"]
        direction TB
        W["adas_workload / qnx_pulse_daemon\nCPU 0 Pinned (ThreadCtl _NTO_TCTL_RUNMASK)\nP61 IPC Server ↔ P60 Brake Loop ↔ P30 Worker ↔ P10 Logger"]
        EXT["external_ecu_demo (pulse_sdk.h)\nSeparate OS Process → POSIX write()"]
        PROC["/proc/<pid>/as Inspector\nDCMD_PROC_TIDSTATUS + Boost Counter"]
        RM["Custom Resource Manager (0666 R/W)\n/dev/pulse (io_read + io_write)\ncat /dev/pulse & echo 'ecu 185.4' > /dev/pulse"]
        TCP["Non-Blocking TCP Server\n0.0.0.0:9090 (5 Hz JSON + Live Commands)"]
        W --> PROC
        EXT -- "POSIX write()" --> RM
        PROC --> RM
        PROC --> TCP
    end

    subgraph HOST["Host Backend (Python FastAPI • :8000)"]
        direction TB
        BR["qnx_bridge.py\nAsync TCP Bridge + 60-Frame Determinism Score"]
        CI["ci_gate.py\nHeadless CI/CD Determinism Gate (exit 0/1)"]
        DB["db.py (SQLite)\npulsestudio.db Before/After Ledger"]
        AI["ai_diagnostician.py\nGemini 3.5 Flash Lite (gemini-3.5-flash-lite) + Deterministic Fallback\nGrounded in /proc States & C Source"]
        WS["REST API & WebSocket\n/ws/telemetry • /api/command • /api/ai/diagnose"]
        BR --> WS
        DB --> WS
        AI --> WS
    end

    subgraph UI["Mission-Control Cockpit (Next.js 15 • :3000)"]
        direction TB
        OSC["Microsecond Jitter Oscilloscope\nRecharts 5 Hz Stream + 2500 µs Deadline"]
        TOPO["Live IPC Topology & External Probes\nKernel Boost Counter (P10→P60) + /dev/pulse Bus"]
        DECK["Chaos Control Deck & AI Co-Pilot\n1-Click FIX + RESET + Auto-Verify"]
        LEDGER["Benchmark Ledger, Audit Export & /proc Table\nSQLite Proof + qnx-pulsestudio-audit.md"]
    end

    TCP -- "TCP :9090 (JSON Frames & Control)" --> BR
    TCP -. "TCP :9090 (Automated Gate)" .-> CI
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
| **Custom QNX Resource Manager (R/W)** (`dispatch_create`, `iofunc_func_init`, `iofunc_attr_init`, `resmgr_attach`, `read`/`read64`, `write`/`write64`, `resmgr_msgget`) | [`qnx_pulse_daemon.c`](qnx-target/src/qnx_pulse_daemon.c), [`pulse_sdk.h`](qnx-target/include/pulse_sdk.h) | Mounts `/dev/pulse` (`0666`) so `cat /dev/pulse` returns live JSON AND any external QNX process can emit `<component> <latency_us>\n` via POSIX `write()`. |
| **Live `/proc` Microkernel Inspection & Boost Verification** (`/proc/<pid>/as`, `DCMD_PROC_TIDSTATUS`, `DCMD_PROC_MAPDEBUG_BASE`, `pthread_getname_np`) | [`qnx_pulse_daemon.c`](qnx-target/src/qnx_pulse_daemon.c) | Reads live kernel TIDs, effective vs. real priorities (`priority > real_priority` increments `kernel_boosts_detected`), and exact thread states (`STATE_MUTEX`, `STATE_RECEIVE`, `STATE_READY`, `STATE_RUNNING`, `STATE_NANOSLEEP`). |

---

## Verified Live Benchmarks (QNX SDP 8.0 on QEMU x86_64)

Measured live on QNX 8.0 QEMU x86_64 with `brake_control_loop` (Prio 60, 50 ms period, **2,500 µs hard deadline**), `sensor_fusion_worker` (Prio 30, 20 ms CPU burn), and `telemetry_logger` (Prio 10, 0.7 ms mutex hold):

### Interactive Mission-Control Cockpit (QEMU + Chrome)

| Mode | Mutex Protocol | Avg Latency | P99 Latency | Deadline Misses (>2500 µs) | Verified Kernel Boosts (`P10 → P60`) | Result |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| **NORMAL** (Baseline) | Uncontended | `194.2 µs` | `458.7 µs` | **0** | `0` | Deterministic Baseline |
| **CHAOS** (Priority Inversion) | `PTHREAD_PRIO_NONE` | `8,191.9 µs` | `68,079.3 µs` | **638** | `0` | Unbounded Priority Inversion |
| **FIX** (Remediated) | `PTHREAD_PRIO_INHERIT` | `673.1 µs` | `1,971.8 µs` | **P99 < 2,500 µs** | **683** | **97.1% P99 Latency Reduction** |

### Headless CI/CD Determinism Gate (`ci_gate.py` on QEMU)

| Phase | Mode | P99 Latency | Deadline Misses (>2500 µs) | Verified Kernel Boosts | Verdict |
| --- | --- | ---: | ---: | ---: | --- |
| **1. Baseline** | `NORMAL` | `344.7 µs` | **0** | `0` | **PASS** |
| **2. Fault Inject** | `CHAOS` | `22,877.9 µs` | **65** | `0` | **PASS** *(Inversion Reproduced)* |
| **3. Remediation** | `FIX` | `1,111.0 µs` | **0** | **71** | **PASS (exit 0) — 95.1% P99 Reduction** |

> **QEMU Emulation Transparency Note:** Running QNX 8.0 under software QEMU emulation on Windows introduces occasional host-OS scheduling jitter (`8–14 ms` isolated max spikes when Chrome and background desktop workloads contend for host CPU time). The hardware `ClockCycles()` instrumentation, `/proc` `DCMD_PROC_TIDSTATUS` inspection, and QNX Neutrino `PTHREAD_PRIO_INHERIT` priority-boosting mechanics execute identically on bare-metal QNX 8.0 automotive targets without hypervisor jitter.

---

## Repository Structure

```text
qnx-pulsestudio/
├── qnx-target/                  # Native QNX SDP 8.0 C applications & SDK
│   ├── Makefile                 # Builds adas_workload, qnx_pulse_daemon & external_ecu_demo
│   ├── include/
│   │   ├── pulse_protocol.h     # Shared constants, thread/probe snapshots & telemetry structs
│   │   └── pulse_sdk.h          # Zero-dependency header-only C SDK for /dev/pulse io_write
│   └── src/
│       ├── adas_workload.c      # Standalone 50-iteration CLI benchmark (normal/chaos/fix)
│       ├── qnx_pulse_daemon.c   # Continuous RT daemon + /proc inspector + R/W /dev/pulse + TCP :9090
│       └── external_ecu_demo.c  # Independent 10 Hz QNX ECU process writing to /dev/pulse
├── host-backend/                # Python FastAPI host bridge, AI Co-Pilot & CI/CD Gate
│   ├── main.py                  # REST API & WebSocket server (:8000)
│   ├── qnx_bridge.py            # Async TCP client (:9090), ring buffer & determinism score
│   ├── ai_diagnostician.py      # Gemini 3.5 Flash Lite (`gemini-3.5-flash-lite`) + deterministic QNX rule fallback
│   ├── ci_gate.py               # Headless CI/CD determinism gate (NORMAL -> CHAOS -> FIX, exit 0/1)
│   ├── db.py                    # SQLite Before/After benchmark ledger (pulsestudio.db)
│   ├── requirements.txt
│   └── .env.example
├── host-frontend/               # Next.js 15 + TypeScript + Tailwind + Recharts UI (:3000)
│   └── src/
│       ├── app/page.tsx
│       ├── types/telemetry.ts
│       └── components/          # TopStatusBar, KpiStrip, JitterOscilloscope, IpcTopology,
│                                # ChaosControlDeck, BenchmarkLedger (w/ Audit Export), ThreadInspector
├── codelab/
│   └── README.md                # 35-min hands-on QNX SDP 8.0 tutorial (Bonus Codelab)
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

### 3. Deploy & Launch `qnx_pulse_daemon` and Optional `external_ecu_demo` on QNX 8.0
Stop any previous instances, copy the binaries over `scp`, and launch:

```powershell
ssh qnx "slay -f qnx_pulse_daemon external_ecu_demo 2>/dev/null; true"
scp qnx-target/build/qnx_pulse_daemon qnx-target/build/external_ecu_demo qnx:/tmp/
ssh qnx "chmod +x /tmp/qnx_pulse_daemon /tmp/external_ecu_demo && /tmp/qnx_pulse_daemon"
```

*(If your QEMU launch did not include `hostfwd=tcp::9090-:9090`, forward port 9090 over SSH instead: `ssh -L 9090:127.0.0.1:9090 qnx "chmod +x /tmp/qnx_pulse_daemon && /tmp/qnx_pulse_daemon"`.)*

Verify both **reading** and **writing** the custom `/dev/pulse` Resource Manager (or launch the standalone external ECU process) in another terminal:

```powershell
ssh qnx "uname -a && echo 'radar_ecu 185.4' > /dev/pulse && cat /dev/pulse"
ssh qnx "/tmp/external_ecu_demo"
```

### 4. Run the Headless CI/CD Determinism Gate (Optional)
Run automated `NORMAL -> CHAOS -> FIX` verification directly against QNX `:9090` (exits `0` on PASS, `1` on FAIL):

```powershell
python host-backend/ci_gate.py --host 127.0.0.1 --port 9090 --max-p99 2500 --max-misses 0
```

### 5. Start the FastAPI Host Backend (`:8000`)
```powershell
cd C:\qnx-pulsestudio\host-backend
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
Copy-Item .env.example .env   # Optional: add your GEMINI_API_KEY
.\.venv\Scripts\uvicorn.exe main:app --reload --port 8000
```

Verify health at **http://127.0.0.1:8000/api/health** (`"qnx_connected": true`).

### 6. Start the Next.js 15 Mission-Control Cockpit (`:3000`)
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
| `/api/ai/diagnose` | `POST` | Runs Gemini 3.5 Flash Lite (`gemini-3.5-flash-lite`) (or deterministic fallback) on live `/proc` state + C source |
| `/ws/telemetry` | `WebSocket` | Streams 5 Hz QNX JSON frames + `determinism_score` + `qnx_connected` |

---

## Bonus Codelab, Demo Script & License

- **Hands-On Tutorial (30 min):** [Codelab: Profiling Real-Time Priority Inversion and Building a `/dev/pulse` Resource Manager on QNX SDP 8.0](codelab/README.md)
- **Hackathon Video Script (2m 45s):** [DEMO_SCRIPT.md](DEMO_SCRIPT.md)
- **License:** Released under the [MIT License](LICENSE).

---

*QNX and QNX Neutrino are trademarks of BlackBerry Limited. QNX PulseStudio is an independent open-source hackathon project and is not affiliated with or endorsed by BlackBerry or QNX.*
