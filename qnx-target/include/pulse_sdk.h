/*
 * pulse_sdk.h — Zero-dependency header-only QNX PulseStudio C SDK
 *
 * Allows any external QNX SDP 8.0 process to emit real-time latency telemetry
 * directly into the /dev/pulse Resource Manager using standard POSIX write().
 */
#ifndef PULSE_SDK_H
#define PULSE_SDK_H

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <unistd.h>

#ifndef PULSE_SDK_DEV_PATH
#define PULSE_SDK_DEV_PATH "/dev/pulse"
#endif

static inline int pulse_emit_latency_us(const char *name, double latency_us) {
    static int pulse_fd = -1;
    char payload[128];

    if (name == NULL || name[0] == '\0' || latency_us < 0.0) {
        return -1;
    }

    if (pulse_fd == -1) {
        pulse_fd = open(PULSE_SDK_DEV_PATH, O_WRONLY | O_NONBLOCK);
        if (pulse_fd == -1) {
            return -1;
        }
    }

    int len = snprintf(payload, sizeof(payload), "%.60s %.2f\n", name, latency_us);
    if (len <= 0 || len >= (int)sizeof(payload)) {
        return -1;
    }

    ssize_t written = write(pulse_fd, payload, (size_t)len);
    if (written == -1) {
        if (errno != EAGAIN && errno != EWOULDBLOCK) {
            close(pulse_fd);
            pulse_fd = -1;
        }
        return -1;
    }

    return 0;
}

#endif /* PULSE_SDK_H */
