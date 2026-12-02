#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
PID_FILE="$DIR/.web_server.pid"
LOG_FILE="$DIR/.web_server.log"
PORT="${PORT:-8000}"

LOCAL_IP="$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || echo '')"

if [[ -f "$PID_FILE" ]]; then
  OLD_PID="$(cat "$PID_FILE")"
  if kill -0 "$OLD_PID" 2>/dev/null; then
    echo "웹 서버가 이미 실행 중입니다 (PID: $OLD_PID)"
    echo "  • PC:   http://localhost:$PORT"
    [[ -n "$LOCAL_IP" ]] && echo "  • 폰(같은 Wi-Fi): http://$LOCAL_IP:$PORT"
    open "http://localhost:$PORT"
    exit 0
  fi
  rm -f "$PID_FILE"
fi

cd "$DIR"
nohup python3 -m http.server "$PORT" --bind 0.0.0.0 > "$LOG_FILE" 2>&1 &
NEW_PID=$!
echo "$NEW_PID" > "$PID_FILE"

sleep 0.5
if kill -0 "$NEW_PID" 2>/dev/null; then
  echo "웹 서버 시작됨 (PID: $NEW_PID)"
  echo "  • PC:   http://localhost:$PORT"
  [[ -n "$LOCAL_IP" ]] && echo "  • 폰(같은 Wi-Fi): http://$LOCAL_IP:$PORT"
  open "http://localhost:$PORT"
else
  echo "웹 서버 시작 실패. 로그를 확인하세요: $LOG_FILE"
  rm -f "$PID_FILE"
  exit 1
fi
