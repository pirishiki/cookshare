#!/usr/bin/env bash
# run.sh の「テストが走らないまま緑になる」のを止める部品（2026-11-27。3-4 の再レビュー 2 回目と、追加の再レビューの S2・S3）。
# run.sh が source で読み、毎回、先に guard_selftest で部品そのものを確かめる（部品が壊れて、いつも通すようになっても緑にならないように）。
# 止めるもの：
#   - 構文エラー・警告のあるテストのファイル（閉じていないヒアドキュメントで、後ろのテストが黙って消える）
#   - 動いた件数が、期待とちょうど同じでない
#   - 最後まで来ないまま、終了コード 0 で終わる（テストやテストのファイルの中の exit 0）
#   - 同じ名前のテストが 2 つある（あとのほうが前のほうを上書きし、前のほうが黙って消える）
#   - 前置き（run.sh が拾う test_T0・test_R など）に合わない名前のテスト（拾われず、黙って走らない）
#   - フォルダにあるのに、読み込む一覧にないテストのファイル
#   - 定義したテストと、動いたテストの名前が 1 つずつ同じでない（件数だけだと、増えた分と減った分が打ち消す）
# 見ないもの：EXIT の trap を上書きしたテストの、その中の exit 0（上書きは、そのテストのあとに run.sh が止める）。
# テストの中で、確かめの一部だけが if と fail で書かれ checked がない形（そのテストに確かめが 1 回でもあれば PASS になる）。
# 何も確かめないテストを止めるのは lib.sh の run_test（確かめの回数が 0 なら FAIL）。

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

# 最後の終了コードを決める。最後まで来ていない（印が 1 でない）のに 0 なら 1 にする。0 以外は、そのまま
guard_final_rc() { # 最後まで来たか（1 か 0） 終了コード
  if [ "$2" -eq 0 ] && [ "$1" != 1 ]; then
    echo 1
  else
    echo "$2"
  fi
}

# EXIT の trap の中身。GUARD_FINISHED が 1 でないまま 0 で終わろうとしたら、1 で終える。
# 後片づけ（GUARD_ON_EXIT_HOOK に入れた関数の名前）は、どの終わり方でも先に呼ぶ
guard_on_exit() {
  local rc=$? final
  trap - EXIT
  if [ -n "${GUARD_ON_EXIT_HOOK:-}" ]; then
    "$GUARD_ON_EXIT_HOOK"
  fi
  final="$(guard_final_rc "${GUARD_FINISHED:-0}" "$rc")"
  if [ "$final" != "$rc" ]; then
    echo "::error::テストが最後まで走らないまま、終了コード 0 で終わろうとしました（テストやテストのファイルの中に exit 0 がないか確かめる）。失敗にします" >&2
  fi
  exit "$final"
}

guard_install_exit_trap() {
  GUARD_FINISHED=0
  trap guard_on_exit EXIT
}

# ファイルの中で定義したテスト関数の名前を、字で拾って 1 行ずつ出す（並べ替えない・重ねを残す）。
# 「名前() {」「function 名前 {」「function 名前() {」の形。名前は test_ で始まるもの
guard_defined_tests() { # ファイル…
  grep -h -E '^[[:space:]]*(function[[:space:]]+)?test_[A-Za-z0-9_]+[[:space:]]*(\(\))?[[:space:]]*\{' -- "$@" |
    sed -E 's/^[[:space:]]*(function[[:space:]]+)?(test_[A-Za-z0-9_]+).*/\2/'
}

# 同じ名前が 2 回以上ないか（引数は、1 行 1 名前の文字）。あれば、その名前を出して 1
guard_no_dups() { # 名前の一覧
  local d
  d="$(printf '%s\n' "$1" | sed '/^$/d' | sort | uniq -d)"
  [ -z "$d" ] || { printf '同じ名前のテストが 2 つ以上あります：%s\n' "$d" >&2; return 1; }
}

# 全部の名前が、どれかの前置きで始まるか。合わない名前を出して 1
guard_prefix_ok() { # 名前の一覧 前置き…
  local names=$1 n p ok bad=""
  shift
  while IFS= read -r n; do
    [ -n "$n" ] || continue
    ok=0
    for p in "$@"; do
      case "$n" in "$p"*) ok=1 ;; esac
    done
    [ "$ok" = 1 ] || bad="$bad $n"
  done <<< "$names"
  [ -z "$bad" ] || { printf 'run.sh が拾わない名前のテストがあります（前置き：%s）：%s\n' "$*" "$bad" >&2; return 1; }
}

# 2 つの名前の一覧が、並べ替えて 1 つずつ同じか（重ねも数える）。ちがえば、両方を出して 1
guard_same_names() { # 一覧1 一覧2 1の名前 2の名前
  local a b
  a="$(printf '%s\n' "$1" | sed '/^$/d' | sort)"
  b="$(printf '%s\n' "$2" | sed '/^$/d' | sort)"
  [ "$a" = "$b" ] || {
    printf '%s と %s が合いません\n  %s にだけある：%s\n  %s にだけある：%s\n' "$3" "$4" \
      "$3" "$(comm -23 <(printf '%s\n' "$a") <(printf '%s\n' "$b") | tr '\n' ' ')" \
      "$4" "$(comm -13 <(printf '%s\n' "$a") <(printf '%s\n' "$b") | tr '\n' ' ')" >&2
    return 1
  }
}

# 部品の自己確認。作業場（引数）に悪い例のファイルを作って、止まることを確かめる
guard_selftest() { # 作業場のフォルダ
  local d="$1" ng=0 rc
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

  # 最後まで来ないままの exit 0（S2）。本物の trap を、別の bash で動かして確かめる
  local self="${BASH_SOURCE[0]}"
  bash -c '. "$1"; guard_install_exit_trap; exit 0' _ "$self" 2>/dev/null; rc=$?
  [ "$rc" -eq 1 ] || { echo "guard の自己確認 NG：最後まで来ない exit 0 を通した（終了コード $rc）" >&2; ng=1; }
  bash -c '. "$1"; guard_install_exit_trap; f() { exit 0; }; f; GUARD_FINISHED=1' _ "$self" 2>/dev/null; rc=$?
  [ "$rc" -eq 1 ] || { echo "guard の自己確認 NG：関数の中の exit 0 を通した（終了コード $rc）" >&2; ng=1; }
  bash -c '. "$1"; guard_install_exit_trap; GUARD_FINISHED=1; exit 0' _ "$self" 2>/dev/null; rc=$?
  [ "$rc" -eq 0 ] || { echo "guard の自己確認 NG：最後まで来た 0 を止めた（終了コード $rc）" >&2; ng=1; }
  bash -c '. "$1"; guard_install_exit_trap; exit 3' _ "$self" 2>/dev/null; rc=$?
  [ "$rc" -eq 3 ] || { echo "guard の自己確認 NG：0 以外の終了コードを変えた（終了コード $rc）" >&2; ng=1; }
  # 関数の中の $2 は、その関数の引数になるので、先に変数へ移す
  bash -c '. "$1"; hook_dir=$2; h() { echo done > "$hook_dir/hook"; }; GUARD_ON_EXIT_HOOK=h; guard_install_exit_trap; exit 0' _ "$self" "$d" 2>/dev/null
  [ -f "$d/hook" ] || { echo "guard の自己確認 NG：終わるときに後片づけを呼ばなかった" >&2; ng=1; }

  # 定義の拾い方・同じ名前・前置き・名前の突き合わせ（S3）
  printf 'test_R1_a() {\n  :\n}\nfunction test_R2_b {\n  :\n}\n  function test_B1_c() {\n  :\n}\n# test_R9_comment() {\nnot_test() {\n  :\n}\n' > "$d/defs.sh"
  [ "$(guard_defined_tests "$d/defs.sh" | tr '\n' ' ')" = "test_R1_a test_R2_b test_B1_c " ] ||
    { echo "guard の自己確認 NG：定義の拾い方がちがう（$(guard_defined_tests "$d/defs.sh" | tr '\n' ' ')）" >&2; ng=1; }
  guard_no_dups "$(printf 'test_R1\ntest_R2\n')" 2>/dev/null || { echo "guard の自己確認 NG：重ねのない名前を止めた" >&2; ng=1; }
  ! guard_no_dups "$(printf 'test_R1\ntest_R2\ntest_R1\n')" 2>/dev/null || { echo "guard の自己確認 NG：同じ名前を通した" >&2; ng=1; }
  guard_prefix_ok "$(printf 'test_R1\ntest_B2\n')" test_R test_B 2>/dev/null || { echo "guard の自己確認 NG：合う前置きを止めた" >&2; ng=1; }
  ! guard_prefix_ok "$(printf 'test_R1\ntest_X2\n')" test_R test_B 2>/dev/null || { echo "guard の自己確認 NG：合わない前置きを通した" >&2; ng=1; }
  guard_same_names "$(printf 'b\na\n')" "$(printf 'a\nb\n')" x y 2>/dev/null || { echo "guard の自己確認 NG：同じ名前の一覧を止めた" >&2; ng=1; }
  ! guard_same_names "$(printf 'a\nb\n')" "$(printf 'a\nc\n')" x y 2>/dev/null || { echo "guard の自己確認 NG：1 つ入れ替わった一覧を通した（件数は同じ）" >&2; ng=1; }
  ! guard_same_names "$(printf 'a\nb\n')" "$(printf 'a\nb\nb\n')" x y 2>/dev/null || { echo "guard の自己確認 NG：2 回走った名前を通した" >&2; ng=1; }
  ! guard_same_names "$(printf 'a\nb\n')" "$(printf 'a\n')" x y 2>/dev/null || { echo "guard の自己確認 NG：足りない一覧を通した" >&2; ng=1; }
  return "$ng"
}
