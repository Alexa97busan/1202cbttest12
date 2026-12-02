#!/usr/bin/env bash
DIR="$(cd "$(dirname "$0")" && pwd)"
"$DIR/start_web.sh"
echo ""
echo "창을 닫으셔도 웹 서버는 백그라운드에서 계속 실행됩니다."
