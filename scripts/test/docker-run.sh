#!/usr/bin/env bash
# 手元（Windows）で restore.sh・backup.sh のテストを動かす入口。Docker の中（Amazon Linux 2023）で run.sh を動かす。
# 使い方：Git Bash で `bash scripts/test/docker-run.sh`（Docker Desktop が動いていること）
#   画像を作る → リポジトリを /work にマウント → bash scripts/test/run.sh
#   終了コードは run.sh のもの（0＝全部 PASS で最後まで走った／1＝FAIL あり・テストが走らないまま終わりそう／2＝道具がなく飛ばした。本体は run.sh の冒頭）
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
IMAGE="cookshare-script-test"

# Git Bash の /c/Users/... を Docker に渡せる Windows の形（C:/Users/...）にする。Linux ではそのまま
if MOUNT="$(cd "$ROOT" && pwd -W 2>/dev/null)"; then
  :
else
  MOUNT="$ROOT"
fi

# Git Bash が引数の中の「/work」などを勝手に Windows のパスへ書きかえるのを止める
export MSYS_NO_PATHCONV=1

# 画像の材料は Dockerfile のあるフォルダだけ（リポジトリ全体は送らない）。Windows の docker にはその形のパスで渡す
docker build -t "$IMAGE" "$MOUNT/scripts/test"
docker run --rm -v "$MOUNT:/work" -w /work "$IMAGE" bash scripts/test/run.sh
