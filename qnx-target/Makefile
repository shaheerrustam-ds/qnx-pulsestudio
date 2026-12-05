CC      := qcc
CFLAGS  := -Vgcc_ntox86_64 -O2 -Wall -Wextra -Iinclude

TARGETS := build/adas_workload build/qnx_pulse_daemon build/external_ecu_demo

.PHONY: all clean

all: $(TARGETS)

build/adas_workload: src/adas_workload.c
	$(CC) $(CFLAGS) -o $@ $<

build/qnx_pulse_daemon: src/qnx_pulse_daemon.c include/pulse_protocol.h
	$(CC) $(CFLAGS) -o $@ src/qnx_pulse_daemon.c -lsocket

build/external_ecu_demo: src/external_ecu_demo.c include/pulse_sdk.h
	$(CC) $(CFLAGS) -o $@ src/external_ecu_demo.c

clean:
	rm -f $(TARGETS)
