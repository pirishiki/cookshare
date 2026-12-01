#!/usr/bin/env bash
# shellcheck disable=SC2034
# （CTX は lib.sh の fail が読む。ここから見ると「使われていない」ように見えるだけ）
# 両方の script に共通の場面：S1（ShellCheck）・S2（途中のエラーで止まる設定）・S3（表の一覧が store.go と一致）。
# run.sh から source される（lib.sh が先に読まれている）。

test_S1_shellcheck() {
  describe "S1: restore.sh・backup.sh が ShellCheck の指摘なしで通る（shellcheck がなければ SKIP）"
  if ! command -v shellcheck >/dev/null 2>&1; then
    skip "shellcheck が見つからないので S1 は飛ばした（CI の必須チェックには入れる）"
    return 0
  fi
  local f out
  for f in "$RESTORE_SH" "$BACKUP_SH"; do
    if [ ! -f "$f" ]; then
      fail "$(basename "$f") がない（まだ実装されていない）"
      continue
    fi
    if ! out="$(shellcheck "$f" 2>&1)"; then
      fail "$(basename "$f") に ShellCheck の指摘がある: $(printf '%s' "$out" | head -n 15)"
    else
      # 通ったことも確かめの 1 回に数える（数えないと、run_test が「何も確かめていない」で止める。
      # 2026-12-02、PR #49 の CI で見つかった：手元は shellcheck がなく SKIP するので、この形に気づけなかった）
      checked
    fi
  done
}

test_S2_strict_mode() {
  describe "S2: 2 つの script とも bash で、先頭で set -euo pipefail 相当（e・u・pipefail）を有効にして、黙って先へ進まない"
  local f first sets
  for f in "$RESTORE_SH" "$BACKUP_SH"; do
    CTX="$(basename "$f")"
    if [ ! -f "$f" ]; then
      fail "script がない（まだ実装されていない）"
      continue
    fi
    # 1 行目が bash の shebang
    checked
    if ! head -n 1 "$f" | grep -q -E '^#!.*bash'; then
      fail "1 行目が bash の shebang でない"
    fi
    # コメントと空行を除いた最初の行が set ... であること（それより前の命令は、設定の前に走ってしまう）
    first="$(grep -v -E '^[[:space:]]*(#|$)' "$f" | head -n 1)"
    checked
    case "$first" in
      set\ *) ;;
      *) fail "最初の命令が set ... でない（実際: $first）" ;;
    esac
    # 先頭近く（最初の 30 行）の set 行を集めて、e・u・pipefail がそろっているか見る
    sets="$(head -n 30 "$f" | grep -E '^set ' | tr '\n' ' ')"
    checked # 下の 3 つ（e・u・pipefail）
    if ! printf '%s' "$sets" | grep -q -E -- '-[a-z]*e'; then fail "set -e がない（見た行: $sets）"; fi
    if ! printf '%s' "$sets" | grep -q -E -- '-[a-z]*u'; then fail "set -u がない（見た行: $sets）"; fi
    if ! printf '%s' "$sets" | grep -q -F -- 'pipefail'; then fail "set -o pipefail がない（見た行: $sets）"; fi
  done
}

test_S3_table_list() {
  describe "S3: アプリの表の一覧が、backend/store.go の CREATE TABLE・テストの DB・2 つの script（REQUIRED_TABLES＋ADDED_LATER_TABLES）で食いちがわない"
  local from_go from_lib t f
  # 表の名前は store.go の「CREATE TABLE IF NOT EXISTS <名前>」から取る（移行用の一時の表 idempotency_keys_new は IF NOT EXISTS ではないので入らない）
  from_go="$(grep -o -E 'CREATE TABLE IF NOT EXISTS [a-z_]+' "$STORE_GO" | awk '{print $NF}' | sort | tr '\n' ' ')"
  from_lib="$(printf '%s\n' "${APP_TABLES[@]}" | sort | tr '\n' ' ')"
  assert_eq "$from_lib" "$from_go" "テストの表の一覧(lib.sh の APP_TABLES)が store.go の CREATE TABLE と一致しない。表が増減したら lib.sh・script・テストを直す"
  # テストの本物そっくりの DB も、同じ表を持つ
  new_ws
  make_db "$T/schema-check.db"
  assert_has_all_tables "$T/schema-check.db" "テストの DB"
  # 2 つの script の表の分け方（8 節の C-2）：store.go の表は、必須（REQUIRED_TABLES）か、あとから足した表
  # （ADDED_LATER_TABLES。古いバックアップには無いので必須にしない。サーバーが起動のときに作る）の、ちょうどどちらか 1 つ
  local req later both req_first=""
  for f in "$RESTORE_SH" "$BACKUP_SH"; do
    CTX="$(basename "$f")"
    if [ ! -f "$f" ]; then
      fail "script がない（まだ実装されていない）"
      continue
    fi
    if ! grep -q -E '^REQUIRED_TABLES=\(' "$f" || ! grep -q -E '^ADDED_LATER_TABLES=\(' "$f"; then
      fail "REQUIRED_TABLES=(...) と ADDED_LATER_TABLES=(...) の 2 つの一覧がない"
      continue
    fi
    req="$(script_table_list "$f" REQUIRED_TABLES)"
    later="$(script_table_list "$f" ADDED_LATER_TABLES)"
    # shellcheck disable=SC2086  # 空白で区切った一覧を、1 行ずつに分けたい
    both="$(printf '%s\n' $req $later | sed '/^$/d' | sort | tr '\n' ' ')"
    assert_eq "$both" "$from_go" "必須＋あとから足した表が、store.go の CREATE TABLE と一致しない（表を足したら、ADDED_LATER_TABLES に足す。infrastructure.md 4.5）"
    # shellcheck disable=SC2086
    if [ -n "$(printf '%s\n' $req $later | sed '/^$/d' | sort | uniq -d)" ]; then
      fail "同じ表が、必須とあとから足した表の両方にある"
    fi
    if [ -z "$req_first" ]; then
      req_first="$req|$later"
    else
      assert_eq "$req|$later" "$req_first" "restore.sh と backup.sh で、表の一覧がちがう"
    fi
  done
}
