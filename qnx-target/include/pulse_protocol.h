#ifndef PULSE_PROTOCOL_H
#define PULSE_PROTOCOL_H

#include <stdint.h>
#include <sys/types.h>

/* Resource manager and TCP server configuration */
#define PULSE_DEV_PATH              "/dev/pulse"
#define PULSE_TCP_PORT              9090
#define PULSE_MAX_TCP_CLIENTS       8
#define PULSE_TELEMETRY_INTERVAL_MS 200

/* Real-time ADAS workload scheduling parameters */
#define PULSE_PRIO_IPC_SERVER       61
#define PULSE_PRIO_BRAKE_LOOP       60
#define PULSE_PRIO_RESMGR           35
#define PULSE_PRIO_TCP_SERVER       35
#define PULSE_PRIO_SENSOR_FUSION    30
#define PULSE_PRIO_TELEMETRY_LOGGER 10

/* Workload timing parameters */
#define PULSE_BRAKE_PERIOD_MS       50
#define PULSE_DEADLINE_US           2500.0
#define PULSE_SENSOR_BURN_US        20000ULL
#define PULSE_SENSOR_SLEEP_US       500
#define PULSE_LOGGER_HOLD_US        700ULL

/* Snapshot and buffer sizing */
#define PULSE_MAX_THREADS           32
#define PULSE_MAX_EXTERNAL_PROBES   8
#define PULSE_MAX_LATENCY_WINDOW    256
#define PULSE_NAME_LEN              64
#define PULSE_STATE_LEN             32
#define PULSE_JSON_BUF_SIZE         16384
#define PULSE_CMD_BUF_SIZE          128

/* Operational modes */
typedef enum {
    PULSE_MODE_NORMAL = 0,
    PULSE_MODE_CHAOS  = 1,
    PULSE_MODE_FIX    = 2
} pulse_mode_t;

/* Native QNX IPC message types */
typedef enum {
    PULSE_MSG_BRAKE_CMD = 1,
    PULSE_MSG_SHUTDOWN  = 2
} pulse_ipc_msg_type_t;

typedef struct {
    int      type;
    uint64_t seq;
    uint32_t brake_pressure;
} pulse_ipc_req_t;

typedef struct {
    int      status;
    uint64_t seq;
    uint32_t ack_pressure;
} pulse_ipc_rep_t;

/* Live QNX thread snapshot read via /proc/<pid>/as */
typedef struct {
    pid_t        pid;
    int          tid;
    int          priority;
    int          real_priority;
    int          policy;
    int          last_cpu;
    unsigned int state_code;
    char         state[PULSE_STATE_LEN];
    char         name[PULSE_NAME_LEN];
    char         proc_name[PULSE_NAME_LEN];
} pulse_thread_info_t;

/* External QNX process probe submitted via write() to /dev/pulse */
typedef struct {
    char     name[PULSE_NAME_LEN];
    double   last_us;
    double   max_us;
    uint64_t count;
    uint64_t last_seen_ms;
} pulse_external_probe_t;

/* Complete telemetry snapshot */
typedef struct {
    uint64_t               timestamp_ms;
    pulse_mode_t           mode;
    uint64_t               cycles_per_sec;
    double                 latency_us;
    double                 avg_us;
    double                 p99_us;
    double                 max_us;
    uint64_t               deadline_misses;
    uint64_t               ipc_msgs_total;
    uint64_t               kernel_boosts_detected;
    int                    thread_count;
    pulse_thread_info_t    threads[PULSE_MAX_THREADS];
    int                    external_probe_count;
    pulse_external_probe_t external_probes[PULSE_MAX_EXTERNAL_PROBES];
} pulse_telemetry_t;

static inline const char *pulse_mode_to_str(pulse_mode_t mode) {
    switch (mode) {
        case PULSE_MODE_CHAOS:  return "CHAOS";
        case PULSE_MODE_FIX:    return "FIX";
        case PULSE_MODE_NORMAL:
        default:                return "NORMAL";
    }
}

#endif /* PULSE_PROTOCOL_H */
