#include <arpa/inet.h>
#include <ctype.h>
#include <devctl.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <netinet/in.h>
#include <poll.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdarg.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/iofunc.h>
#include <sys/dispatch.h>
#include <sys/neutrino.h>
#include <sys/procfs.h>
#include <sys/socket.h>
#include <sys/states.h>
#include <sys/syspage.h>
#include <time.h>
#include <unistd.h>

#include "pulse_protocol.h"

/* =========================================================================
 * Global State & Synchronization
 * ========================================================================= */

static volatile sig_atomic_t g_running = 1;
static volatile int          g_mode = PULSE_MODE_NORMAL;

static uint64_t              g_cycles_per_sec = 0;
static int                   g_chid = -1;
static int                   g_coid = -1;

/* Two shared-bus mutexes for live switching without restarting the daemon */
static pthread_mutex_t       g_bus_mutex_none;    /* PTHREAD_PRIO_NONE    (CHAOS) */
static pthread_mutex_t       g_bus_mutex_inherit; /* PTHREAD_PRIO_INHERIT (FIX)   */

/* Telemetry metrics protected by g_stats_mutex */
static pthread_mutex_t       g_stats_mutex = PTHREAD_MUTEX_INITIALIZER;
static double                g_current_us = 0.0;
static double                g_max_us = 0.0;
static double                g_total_us = 0.0;
static uint64_t              g_sample_count = 0;
static uint64_t              g_deadline_misses = 0;
static uint64_t              g_ipc_msgs_total = 0;
static uint64_t              g_kernel_boosts_detected = 0;
static double                g_latency_window[PULSE_MAX_LATENCY_WINDOW];
static int                   g_window_idx = 0;
static int                   g_window_count = 0;

/* External QNX process probes submitted via /dev/pulse io_write */
static pthread_mutex_t       g_probes_mutex = PTHREAD_MUTEX_INITIALIZER;
static pulse_external_probe_t g_external_probes[PULSE_MAX_EXTERNAL_PROBES];
static int                   g_external_probe_count = 0;

/* Resource manager globals */
static dispatch_t           *g_dpp = NULL;
static int                   g_resmgr_id = -1;
static char                  g_resmgr_buf[PULSE_JSON_BUF_SIZE];
static size_t                g_resmgr_len = 0;

/* =========================================================================
 * Utility Helpers
 * ========================================================================= */

static void handle_signal(int sig) {
    (void)sig;
    g_running = 0;
}

static uint64_t now_epoch_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_REALTIME, &ts) == 0) {
        return ((uint64_t)ts.tv_sec * 1000ULL) + ((uint64_t)ts.tv_nsec / 1000000ULL);
    }
    return 0;
}

static uint64_t now_mono_ms(void) {
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) {
        return ((uint64_t)ts.tv_sec * 1000ULL) + ((uint64_t)ts.tv_nsec / 1000000ULL);
    }
    return 0;
}

static void sleep_us(long us) {
    struct timespec ts;
    ts.tv_sec = us / 1000000L;
    ts.tv_nsec = (us % 1000000L) * 1000L;
    nanosleep(&ts, NULL);
}

static void sleep_ms(long ms) {
    sleep_us(ms * 1000L);
}

static void busy_spin_us(uint64_t us) {
    uint64_t start = ClockCycles();
    uint64_t target = (g_cycles_per_sec * us) / 1000000ULL;
    while (g_running && ((ClockCycles() - start) < target)) {
        /* Intentional CPU-bound spin */
    }
}

static void pin_thread_cpu0(void) {
    if (ThreadCtl(_NTO_TCTL_RUNMASK, (void *)(uintptr_t)0x1U) == -1) {
        perror("ThreadCtl(_NTO_TCTL_RUNMASK)");
    }
}

static pthread_mutex_t *get_active_bus_mutex(pulse_mode_t mode) {
    return (mode == PULSE_MODE_FIX) ? &g_bus_mutex_inherit : &g_bus_mutex_none;
}

static void reset_metrics(void) {
    pthread_mutex_lock(&g_stats_mutex);
    g_current_us = 0.0;
    g_max_us = 0.0;
    g_total_us = 0.0;
    g_sample_count = 0;
    g_deadline_misses = 0;
    g_ipc_msgs_total = 0;
    g_kernel_boosts_detected = 0;
    g_window_idx = 0;
    g_window_count = 0;
    memset(g_latency_window, 0, sizeof(g_latency_window));
    pthread_mutex_unlock(&g_stats_mutex);
}

static void record_external_probe(const char *name, double latency_us) {
    if (name == NULL || name[0] == '\0' || latency_us < 0.0) {
        return;
    }

    uint64_t now_ms = now_epoch_ms();
    pthread_mutex_lock(&g_probes_mutex);

    int slot = -1;
    for (int i = 0; i < g_external_probe_count; i++) {
        if (strcmp(g_external_probes[i].name, name) == 0) {
            slot = i;
            break;
        }
    }

    if (slot != -1) {
        g_external_probes[slot].last_us = latency_us;
        if (latency_us > g_external_probes[slot].max_us) {
            g_external_probes[slot].max_us = latency_us;
        }
        g_external_probes[slot].count++;
        g_external_probes[slot].last_seen_ms = now_ms;
    } else {
        if (g_external_probe_count < PULSE_MAX_EXTERNAL_PROBES) {
            slot = g_external_probe_count++;
        } else {
            /* Evict least recently seen probe */
            slot = 0;
            for (int i = 1; i < PULSE_MAX_EXTERNAL_PROBES; i++) {
                if (g_external_probes[i].last_seen_ms < g_external_probes[slot].last_seen_ms) {
                    slot = i;
                }
            }
        }
        memset(&g_external_probes[slot], 0, sizeof(g_external_probes[slot]));
        snprintf(g_external_probes[slot].name, sizeof(g_external_probes[slot].name),
                 "%.*s", PULSE_NAME_LEN - 1, name);
        g_external_probes[slot].last_us = latency_us;
        g_external_probes[slot].max_us = latency_us;
        g_external_probes[slot].count = 1;
        g_external_probes[slot].last_seen_ms = now_ms;
    }

    pthread_mutex_unlock(&g_probes_mutex);
}

static int compare_double(const void *a, const void *b) {
    double da = *(const double *)a;
    double db = *(const double *)b;
    if (da < db) {
        return -1;
    }
    if (da > db) {
        return 1;
    }
    return 0;
}

static int create_rt_thread(pthread_t *tid, int policy, int priority,
                            void *(*start_routine)(void *), void *arg) {
    pthread_attr_t attr;
    struct sched_param sp;
    int rc;

    rc = pthread_attr_init(&attr);
    if (rc != 0) {
        return rc;
    }

    rc = pthread_attr_setinheritsched(&attr, PTHREAD_EXPLICIT_SCHED);
    if (rc != 0) {
        pthread_attr_destroy(&attr);
        return rc;
    }

    rc = pthread_attr_setschedpolicy(&attr, policy);
    if (rc != 0) {
        pthread_attr_destroy(&attr);
        return rc;
    }

    memset(&sp, 0, sizeof(sp));
    sp.sched_priority = priority;
    rc = pthread_attr_setschedparam(&attr, &sp);
    if (rc != 0) {
        pthread_attr_destroy(&attr);
        return rc;
    }

    rc = pthread_create(tid, &attr, start_routine, arg);
    pthread_attr_destroy(&attr);
    return rc;
}

/* =========================================================================
 * Component B: Live QNX /proc Microkernel Inspector
 * ========================================================================= */

static const char *qnx_state_to_str(unsigned int state) {
    switch (state) {
        case STATE_DEAD:         return "STATE_DEAD";
        case STATE_RUNNING:      return "STATE_RUNNING";
        case STATE_READY:        return "STATE_READY";
        case STATE_STOPPED:      return "STATE_STOPPED";
        case STATE_SEND:         return "STATE_SEND";
        case STATE_RECEIVE:      return "STATE_RECEIVE";
        case STATE_REPLY:        return "STATE_REPLY";
        case STATE_MQ_SEND:      return "STATE_MQ_SEND";
        case STATE_MQ_RECEIVE:   return "STATE_MQ_RECEIVE";
        case STATE_WAITPAGE:     return "STATE_WAITPAGE";
        case STATE_SIGSUSPEND:   return "STATE_SIGSUSPEND";
        case STATE_SIGWAITINFO:  return "STATE_SIGWAITINFO";
        case STATE_NANOSLEEP:    return "STATE_NANOSLEEP";
        case STATE_MUTEX:        return "STATE_MUTEX";
        case STATE_CONDVAR:      return "STATE_CONDVAR";
        case STATE_JOIN:         return "STATE_JOIN";
        case STATE_INTR:         return "STATE_INTR";
        case STATE_SEM:          return "STATE_SEM";
        case STATE_WAITCTX:      return "STATE_WAITCTX";
        case STATE_RWLOCK_READ:  return "STATE_RWLOCK_READ";
        case STATE_RWLOCK_WRITE: return "STATE_RWLOCK_WRITE";
        case STATE_BARRIER:      return "STATE_BARRIER";
        case STATE_PIPE:         return "STATE_PIPE";
        default:                 return "STATE_OTHER";
    }
}

static int is_numeric_str(const char *s) {
    if (s == NULL || *s == '\0') {
        return 0;
    }
    while (*s != '\0') {
        if (!isdigit((unsigned char)*s)) {
            return 0;
        }
        s++;
    }
    return 1;
}

static int inspect_pid_threads(pid_t pid, int is_self, const char *fallback_proc,
                               pulse_thread_info_t *out, int max_out, int max_per_proc) {
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/as", (int)pid);

    int fd = open(path, O_RDONLY);
    if (fd == -1) {
        return 0;
    }

    union {
        procfs_debuginfo info;
        char             raw[sizeof(procfs_debuginfo) + 256];
    } map_dbg;
    memset(&map_dbg, 0, sizeof(map_dbg));

    char proc_name[PULSE_NAME_LEN];
    snprintf(proc_name, sizeof(proc_name), "%.*s", PULSE_NAME_LEN - 1, fallback_proc);
    if (devctl(fd, DCMD_PROC_MAPDEBUG_BASE, &map_dbg, sizeof(map_dbg), NULL) == EOK) {
        map_dbg.raw[sizeof(map_dbg.raw) - 1] = '\0';
        if (map_dbg.info.path[0] != '\0') {
            const char *base = strrchr(map_dbg.info.path, '/');
            base = (base != NULL) ? (base + 1) : map_dbg.info.path;
            snprintf(proc_name, sizeof(proc_name), "%.*s", PULSE_NAME_LEN - 1, base);
        }
    }

    procfs_status st;
    memset(&st, 0, sizeof(st));
    st.tid = 1;

    int added = 0;
    while (added < max_out && added < max_per_proc &&
           devctl(fd, DCMD_PROC_TIDSTATUS, &st, sizeof(st), NULL) == EOK) {
        pulse_thread_info_t *ti = &out[added];
        memset(ti, 0, sizeof(*ti));

        ti->pid = pid;
        ti->tid = (int)st.tid;
        ti->priority = (int)st.priority;
        ti->real_priority = (int)st.real_priority;
        ti->policy = (int)st.policy;
        ti->last_cpu = (int)st.last_cpu;
        ti->state_code = (unsigned int)st.state;
        snprintf(ti->state, sizeof(ti->state), "%s", qnx_state_to_str(st.state));
        snprintf(ti->proc_name, sizeof(ti->proc_name), "%.*s", PULSE_NAME_LEN - 1, proc_name);

        if (is_self) {
            char tname[PULSE_NAME_LEN];
            memset(tname, 0, sizeof(tname));
            if (pthread_getname_np(st.tid, tname, (int)sizeof(tname)) == EOK && tname[0] != '\0') {
                snprintf(ti->name, sizeof(ti->name), "%.*s", PULSE_NAME_LEN - 1, tname);
            } else if (st.tid == 1) {
                snprintf(ti->name, sizeof(ti->name), "main");
            } else {
                snprintf(ti->name, sizeof(ti->name), "tid_%d", (int)st.tid);
            }
            if (strcmp(ti->name, "telemetry_logger") == 0 &&
                st.priority > st.real_priority) {
                pthread_mutex_lock(&g_stats_mutex);
                g_kernel_boosts_detected++;
                pthread_mutex_unlock(&g_stats_mutex);
            }
        } else {
            snprintf(ti->name, sizeof(ti->name), "%.48s:%d", proc_name, (int)st.tid);
        }

        added++;
        pthread_t next_tid = st.tid + 1;
        memset(&st, 0, sizeof(st));
        st.tid = next_tid;
    }

    close(fd);
    return added;
}

static int inspect_qnx_threads(pulse_thread_info_t *threads, int max_threads) {
    int count = 0;
    pid_t self_pid = getpid();

    /* 1. Always inspect our own daemon PID first so all RT threads are captured */
    count += inspect_pid_threads(self_pid, 1, "qnx_pulse_daemon",
                                 threads + count, max_threads - count, max_threads);

    /* 2. Scan /proc for top system processes (e.g. procnto, io-sock, sshd, devc) */
    DIR *dir = opendir("/proc");
    if (dir == NULL) {
        return count;
    }

    struct dirent *ent;
    while (count < max_threads && (ent = readdir(dir)) != NULL) {
        if (!is_numeric_str(ent->d_name)) {
            continue;
        }
        pid_t pid = (pid_t)strtol(ent->d_name, NULL, 10);
        if (pid <= 0 || pid == self_pid) {
            continue;
        }
        count += inspect_pid_threads(pid, 0, "sysproc",
                                     threads + count, max_threads - count, 2);
    }

    closedir(dir);
    return count;
}

/* =========================================================================
 * Telemetry Snapshot & JSON Serialization
 * ========================================================================= */

static void collect_telemetry_snapshot(pulse_telemetry_t *snap) {
    double local_window[PULSE_MAX_LATENCY_WINDOW];
    int n_samples = 0;

    memset(snap, 0, sizeof(*snap));
    snap->timestamp_ms = now_epoch_ms();
    snap->mode = (pulse_mode_t)g_mode;
    snap->cycles_per_sec = g_cycles_per_sec;

    pthread_mutex_lock(&g_stats_mutex);
    snap->latency_us = g_current_us;
    snap->max_us = g_max_us;
    snap->avg_us = (g_sample_count > 0) ? (g_total_us / (double)g_sample_count) : 0.0;
    snap->deadline_misses = g_deadline_misses;
    snap->ipc_msgs_total = g_ipc_msgs_total;
    n_samples = g_window_count;
    if (n_samples > 0) {
        memcpy(local_window, g_latency_window, (size_t)n_samples * sizeof(double));
    }
    pthread_mutex_unlock(&g_stats_mutex);

    if (n_samples > 0) {
        qsort(local_window, (size_t)n_samples, sizeof(double), compare_double);
        int idx = (int)(((double)(n_samples - 1)) * 0.99);
        if (idx < 0) {
            idx = 0;
        } else if (idx >= n_samples) {
            idx = n_samples - 1;
        }
        snap->p99_us = local_window[idx];
    } else {
        snap->p99_us = 0.0;
    }

    snap->thread_count = inspect_qnx_threads(snap->threads, PULSE_MAX_THREADS);

    pthread_mutex_lock(&g_stats_mutex);
    snap->kernel_boosts_detected = g_kernel_boosts_detected;
    pthread_mutex_unlock(&g_stats_mutex);

    pthread_mutex_lock(&g_probes_mutex);
    snap->external_probe_count = g_external_probe_count;
    if (g_external_probe_count > 0) {
        memcpy(snap->external_probes, g_external_probes,
               (size_t)g_external_probe_count * sizeof(pulse_external_probe_t));
    }
    pthread_mutex_unlock(&g_probes_mutex);
}

static size_t json_appendf(char *buf, size_t cap, size_t pos, const char *fmt, ...) {
    if (pos >= cap) {
        return cap;
    }
    va_list ap;
    va_start(ap, fmt);
    int written = vsnprintf(buf + pos, cap - pos, fmt, ap);
    va_end(ap);
    if (written < 0) {
        return pos;
    }
    if ((size_t)written >= (cap - pos)) {
        return cap - 1;
    }
    return pos + (size_t)written;
}

static size_t json_append_escaped(char *buf, size_t cap, size_t pos, const char *s) {
    pos = json_appendf(buf, cap, pos, "\"");
    for (const unsigned char *p = (const unsigned char *)s; *p != '\0' && pos + 2 < cap; p++) {
        if (*p == '"' || *p == '\\') {
            buf[pos++] = '\\';
            buf[pos++] = (char)*p;
        } else if (*p >= 0x20U && *p <= 0x7EU) {
            buf[pos++] = (char)*p;
        } else {
            buf[pos++] = ' ';
        }
    }
    if (pos < cap) {
        buf[pos] = '\0';
    }
    return json_appendf(buf, cap, pos, "\"");
}

static size_t build_telemetry_json(char *buf, size_t cap) {
    pulse_telemetry_t snap;
    collect_telemetry_snapshot(&snap);

    size_t pos = 0;
    pos = json_appendf(
        buf, cap, pos,
        "{\"timestamp_ms\":%" PRIu64
        ",\"mode\":\"%s\""
        ",\"cycles_per_sec\":%" PRIu64
        ",\"current_us\":%.2f"
        ",\"avg_us\":%.2f"
        ",\"p99_us\":%.2f"
        ",\"max_us\":%.2f"
        ",\"deadline_misses\":%" PRIu64
        ",\"ipc_msgs_total\":%" PRIu64
        ",\"kernel_boosts_detected\":%" PRIu64
        ",\"threads\":[",
        snap.timestamp_ms,
        pulse_mode_to_str(snap.mode),
        snap.cycles_per_sec,
        snap.latency_us,
        snap.avg_us,
        snap.p99_us,
        snap.max_us,
        snap.deadline_misses,
        snap.ipc_msgs_total,
        snap.kernel_boosts_detected
    );

    for (int i = 0; i < snap.thread_count; i++) {
        const pulse_thread_info_t *ti = &snap.threads[i];
        pos = json_appendf(buf, cap, pos, "%s{\"pid\":%d,\"tid\":%d,\"name\":",
                           (i > 0) ? "," : "", (int)ti->pid, ti->tid);
        pos = json_append_escaped(buf, cap, pos, ti->name);
        pos = json_appendf(buf, cap, pos, ",\"proc\":");
        pos = json_append_escaped(buf, cap, pos, ti->proc_name);
        pos = json_appendf(buf, cap, pos, ",\"priority\":%d,\"real_priority\":%d,\"state\":\"%s\"}",
                           ti->priority, ti->real_priority, ti->state);
    }

    pos = json_appendf(buf, cap, pos, "],\"external_probes\":[");
    for (int i = 0; i < snap.external_probe_count; i++) {
        const pulse_external_probe_t *pr = &snap.external_probes[i];
        pos = json_appendf(buf, cap, pos, "%s{\"name\":", (i > 0) ? "," : "");
        pos = json_append_escaped(buf, cap, pos, pr->name);
        pos = json_appendf(
            buf, cap, pos,
            ",\"last_us\":%.2f,\"max_us\":%.2f,\"count\":%" PRIu64 ",\"last_seen_ms\":%" PRIu64 "}",
            pr->last_us, pr->max_us, pr->count, pr->last_seen_ms
        );
    }

    pos = json_appendf(buf, cap, pos, "]}\n");
    return pos;
}

/* =========================================================================
 * Component A: Continuous Real-Time ADAS Workload (Pinned to CPU 0)
 * ========================================================================= */

/* Thread 1 (Prio 61, SCHED_FIFO): Native QNX IPC Actuator Server */
static void *ipc_actuator_server_thread(void *arg) {
    (void)arg;
    pthread_setname_np(pthread_self(), "ipc_actuator_server");
    pin_thread_cpu0();

    pulse_ipc_req_t req;
    pulse_ipc_rep_t rep;

    while (1) {
        rcvid_t rcvid = MsgReceive(g_chid, &req, sizeof(req), NULL);
        if (rcvid == -1) {
            if (errno == EINTR) {
                if (!g_running) {
                    break;
                }
                continue;
            }
            perror("MsgReceive");
            break;
        }

        rep.status = EOK;
        rep.seq = req.seq;
        rep.ack_pressure = req.brake_pressure;

        if (MsgReply(rcvid, EOK, &rep, sizeof(rep)) == -1) {
            perror("MsgReply");
        }

        if (req.type == PULSE_MSG_SHUTDOWN) {
            break;
        }
    }

    return NULL;
}

/* Thread 2 (Prio 60, SCHED_FIFO): Critical Brake Control Loop (50 ms) */
static void *brake_control_loop_thread(void *arg) {
    (void)arg;
    pthread_setname_np(pthread_self(), "brake_control_loop");
    pin_thread_cpu0();

    uint64_t seq = 0;

    while (g_running) {
        sleep_ms(PULSE_BRAKE_PERIOD_MS);
        if (!g_running) {
            break;
        }

        pulse_mode_t cur_mode = (pulse_mode_t)g_mode;
        pthread_mutex_t *bus_mutex = get_active_bus_mutex(cur_mode);

        uint64_t t_start = ClockCycles();

        if (pthread_mutex_lock(bus_mutex) != 0) {
            perror("pthread_mutex_lock (brake)");
            continue;
        }

        pulse_ipc_req_t req;
        pulse_ipc_rep_t rep;
        req.type = PULSE_MSG_BRAKE_CMD;
        req.seq = ++seq;
        req.brake_pressure = 100U;

        int ipc_ok = (MsgSend(g_coid, &req, sizeof(req), &rep, sizeof(rep)) != -1);

        if (pthread_mutex_unlock(bus_mutex) != 0) {
            perror("pthread_mutex_unlock (brake)");
        }

        uint64_t t_end = ClockCycles();
        double latency_us = ((double)(t_end - t_start) * 1e6) / (double)g_cycles_per_sec;

        pthread_mutex_lock(&g_stats_mutex);
        g_current_us = latency_us;
        g_total_us += latency_us;
        g_sample_count++;
        if (latency_us > g_max_us) {
            g_max_us = latency_us;
        }
        if (latency_us > PULSE_DEADLINE_US) {
            g_deadline_misses++;
        }
        if (ipc_ok) {
            g_ipc_msgs_total++;
        }
        g_latency_window[g_window_idx] = latency_us;
        g_window_idx = (g_window_idx + 1) % PULSE_MAX_LATENCY_WINDOW;
        if (g_window_count < PULSE_MAX_LATENCY_WINDOW) {
            g_window_count++;
        }
        pthread_mutex_unlock(&g_stats_mutex);
    }

    return NULL;
}

/* Thread 3 (Prio 30, SCHED_RR): Medium-Priority Sensor Fusion Worker */
static void *sensor_fusion_worker_thread(void *arg) {
    (void)arg;
    pthread_setname_np(pthread_self(), "sensor_fusion_worker");
    pin_thread_cpu0();

    while (g_running) {
        pulse_mode_t cur_mode = (pulse_mode_t)g_mode;
        if (cur_mode == PULSE_MODE_CHAOS || cur_mode == PULSE_MODE_FIX) {
            busy_spin_us(PULSE_SENSOR_BURN_US);
            sleep_us(PULSE_SENSOR_SLEEP_US);
        } else {
            sleep_ms(PULSE_BRAKE_PERIOD_MS);
        }
    }

    return NULL;
}

/* Thread 4 (Prio 10, SCHED_RR): Low-Priority Telemetry Logger */
static void *telemetry_logger_thread(void *arg) {
    (void)arg;
    pthread_setname_np(pthread_self(), "telemetry_logger");
    pin_thread_cpu0();

    char self_as_path[64];
    snprintf(self_as_path, sizeof(self_as_path), "/proc/%d/as", (int)getpid());
    int self_as_fd = open(self_as_path, O_RDONLY);
    pthread_t my_tid = pthread_self();

    while (g_running) {
        pulse_mode_t cur_mode = (pulse_mode_t)g_mode;
        if (cur_mode == PULSE_MODE_CHAOS || cur_mode == PULSE_MODE_FIX) {
            pthread_mutex_t *bus_mutex = get_active_bus_mutex(cur_mode);
            if (pthread_mutex_lock(bus_mutex) == 0) {
                busy_spin_us(PULSE_LOGGER_HOLD_US);

                /* Verify live QNX kernel Priority Inheritance boost (P10 -> P60) via /proc */
                if (self_as_fd != -1) {
                    procfs_status st;
                    memset(&st, 0, sizeof(st));
                    st.tid = my_tid;
                    if (devctl(self_as_fd, DCMD_PROC_TIDSTATUS, &st, sizeof(st), NULL) == EOK &&
                        st.priority > st.real_priority) {
                        pthread_mutex_lock(&g_stats_mutex);
                        g_kernel_boosts_detected++;
                        pthread_mutex_unlock(&g_stats_mutex);
                    }
                }

                pthread_mutex_unlock(bus_mutex);
            }
            /* Yield briefly so peer Prio-10 threads stay responsive while keeping lock overlap tight */
            sched_yield();
        } else {
            sleep_ms(PULSE_BRAKE_PERIOD_MS);
        }
    }

    if (self_as_fd != -1) {
        close(self_as_fd);
    }
    return NULL;
}

/* =========================================================================
 * Component C: Custom QNX Resource Manager (/dev/pulse)
 * ========================================================================= */

static int pulse_io_read(resmgr_context_t *ctp, io_read_t *msg, RESMGR_OCB_T *ocb) {
    int status = iofunc_read_verify(ctp, msg, ocb, NULL);
    if (status != EOK) {
        return status;
    }

    if ((msg->i.xtype & _IO_XTYPE_MASK) != _IO_XTYPE_NONE) {
        return ENOSYS;
    }

    size_t req_nbytes = (size_t)_IO_READ_GET_NBYTES(msg);

    if (ocb->offset == 0) {
        g_resmgr_len = build_telemetry_json(g_resmgr_buf, sizeof(g_resmgr_buf));
    }

    if (ocb->offset < 0 || (size_t)ocb->offset >= g_resmgr_len) {
        _IO_SET_READ_NBYTES(ctp, 0);
        return _RESMGR_NPARTS(0);
    }

    size_t nleft = g_resmgr_len - (size_t)ocb->offset;
    size_t nbytes = (req_nbytes < nleft) ? req_nbytes : nleft;

    SETIOV(ctp->iov, g_resmgr_buf + ocb->offset, nbytes);
    _IO_SET_READ_NBYTES(ctp, (long)nbytes);
    ocb->offset += (off_t)nbytes;

    if (nbytes > 0) {
        ocb->attr->flags |= IOFUNC_ATTR_ATIME;
    }

    return _RESMGR_NPARTS(1);
}

static int pulse_io_write(resmgr_context_t *ctp, io_write_t *msg, RESMGR_OCB_T *ocb) {
    int status = iofunc_write_verify(ctp, msg, ocb, NULL);
    if (status != EOK) {
        return status;
    }

    if ((msg->i.xtype & _IO_XTYPE_MASK) != _IO_XTYPE_NONE) {
        return ENOSYS;
    }

    size_t nbytes = (size_t)_IO_WRITE_GET_NBYTES(msg);
    if (nbytes == 0) {
        _IO_SET_WRITE_NBYTES(ctp, 0);
        return _RESMGR_NPARTS(0);
    }

    char buf[512];
    size_t copy_len = (nbytes < (sizeof(buf) - 1U)) ? nbytes : (sizeof(buf) - 1U);
    ssize_t got = resmgr_msgget(ctp, buf, copy_len, sizeof(msg->i));
    if (got < 0) {
        return errno;
    }
    buf[(size_t)got] = '\0';

    /* Parse one or more lines of "<component_name> <latency_us>\n" */
    char *saveptr = NULL;
    char *line = strtok_r(buf, "\r\n", &saveptr);
    while (line != NULL) {
        char probe_name[PULSE_NAME_LEN];
        double latency_us = 0.0;
        if (sscanf(line, "%63s %lf", probe_name, &latency_us) == 2 && latency_us >= 0.0) {
            record_external_probe(probe_name, latency_us);
        }
        line = strtok_r(NULL, "\r\n", &saveptr);
    }

    _IO_SET_WRITE_NBYTES(ctp, (long)nbytes);
    ocb->attr->flags |= (IOFUNC_ATTR_MTIME | IOFUNC_ATTR_CTIME);
    return _RESMGR_NPARTS(0);
}

static void *resmgr_thread(void *arg) {
    (void)arg;
    pthread_setname_np(pthread_self(), "resmgr_dev_pulse");

    resmgr_attr_t          resmgr_attr;
    resmgr_connect_funcs_t connect_funcs;
    resmgr_io_funcs_t      io_funcs;
    iofunc_attr_t          io_attr;
    dispatch_context_t    *ctp = NULL;

    g_dpp = dispatch_create();
    if (g_dpp == NULL) {
        perror("dispatch_create");
        return NULL;
    }

    memset(&resmgr_attr, 0, sizeof(resmgr_attr));
    resmgr_attr.nparts_max = 1;
    resmgr_attr.msg_max_size = 2048;

    iofunc_func_init(_RESMGR_CONNECT_NFUNCS, &connect_funcs,
                     _RESMGR_IO_NFUNCS, &io_funcs);
    io_funcs.read = pulse_io_read;
    io_funcs.read64 = pulse_io_read;
    io_funcs.write = pulse_io_write;
    io_funcs.write64 = pulse_io_write;

    iofunc_attr_init(&io_attr, S_IFCHR | 0666, NULL, NULL);

    g_resmgr_id = resmgr_attach(g_dpp, &resmgr_attr, PULSE_DEV_PATH,
                                _FTYPE_ANY, 0, &connect_funcs, &io_funcs, &io_attr);
    if (g_resmgr_id == -1) {
        perror("resmgr_attach(" PULSE_DEV_PATH ")");
        dispatch_destroy(g_dpp);
        g_dpp = NULL;
        return NULL;
    }

    ctp = dispatch_context_alloc(g_dpp);
    if (ctp == NULL) {
        perror("dispatch_context_alloc");
        resmgr_detach(g_dpp, g_resmgr_id, _RESMGR_DETACH_ALL);
        dispatch_destroy(g_dpp);
        g_dpp = NULL;
        g_resmgr_id = -1;
        return NULL;
    }

    printf("[RESMGR] Mounted %s\n", PULSE_DEV_PATH);
    fflush(stdout);

    while (g_running) {
        dispatch_context_t *rc = dispatch_block(ctp);
        if (rc == NULL) {
            if (!g_running || errno == EINTR) {
                break;
            }
            perror("dispatch_block");
            break;
        }
        dispatch_handler(ctp);
    }

    dispatch_context_free(ctp);
    if (g_resmgr_id != -1) {
        resmgr_detach(g_dpp, g_resmgr_id, _RESMGR_DETACH_ALL);
        g_resmgr_id = -1;
    }
    dispatch_destroy(g_dpp);
    g_dpp = NULL;

    return NULL;
}

/* =========================================================================
 * Component D: TCP Telemetry & Chaos Control Server (Port 9090)
 * ========================================================================= */

typedef struct {
    int    fd;
    char   cmd_buf[PULSE_CMD_BUF_SIZE];
    size_t cmd_len;
} tcp_client_t;

static void set_nonblocking(int fd) {
    int flags = fcntl(fd, F_GETFL, 0);
    if (flags != -1) {
        (void)fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    }
}

static void process_client_command(const char *cmd) {
    while (*cmd != '\0' && isspace((unsigned char)*cmd)) {
        cmd++;
    }
    if (*cmd == '\0') {
        return;
    }

    if (strcasecmp(cmd, "NORMAL") == 0) {
        g_mode = PULSE_MODE_NORMAL;
        printf("[TCP] Command: NORMAL\n");
        fflush(stdout);
    } else if (strcasecmp(cmd, "CHAOS") == 0) {
        g_mode = PULSE_MODE_CHAOS;
        printf("[TCP] Command: CHAOS (Priority Inversion | PTHREAD_PRIO_NONE)\n");
        fflush(stdout);
    } else if (strcasecmp(cmd, "FIX") == 0) {
        g_mode = PULSE_MODE_FIX;
        printf("[TCP] Command: FIX (Priority Inheritance | PTHREAD_PRIO_INHERIT)\n");
        fflush(stdout);
    } else if (strcasecmp(cmd, "RESET") == 0) {
        reset_metrics();
        printf("[TCP] Command: RESET (Counters Cleared)\n");
        fflush(stdout);
    }
}

static void close_tcp_client(tcp_client_t *cl) {
    if (cl->fd != -1) {
        close(cl->fd);
        cl->fd = -1;
        cl->cmd_len = 0;
    }
}

static void handle_client_read(tcp_client_t *cl) {
    char tmp[128];
    for (;;) {
        ssize_t n = recv(cl->fd, tmp, sizeof(tmp), 0);
        if (n > 0) {
            for (ssize_t i = 0; i < n; i++) {
                char c = tmp[i];
                if (c == '\n' || c == '\r') {
                    if (cl->cmd_len > 0) {
                        cl->cmd_buf[cl->cmd_len] = '\0';
                        process_client_command(cl->cmd_buf);
                        cl->cmd_len = 0;
                    }
                } else if (cl->cmd_len + 1 < sizeof(cl->cmd_buf)) {
                    cl->cmd_buf[cl->cmd_len++] = c;
                }
            }
        } else if (n == 0) {
            close_tcp_client(cl);
            return;
        } else {
            if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) {
                return;
            }
            close_tcp_client(cl);
            return;
        }
    }
}

static int send_all_nonblock(int fd, const char *buf, size_t len) {
    size_t sent = 0;
    while (sent < len) {
        ssize_t n = send(fd, buf + sent, len - sent, 0);
        if (n > 0) {
            sent += (size_t)n;
        } else if (n == -1 && errno == EINTR) {
            continue;
        } else if (n == -1 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
            /* Drop remainder of frame rather than blocking telemetry loop */
            return 0;
        } else {
            return -1;
        }
    }
    return 0;
}

static void *tcp_server_thread(void *arg) {
    (void)arg;
    pthread_setname_np(pthread_self(), "tcp_telemetry_srv");

    int listen_fd = socket(AF_INET, SOCK_STREAM, 0);
    if (listen_fd == -1) {
        perror("socket");
        return NULL;
    }

    int opt = 1;
    if (setsockopt(listen_fd, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt)) == -1) {
        perror("setsockopt(SO_REUSEADDR)");
    }

    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = htonl(INADDR_ANY);
    addr.sin_port = htons(PULSE_TCP_PORT);

    if (bind(listen_fd, (struct sockaddr *)&addr, sizeof(addr)) == -1) {
        perror("bind(9090)");
        close(listen_fd);
        return NULL;
    }

    if (listen(listen_fd, 8) == -1) {
        perror("listen");
        close(listen_fd);
        return NULL;
    }

    set_nonblocking(listen_fd);

    tcp_client_t clients[PULSE_MAX_TCP_CLIENTS];
    for (int i = 0; i < PULSE_MAX_TCP_CLIENTS; i++) {
        clients[i].fd = -1;
        clients[i].cmd_len = 0;
    }

    printf("[TCP] Listening on 0.0.0.0:%d\n", PULSE_TCP_PORT);
    fflush(stdout);

    static char tx_buf[PULSE_JSON_BUF_SIZE];
    uint64_t next_send_ms = now_mono_ms() + PULSE_TELEMETRY_INTERVAL_MS;

    while (g_running) {
        struct pollfd pfds[1 + PULSE_MAX_TCP_CLIENTS];
        int pfd_to_client[1 + PULSE_MAX_TCP_CLIENTS];
        nfds_t nfds = 0;

        pfds[nfds].fd = listen_fd;
        pfds[nfds].events = POLLIN;
        pfds[nfds].revents = 0;
        pfd_to_client[nfds] = -1;
        nfds++;

        for (int i = 0; i < PULSE_MAX_TCP_CLIENTS; i++) {
            if (clients[i].fd != -1) {
                pfds[nfds].fd = clients[i].fd;
                pfds[nfds].events = POLLIN;
                pfds[nfds].revents = 0;
                pfd_to_client[nfds] = i;
                nfds++;
            }
        }

        uint64_t now = now_mono_ms();
        int timeout_ms = (now >= next_send_ms) ? 0 : (int)(next_send_ms - now);
        if (timeout_ms > PULSE_TELEMETRY_INTERVAL_MS) {
            timeout_ms = PULSE_TELEMETRY_INTERVAL_MS;
        }

        int ready = poll(pfds, nfds, timeout_ms);
        if (ready > 0) {
            /* Accept pending connections */
            if ((pfds[0].revents & POLLIN) != 0) {
                for (;;) {
                    struct sockaddr_in cli_addr;
                    socklen_t cli_len = sizeof(cli_addr);
                    int cfd = accept(listen_fd, (struct sockaddr *)&cli_addr, &cli_len);
                    if (cfd == -1) {
                        break;
                    }
                    set_nonblocking(cfd);

                    int slot = -1;
                    for (int i = 0; i < PULSE_MAX_TCP_CLIENTS; i++) {
                        if (clients[i].fd == -1) {
                            slot = i;
                            break;
                        }
                    }

                    if (slot != -1) {
                        clients[slot].fd = cfd;
                        clients[slot].cmd_len = 0;
                    } else {
                        close(cfd);
                    }
                }
            }

            /* Handle incoming client commands or disconnects */
            for (nfds_t k = 1; k < nfds; k++) {
                int idx = pfd_to_client[k];
                if (idx < 0 || clients[idx].fd == -1) {
                    continue;
                }
                if ((pfds[k].revents & (POLLERR | POLLHUP | POLLNVAL)) != 0) {
                    close_tcp_client(&clients[idx]);
                } else if ((pfds[k].revents & POLLIN) != 0) {
                    handle_client_read(&clients[idx]);
                }
            }
        }

        /* Broadcast newline-delimited JSON telemetry every 200ms */
        now = now_mono_ms();
        if (now >= next_send_ms) {
            next_send_ms = now + PULSE_TELEMETRY_INTERVAL_MS;

            int active_clients = 0;
            for (int i = 0; i < PULSE_MAX_TCP_CLIENTS; i++) {
                if (clients[i].fd != -1) {
                    active_clients++;
                }
            }

            if (active_clients > 0) {
                size_t len = build_telemetry_json(tx_buf, sizeof(tx_buf));
                for (int i = 0; i < PULSE_MAX_TCP_CLIENTS; i++) {
                    if (clients[i].fd != -1) {
                        if (send_all_nonblock(clients[i].fd, tx_buf, len) != 0) {
                            close_tcp_client(&clients[i]);
                        }
                    }
                }
            }
        }
    }

    for (int i = 0; i < PULSE_MAX_TCP_CLIENTS; i++) {
        close_tcp_client(&clients[i]);
    }
    close(listen_fd);
    return NULL;
}

/* =========================================================================
 * Main Entry Point
 * ========================================================================= */

static int init_bus_mutex(pthread_mutex_t *mtx, int protocol) {
    pthread_mutexattr_t mattr;
    if (pthread_mutexattr_init(&mattr) != 0) {
        return -1;
    }
    if (pthread_mutexattr_setprotocol(&mattr, protocol) != 0) {
        pthread_mutexattr_destroy(&mattr);
        return -1;
    }
    int rc = pthread_mutex_init(mtx, &mattr);
    pthread_mutexattr_destroy(&mattr);
    return (rc == 0) ? 0 : -1;
}

int main(int argc, char *argv[]) {
    if (argc >= 2) {
        if (strcasecmp(argv[1], "chaos") == 0) {
            g_mode = PULSE_MODE_CHAOS;
        } else if (strcasecmp(argv[1], "fix") == 0) {
            g_mode = PULSE_MODE_FIX;
        } else if (strcasecmp(argv[1], "normal") == 0) {
            g_mode = PULSE_MODE_NORMAL;
        } else {
            fprintf(stderr, "Usage: %s [normal|chaos|fix]\n", argv[0]);
            return EXIT_FAILURE;
        }
    }

    signal(SIGPIPE, SIG_IGN);
    signal(SIGINT, handle_signal);
    signal(SIGTERM, handle_signal);

    pthread_setname_np(pthread_self(), "pulse_main");

    g_cycles_per_sec = SYSPAGE_ENTRY(qtime)->cycles_per_sec;
    if (g_cycles_per_sec == 0) {
        fprintf(stderr, "Failed to read cycles_per_sec from QNX syspage\n");
        return EXIT_FAILURE;
    }

    if (init_bus_mutex(&g_bus_mutex_none, PTHREAD_PRIO_NONE) != 0 ||
        init_bus_mutex(&g_bus_mutex_inherit, PTHREAD_PRIO_INHERIT) != 0) {
        perror("init_bus_mutex");
        return EXIT_FAILURE;
    }

    g_chid = ChannelCreate(0);
    if (g_chid == -1) {
        perror("ChannelCreate");
        return EXIT_FAILURE;
    }

    g_coid = ConnectAttach(0, 0, g_chid, _NTO_SIDE_CHANNEL, 0);
    if (g_coid == -1) {
        perror("ConnectAttach");
        ChannelDestroy(g_chid);
        return EXIT_FAILURE;
    }

    printf("========================================================================\n");
    printf("QNX PulseStudio Daemon (QNX SDP 8.0) - PID %d\n", (int)getpid());
    printf("Initial Mode : %s | CPU Clock: %" PRIu64 " Hz\n",
           pulse_mode_to_str((pulse_mode_t)g_mode), g_cycles_per_sec);
    printf("Resource Mgr : %s | TCP Server: 0.0.0.0:%d\n",
           PULSE_DEV_PATH, PULSE_TCP_PORT);
    printf("========================================================================\n");
    fflush(stdout);

    pthread_t t_ipc, t_brake, t_sensor, t_logger, t_resmgr, t_tcp;
    int rc;

    rc = create_rt_thread(&t_ipc, SCHED_FIFO, PULSE_PRIO_IPC_SERVER, ipc_actuator_server_thread, NULL);
    if (rc != 0) {
        fprintf(stderr, "Failed to create ipc_actuator_server: %s\n", strerror(rc));
        return EXIT_FAILURE;
    }

    rc = create_rt_thread(&t_brake, SCHED_FIFO, PULSE_PRIO_BRAKE_LOOP, brake_control_loop_thread, NULL);
    if (rc != 0) {
        fprintf(stderr, "Failed to create brake_control_loop: %s\n", strerror(rc));
        return EXIT_FAILURE;
    }

    rc = create_rt_thread(&t_logger, SCHED_RR, PULSE_PRIO_TELEMETRY_LOGGER, telemetry_logger_thread, NULL);
    if (rc != 0) {
        fprintf(stderr, "Failed to create telemetry_logger: %s\n", strerror(rc));
        return EXIT_FAILURE;
    }

    rc = create_rt_thread(&t_sensor, SCHED_RR, PULSE_PRIO_SENSOR_FUSION, sensor_fusion_worker_thread, NULL);
    if (rc != 0) {
        fprintf(stderr, "Failed to create sensor_fusion_worker: %s\n", strerror(rc));
        return EXIT_FAILURE;
    }

    rc = create_rt_thread(&t_resmgr, SCHED_RR, PULSE_PRIO_RESMGR, resmgr_thread, NULL);
    if (rc != 0) {
        fprintf(stderr, "Failed to create resmgr_dev_pulse: %s\n", strerror(rc));
        return EXIT_FAILURE;
    }

    rc = create_rt_thread(&t_tcp, SCHED_RR, PULSE_PRIO_TCP_SERVER, tcp_server_thread, NULL);
    if (rc != 0) {
        fprintf(stderr, "Failed to create tcp_telemetry_srv: %s\n", strerror(rc));
        return EXIT_FAILURE;
    }

    while (g_running) {
        sleep_ms(100);
    }

    printf("\n[MAIN] Shutting down QNX PulseStudio Daemon...\n");
    fflush(stdout);

    /* Wake up IPC server */
    pulse_ipc_req_t stop_req = { .type = PULSE_MSG_SHUTDOWN, .seq = 0, .brake_pressure = 0U };
    pulse_ipc_rep_t stop_rep;
    (void)MsgSend(g_coid, &stop_req, sizeof(stop_req), &stop_rep, sizeof(stop_rep));

    /* Detach /dev/pulse and wake resmgr thread */
    if (g_dpp != NULL && g_resmgr_id != -1) {
        resmgr_detach(g_dpp, g_resmgr_id, _RESMGR_DETACH_ALL);
        g_resmgr_id = -1;
    }
    pthread_cancel(t_resmgr);

    pthread_join(t_brake, NULL);
    pthread_join(t_ipc, NULL);
    pthread_join(t_sensor, NULL);
    pthread_join(t_logger, NULL);
    pthread_join(t_tcp, NULL);
    pthread_join(t_resmgr, NULL);

    ConnectDetach(g_coid);
    ChannelDestroy(g_chid);
    pthread_mutex_destroy(&g_bus_mutex_none);
    pthread_mutex_destroy(&g_bus_mutex_inherit);

    return EXIT_SUCCESS;
}
