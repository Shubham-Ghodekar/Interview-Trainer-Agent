"""
============================================================
  SAARTHI AI — Database Module
  SQLite + WAL mode for Render (persistent disk) or local.

  Tables:
    users            — accounts, profile, stats
    interviews       — per-user history
============================================================
"""

import os
import sqlite3
import hashlib
import hmac
import secrets
import re
from datetime import datetime
from pathlib import Path

# ── Database path ─────────────────────────────────────────
# On Render: mount a persistent disk at /data and set DB_PATH=/data/saarthi.db
# Locally:   defaults to saarthi-ai/saarthi.db
DB_PATH = os.getenv("DB_PATH", str(Path(__file__).parent / "saarthi.db"))


def _connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db():
    """Create all tables if they don't exist."""
    conn = _connect()
    c = conn.cursor()
    c.executescript("""
        CREATE TABLE IF NOT EXISTS users (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            full_name     TEXT    NOT NULL,
            nickname      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
            email         TEXT    NOT NULL UNIQUE COLLATE NOCASE,
            password_hash TEXT    NOT NULL,
            avatar_url    TEXT    DEFAULT '',
            created_at    TEXT    NOT NULL,
            last_login    TEXT    DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS interviews (
            id                  INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            date                TEXT    NOT NULL,
            time                TEXT    NOT NULL,
            company             TEXT    NOT NULL DEFAULT '',
            domain              TEXT    NOT NULL DEFAULT '',
            difficulty          TEXT    NOT NULL DEFAULT '',
            interview_type      TEXT    NOT NULL DEFAULT '',
            overall_score       INTEGER NOT NULL DEFAULT 0,
            confidence_score    INTEGER NOT NULL DEFAULT 0,
            communication_score INTEGER NOT NULL DEFAULT 0,
            fluency_score       INTEGER NOT NULL DEFAULT 0,
            grammar_score       INTEGER NOT NULL DEFAULT 0,
            clarity_score       INTEGER NOT NULL DEFAULT 0,
            voice_mode          INTEGER NOT NULL DEFAULT 0,
            report_json         TEXT    NOT NULL DEFAULT '{}',
            created_at          TEXT    NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_interviews_user ON interviews(user_id);
        CREATE INDEX IF NOT EXISTS idx_users_nickname  ON users(nickname);
        CREATE INDEX IF NOT EXISTS idx_users_email     ON users(email);
    """)
    conn.commit()
    conn.close()


# ── Password helpers ──────────────────────────────────────

def _hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    h    = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 260_000)
    return f"{salt}${h.hex()}"


def _verify_password(password: str, stored_hash: str) -> bool:
    try:
        salt, h_hex = stored_hash.split("$", 1)
        h = hashlib.pbkdf2_hmac("sha256", password.encode(), salt.encode(), 260_000)
        return hmac.compare_digest(h.hex(), h_hex)
    except Exception:
        return False


# ── Validation ────────────────────────────────────────────

def validate_email(email: str) -> bool:
    return bool(re.match(r'^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$', email))


def validate_password(password: str) -> str | None:
    """Returns error string or None if valid."""
    if len(password) < 8:
        return "Password must be at least 8 characters."
    if not re.search(r'[A-Z]', password):
        return "Password must contain at least one uppercase letter."
    if not re.search(r'[0-9]', password):
        return "Password must contain at least one number."
    return None


def validate_nickname(nick: str) -> str | None:
    if len(nick) < 3:
        return "Nickname must be at least 3 characters."
    if len(nick) > 20:
        return "Nickname must be 20 characters or less."
    if not re.match(r'^[a-zA-Z0-9_]+$', nick):
        return "Nickname can only contain letters, numbers, and underscores."
    return None


# ── User CRUD ─────────────────────────────────────────────

def create_user(full_name: str, nickname: str, email: str, password: str) -> dict:
    """Create a new user. Returns {ok, error, user_id}."""
    err = validate_nickname(nickname)
    if err:
        return {"ok": False, "error": err}
    if not validate_email(email):
        return {"ok": False, "error": "Invalid email address."}
    err = validate_password(password)
    if err:
        return {"ok": False, "error": err}

    conn = _connect()
    try:
        now = datetime.utcnow().isoformat()
        conn.execute(
            "INSERT INTO users (full_name, nickname, email, password_hash, created_at) VALUES (?,?,?,?,?)",
            (full_name.strip(), nickname.strip(), email.strip().lower(),
             _hash_password(password), now)
        )
        conn.commit()
        row = conn.execute("SELECT id FROM users WHERE email=?", (email.lower(),)).fetchone()
        return {"ok": True, "user_id": row["id"]}
    except sqlite3.IntegrityError as e:
        msg = str(e)
        if "nickname" in msg:
            return {"ok": False, "error": "Nickname already taken."}
        if "email" in msg:
            return {"ok": False, "error": "Email already registered."}
        return {"ok": False, "error": "Registration failed."}
    finally:
        conn.close()


def authenticate_user(email: str, password: str) -> dict:
    """Verify credentials. Returns {ok, error, user} where user is a dict."""
    conn = _connect()
    try:
        row = conn.execute(
            "SELECT * FROM users WHERE email=?", (email.strip().lower(),)
        ).fetchone()
        if not row or not _verify_password(password, row["password_hash"]):
            return {"ok": False, "error": "Invalid email or password."}
        conn.execute("UPDATE users SET last_login=? WHERE id=?",
                     (datetime.utcnow().isoformat(), row["id"]))
        conn.commit()
        return {"ok": True, "user": dict(row)}
    finally:
        conn.close()


def get_user_by_id(user_id: int) -> dict | None:
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def update_profile(user_id: int, full_name: str, nickname: str, avatar_url: str = "") -> dict:
    err = validate_nickname(nickname)
    if err:
        return {"ok": False, "error": err}
    conn = _connect()
    try:
        conn.execute(
            "UPDATE users SET full_name=?, nickname=?, avatar_url=? WHERE id=?",
            (full_name.strip(), nickname.strip(), avatar_url, user_id)
        )
        conn.commit()
        return {"ok": True}
    except sqlite3.IntegrityError:
        return {"ok": False, "error": "Nickname already taken."}
    finally:
        conn.close()


# ── Interview history ─────────────────────────────────────

def _normalize_score_10_db(raw) -> int:
    """Normalize score to 0-10 integer for DB storage."""
    if raw is None:
        return 0
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return 0
    if val > 10:
        return max(0, min(10, round(val / 10)))
    return max(0, min(10, round(val)))


def save_interview(user_id: int, data: dict) -> int:
    """Save a completed interview. Returns new interview id."""
    now = datetime.utcnow()
    conn = _connect()
    try:
        cur = conn.execute(
            """INSERT INTO interviews
               (user_id, date, time, company, domain, difficulty, interview_type,
                overall_score, confidence_score, communication_score,
                fluency_score, grammar_score, clarity_score, voice_mode,
                report_json, created_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                user_id,
                data.get("date", now.strftime("%Y-%m-%d")),
                data.get("time", now.strftime("%H:%M")),
                data.get("company", ""),
                data.get("domain", ""),
                data.get("difficulty", ""),
                data.get("interviewType", ""),
                _normalize_score_10_db(data.get("overallScore", 0)),
                int(data.get("confidenceScore", 0)),
                int(data.get("communicationScore", 0)),
                int(data.get("fluencyScore", 0)),
                int(data.get("grammarScore", 0)),
                int(data.get("clarityScore", 0)),
                int(bool(data.get("voiceMode", False))),
                data.get("reportJson", "{}"),
                now.isoformat(),
            )
        )
        conn.commit()
        return cur.lastrowid
    finally:
        conn.close()


def get_interviews(user_id: int) -> list:
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT * FROM interviews WHERE user_id=? ORDER BY created_at DESC",
            (user_id,)
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def delete_interview(user_id: int, interview_id: int) -> bool:
    conn = _connect()
    try:
        cur = conn.execute(
            "DELETE FROM interviews WHERE id=? AND user_id=?",
            (interview_id, user_id)
        )
        conn.commit()
        return cur.rowcount > 0
    finally:
        conn.close()


def _norm10(val) -> float:
    """Normalize a raw score value to 0-10 range.
    Old DB rows may have overall_score stored as 0-100 (a bug that was later fixed).
    Any value > 10 is treated as a percentage and divided by 10.
    """
    if val is None:
        return 0.0
    try:
        v = float(val)
    except (TypeError, ValueError):
        return 0.0
    if v > 10:
        return round(v / 10, 1)
    return round(v, 1)


def get_user_stats(user_id: int) -> dict:
    conn = _connect()
    try:
        row = conn.execute(
            """SELECT COUNT(*) as total,
                      ROUND(AVG(overall_score),1) as avg_score,
                      MAX(overall_score) as best_score
               FROM interviews WHERE user_id=?""",
            (user_id,)
        ).fetchone()
        if not row:
            return {"total": 0, "avg_score": 0, "best_score": 0}
        d = dict(row)
        # Normalize in case old corrupted rows (stored as 0-100) skew AVG/MAX
        d["avg_score"]  = _norm10(d.get("avg_score"))
        d["best_score"] = _norm10(d.get("best_score"))
        return d
    finally:
        conn.close()


def get_leaderboard(limit: int = 50) -> list:
    conn = _connect()
    try:
        rows = conn.execute(
            """SELECT u.nickname,
                      COUNT(i.id)              AS total_interviews,
                      ROUND(AVG(i.overall_score),1) AS avg_score,
                      MAX(i.overall_score)     AS best_score
               FROM users u
               JOIN interviews i ON i.user_id = u.id
               GROUP BY u.id
               HAVING total_interviews >= 1
               ORDER BY avg_score DESC, best_score DESC
               LIMIT ?""",
            (limit,)
        ).fetchall()
        result = []
        for r in rows:
            d = dict(r)
            # Normalize in case old corrupted rows skew AVG/MAX
            d["avg_score"]  = _norm10(d.get("avg_score"))
            d["best_score"] = _norm10(d.get("best_score"))
            result.append(d)
        return result
    finally:
        conn.close()
