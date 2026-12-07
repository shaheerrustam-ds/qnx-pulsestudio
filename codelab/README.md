# Codelab: Profiling Real-Time Priority Inversion and Building a `/dev/pulse` Resource Manager on QNX SDP 8.0

Welcome to this hands-on QNX Neutrino RTOS codelab. Instead of treating Priority Inversion as a textbook diagram, you will **reproduce it deterministically on a live QNX SDP 8.0 kernel**, inspect real microkernel thread states through `/proc/<pid>/as`, expose live telemetry via your own `/dev/pulse` Resource Manager, and eliminate the latency spikes using POSIX/QNX Priority Inheritance (`PTHREAD_PRIO_INHERIT`).

- **Estimated Time:** 30 minutes
- **Target OS:** QNX Software Development Platform (SDP) 8.0 (`x86_64`)
- **Host OS:** Windows 10/11 (PowerShell) or Linux/macOS with QEMU

---

## Learning Objectives

By completing this codelab, you will learn how to:
1. Boot QNX SDP 8.0 in QEMU `x86_64` with host-to-guest SSH (`2222`) and TCP telemetry (`9090`) forwarding.
2. Measure true sub-microsecond latency using QNX native `ClockCycles()` and `SYSPAGE_ENTRY(qtime)->cycles_per_sec` across synchronous `MsgSend()`/`MsgReply()` IPC.
3. Reproduce unbounded **Priority Inversion** on CPU 0 by pinning threads (`ThreadCtl(_NTO_TCTL_RUNMASK, ...)`) and explicitly configuring `PTHREAD_PRIO_NONE`.
4. Query live QNX thread priorities and kernel states (`STATE_MUTEX`, `STATE_RECEIVE`, `STATE_READY`, `STATE_RUNNING`, `STATE_NANOSLEEP`) via `/proc/<pid>/as` and `DCMD_PROC_TIDSTATUS`.
5. Build and mount a custom QNX Resource Manager at `/dev/pulse` (`dispatch_create()`, `iofunc_func_init()`, `resmgr_attach()`) that serves live JSON on `cat /dev/pulse`.
6. Remediate Priority Inversion dynamically with `PTHREAD_PRIO_INHERIT` and visualize the real-time recovery in **QNX PulseStudio**.

---

## Prerequisites

- **QNX SDP 8.0** installed locally (e.g., `C:\Users\User\qnx800\qnxsdp-env.bat`) with `qcc` (`gcc_ntox86_64`).
- **QEMU (`qemu-system-x86_64`)** and a QNX SDP 8.0 Quick Start `x86_64` image.
- **OpenSSH client** (`ssh` / `scp`) available in your terminal.
- *(Optional for Step 6 visualization)* **Python 3.10+** and **Node.js 20+** to run the PulseStudio FastAPI backend and Next.js dashboard.

---

## Step 1: Booting QNX 8.0 on QEMU with Port Forwarding (`2222` & `9090`)

Launch your QNX SDP 8.0 image in QEMU while forwarding host port `2222` to guest SSH (`22`) and host port `9090` to our daemon's TCP telemetry port (`9090`).

In **Windows PowerShell**, always wrap comma-separated QEMU flags in double quotes:

```powershell
qemu-system-x86_64 `
  -m 1024 `
  -smp 2 `
  -drive "file=C:\path\to\qnx800-x86_64.img,format=raw,if=ide" `
  -netdev "user,id=net0,hostfwd=tcp::2222-:22,hostfwd=tcp::9090-:9090" `
  -device "e1000,netdev=net0" `
  -nographic
```

Add an SSH shortcut to `%USERPROFILE%\.ssh\config`:

```sshconfig
Host qnx
    HostName 127.0.0.1
    Port 2222
    User root
```

### Verify Step 1
```powershell
ssh qnx "uname -a"
```

**Expected output:**
```text
QNX qnxpi 8.0.0 2024/... x86_64 x86pc
```

---

## Step 2: Measuring Microsecond Determinism with `ClockCycles()` and Native `MsgSend`/`MsgReply`

QNX Neutrino is a message-passing microkernel. Synchronous IPC (`MsgSend` -> `MsgReceive` -> `MsgReply`) is the foundation of real-time services such as ADAS actuator control. To profile IPC jitter without timer-tick rounding, read the hardware cycle counter via `ClockCycles()` and convert to microseconds using `SYSPAGE_ENTRY(qtime)->cycles_per_sec`.

Below is the core pattern from [`qnx-target/src/adas_workload.c`](../qnx-target/src/adas_workload.c):

```c
#include <sys/neutrino.h>
#include <sys/syspage.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>

typedef struct { int type; int seq; uint32_t brake_pressure; } brake_req_t;
typedef struct { int status; int seq; uint32_t ack_pressure; } brake_rep_t;

/* Thread 1 (Prio 61, SCHED_FIFO): Native QNX IPC Server */
static void *ipc_server_thread(void *arg) {
    (void)arg;
    brake_req_t req;
    brake_rep_t rep;

    while (1) {
        int rcvid = MsgReceive(g_chid, &req, sizeof(req), NULL);
        if (rcvid == -1) continue;

        rep.status = 0;
        rep.seq = req.seq;
        rep.ack_pressure = req.brake_pressure;
        MsgReply(rcvid, EOK, &rep, sizeof(rep));

        if (req.type == MSG_SHUTDOWN) break;
    }
    return NULL;
}

/* Inside Thread 2 (Prio 60, SCHED_FIFO): Critical Brake Loop */
uint64_t cycles_per_sec = SYSPAGE_ENTRY(qtime)->cycles_per_sec;
uint64_t t_start = ClockCycles();

pthread_mutex_lock(&g_shared_mutex);
MsgSend(g_coid, &req, sizeof(req), &rep, sizeof(rep));
pthread_mutex_unlock(&g_shared_mutex);

uint64_t t_end = ClockCycles();
double latency_us = ((double)(t_end - t_start) * 1e6) / (double)cycles_per_sec;
```

### Build and Verify Baseline Mode
```powershell
cmd /c "call C:\Users\User\qnx800\qnxsdp-env.bat && cd /d C:\qnx-pulsestudio\qnx-target && make build/adas_workload"
scp qnx-target/build/adas_workload qnx:/tmp/adas_workload
ssh qnx "chmod +x /tmp/adas_workload && /tmp/adas_workload"
```

**Expected output (Normal Deterministic Baseline):**
```text
Mode         : NORMAL (Deterministic | No Contention)
Deadline     : 1000 us | Iterations: 50
[Iter 10/50] Latency:    42.18 us | Max:    95.40 us | Deadline Misses (>1000 us): 0
...
Summary      : Avg:    48.62 us | Max:   118.20 us | Deadline Misses: 0/50
```

---

## Step 3: Reproducing Unbounded Priority Inversion on CPU 0 (`PTHREAD_PRIO_NONE`)

Classic **unbounded Priority Inversion** requires three priority tiers sharing a single CPU core:
1. **Low-priority thread (`telemetry_logger`, Prio 10, `SCHED_RR`)** acquires `shared_bus_mutex` and performs a short critical section.
2. **Medium-priority thread (`sensor_fusion_worker`, Prio 30, `SCHED_RR`)** wakes up and preempts the Prio-10 thread, burning CPU for `12–20 ms`.
3. **High-priority thread (`brake_control_loop`, Prio 60, `SCHED_FIFO`)** wakes up, attempts to lock `shared_bus_mutex`, and blocks in `STATE_MUTEX`.

> **Important QNX SDP 8.0 Detail:** Unlike many general-purpose OSes, QNX Neutrino enables **Priority Inheritance (`PTHREAD_PRIO_INHERIT`) by default** on mutexes! To reproduce Priority Inversion in a chaos experiment, you must **explicitly set `PTHREAD_PRIO_NONE`** AND pin the threads to CPU 0 so QEMU's second vCPU does not mask single-core preemption:

```c
/* Pin RT threads to CPU 0 (runmask bit 0 = 0x1) */
ThreadCtl(_NTO_TCTL_RUNMASK, (void *)(uintptr_t)0x1U);

/* Explicitly disable Priority Inheritance to trigger Priority Inversion */
pthread_mutexattr_t mattr;
pthread_mutexattr_init(&mattr);
pthread_mutexattr_setprotocol(&mattr, PTHREAD_PRIO_NONE);
pthread_mutex_init(&g_bus_mutex_none, &mattr);
pthread_mutexattr_destroy(&mattr);
```

### Reproduce Chaos vs. Fix in CLI Mode
```powershell
ssh qnx "/tmp/adas_workload chaos"
ssh qnx "/tmp/adas_workload fix"
```

**Expected output:**
- In `chaos` (`PTHREAD_PRIO_NONE`): latency spikes into **10,000–16,000+ µs** with repeated deadline misses because Prio 30 starves Prio 10 while Prio 60 waits on the mutex.
- In `fix` (`PTHREAD_PRIO_INHERIT`): the QNX microkernel immediately boosts Prio 10 to effective priority 60 whenever Prio 60 blocks on the mutex, preempting Prio 30 and collapsing latency back to deterministic bounds.

---

## Step 4: Inspecting Live Thread States via `/proc/<pid>/as` (`DCMD_PROC_TIDSTATUS`)

QNX exposes process and thread kernel internals through `/proc/<pid>/as`. By opening `/proc/<pid>/as` read-only and issuing `devctl()` with `DCMD_PROC_TIDSTATUS`, you can inspect every live thread's `tid`, effective `priority`, base `real_priority`, and exact QNX microkernel state (`<sys/states.h>`).

From [`qnx-target/src/qnx_pulse_daemon.c`](../qnx-target/src/qnx_pulse_daemon.c):

```c
#include <devctl.h>
#include <fcntl.h>
#include <sys/procfs.h>
#include <sys/states.h>

int fd = open("/proc/self/as", O_RDONLY); /* or "/proc/<pid>/as" */
procfs_status st;
memset(&st, 0, sizeof(st));
st.tid = 1;

/* devctl() returns EOK (0) on success and ESRCH when no higher TIDs exist */
while (devctl(fd, DCMD_PROC_TIDSTATUS, &st, sizeof(st), NULL) == EOK) {
    char tname[64] = {0};
    pthread_getname_np(st.tid, tname, (int)sizeof(tname));

    printf("TID=%d name=%s eff_prio=%u real_prio=%u state=%u\n",
           (int)st.tid, tname, st.priority, st.real_priority, st.state);

    pthread_t next_tid = st.tid + 1;
    memset(&st, 0, sizeof(st));
    st.tid = next_tid;
}
close(fd);
```

Notice two QNX-specific idioms here:
1. **`devctl()` returns `EOK` (0) on success** and a positive errno (`ESRCH`) on failure—never compare its return value to `-1`.
2. **Effective vs. Real Priority (`st.priority` vs `st.real_priority`)**: when `PTHREAD_PRIO_INHERIT` boosts `telemetry_logger`, `st.real_priority` stays `10` while `st.priority` dynamically jumps to `60`!
3. When reading process executable paths with `DCMD_PROC_MAPDEBUG_BASE`, wrap `procfs_debuginfo` (which ends in a flexible array member `char path[]`) inside a `union` with a sized byte buffer so `qcc -Wall -Wextra` compiles cleanly with zero warnings.

---

## Step 5: Exposing Live Telemetry Through a Custom QNX Resource Manager (`/dev/pulse`)

In QNX, almost every driver and system service is a user-space **Resource Manager** attached to the pathname space. In ~45 lines of C, we mount `/dev/pulse` so any tool or shell script can read real-time JSON telemetry with standard POSIX `read()` (e.g., `cat /dev/pulse`).

> **Important QNX SDP 8.0 64-Bit Detail:** Always `#include <sys/iofunc.h>` **before** `<sys/dispatch.h>` so `RESMGR_HANDLE_T` and `RESMGR_OCB_T` resolve to `iofunc_attr_t` and `iofunc_ocb_t`. Bind **both** `io_funcs.read` and `io_funcs.read64` and use `_IO_READ_GET_NBYTES(msg)` so 64-bit clients (`cat` on x86_64) work seamlessly.

From [`qnx-target/src/qnx_pulse_daemon.c`](../qnx-target/src/qnx_pulse_daemon.c):

```c
#include <sys/iofunc.h>
#include <sys/dispatch.h>

static int pulse_io_read(resmgr_context_t *ctp, io_read_t *msg, RESMGR_OCB_T *ocb) {
    int status = iofunc_read_verify(ctp, msg, ocb, NULL);
    if (status != EOK) return status;
    if ((msg->i.xtype & _IO_XTYPE_MASK) != _IO_XTYPE_NONE) return ENOSYS;

    size_t req_nbytes = (size_t)_IO_READ_GET_NBYTES(msg);

    if (ocb->offset == 0) {
        g_resmgr_len = build_telemetry_json(g_resmgr_buf, sizeof(g_resmgr_buf));
    }

    if (ocb->offset < 0 || (size_t)ocb->offset >= g_resmgr_len) {
        _IO_SET_READ_NBYTES(ctp, 0);
        return _RESMGR_NPARTS(0); /* Clean EOF on second read() */
    }

    size_t nleft = g_resmgr_len - (size_t)ocb->offset;
    size_t nbytes = (req_nbytes < nleft) ? req_nbytes : nleft;

    SETIOV(ctp->iov, g_resmgr_buf + ocb->offset, nbytes);
    _IO_SET_READ_NBYTES(ctp, (long)nbytes);
    ocb->offset += (off_t)nbytes;
    ocb->attr->flags |= IOFUNC_ATTR_ATIME;
    return _RESMGR_NPARTS(1);
}
```

Attach `/dev/pulse` inside a dedicated dispatch thread:

```c
dispatch_t *dpp = dispatch_create();
iofunc_func_init(_RESMGR_CONNECT_NFUNCS, &connect_funcs, _RESMGR_IO_NFUNCS, &io_funcs);
io_funcs.read   = pulse_io_read;
io_funcs.read64 = pulse_io_read;

iofunc_attr_init(&io_attr, S_IFCHR | 0444, NULL, NULL);
resmgr_attach(dpp, &resmgr_attr, "/dev/pulse", _FTYPE_ANY, 0,
              &connect_funcs, &io_funcs, &io_attr);

dispatch_context_t *ctp = dispatch_context_alloc(dpp);
while (g_running && dispatch_block(ctp) != NULL) {
    dispatch_handler(ctp);
}
```

### Compile, Deploy & Verify `/dev/pulse`
```powershell
cmd /c "call C:\Users\User\qnx800\qnxsdp-env.bat && cd /d C:\qnx-pulsestudio\qnx-target && make build/qnx_pulse_daemon"
scp qnx-target/build/qnx_pulse_daemon qnx:/tmp/qnx_pulse_daemon
ssh qnx "chmod +x /tmp/qnx_pulse_daemon && /tmp/qnx_pulse_daemon"
```

In a second terminal, query your Resource Manager directly:
```powershell
ssh qnx "cat /dev/pulse"
```

**Expected output (single-line JSON snapshot followed by immediate EOF):**
```json
{"timestamp_ms":1764802800120,"mode":"NORMAL","cycles_per_sec":2592000000,"current_us":142.30,"avg_us":155.10,"p99_us":310.40,"max_us":412.80,"deadline_misses":0,"ipc_msgs_total":42,"threads":[{"pid":45058,"tid":1,"name":"pulse_main","proc":"qnx_pulse_daemon","priority":10,"real_priority":10,"state":"STATE_NANOSLEEP"},{"pid":45058,"tid":2,"name":"ipc_actuator_server","proc":"qnx_pulse_daemon","priority":61,"real_priority":61,"state":"STATE_RECEIVE"},{"pid":45058,"tid":3,"name":"brake_control_loop","proc":"qnx_pulse_daemon","priority":60,"real_priority":60,"state":"STATE_NANOSLEEP"}]}
```

---

## Step 6: Eliminating Priority Inversion with `PTHREAD_PRIO_INHERIT` & Live Host Visualization

In `qnx_pulse_daemon`, we keep two pre-initialized mutexes (`g_bus_mutex_none` with `PTHREAD_PRIO_NONE` and `g_bus_mutex_inherit` with `PTHREAD_PRIO_INHERIT`) and capture the active mutex pointer into a local variable before locking:

```c
static pthread_mutex_t *get_active_bus_mutex(pulse_mode_t mode) {
    return (mode == PULSE_MODE_FIX) ? &g_bus_mutex_inherit : &g_bus_mutex_none;
}
```

This lets the daemon switch cleanly between `NORMAL`, `CHAOS`, `FIX`, and `RESET` in real time over TCP port `9090` without ever unlocking the wrong mutex or restarting the process.

### Launch the Host Stack & Run the Live Experiment
1. **Start FastAPI Backend** (`host-backend/`):
   ```powershell
   cd C:\qnx-pulsestudio\host-backend
   .\.venv\Scripts\uvicorn.exe main:app --reload --port 8000
   ```
2. **Start Next.js 15 Dashboard** (`host-frontend/`):
   ```powershell
   cd C:\qnx-pulsestudio
   npm run dev --prefix host-frontend
   ```
3. Open **http://localhost:3000** and walk through the full closed loop:
   - Observe **NORMAL** mode (`170.8 µs` avg / `427.5 µs` P99, **100/100 Determinism**) and click **Save NORMAL Snapshot**.
   - Click **Inject Priority Inversion (`CHAOS`)**: watch the oscilloscope spike past the red `2,500 µs` deadline line (`38,368.1 µs` P99, `340` misses) and click **Save CHAOS Snapshot**.
   - Click **Diagnose with AI Co-Pilot**: inspect the live `gemini-3.5-flash-lite` QNX root-cause analysis and unified `PTHREAD_PRIO_NONE` -> `PTHREAD_PRIO_INHERIT` diff.
   - Click **Deploy Recommended QNX Fix (FIX + RESET)**: watch the backend settle for `1.0s` before resetting counters, P99 latency drop **96.0%** to `1,551.4 µs` (`501.5 µs` avg), Determinism recover to **100/100**, the emerald **KERNEL BOOSTS VERIFIED (P10 -> P60)** badge verify `314` real Neutrino kernel boosts, and the AI panel auto-verify to **HEALTHY** after 3 seconds. Click **Save FIX Snapshot** and **Export Report** to download `qnx-pulsestudio-audit.md`.

### Visual Verification Checkpoint (`FIX` Mode Active — 314 Verified Boosts & 96.0% P99 Drop)
![QNX PulseStudio FIX Mode with 314 Verified Kernel Boosts and External /dev/pulse Probes](../docs/dashboard-fix.png)

---

## Step 7: Writing External ECU Telemetry to `/dev/pulse` via `pulse_sdk.h` & Headless CI/CD Gate

Because `/dev/pulse` implements both `io_read` and `io_write` (`S_IFCHR | 0666`), QNX PulseStudio acts as a **universal real-time telemetry bus** for any independent QNX process—no sockets, no shared-memory boilerplate, and zero external dependencies.

### A. Quick Shell Test (`io_write` -> `io_read`)
Write a latency sample directly from the QNX shell using standard POSIX redirection:

```powershell
ssh qnx "echo 'radar_ecu 185.4' > /dev/pulse && cat /dev/pulse"
```

Look for `"external_probes":[{"name":"radar_ecu","last_us":185.40,...}]` in the JSON output and in the **External QNX Probes** panel of the dashboard.

### B. Instrumenting Any C/C++ QNX Process with `pulse_sdk.h`
Include the ~45-line header-only SDK [`qnx-target/include/pulse_sdk.h`](../qnx-target/include/pulse_sdk.h) in any separate QNX binary (see [`qnx-target/src/external_ecu_demo.c`](../qnx-target/src/external_ecu_demo.c)):

```c
#include <sys/neutrino.h>
#include <sys/syspage.h>
#include "pulse_sdk.h"

uint64_t cps = SYSPAGE_ENTRY(qtime)->cycles_per_sec;
uint64_t t0 = ClockCycles();
/* ... run sensor fusion / LiDAR point-cloud pass ... */
double latency_us = ((double)(ClockCycles() - t0) * 1e6) / (double)cps;

/* Opens /dev/pulse once (O_WRONLY | O_NONBLOCK) and writes "lidar_perception_ecu <us>\n" */
pulse_emit_latency_us("lidar_perception_ecu", latency_us);
```

Compile and run the standalone ECU process alongside `qnx_pulse_daemon`:

```powershell
cmd /c "call C:\Users\User\qnx800\qnxsdp-env.bat && cd /d C:\qnx-pulsestudio\qnx-target && make build/external_ecu_demo"
scp qnx-target/build/external_ecu_demo qnx:/tmp/external_ecu_demo
ssh qnx "chmod +x /tmp/external_ecu_demo && /tmp/external_ecu_demo"
```

### C. Automating Determinism Checks in CI/CD (`ci_gate.py`)
Run the headless CI/CD Determinism Gate against live QNX `:9090` to verify `NORMAL -> CHAOS -> FIX` automatically in pipelines (exits `0` on PASS, `1` on FAIL):

```powershell
python host-backend/ci_gate.py --host 127.0.0.1 --port 9090 --max-p99 2500 --max-misses 0
```

**Expected output:**
```text
QNX PulseStudio — CI/CD Real-Time Determinism Gate
Policy: P99 <= 2500.0 us | Deadline Misses <= 0
-----------------------------------------------------------------------------------------
Phase            | Mode   |   Avg (us) |   P99 (us) |   Max (us) | Misses | Boosts | Status
-----------------------------------------------------------------------------------------
1. Baseline      | NORMAL |     136.20 |     279.80 |     348.50 |      0 |      0 | PASS
2. Fault Inject  | CHAOS  |    9374.40 |   21780.10 |   23410.20 |     67 |      0 | PASS
3. Remediation   | FIX    |     398.40 |    1243.40 |    1410.60 |      0 |     75 | PASS
-----------------------------------------------------------------------------------------
P99 Reduction (CHAOS -> FIX): 94.3% (21780.1 us -> 1243.4 us) | Kernel Boosts Verified: 75
GATE VERDICT: PASS (exit 0)
```

### Visual Verification Checkpoint (`ci_gate.py` PASS — 94.3% P99 Reduction, 0 Misses)
![Headless ci_gate.py Verification Output Passing with 94.3% P99 Reduction and 0 Misses](../docs/ci-gate-pass.png)

---

## Troubleshooting (Windows + QNX SDP 8.0 + QEMU)

| Symptom | Cause | Fix |
| --- | --- | --- |
| **`qemu-system-x86_64: Failed to get "write" lock`** | Another QEMU process is still holding the `.img` disk file open in the background. | Close existing QEMU windows or run `Stop-Process -Name qemu-system-x86_64 -Force` in PowerShell before rebooting. |
| **PowerShell mangles `-netdev user,id=net0,...`** | PowerShell splits unquoted comma-separated tokens into string arrays before passing them to QEMU. | Always quote the entire option value in double quotes: `-netdev "user,id=net0,hostfwd=tcp::2222-:22,hostfwd=tcp::9090-:9090"`. |
| **`scp: /tmp/qnx_pulse_daemon: Text file busy` (or permission/lock error on overwrite)** | QNX locks the executable text image while `qnx_pulse_daemon` is actively running. | Terminate the running daemon first with `ssh qnx "slay -f qnx_pulse_daemon"`, then run `scp`. |
| **SSH fails with cipher/KEX or host key mismatch** | Fresh or rebuilt QEMU images regenerate host keys, or older OpenSSH/QNX configs negotiate different algorithms. | Clear stale entry (`ssh-keygen -R "[127.0.0.1]:2222"`), or connect with `ssh -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -p 2222 root@127.0.0.1`. |
| **`CHAOS` mode shows no latency spikes** | Either (a) `PTHREAD_PRIO_NONE` was not explicitly set (QNX defaults to `PTHREAD_PRIO_INHERIT`), or (b) multi-vCPU QEMU placed Prio 30 and Prio 10 on separate cores. | Verify both `pthread_mutexattr_setprotocol(&mattr, PTHREAD_PRIO_NONE)` and `ThreadCtl(_NTO_TCTL_RUNMASK, (void *)(uintptr_t)0x1U)` are active in your RT threads. |
| **Backend cannot reach `127.0.0.1:9090`** | QEMU was booted without `hostfwd=tcp::9090-:9090`, or `qnx_pulse_daemon` isn't running. | Either add `hostfwd=tcp::9090-:9090` to QEMU or start the daemon via SSH tunnel: `ssh -L 9090:127.0.0.1:9090 qnx "/tmp/qnx_pulse_daemon"`. |

---

*QNX and QNX Neutrino are trademarks of BlackBerry Limited. QNX PulseStudio is an independent open-source hackathon project and is not affiliated with or endorsed by BlackBerry or QNX.*
