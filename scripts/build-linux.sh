#!/usr/bin/env bash
# EC2（linux/arm64）で動かす実行ファイルを作る。決まりは docs/scenarios-web.md（B4・B5・5.1 節）と docs/infrastructure.md の 3.2 節。
#   0. 出力の実行ファイルを最初に消す（ビルドに失敗したとき、前回の古い版が残って本番に置かれないように）
#   1. 画面をビルドする（frontend で npm ci → npm run build）。失敗したら、ここで止まる
#   2. backend/web/ の中身を（.gitkeep 以外）消してから、frontend/dist をコピーする
#      （古い画面を埋め込まないように。コピーのあとに index.html があることも確かめる）
#   3. go build -trimpath で、画面を埋め込んだ実行ファイルを作る（ソースの絶対パスを入れない）
#   4. できた実行ファイルの中身を確かめる（絶対パスが入っていない・画面が入っている）。失敗なら止まる
# 使い方：リポジトリのどこからでも `bash scripts/build-linux.sh`
#   Windows では Git Bash で動かす（PowerShell の `bash` は WSL の入口になるので使わない）
set -euo pipefail

# 動かし始めたときの場所（4 の確かめで、この値が実行ファイルに入っていないことを見る）
START_DIR="$(pwd)"
# リポジトリの一番上（このファイルの 1 つ上のフォルダ）。どこから呼んでも同じ場所を使う
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FRONTEND="${ROOT}/frontend"
WEB_DIR="${ROOT}/backend/web"
OUT_REL="bin/cookshare-linux-arm64" # backend フォルダから見た出力先
OUT="${ROOT}/backend/${OUT_REL}"

# 0. 前回の実行ファイルを消す。-f なので、なくても失敗しない。${OUT:?} は、変数が空なら止まる
rm -f -- "${OUT:?}"

echo "== 1. 画面をビルドします（${FRONTEND}）"
# set -e なので、npm ci・npm run build のどちらかが失敗したら、ここで止まる（古い dist を使わない）
(cd "${FRONTEND}" && npm ci && npm run build)

if [[ ! -f "${FRONTEND}/dist/index.html" ]]; then
  echo "エラー：画面のビルドのあとに frontend/dist/index.html がありません" >&2
  exit 1
fi

echo "== 2. backend/web/ を空にして、画面のファイルをコピーします"
mkdir -p "${WEB_DIR}"
# 消すのは backend/web の中の .gitkeep 以外だけ。
# ${WEB_DIR:?} は、変数が空なら止まる（空のまま「/」の下を消すことがないように）。
# -mindepth 1 -maxdepth 1 で、backend/web 自身は消さず、直下のもの（フォルダは中身ごと）だけを消す
find "${WEB_DIR:?}" -mindepth 1 -maxdepth 1 ! -name '.gitkeep' -exec rm -rf -- {} +
# dist の中身（.で始まる名前もふくむ）を backend/web/ の直下へコピーする
cp -R "${FRONTEND}/dist/." "${WEB_DIR}/"

# コピーのあとに index.html がなければ止まる（空・途中までのものを埋め込まない）
if [[ ! -f "${WEB_DIR}/index.html" ]]; then
  echo "エラー：コピーのあとに backend/web/index.html がありません" >&2
  exit 1
fi

echo "== 3. linux/arm64 の実行ファイルを作ります（-trimpath）"
mkdir -p "$(dirname "${OUT}")"
# go.mod は backend にあるので、backend に入ってから作る。
# CGO_ENABLED=0：C のコンパイラを使わない（SQLite は Go だけで書かれた modernc.org/sqlite）
(cd "${ROOT}/backend" && GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -o "${OUT_REL}" .)

echo "== 4. 実行ファイルの中身を確かめます"
# count_in_out は、実行ファイル（OUT）の中に、文字列 $1 が何回出るかを表示する（正規表現ではなく、そのままの文字列）。
# grep -c は 0 件のとき終了コード 1 を返すので、1 は「0 件」として受ける。
# 2 以上は grep 自体の失敗（ファイルが読めないなど）なので、0 件と取りちがえずに止まる。
# -a は、バイナリでも「バイナリです」と省略せず、中身を文字として探す指定
count_in_out() {
  local n rc=0
  n="$(grep -a -c -F -- "$1" "${OUT}")" || rc=$?
  if (( rc > 1 )); then
    echo "エラー：実行ファイルを grep で調べられません（終了コード ${rc}）" >&2
    exit 1
  fi
  echo "${n}"
}

if [[ ! -s "${OUT}" ]]; then
  echo "エラー：実行ファイルができていません（${OUT}）" >&2
  exit 1
fi

# 入っていてはいけない文字列（ビルドした場所の絶対パス）。-trimpath が効いていれば、どれも 0 件
# Git Bash では、pwd の値（/c/Users/...）と pwd -W の値（C:/Users/...）の 2 通りの書き方があるので、両方見る。
# pwd -W は Git Bash だけの指定。Linux の bash ではエラーになる（そのときは空にして、見ない）。
# ここの `|| true` は、「pwd -W が使えない環境」を許すためだけ（失敗しても、ほかの確かめには影響しない）
ROOT_WIN="$(cd "${ROOT}" && pwd -W 2>/dev/null || true)"
START_WIN="$(cd "${START_DIR}" && pwd -W 2>/dev/null || true)"
# 作業フォルダの値は、短い（8 文字未満。/tmp・/usr など）と、実行ファイルにもともと入っている文字列と重なって
# 偽の失敗になるので見ない（長い値だけ見る。ROOT は通常ずっと長い）。固定の 2 つは短くても必ず見る
forbidden=("C:/Users/" "/home/")
for dyn in "${START_DIR}" "${ROOT}" "${ROOT_WIN}" "${START_WIN}"; do
  if (( ${#dyn} >= 8 )); then
    forbidden+=("${dyn}")
  fi
done
bad=0
for mark in "${forbidden[@]}"; do
  # 空の値（pwd -W がない環境）と、「/」だけの値（どの実行ファイルにも入っている）は見ない
  if [[ -z "${mark}" || "${mark}" == "/" ]]; then
    continue
  fi
  n="$(count_in_out "${mark}")"
  echo "「${mark}」の数：${n}"
  if (( n != 0 )); then
    echo "エラー：実行ファイルにビルドした場所のパス（${mark}）が入っています" >&2
    bad=1
  fi
done

# 画面が入っている：backend/web/index.html に書いてある assets/ の JS の名前（ビルドのたびに変わる）が 1 件以上入っている。
# grep -o は、最初の 1 件だけを使う（-m 1 は 1 行目までなので、そのあと bash で最初の行だけにする）。
# 1 件もなければ grep は終了コード 1 を返すので、`|| true` で止めず、下の「空なら止まる」で判定する
js="$(grep -o -m 1 -E 'assets/[A-Za-z0-9._-]+\.js' "${WEB_DIR}/index.html" || true)"
js="${js%%$'\n'*}"
if [[ -z "${js}" ]]; then
  echo "エラー：backend/web/index.html から assets/ の JS の名前を取れません" >&2
  exit 1
fi
# JS の名前は、埋め込んだ index.html の本文にも書いてある。assets/ が空でも index.html さえ入っていれば 1 件になる。
# 名前が「index.html の本文」と「埋め込みファイルの一覧」の 2 か所に出ることを確かめる（2 件以上）
n="$(count_in_out "${js}")"
echo "画面の目印「${js}」の数：${n}"
if (( n < 2 )); then
  echo "エラー：実行ファイルに画面の JS（${js}）が入っていません（名前の数 ${n}。2 件以上のはず）" >&2
  bad=1
fi
# さらに、JS ファイルの中身の一部（最初の行の先頭 48 バイト）も入っていることを確かめる（名前だけでは中身の有無が分からない）。
# バイト単位で切るので LC_ALL=C。短すぎる断片（24 バイト未満）だと、ほかのところと重なって素通りしうるので止める
js_file="${WEB_DIR}/${js}"
if [[ ! -s "${js_file}" ]]; then
  echo "エラー：${js_file} がありません（index.html が指す JS がコピーされていません）" >&2
  exit 1
fi
snippet="$(LC_ALL=C head -n 1 -- "${js_file}" | LC_ALL=C cut -b 1-48)"
if (( ${#snippet} < 24 )); then
  echo "エラー：${js_file} の最初の行が短すぎて、中身の確かめに使えません" >&2
  exit 1
fi
n="$(count_in_out "${snippet}")"
echo "画面の JS の中身の一部の数：${n}"
if (( n < 1 )); then
  echo "エラー：実行ファイルに画面の JS の中身が入っていません" >&2
  bad=1
fi

if (( bad != 0 )); then
  exit 1
fi

echo "== できました"
ls -l "${OUT}"
