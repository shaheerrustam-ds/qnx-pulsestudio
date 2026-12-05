"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Flame,
  ShieldCheck,
  Radio,
  RotateCcw,
  Sparkles,
  Loader2,
  Wrench,
  Terminal,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import type { DiagnosisResult, PulseCommand, PulseMode } from "@/types/telemetry";

interface ChaosControlDeckProps {
  mode: PulseMode;
  qnxConnected: boolean;
  onSendCommand: (cmd: PulseCommand) => Promise<void>;
  onDiagnose: () => Promise<DiagnosisResult | null>;
  onDeployRecommendedFix: () => Promise<void>;
  diagnosis: DiagnosisResult | null;
  diagnosing: boolean;
  commandBusy: boolean;
  statusMessage: string | null;
}

function renderDiffLines(diff: string) {
  return (
    <pre className="m-0 whitespace-pre font-mono text-[11px] leading-snug">
      {diff.split("\n").map((line, i) => {
        let lineClass = "text-slate-300";
        if (line.startsWith("+") && !line.startsWith("+++")) {
          lineClass = "bg-emerald-500/15 text-emerald-300";
        } else if (line.startsWith("-") && !line.startsWith("---")) {
          lineClass = "bg-rose-500/15 text-rose-300";
        } else if (line.startsWith("@@")) {
          lineClass = "bg-cyan-500/10 text-cyan-300";
        } else if (line.startsWith("---") || line.startsWith("+++")) {
          lineClass = "text-slate-400 font-semibold";
        }
        return (
          <span key={i} className={`block px-2 py-0.5 ${lineClass}`}>
            {line || " "}
          </span>
        );
      })}
    </pre>
  );
}

export function ChaosControlDeck({
  mode,
  qnxConnected,
  onSendCommand,
  onDiagnose,
  onDeployRecommendedFix,
  diagnosis,
  diagnosing,
  commandBusy,
  statusMessage,
}: ChaosControlDeckProps) {
  const [verifyingFix, setVerifyingFix] = useState(false);
  const [showHealthyDiff, setShowHealthyDiff] = useState(false);
  const verifyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    // Collapse diff by default whenever a fresh HEALTHY report arrives
    if (diagnosis?.severity === "HEALTHY") {
      setShowHealthyDiff(false);
    }
  }, [diagnosis]);

  useEffect(() => {
    return () => {
      if (verifyTimerRef.current) {
        clearTimeout(verifyTimerRef.current);
      }
    };
  }, []);

  const handleDeployFix = async () => {
    if (verifyTimerRef.current) {
      clearTimeout(verifyTimerRef.current);
    }
    setVerifyingFix(true);
    try {
      await onDeployRecommendedFix();
      verifyTimerRef.current = setTimeout(async () => {
        try {
          await onDiagnose();
        } finally {
          setVerifyingFix(false);
        }
      }, 3000);
    } catch {
      setVerifyingFix(false);
    }
  };

  const severityStyles: Record<DiagnosisResult["severity"], string> = {
    HEALTHY: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
    WARNING: "border-amber-500/40 bg-amber-500/15 text-amber-300",
    CRITICAL: "border-rose-500/50 bg-rose-500/20 text-rose-300",
  };

  const isHealthy = diagnosis?.severity === "HEALTHY";

  return (
    <div className="flex h-full flex-col gap-4">
      {/* Chaos Engineering Control Card */}
      <div className="rounded-xl border border-[#1e293b] bg-[#0f172a] p-4">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Chaos Engineering Deck
            </h2>
            <p className="text-xs text-slate-400">
              Live TCP control commands to QNX SDP 8.0 target
            </p>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500">
            PORT 9090
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {/* Normal Mode */}
          <button
            type="button"
            disabled={!qnxConnected || commandBusy}
            onClick={() => onSendCommand("NORMAL")}
            className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer ${
              mode === "NORMAL"
                ? "border-cyan-400/70 bg-cyan-500/20 text-cyan-200 ring-1 ring-cyan-400/40"
                : "border-[#1e293b] bg-[#070b14] text-slate-300 hover:border-cyan-500/40 hover:bg-cyan-500/10 hover:text-cyan-200"
            }`}
          >
            <Radio className="h-4 w-4" />
            <span>Normal Mode</span>
          </button>

          {/* Inject Priority Inversion (CHAOS) */}
          <button
            type="button"
            disabled={!qnxConnected || commandBusy}
            onClick={() => onSendCommand("CHAOS")}
            className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer ${
              mode === "CHAOS"
                ? "border-rose-400 bg-rose-600/30 text-rose-100 shadow-[0_0_20px_rgba(244,63,94,0.45)] ring-1 ring-rose-400/60"
                : "border-rose-500/45 bg-rose-500/15 text-rose-300 hover:border-rose-400 hover:bg-rose-500/25 hover:text-rose-100"
            }`}
          >
            <Flame className="h-4 w-4" />
            <span>Inject Priority Inversion</span>
          </button>

          {/* Apply QNX Fix (PRIO_INHERIT) — drains 1.0s then resets counters */}
          <button
            type="button"
            disabled={!qnxConnected || commandBusy || verifyingFix}
            onClick={() => onDeployRecommendedFix()}
            className={`flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer ${
              mode === "FIX"
                ? "border-emerald-400 bg-emerald-600/25 text-emerald-100 shadow-[0_0_20px_rgba(16,185,129,0.35)] ring-1 ring-emerald-400/50"
                : "border-emerald-500/45 bg-emerald-500/15 text-emerald-300 hover:border-emerald-400 hover:bg-emerald-500/25 hover:text-emerald-100"
            }`}
          >
            <ShieldCheck className="h-4 w-4" />
            <span>Apply QNX Fix (PRIO_INHERIT)</span>
          </button>

          {/* Reset Counters */}
          <button
            type="button"
            disabled={!qnxConnected || commandBusy}
            onClick={() => onSendCommand("RESET")}
            className="flex items-center justify-center gap-2 rounded-lg border border-[#1e293b] bg-[#070b14] px-3 py-2.5 text-xs font-semibold text-slate-300 transition-all hover:border-slate-500 hover:bg-slate-800/80 hover:text-slate-100 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            <RotateCcw className="h-4 w-4" />
            <span>Reset Counters</span>
          </button>
        </div>

        {statusMessage && (
          <div className="mt-2.5 flex items-center gap-1.5 rounded-md border border-slate-800 bg-[#070b14] px-2.5 py-1.5 font-mono text-[11px] text-slate-300">
            <Terminal className="h-3.5 w-3.5 shrink-0 text-cyan-400" />
            <span className="truncate">{statusMessage}</span>
          </div>
        )}
      </div>

      {/* AI Co-Pilot Card */}
      <div className="flex flex-1 flex-col rounded-xl border border-[#1e293b] bg-[#0f172a] p-4">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              AI Microkernel Root-Cause Co-Pilot
            </h2>
            <p className="text-xs text-slate-400">
              Grounded in live QNX /proc thread states &amp; C source
            </p>
          </div>
          {diagnosis && !verifyingFix && (
            <span className="rounded border border-indigo-500/35 bg-indigo-500/10 px-2 py-0.5 font-mono text-[10px] text-indigo-300">
              {diagnosis.source}
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={diagnosing || verifyingFix}
          onClick={() => onDiagnose()}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-indigo-500/50 bg-gradient-to-r from-indigo-600/30 via-cyan-600/25 to-emerald-600/25 px-4 py-2.5 text-xs font-semibold text-slate-100 shadow-sm transition-all hover:border-indigo-400 hover:from-indigo-600/45 hover:to-emerald-600/40 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
        >
          {diagnosing ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin text-cyan-300" />
              <span>Analyzing QNX Kernel States &amp; Source...</span>
            </>
          ) : (
            <>
              <Sparkles className="h-4 w-4 text-cyan-300" />
              <span>Diagnose with AI Co-Pilot</span>
            </>
          )}
        </button>

        {/* Verifying Banner immediately after deploying recommended fix */}
        {verifyingFix ? (
          <div className="mt-3.5 flex flex-1 flex-col items-center justify-center rounded-lg border border-emerald-500/45 bg-emerald-500/10 p-6 text-center">
            <Loader2 className="mb-2.5 h-7 w-7 animate-spin text-emerald-400" />
            <p className="font-mono text-xs font-semibold text-emerald-200">
              QNX Priority Inheritance Deployed — Verifying...
            </p>
            <p className="mt-1.5 max-w-xs text-[11px] text-emerald-300/80">
              Switched shared bus to <code className="font-mono">PTHREAD_PRIO_INHERIT</code> and
              reset telemetry counters. Re-running AI kernel verification in 3s...
            </p>
          </div>
        ) : diagnosis ? (
          <div className="mt-3.5 flex flex-1 flex-col gap-3 rounded-lg border border-[#1e293b] bg-[#070b14]/85 p-3">
            {/* Severity + Mechanism */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold ${severityStyles[diagnosis.severity]}`}
              >
                {diagnosis.severity === "CRITICAL" ? (
                  <ShieldAlert className="h-3.5 w-3.5" />
                ) : diagnosis.severity === "WARNING" ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                {diagnosis.severity}
              </span>
              <span className="font-mono text-[10px] text-cyan-300">
                {diagnosis.qnx_mechanism}
              </span>
            </div>

            {/* Summary */}
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Engineering Summary
              </div>
              <p className="text-xs leading-relaxed text-slate-200">
                {diagnosis.summary}
              </p>
            </div>

            {/* Root Cause */}
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                QNX Microkernel Root Cause
              </div>
              <p className="text-xs leading-relaxed text-slate-300">
                {diagnosis.root_cause}
              </p>
            </div>

            {/* Monospace C Patch Diff Viewer (collapsed behind toggle when HEALTHY) */}
            {isHealthy ? (
              <div>
                <button
                  type="button"
                  onClick={() => setShowHealthyDiff((prev) => !prev)}
                  className="flex w-full items-center justify-between rounded-md border border-[#1e293b] bg-[#050811] px-2.5 py-1.5 font-mono text-[11px] text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100 cursor-pointer"
                >
                  <span className="flex items-center gap-1.5">
                    {showHealthyDiff ? (
                      <ChevronDown className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5 text-emerald-400" />
                    )}
                    <span>
                      {showHealthyDiff
                        ? "Hide Reference C Patch Diff"
                        : "Show Reference C Patch Diff"}
                    </span>
                  </span>
                  <span className="text-[10px] text-emerald-400">
                    PTHREAD_PRIO_INHERIT
                  </span>
                </button>
                {showHealthyDiff && (
                  <div className="mt-1.5 max-h-40 overflow-auto rounded-md border border-[#1e293b] bg-[#050811] py-1.5">
                    {renderDiffLines(diagnosis.c_patch_diff)}
                  </div>
                )}
              </div>
            ) : (
              <div>
                <div className="mb-1 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  <span>Suggested QNX C Remediation Patch</span>
                  <span className="font-mono text-emerald-400">
                    PTHREAD_PRIO_INHERIT
                  </span>
                </div>
                <div className="max-h-40 overflow-auto rounded-md border border-[#1e293b] bg-[#050811] py-1.5">
                  {renderDiffLines(diagnosis.c_patch_diff)}
                </div>
              </div>
            )}

            {/* 1-Click Deploy Recommended Fix (hidden when HEALTHY) */}
            {!isHealthy && (
              <button
                type="button"
                disabled={!qnxConnected || commandBusy}
                onClick={handleDeployFix}
                className="mt-auto flex w-full items-center justify-center gap-2 rounded-lg border border-emerald-500/60 bg-emerald-600/25 px-3 py-2 text-xs font-semibold text-emerald-200 transition-all hover:border-emerald-400 hover:bg-emerald-600/35 hover:text-white disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
              >
                <Wrench className="h-3.5 w-3.5" />
                <span>Deploy Recommended QNX Fix (FIX + RESET)</span>
              </button>
            )}
          </div>
        ) : (
          <div className="mt-3.5 flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed border-[#1e293b] bg-[#070b14]/50 p-6 text-center">
            <Sparkles className="mb-2 h-6 w-6 text-slate-600" />
            <p className="text-xs font-medium text-slate-300">
              Ready to Inspect Live QNX Microkernel State
            </p>
            <p className="mt-1 max-w-xs text-[11px] text-slate-500">
              Trigger <span className="text-rose-400">Inject Priority Inversion</span> and click{" "}
              <span className="text-cyan-300">Diagnose with AI Co-Pilot</span> to inspect live
              TIDs, mutex states, and generate a 1-click remediation patch.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
