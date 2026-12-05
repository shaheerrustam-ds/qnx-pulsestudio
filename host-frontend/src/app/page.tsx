"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { TopStatusBar } from "@/components/TopStatusBar";
import { KpiStrip } from "@/components/KpiStrip";
import { JitterOscilloscope } from "@/components/JitterOscilloscope";
import { IpcTopology } from "@/components/IpcTopology";
import { ChaosControlDeck } from "@/components/ChaosControlDeck";
import { BenchmarkLedger } from "@/components/BenchmarkLedger";
import { ThreadInspector } from "@/components/ThreadInspector";
import type {
  BenchmarkSnapshot,
  BenchmarksListResponse,
  DiagnosisResult,
  LatestTelemetryResponse,
  PulseCommand,
  PulseMode,
  TelemetryFrame,
} from "@/types/telemetry";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "http://127.0.0.1:8000";
const WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? "ws://127.0.0.1:8000/ws/telemetry";

const MAX_HISTORY_FRAMES = 60;

function autoSnapshotLabel(mode: PulseMode): string {
  switch (mode) {
    case "CHAOS":
      return "CHAOS Inversion";
    case "FIX":
      return "FIX Remediated";
    case "NORMAL":
    default:
      return "NORMAL Baseline";
  }
}

export default function MissionControlDashboard() {
  const [frames, setFrames] = useState<TelemetryFrame[]>([]);
  const [latest, setLatest] = useState<TelemetryFrame | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  const [benchmarks, setBenchmarks] = useState<BenchmarkSnapshot[]>([]);
  const [savingSnapshot, setSavingSnapshot] = useState(false);

  const [diagnosis, setDiagnosis] = useState<DiagnosisResult | null>(null);
  const [diagnosing, setDiagnosing] = useState(false);

  const [commandBusy, setCommandBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  // Fetch initial telemetry history + SQLite benchmarks
  const fetchBenchmarks = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/benchmarks`, { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as BenchmarksListResponse;
      setBenchmarks(data.benchmarks ?? []);
    } catch {
      // Backend might be booting; WS reconnect loop will recover
    }
  }, []);

  useEffect(() => {
    let active = true;

    const hydrate = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/telemetry/latest`, { cache: "no-store" });
        if (res.ok && active) {
          const data = (await res.json()) as LatestTelemetryResponse;
          if (data.history && data.history.length > 0) {
            setFrames(data.history.slice(-MAX_HISTORY_FRAMES));
          }
          if (data.latest) {
            setLatest({ ...data.latest, qnx_connected: data.qnx_connected });
          }
        }
      } catch {
        // Ignore initial fetch errors while backend starts
      }
      if (active) {
        await fetchBenchmarks();
      }
    };

    void hydrate();

    return () => {
      active = false;
    };
  }, [fetchBenchmarks]);

  // Persistent WebSocket telemetry stream with automatic reconnect
  useEffect(() => {
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      try {
        const ws = new WebSocket(WS_URL);
        wsRef.current = ws;

        ws.onopen = () => {
          if (unmounted) return;
          setWsConnected(true);
        };

        ws.onmessage = (event: MessageEvent<string>) => {
          if (unmounted) return;
          try {
            const frame = JSON.parse(event.data) as TelemetryFrame;
            setLatest(frame);
            if (frame.qnx_connected && frame.cycles_per_sec > 0) {
              setFrames((prev) => {
                const next = [...prev, frame];
                return next.length > MAX_HISTORY_FRAMES
                  ? next.slice(next.length - MAX_HISTORY_FRAMES)
                  : next;
              });
            }
          } catch {
            // Ignore malformed WS messages
          }
        };

        ws.onerror = () => {
          ws.close();
        };

        ws.onclose = () => {
          if (unmounted) return;
          setWsConnected(false);
          reconnectTimerRef.current = setTimeout(connect, 1500);
        };
      } catch {
        setWsConnected(false);
        reconnectTimerRef.current = setTimeout(connect, 1500);
      }
    };

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.close();
      }
    };
  }, []);

  const handleSendCommand = useCallback(async (cmd: PulseCommand) => {
    setCommandBusy(true);
    try {
      const res = await fetch(`${API_BASE}/api/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: cmd }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: "Command failed" }));
        setStatusMessage(`Error: ${err.detail ?? res.statusText}`);
        return;
      }
      setStatusMessage(`Dispatched "${cmd}" to QNX target (127.0.0.1:9090)`);
    } catch {
      setStatusMessage("Backend unreachable at http://127.0.0.1:8000");
    } finally {
      setCommandBusy(false);
    }
  }, []);

  const handleDiagnose = useCallback(async (): Promise<DiagnosisResult | null> => {
    setDiagnosing(true);
    try {
      const res = await fetch(`${API_BASE}/api/ai/diagnose`, {
        method: "POST",
      });
      if (!res.ok) {
        setStatusMessage(`AI Diagnosis failed (${res.status})`);
        return null;
      }
      const data = (await res.json()) as DiagnosisResult;
      setDiagnosis(data);
      setStatusMessage(`AI Co-Pilot diagnosis complete (${data.source})`);
      return data;
    } catch {
      setStatusMessage("Unable to reach AI Diagnostician endpoint");
      return null;
    } finally {
      setDiagnosing(false);
    }
  }, []);

  const handleDeployRecommendedFix = useCallback(async () => {
    setCommandBusy(true);
    setStatusMessage("Sending FIX — settling 1.0s to drain in-flight lock before RESET...");
    try {
      const res = await fetch(`${API_BASE}/api/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          command: "FIX",
          settle_reset: true,
          settle_seconds: 1.0,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: "FIX command failed" }));
        setStatusMessage(`Error: ${err.detail ?? res.statusText}`);
        return;
      }
      setStatusMessage("Deployed QNX PTHREAD_PRIO_INHERIT Fix (1.0s settle + RESET)");
    } catch {
      setStatusMessage("Backend unreachable at http://127.0.0.1:8000");
    } finally {
      setCommandBusy(false);
    }
  }, []);

  const handleSaveSnapshot = useCallback(async () => {
    const activeMode: PulseMode = latest?.mode ?? "NORMAL";
    setSavingSnapshot(true);
    try {
      const res = await fetch(`${API_BASE}/api/benchmarks/snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: autoSnapshotLabel(activeMode) }),
      });
      if (res.ok) {
        await fetchBenchmarks();
        setStatusMessage(`Saved "${autoSnapshotLabel(activeMode)}" to SQLite ledger`);
      }
    } finally {
      setSavingSnapshot(false);
    }
  }, [latest?.mode, fetchBenchmarks]);

  const handleClearBenchmarks = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/benchmarks`, { method: "DELETE" });
      if (res.ok) {
        setBenchmarks([]);
        setStatusMessage("Cleared saved SQLite benchmark snapshots");
      }
    } catch {
      setStatusMessage("Failed to clear benchmarks");
    }
  }, []);

  const mode: PulseMode = latest?.mode ?? "NORMAL";
  const qnxConnected = Boolean(latest?.qnx_connected && wsConnected);
  const cyclesPerSec = latest?.cycles_per_sec ?? 0;
  const determinismScore = latest?.determinism_score ?? 100;
  const currentUs = latest?.current_us ?? 0;
  const avgUs = latest?.avg_us ?? 0;
  const p99Us = latest?.p99_us ?? 0;
  const maxUs = latest?.max_us ?? 0;
  const deadlineMisses = latest?.deadline_misses ?? 0;
  const ipcMsgsTotal = latest?.ipc_msgs_total ?? 0;
  const kernelBoostsDetected = latest?.kernel_boosts_detected ?? 0;
  const threads = latest?.threads ?? [];
  const externalProbes = latest?.external_probes ?? [];

  return (
    <div className="min-h-screen bg-[#070b14] text-slate-200">
      {/* Top Mission-Control Bar */}
      <TopStatusBar
        qnxConnected={qnxConnected}
        wsConnected={wsConnected}
        mode={mode}
        cyclesPerSec={cyclesPerSec}
        determinismScore={determinismScore}
      />

      {/* Main Telemetry Workspace */}
      <main className="mx-auto flex max-w-[1640px] flex-col gap-4 px-4 py-4 sm:px-6">
        {/* Top 5 KPI Cards */}
        <KpiStrip
          currentUs={currentUs}
          p99Us={p99Us}
          maxUs={maxUs}
          deadlineMisses={deadlineMisses}
          ipcMsgsTotal={ipcMsgsTotal}
          mode={mode}
        />

        {/* Middle Main Grid: Left/Center (8 cols) Oscilloscope + Topology | Right (4 cols) Chaos & AI */}
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          <div className="flex flex-col gap-4 xl:col-span-8">
            <JitterOscilloscope frames={frames} mode={mode} avgUs={avgUs} />
            <IpcTopology
              threads={threads}
              mode={mode}
              qnxConnected={qnxConnected}
              kernelBoostsDetected={kernelBoostsDetected}
              externalProbes={externalProbes}
            />
          </div>

          <div className="xl:col-span-4">
            <ChaosControlDeck
              mode={mode}
              qnxConnected={qnxConnected}
              onSendCommand={handleSendCommand}
              onDiagnose={handleDiagnose}
              onDeployRecommendedFix={handleDeployRecommendedFix}
              diagnosis={diagnosis}
              diagnosing={diagnosing}
              commandBusy={commandBusy}
              statusMessage={statusMessage}
            />
          </div>
        </section>

        {/* Bottom 2 Side-by-Side Panels: Benchmark Ledger + Live /proc Thread Inspector */}
        <section className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <BenchmarkLedger
            benchmarks={benchmarks}
            mode={mode}
            qnxConnected={qnxConnected}
            saving={savingSnapshot}
            cyclesPerSec={cyclesPerSec}
            kernelBoostsDetected={kernelBoostsDetected}
            diagnosis={diagnosis}
            onSaveSnapshot={handleSaveSnapshot}
            onClearBenchmarks={handleClearBenchmarks}
          />
          <ThreadInspector threads={threads} />
        </section>
      </main>
    </div>
  );
}
