#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PID_FILE="$DIR/.web_server.pid"
PORT="${PORT:-8000}"

if [[ -f "$PID_FILE" ]]; then
  PID="$(cat "$PID_FILE")"
  if kill -0 "$PID" 2>/dev/null; then
    kill "$PID"
    rm -f "$PID_FILE"
    echo "웹 서버를 종료했습니다 (PID: $PID)."
    exit 0
  fi
  rm -f "$PID_FILE"
fi

# Fallback: port 기반 종료
PIDS="$(lsof -tiTCP:"$PORT" -sTCP:LISTEN 2>/dev/null || true)"
if [[ -n "$PIDS" ]]; then
  echo "$PIDS" | xargs kill
  echo "포트 $PORT 에서 실행 중인 웹 서버를 종료했습니다 (PID: $PIDS)."
else
  echo "실행 중인 웹 서버가 없습니다."
fi
