#!/usr/bin/env bash
# ============================================================
#  Saarthi AI — Quick Start Script (Linux / macOS / Git Bash)
#  Usage:  bash start.sh
# ============================================================

set -e

echo ""
echo "╔══════════════════════════════════════════════════════╗"
echo "║         SAARTHI AI — Quick Start                    ║"
echo "╚══════════════════════════════════════════════════════╝"
echo ""

# ── 1. Check Python ────────────────────────────────────────
if ! command -v python3 &>/dev/null; then
  echo "❌  Python 3 not found. Install from https://python.org"
  exit 1
fi
echo "✓  Python: $(python3 --version)"

# ── 2. Create virtual environment ─────────────────────────
if [ ! -d ".venv" ]; then
  echo "→  Creating virtual environment…"
  python3 -m venv .venv
fi
source .venv/bin/activate 2>/dev/null || source .venv/Scripts/activate 2>/dev/null

# ── 3. Install dependencies ────────────────────────────────
echo "→  Installing dependencies…"
pip install -q -r requirements.txt

# ── 4. Create .env if missing ──────────────────────────────
if [ ! -f ".env" ]; then
  cp env.example .env
  echo ""
  echo "⚠  Created .env from env.example"
  echo "   Edit .env and add your IBM_API_KEY + IBM_PROJECT_ID"
  echo "   Then run this script again."
  echo ""
  echo "   The app will still start in DEMO mode without credentials."
  echo ""
fi

# ── 5. Launch Flask ────────────────────────────────────────
echo ""
echo "→  Starting Flask server on http://localhost:5000 …"
echo "   Press Ctrl+C to stop."
echo ""
python3 app.py
