#!/bin/sh
# 올리기 전에 실행한다. 열려 있는 앱은 이 값이 바뀐 것을 보고 스스로 새로 고친다.
cd "$(dirname "$0")/.." && printf '{"v":"%s"}\n' "$(TZ=Asia/Seoul date +%Y-%m-%d\ %H:%M:%S)" > version.json
