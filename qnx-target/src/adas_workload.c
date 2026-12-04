#include <errno.h>
#include <inttypes.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/neutrino.h>
#include <sys/syspage.h>
#include <time.h>
#include <unistd.h>

#define ITERATIONS           50
#define REPORT_INTERVAL      10
#define DEADLINE_US          1000.0

#define PRIO_IPC_SERVER      61
#define PRIO_BRAKE_LOOP      60
#define PRIO_CPU_WORKER      30
#define PRIO_LOW_LOGGER      10

#define BRAKE_PERIOD_MS      20
#define CPU_BURN_MS          12
#define CPU_WORKER_SLEEP_MS  2
#define LOGGER_HOLD_MS       4
#define LOGGER_SLEEP_MS      2

typedef enum {
    MODE_NORMAL = 0,
    MODE_CHAOS  = 1,
    MODE_FIX    = 2
} run_mode_t;

typedef enum {
    MSG_BRAKE_CMD = 1,
    MSG_SHUTDOWN  = 2
} msg_type_t;

typedef struct {
    int      type;
    int      seq;
    uint32_t brake_pressure;
} brake_req_t;

typedef struct {
    int      status;
    int      seq;
    uint32_t ack_pressure;
} brake_rep_t;

static int                    g_chid = -1;
static int                    g_coid = -1;
static uint64_t               g_cycles_per_sec = 0;
static volatile sig_atomic_t  g_running = 1;
static int                    g_chaos_mode = 0;
static pthread_mutex_t        g_shared_mutex;

static void sleep_ms(long ms) {
    struct timespec ts;
    ts.tv_sec = ms / 1000;
    ts.tv_nsec = (ms % 1000) * 1000000L;
    nanosleep(&ts, NULL);
}

static void busy_spin_ms(uint64_t ms) {
    uint64_t start = ClockCycles();
    uint64_t target = (g_cycles_per_sec / 1000ULL) * ms;
    while (g_running && ((ClockCycles() - start) < target)) {
        /* Intentional CPU burn */
    }
}

/* Thread 1 (Prio 61, SCHED_FIFO): Native QNX IPC Server */
static void *ipc_server_thread(void *arg) {
    (void)arg;
    brake_req_t req;
    brake_rep_t rep;

    while (1) {
        int rcvid = MsgReceive(g_chid, &req, sizeof(req), NULL);
        if (rcvid == -1) {
            if (errno == EINTR) {
                continue;
            }
            perror("MsgReceive");
            break;
        }

        rep.status = 0;
        rep.seq = req.seq;
        rep.ack_pressure = req.brake_pressure;

        if (MsgReply(rcvid, EOK, &rep, sizeof(rep)) == -1) {
            perror("MsgReply");
        }

        if (req.type == MSG_SHUTDOWN) {
            break;
        }
    }

    return NULL;
}

/* Thread 2 (Prio 60, SCHED_FIFO): Critical ADAS Brake Loop */
static void *brake_loop_thread(void *arg) {
    (void)arg;
    double max_latency_us = 0.0;
    double total_latency_us = 0.0;
    int deadline_misses = 0;

    for (int i = 1; i <= ITERATIONS; i++) {
        /* Allow medium/low threads to run between control-loop ticks */
        sleep_ms(BRAKE_PERIOD_MS);

        uint64_t t_start = ClockCycles();

        if (pthread_mutex_lock(&g_shared_mutex) != 0) {
            perror("pthread_mutex_lock (brake)");
            break;
        }

        brake_req_t req;
        brake_rep_t rep;
        req.type = MSG_BRAKE_CMD;
        req.seq = i;
        req.brake_pressure = 100U;

        if (MsgSend(g_coid, &req, sizeof(req), &rep, sizeof(rep)) == -1) {
            perror("MsgSend (brake)");
        }

        if (pthread_mutex_unlock(&g_shared_mutex) != 0) {
            perror("pthread_mutex_unlock (brake)");
            break;
        }

        uint64_t t_end = ClockCycles();
        double latency_us = ((double)(t_end - t_start) * 1e6) / (double)g_cycles_per_sec;

        total_latency_us += latency_us;
        if (latency_us > max_latency_us) {
            max_latency_us = latency_us;
        }
        if (latency_us > DEADLINE_US) {
            deadline_misses++;
        }

        if ((i % REPORT_INTERVAL) == 0) {
            printf("[Iter %2d/%d] Latency: %8.2f us | Max: %8.2f us | Deadline Misses (>1000 us): %d\n",
                   i, ITERATIONS, latency_us, max_latency_us, deadline_misses);
            fflush(stdout);
        }
    }

    printf("------------------------------------------------------------------------\n");
    printf("Summary      : Avg: %8.2f us | Max: %8.2f us | Deadline Misses: %d/%d\n",
           total_latency_us / (double)ITERATIONS, max_latency_us, deadline_misses, ITERATIONS);
    fflush(stdout);

    /* Signal background threads and IPC server to exit cleanly */
    g_running = 0;

    brake_req_t shutdown_req;
    brake_rep_t shutdown_rep;
    shutdown_req.type = MSG_SHUTDOWN;
    shutdown_req.seq = 0;
    shutdown_req.brake_pressure = 0U;
    (void)MsgSend(g_coid, &shutdown_req, sizeof(shutdown_req), &shutdown_rep, sizeof(shutdown_rep));

    return NULL;
}

/* Thread 3 (Prio 30, SCHED_RR): Medium-Priority CPU Worker */
static void *cpu_worker_thread(void *arg) {
    (void)arg;
    while (g_running) {
        if (g_chaos_mode) {
            busy_spin_ms(CPU_BURN_MS);
            sleep_ms(CPU_WORKER_SLEEP_MS);
        } else {
            sleep_ms(BRAKE_PERIOD_MS);
        }
    }
    return NULL;
}

/* Thread 4 (Prio 10, SCHED_RR): Low-Priority Logger holding shared mutex */
static void *low_logger_thread(void *arg) {
    (void)arg;
    while (g_running) {
        if (g_chaos_mode) {
            if (pthread_mutex_lock(&g_shared_mutex) == 0) {
                busy_spin_ms(LOGGER_HOLD_MS);
                pthread_mutex_unlock(&g_shared_mutex);
            }
            sleep_ms(LOGGER_SLEEP_MS);
        } else {
            sleep_ms(BRAKE_PERIOD_MS);
        }
    }
    return NULL;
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

int main(int argc, char *argv[]) {
    run_mode_t mode = MODE_NORMAL;

    if (argc == 1) {
        mode = MODE_NORMAL;
        g_chaos_mode = 0;
    } else if (argc == 2 && strcmp(argv[1], "chaos") == 0) {
        mode = MODE_CHAOS;
        g_chaos_mode = 1;
    } else if (argc == 2 && strcmp(argv[1], "fix") == 0) {
        mode = MODE_FIX;
        g_chaos_mode = 1;
    } else {
        fprintf(stderr, "Usage: %s [chaos|fix]\n", argv[0]);
        return EXIT_FAILURE;
    }

    /* Pin process threads to CPU 0 so single-core preemption behavior is deterministic */
    if (ThreadCtl(_NTO_TCTL_RUNMASK, (void *)(uintptr_t)0x1U) == -1) {
        perror("ThreadCtl(_NTO_TCTL_RUNMASK)");
    }

    g_cycles_per_sec = SYSPAGE_ENTRY(qtime)->cycles_per_sec;
    if (g_cycles_per_sec == 0) {
        fprintf(stderr, "Failed to read cycles_per_sec from syspage\n");
        return EXIT_FAILURE;
    }

    /* Configure mutex protocol */
    pthread_mutexattr_t mattr;
    if (pthread_mutexattr_init(&mattr) != 0) {
        perror("pthread_mutexattr_init");
        return EXIT_FAILURE;
    }

    int protocol = (mode == MODE_FIX) ? PTHREAD_PRIO_INHERIT : PTHREAD_PRIO_NONE;
    if (pthread_mutexattr_setprotocol(&mattr, protocol) != 0) {
        perror("pthread_mutexattr_setprotocol");
        pthread_mutexattr_destroy(&mattr);
        return EXIT_FAILURE;
    }

    if (pthread_mutex_init(&g_shared_mutex, &mattr) != 0) {
        perror("pthread_mutex_init");
        pthread_mutexattr_destroy(&mattr);
        return EXIT_FAILURE;
    }
    pthread_mutexattr_destroy(&mattr);

    /* Create native QNX IPC channel and side-channel connection */
    g_chid = ChannelCreate(0);
    if (g_chid == -1) {
        perror("ChannelCreate");
        pthread_mutex_destroy(&g_shared_mutex);
        return EXIT_FAILURE;
    }

    g_coid = ConnectAttach(0, 0, g_chid, _NTO_SIDE_CHANNEL, 0);
    if (g_coid == -1) {
        perror("ConnectAttach");
        ChannelDestroy(g_chid);
        pthread_mutex_destroy(&g_shared_mutex);
        return EXIT_FAILURE;
    }

    const char *mode_str = "NORMAL (Deterministic | No Contention)";
    if (mode == MODE_CHAOS) {
        mode_str = "CHAOS (Priority Inversion | PTHREAD_PRIO_NONE)";
    } else if (mode == MODE_FIX) {
        mode_str = "FIX (Priority Inheritance | PTHREAD_PRIO_INHERIT)";
    }

    printf("========================================================================\n");
    printf("QNX PulseStudio - ADAS Real-Time Brake Loop Workload (QNX SDP 8.0)\n");
    printf("Mode         : %s\n", mode_str);
    printf("CPU Clock    : %" PRIu64 " Hz\n", g_cycles_per_sec);
    printf("Deadline     : %.0f us | Iterations: %d\n", DEADLINE_US, ITERATIONS);
    printf("========================================================================\n");
    fflush(stdout);

    pthread_t t_ipc, t_brake, t_worker, t_logger;
    int rc;

    rc = create_rt_thread(&t_ipc, SCHED_FIFO, PRIO_IPC_SERVER, ipc_server_thread, NULL);
    if (rc != 0) {
        fprintf(stderr, "Failed to create IPC server thread: %s\n", strerror(rc));
        goto cleanup;
    }

    rc = create_rt_thread(&t_brake, SCHED_FIFO, PRIO_BRAKE_LOOP, brake_loop_thread, NULL);
    if (rc != 0) {
        fprintf(stderr, "Failed to create brake loop thread: %s\n", strerror(rc));
        goto cleanup;
    }

    rc = create_rt_thread(&t_logger, SCHED_RR, PRIO_LOW_LOGGER, low_logger_thread, NULL);
    if (rc != 0) {
        fprintf(stderr, "Failed to create low logger thread: %s\n", strerror(rc));
        goto cleanup;
    }

    rc = create_rt_thread(&t_worker, SCHED_RR, PRIO_CPU_WORKER, cpu_worker_thread, NULL);
    if (rc != 0) {
        fprintf(stderr, "Failed to create CPU worker thread: %s\n", strerror(rc));
        goto cleanup;
    }

    pthread_join(t_brake, NULL);
    pthread_join(t_ipc, NULL);
    pthread_join(t_worker, NULL);
    pthread_join(t_logger, NULL);

    ConnectDetach(g_coid);
    ChannelDestroy(g_chid);
    pthread_mutex_destroy(&g_shared_mutex);
    return EXIT_SUCCESS;

cleanup:
    g_running = 0;
    ConnectDetach(g_coid);
    ChannelDestroy(g_chid);
    pthread_mutex_destroy(&g_shared_mutex);
    return EXIT_FAILURE;
}
