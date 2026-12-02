#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
PORT="${PORT:-7000}"

echo "Starting PDF Editor on http://localhost:${PORT}"
exec .venv/bin/uvicorn backend.main:app --host 0.0.0.0 --port "${PORT}" --reload
