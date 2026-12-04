import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "QNX PulseStudio — Real-Time Microkernel IPC Profiler & Chaos Studio",
  description:
    "Mission-control telemetry cockpit for QNX SDP 8.0 real-time scheduling, Priority Inversion chaos engineering, and AI kernel root-cause diagnostics.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#070b14] text-slate-200 font-sans antialiased selection:bg-emerald-500/30 selection:text-emerald-200">
        {children}
      </body>
    </html>
  );
}
