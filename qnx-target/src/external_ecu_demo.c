/*
 * external_ecu_demo.c — Standalone QNX SDP 8.0 ECU Process
 *
 * Demonstrates any independent QNX OS process streaming live microsecond
 * processing latency into /dev/pulse via the header-only pulse_sdk.h.
 */
#include <inttypes.h>
#include <signal.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/neutrino.h>
#include <sys/syspage.h>
#include <time.h>
#include <unistd.h>

#include "pulse_sdk.h"

static volatile sig_atomic_t g_running = 1;

static void on_signal(int sig) {
    (void)sig;
    g_running = 0;
}

static void sleep_ms(long ms) {
    struct timespec ts;
    ts.tv_sec = ms / 1000;
    ts.tv_nsec = (ms % 1000) * 1000000L;
    nanosleep(&ts, NULL);
}

/* Deterministic ~180 us simulated LiDAR point-cloud voxel filter */
static void run_lidar_pointcloud_pass(uint64_t cycles_per_sec, uint64_t iter) {
    uint64_t target_us = 160ULL + ((iter * 17ULL) % 75ULL); /* 160..234 us */
    uint64_t start = ClockCycles();
    uint64_t target_cycles = (cycles_per_sec * target_us) / 1000000ULL;
    volatile uint64_t accum = 0;

    while (g_running && ((ClockCycles() - start) < target_cycles)) {
        accum += iter;
    }
    (void)accum;
}

int main(int argc, char *argv[]) {
    const char *ecu_name = (argc >= 2 && argv[1][0] != '\0') ? argv[1] : "lidar_perception_ecu";

    signal(SIGPIPE, SIG_IGN);
    signal(SIGINT, on_signal);
    signal(SIGTERM, on_signal);

    uint64_t cycles_per_sec = SYSPAGE_ENTRY(qtime)->cycles_per_sec;
    if (cycles_per_sec == 0) {
        fprintf(stderr, "Failed to read cycles_per_sec from QNX syspage\n");
        return EXIT_FAILURE;
    }

    printf("==================================================================\n");
    printf("QNX PulseStudio - External ECU Demo Process (PID %d)\n", (int)getpid());
    printf("Component    : %s\n", ecu_name);
    printf("Target Bus   : %s (10 Hz via pulse_sdk.h)\n", PULSE_SDK_DEV_PATH);
    printf("==================================================================\n");
    fflush(stdout);

    uint64_t iter = 0;
    while (g_running) {
        iter++;
        uint64_t t_start = ClockCycles();
        run_lidar_pointcloud_pass(cycles_per_sec, iter);
        uint64_t t_end = ClockCycles();

        double latency_us = ((double)(t_end - t_start) * 1e6) / (double)cycles_per_sec;
        int rc = pulse_emit_latency_us(ecu_name, latency_us);

        if ((iter % 10ULL) == 0ULL) {
            printf("[%s] Frame %4" PRIu64 " | Latency: %7.2f us | /dev/pulse: %s\n",
                   ecu_name, iter, latency_us, (rc == 0) ? "OK" : "WAITING");
            fflush(stdout);
        }

        sleep_ms(100); /* 10 Hz sensor cadence */
    }

    printf("\n[%s] Stopping cleanly.\n", ecu_name);
    return EXIT_SUCCESS;
}
