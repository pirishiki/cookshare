#!/usr/bin/env bash
# PR の説明文の、古い記述を機械で止める（gh pr edit --body-file の前に、リポジトリの直下で動かす：
#   bash scripts/check-pr-body.sh 説明文のファイル [--tests 画面のテストの件数]）。
# 説明文はリポジトリの外にあり CI は見ないので、出す前に必ず自分で動かす（CLAUDE.md 4 節の 4）。
# 確かめること（2026-11-21。説明文の一部だけを直して、古い節・古い数字が残る形が PR #39 で 3 回続いたため）：
#   1. 状態が変わりやすい言葉が残っていない：「保留」「（古い）」「古い確認待ち」「ユーザー不在のため聞けず」
#   2. 「SC1〜SCn」「SC21〜SCn」の n が、docs/screen-design-stage3.md の場面の表の最大の番号と同じ
#   3. CLAUDE.md 4 節の 1〜8 が、説明文に 1 行ずつある（「1. 」〜「8. 」で始まる行が 4 節の見出しのあとに 8 つ）
#   4. --tests を渡したとき、説明文の「N 件」（画面のテスト）がその件数と同じ
#   5. 「ユーザー確認待ち」の節が残っていない（決まったことは「ユーザーが決めたこと」に移す）
# 確かめないこと：文の意味（決めた内容が最新か）は人が読む。直したら、同じ事実が書かれたほかの場所
# （設計書・要件定義書・README・review-findings）も、語で全件 grep して揃える。
set -euo pipefail

cd "$(dirname "$0")/.."
body="${1:-}"
[ -f "$body" ] || { echo "使い方: bash scripts/check-pr-body.sh 説明文のファイル [--tests 件数]" >&2; exit 2; }
shift || true
tests=""
while [ $# -gt 0 ]; do
  case "$1" in
    --tests) tests="${2:-}"; shift 2 ;;
    *) echo "知らない引数: $1" >&2; exit 2 ;;
  esac
done

status=0
ng() { echo "NG: $1"; status=1; }
text="$(tr -d '\r' <"$body")"

# 1. 状態が変わりやすい言葉
for w in '保留' '（古い）' '古い確認待ち' 'ユーザー不在のため聞けず'; do
  if grep -n -- "$w" <<<"$text" >/dev/null; then ng "古い状態の言葉「$w」が残っている：$(grep -n -- "$w" <<<"$text" | head -3 | tr '\n' ' ')"; fi
done

# 5. 確認待ちの節
if grep -nE '^#+ .*ユーザー確認待ち' <<<"$text" >/dev/null; then
  ng "「ユーザー確認待ち」の節が残っている（決まったことは「ユーザーが決めたこと」へ）"
fi

# 2. SC の範囲
scmax="$(grep -oE '^\| *SC[0-9]+' docs/screen-design-stage3.md | tr -dc '0-9\n' | sort -n | tail -1)"
while read -r n; do
  [ -z "$n" ] && continue
  [ "$n" = "$scmax" ] || ng "SC の範囲の終わり SC$n が、場面の表の最大 SC$scmax と同じでない"
done < <(grep -oE 'SC[0-9]+〜SC[0-9]+' <<<"$text" | sed -E 's/.*〜SC//')

# 3. 4 節の 1〜8
section="$(awk '/^## CLAUDE\.md 4 節/ { on = 1; next } /^## / { on = 0 } on' <<<"$text")"
for i in 1 2 3 4 5 6 7 8; do
  grep -qE "^${i}\. " <<<"$section" || ng "CLAUDE.md 4 節の $i が説明文にない"
done

# 4. 画面のテストの件数
if [ -n "$tests" ]; then
  # 3 桁区切りのカンマを外して比べる（1,525 と 1525 は同じ）
  while read -r n; do
    [ -z "$n" ] && continue
    [ "${n//,/}" = "$tests" ] || ng "説明文の件数「$n 件」が、渡された $tests 件と同じでない"
  done < <(grep -oE '[0-9]{1,3}(,[0-9]{3})+ 件' <<<"$text" | sed -E 's/ 件//')
fi

[ "$status" = 0 ] && echo "OK: 説明文の古い記述は見つからなかった（意味の最新さは人が読む）"
exit "$status"
