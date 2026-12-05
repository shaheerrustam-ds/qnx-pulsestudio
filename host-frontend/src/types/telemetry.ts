export type PulseMode = "NORMAL" | "CHAOS" | "FIX";

export type PulseCommand = "NORMAL" | "CHAOS" | "FIX" | "RESET";

export interface QnxThreadInfo {
  pid: number;
  tid: number;
  name: string;
  proc: string;
  priority: number;
  real_priority: number;
  state: string;
}

export interface ExternalProbe {
  name: string;
  last_us: number;
  max_us: number;
  count: number;
  last_seen_ms: number;
}

export interface TelemetryFrame {
  timestamp_ms: number;
  mode: PulseMode;
  cycles_per_sec: number;
  current_us: number;
  avg_us: number;
  p99_us: number;
  max_us: number;
  deadline_misses: number;
  ipc_msgs_total: number;
  kernel_boosts_detected?: number;
  threads: QnxThreadInfo[];
  external_probes?: ExternalProbe[];
  determinism_score: number;
  qnx_connected: boolean;
}

export interface LatestTelemetryResponse {
  qnx_connected: boolean;
  latest: TelemetryFrame | null;
  history: TelemetryFrame[];
}

export interface BenchmarkSnapshot {
  id: number;
  label: string;
  mode: PulseMode | string;
  avg_us: number;
  p99_us: number;
  max_us: number;
  deadline_misses: number;
  ipc_msgs_total: number;
  created_at: string;
}

export interface BenchmarksListResponse {
  benchmarks: BenchmarkSnapshot[];
}

export interface DiagnosisResult {
  source: string;
  severity: "HEALTHY" | "WARNING" | "CRITICAL";
  summary: string;
  root_cause: string;
  qnx_mechanism: string;
  recommended_command: "FIX" | "NORMAL" | "NONE";
  c_patch_diff: string;
}
