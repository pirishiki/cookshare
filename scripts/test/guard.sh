#!/usr/bin/env bash
# run.sh の「テストが走らないまま緑になる」のを止める部品（2026-11-27。3-4 の再レビュー 2 回目）。run.sh が source で読み、
# 毎回、先に guard_selftest で部品そのものを確かめる（部品が壊れて、いつも通すようになっても緑にならないように）。

# ファイルを読み込んでよいか。構文エラーに加えて、警告が 1 行でも出たら止める
# （閉じていないヒアドキュメントは、bash -n も source も終了コード 0 で、後ろのテスト関数が黙って消える。出るのは警告だけ）
guard_loadable() { # ファイル
  local out
  out=$(bash -n "$1" 2>&1) || { printf '%s\n' "$out" >&2; return 1; }
  [ -z "$out" ] || { printf '%s\n' "$out" >&2; return 1; }
}

# 動かしたテストの件数（PASS＋FAIL＋SKIP）が、期待とちょうど同じか。少なくなる（テストが消える）のも、多くなる（数の直し忘れ）のも止める
guard_count() { # PASS FAIL SKIP 期待
  [ "$(($1 + $2 + $3))" -eq "$4" ]
}

# 部品の自己確認。作業場（引数）に悪い例のファイルを作って、止まることを確かめる
guard_selftest() { # 作業場のフォルダ
  local d="$1" ng=0
  printf 'f() {\n  :\n}\n[ 1 = 2 ] && echo x\n' > "$d/good.sh" # 最後の命令が偽でも、正しいファイルは通す
  printf 'f() {\n  if then\n}\n' > "$d/syntax.sh"
  printf 'cat <<EOF\ntest_gone() { :; }\n' > "$d/heredoc.sh"
  guard_loadable "$d/good.sh" 2>/dev/null || { echo "guard の自己確認 NG：正しいファイルを止めた" >&2; ng=1; }
  ! guard_loadable "$d/syntax.sh" 2>/dev/null || { echo "guard の自己確認 NG：構文エラーを通した" >&2; ng=1; }
  ! guard_loadable "$d/heredoc.sh" 2>/dev/null || { echo "guard の自己確認 NG：閉じていないヒアドキュメントを通した" >&2; ng=1; }
  ! guard_loadable "$d/missing.sh" 2>/dev/null || { echo "guard の自己確認 NG：ないファイルを通した" >&2; ng=1; }
  guard_count 5 1 2 8 || { echo "guard の自己確認 NG：合っている件数を止めた" >&2; ng=1; }
  ! guard_count 5 1 1 8 || { echo "guard の自己確認 NG：少ない件数を通した" >&2; ng=1; }
  ! guard_count 5 1 3 8 || { echo "guard の自己確認 NG：多い件数を通した" >&2; ng=1; }
  ! guard_count 0 0 0 8 || { echo "guard の自己確認 NG：0 件を通した" >&2; ng=1; }
  return "$ng"
}
