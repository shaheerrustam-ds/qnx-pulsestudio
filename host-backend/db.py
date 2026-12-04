from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

DB_PATH = Path(__file__).resolve().parent / "pulsestudio.db"


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    """Initialize SQLite schema for saved Before/After benchmark snapshots."""
    with _connect() as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS benchmark_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                label TEXT NOT NULL,
                mode TEXT NOT NULL,
                avg_us REAL NOT NULL,
                p99_us REAL NOT NULL,
                max_us REAL NOT NULL,
                deadline_misses INTEGER NOT NULL,
                ipc_msgs_total INTEGER NOT NULL,
                created_at TEXT NOT NULL
            )
            """
        )
        conn.commit()


def insert_snapshot(
    label: str,
    mode: str,
    avg_us: float,
    p99_us: float,
    max_us: float,
    deadline_misses: int,
    ipc_msgs_total: int,
) -> dict[str, Any]:
    """Persist a benchmark snapshot and return the created row."""
    created_at = datetime.now(timezone.utc).isoformat()
    with _connect() as conn:
        cur = conn.execute(
            """
            INSERT INTO benchmark_snapshots (
                label, mode, avg_us, p99_us, max_us,
                deadline_misses, ipc_msgs_total, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                label,
                mode,
                round(float(avg_us), 2),
                round(float(p99_us), 2),
                round(float(max_us), 2),
                int(deadline_misses),
                int(ipc_msgs_total),
                created_at,
            ),
        )
        conn.commit()
        row_id = cur.lastrowid
        row = conn.execute(
            "SELECT * FROM benchmark_snapshots WHERE id = ?",
            (row_id,),
        ).fetchone()
    return dict(row) if row is not None else {}


def list_snapshots() -> list[dict[str, Any]]:
    """Return all saved benchmark snapshots ordered newest-first."""
    with _connect() as conn:
        rows = conn.execute(
            "SELECT * FROM benchmark_snapshots ORDER BY id DESC"
        ).fetchall()
    return [dict(r) for r in rows]


def clear_snapshots() -> int:
    """Delete all saved benchmark snapshots and return number of deleted rows."""
    with _connect() as conn:
        cur = conn.execute("DELETE FROM benchmark_snapshots")
        conn.commit()
        return cur.rowcount
