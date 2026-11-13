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
    if ! head -n 1 "$f" | grep -q -E '^#!.*bash'; then
      fail "1 行目が bash の shebang でない"
    fi
    # コメントと空行を除いた最初の行が set ... であること（それより前の命令は、設定の前に走ってしまう）
    first="$(grep -v -E '^[[:space:]]*(#|$)' "$f" | head -n 1)"
    case "$first" in
      set\ *) ;;
      *) fail "最初の命令が set ... でない（実際: $first）" ;;
    esac
    # 先頭近く（最初の 30 行）の set 行を集めて、e・u・pipefail がそろっているか見る
    sets="$(head -n 30 "$f" | grep -E '^set ' | tr '\n' ' ')"
    if ! printf '%s' "$sets" | grep -q -E -- '-[a-z]*e'; then fail "set -e がない（見た行: $sets）"; fi
    if ! printf '%s' "$sets" | grep -q -E -- '-[a-z]*u'; then fail "set -u がない（見た行: $sets）"; fi
    if ! printf '%s' "$sets" | grep -q -F -- 'pipefail'; then fail "set -o pipefail がない（見た行: $sets）"; fi
  done
}

test_S3_table_list() {
  describe "S3: アプリの表 8 つの一覧が、backend/store.go の CREATE TABLE・テストの DB・2 つの script で食いちがわない"
  local from_go from_lib t f
  # 表の名前は store.go の「CREATE TABLE IF NOT EXISTS <名前>」から取る（移行用の一時の表 idempotency_keys_new は IF NOT EXISTS ではないので入らない）
  from_go="$(grep -o -E 'CREATE TABLE IF NOT EXISTS [a-z_]+' "$STORE_GO" | awk '{print $NF}' | sort | tr '\n' ' ')"
  from_lib="$(printf '%s\n' "${APP_TABLES[@]}" | sort | tr '\n' ' ')"
  assert_eq "$from_lib" "$from_go" "テストの表の一覧(lib.sh の APP_TABLES)が store.go の CREATE TABLE と一致しない。表が増減したら lib.sh・script・テストを直す"
  # テストの本物そっくりの DB も、同じ表を持つ
  new_ws
  make_db "$T/schema-check.db"
  assert_has_all_tables "$T/schema-check.db" "テストの DB"
  # 2 つの script の中に、store.go の表がすべて書かれている（足し忘れの検知）
  for f in "$RESTORE_SH" "$BACKUP_SH"; do
    CTX="$(basename "$f")"
    if [ ! -f "$f" ]; then
      fail "script がない（まだ実装されていない）"
      continue
    fi
    for t in $from_go; do
      if ! grep -q -w -- "$t" "$f"; then
        fail "script の表の一覧に store.go の表「$t」がない"
      fi
    done
  done
}
