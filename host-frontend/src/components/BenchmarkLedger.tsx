"use client";

import React from "react";
import { BookmarkPlus, Trash2, BarChart3, ArrowDownRight, Download } from "lucide-react";
import type { BenchmarkSnapshot, DiagnosisResult, PulseMode } from "@/types/telemetry";

interface BenchmarkLedgerProps {
  benchmarks: BenchmarkSnapshot[];
  mode: PulseMode;
  qnxConnected: boolean;
  saving: boolean;
  cyclesPerSec: number;
  kernelBoostsDetected: number;
  diagnosis: DiagnosisResult | null;
  onSaveSnapshot: () => Promise<void>;
  onClearBenchmarks: () => Promise<void>;
}

function fmtUs(v: number): string {
  return v >= 1000
    ? v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    : v.toFixed(1);
}

function modePill(mode: string): string {
  switch (mode.toUpperCase()) {
    case "CHAOS":
      return "border-rose-500/40 bg-rose-500/15 text-rose-300";
    case "FIX":
      return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
    default:
      return "border-cyan-500/35 bg-cyan-500/10 text-cyan-300";
  }
}

export function BenchmarkLedger({
  benchmarks,
  mode,
  qnxConnected,
  saving,
  cyclesPerSec,
  kernelBoostsDetected,
  diagnosis,
  onSaveSnapshot,
  onClearBenchmarks,
}: BenchmarkLedgerProps) {
  const latestChaos = benchmarks.find((b) => b.mode.toUpperCase() === "CHAOS");
  const latestFix = benchmarks.find((b) => b.mode.toUpperCase() === "FIX");

  let reductionPct: number | null = null;
  if (latestChaos && latestFix && latestChaos.p99_us > 0) {
    reductionPct = ((latestChaos.p99_us - latestFix.p99_us) / latestChaos.p99_us) * 100;
  }

  const handleExportAuditReport = () => {
    const nowIso = new Date().toISOString();
    const ghz = cyclesPerSec > 0 ? `${(cyclesPerSec / 1e9).toFixed(2)} GHz (${cyclesPerSec.toLocaleString("en-US")} Hz)` : "Unknown";

    const lines: string[] = [
      "# QNX PulseStudio — Real-Time Determinism Audit Report",
      "",
      `- **Generated (UTC):** ${nowIso}`,
      `- **Target OS:** QNX SDP 8.0 (Neutrino RTOS, x86_64)`,
      `- **Hardware Clock (\`ClockCycles\`):** ${ghz}`,
      `- **Active Mode:** \`${mode}\``,
      `- **Kernel Priority Inheritance Boosts Verified (\`P10 -> P60\`):** ${kernelBoostsDetected}`,
      "",
      "## Before vs. After Benchmark Ledger",
      "",
    ];

    const fixCompliant =
      latestFix !== undefined &&
      latestFix.p99_us <= 2500 &&
      latestFix.deadline_misses === 0;

    if (reductionPct !== null && latestChaos && latestFix) {
      lines.push(
        `> **Measured Delta:** QNX Priority Inheritance (\`PTHREAD_PRIO_INHERIT\`) reduced P99 latency by **${reductionPct.toFixed(1)}%** (${fmtUs(latestChaos.p99_us)} µs → ${fmtUs(latestFix.p99_us)} µs).`,
        ""
      );
    }

    if (latestFix) {
      if (fixCompliant) {
        lines.push(
          `> **Hard-Deadline Verdict (2,500 µs):** **PASS** — Saved \`FIX\` snapshot achieved P99 = **${fmtUs(latestFix.p99_us)} µs** with **0 deadline misses**.`,
          ""
        );
      } else {
        lines.push(
          `> **Hard-Deadline Verdict (2,500 µs):** **WARNING / NON-COMPLIANT** — Saved \`FIX\` snapshot recorded P99 = **${fmtUs(latestFix.p99_us)} µs** and **${latestFix.deadline_misses} deadline miss(es)** (> 2,500 µs). Re-capture \`FIX\` after the 1.0s settle + \`RESET\` window to verify clean post-remediation metrics.`,
          ""
        );
      }
    }

    if (benchmarks.length === 0) {
      lines.push("_No benchmark snapshots recorded yet._", "");
    } else {
      lines.push(
        "| Label | Mode | Avg (µs) | P99 (µs) | Max (µs) | Deadline Misses (>2500 µs) | IPC Msgs | Captured At |",
        "| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |"
      );
      for (const row of benchmarks) {
        lines.push(
          `| ${row.label} | ${row.mode} | ${row.avg_us.toFixed(2)} | ${row.p99_us.toFixed(2)} | ${row.max_us.toFixed(2)} | ${row.deadline_misses} | ${row.ipc_msgs_total} | ${row.created_at} |`
        );
      }
      lines.push("");
    }

    lines.push("## AI Root-Cause Diagnosis", "");
    if (diagnosis) {
      const hasDiscrepancy =
        latestFix !== undefined &&
        latestFix.p99_us > 2500 &&
        diagnosis.severity === "HEALTHY";

      lines.push(
        `- **Analyzer Source:** \`${diagnosis.source}\``,
        `- **Severity:** \`${hasDiscrepancy ? "WARNING (Snapshot P99 > 2500 µs)" : diagnosis.severity}\``,
        `- **QNX Mechanism:** ${diagnosis.qnx_mechanism}`,
        `- **Recommended Action:** \`${diagnosis.recommended_command}\``,
        ""
      );

      if (hasDiscrepancy && latestFix) {
        lines.push(
          `> **Audit Note:** The live AI check ran after latency recovered, but the saved \`FIX\` snapshot in the table above recorded P99 = ${fmtUs(latestFix.p99_us)} µs (> 2,500 µs). Capture a fresh \`FIX\` snapshot after settling to record a fully compliant audit run.`,
          ""
        );
      }

      lines.push(
        "### Engineering Summary",
        diagnosis.summary,
        "",
        "### Microkernel Root Cause",
        diagnosis.root_cause,
        "",
        "### Suggested C Remediation Patch",
        "```diff",
        diagnosis.c_patch_diff,
        "```",
        ""
      );
    } else {
      lines.push("_No AI Root-Cause Diagnosis executed in this session._", "");
    }

    const blob = new Blob([lines.join("\n")], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "qnx-pulsestudio-audit.md";
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col rounded-xl border border-[#1e293b] bg-[#0f172a] p-4">
      {/* Header */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-400">
            <BarChart3 className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Before vs. After Benchmark Ledger
            </h2>
            <p className="text-xs text-slate-400">
              SQLite-persisted QNX latency runs for deterministic proof
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!qnxConnected || saving}
            onClick={() => onSaveSnapshot()}
            className="flex items-center gap-1.5 rounded-lg border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition-all hover:border-emerald-400 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
          >
            <BookmarkPlus className="h-3.5 w-3.5" />
            <span>{saving ? "Saving..." : `Save ${mode} Snapshot`}</span>
          </button>

          <button
            type="button"
            disabled={benchmarks.length === 0 && diagnosis === null}
            onClick={handleExportAuditReport}
            title="Download Markdown Audit Report (qnx-pulsestudio-audit.md)"
            className="flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-xs font-semibold text-cyan-300 transition-all hover:border-cyan-400 hover:bg-cyan-500/20 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export Report</span>
          </button>

          <button
            type="button"
            disabled={benchmarks.length === 0}
            onClick={() => onClearBenchmarks()}
            className="flex items-center gap-1.5 rounded-lg border border-[#1e293b] bg-[#070b14] px-2.5 py-1.5 text-xs font-medium text-slate-400 transition-all hover:border-rose-500/40 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Clear</span>
          </button>
        </div>
      </div>

      {/* Before vs After Speedup Callout */}
      {reductionPct !== null && reductionPct > 0 && latestChaos && latestFix && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 font-mono text-xs text-emerald-200">
          <div className="flex items-center gap-2">
            <ArrowDownRight className="h-4 w-4 text-emerald-400" />
            <span>
              QNX Priority Inheritance reduced P99 latency by{" "}
              <strong className="text-emerald-300">{reductionPct.toFixed(1)}%</strong>
            </span>
          </div>
          <span className="text-[11px] text-emerald-300/80 tabular-nums">
            {fmtUs(latestChaos.p99_us)} µs → {fmtUs(latestFix.p99_us)} µs
          </span>
        </div>
      )}

      {/* Table */}
      <div className="max-h-[280px] flex-1 overflow-auto rounded-lg border border-[#1e293b] bg-[#070b14]/80">
        {benchmarks.length === 0 ? (
          <div className="flex h-44 flex-col items-center justify-center px-4 text-center">
            <p className="text-xs font-medium text-slate-400">
              No saved benchmark snapshots yet
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              Capture snapshots in NORMAL, CHAOS, and FIX modes to build a live Before/After table.
            </p>
          </div>
        ) : (
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-[#1e293b] bg-[#0b1222] font-mono text-[10px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-3 py-2">Label</th>
                <th className="px-2.5 py-2">Mode</th>
                <th className="px-2.5 py-2 text-right">
                  Avg <span className="normal-case">µs</span>
                </th>
                <th className="px-2.5 py-2 text-right">
                  P99 <span className="normal-case">µs</span>
                </th>
                <th className="px-2.5 py-2 text-right">
                  Max <span className="normal-case">µs</span>
                </th>
                <th className="px-3 py-2 text-right">Misses</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1e293b]/70 font-mono tabular-nums">
              {benchmarks.map((row) => (
                <tr
                  key={row.id}
                  className="transition-colors hover:bg-slate-800/40"
                >
                  <td className="px-3 py-2 font-sans text-xs font-medium text-slate-200">
                    {row.label}
                  </td>
                  <td className="px-2.5 py-2">
                    <span
                      className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-semibold ${modePill(
                        row.mode
                      )}`}
                    >
                      {row.mode}
                    </span>
                  </td>
                  <td className="px-2.5 py-2 text-right text-slate-300">
                    {fmtUs(row.avg_us)}
                  </td>
                  <td
                    className={`px-2.5 py-2 text-right font-semibold ${
                      row.p99_us > 2500 ? "text-rose-400" : "text-emerald-400"
                    }`}
                  >
                    {fmtUs(row.p99_us)}
                  </td>
                  <td className="px-2.5 py-2 text-right text-slate-300">
                    {fmtUs(row.max_us)}
                  </td>
                  <td
                    className={`px-3 py-2 text-right font-semibold ${
                      row.deadline_misses > 0 ? "text-rose-400" : "text-emerald-400"
                    }`}
                  >
                    {row.deadline_misses}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
