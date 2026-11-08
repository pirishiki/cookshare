package main

import (
	"database/sql"
	"fmt"
	"strings"

	// 先頭の _ は「この部品は、名前を直接使わず、読み込むだけ（SQLite の接続方法を登録する）」の印
	_ "modernc.org/sqlite"
)

// Store はデータベースの入れ物。SQL は、このファイルと auth.go・recipes.go にまとめる
type Store struct {
	db *sql.DB
}

// 表の作り方。IF NOT EXISTS なので、起動のたびに動かしても、すでにある表を壊さない
const schema = `
CREATE TABLE IF NOT EXISTS users (
	id             INTEGER PRIMARY KEY AUTOINCREMENT,
	email          TEXT NOT NULL UNIQUE,
	password_hash  TEXT NOT NULL,
	username       TEXT NOT NULL,
	username_lower TEXT NOT NULL UNIQUE,
	display_name   TEXT NOT NULL,
	created_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS refresh_tokens (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	token_hash TEXT NOT NULL UNIQUE,
	revoked    INTEGER NOT NULL DEFAULT 0,
	expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS revoked_tokens (
	jti        TEXT PRIMARY KEY,
	expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (
	email        TEXT PRIMARY KEY,
	failed_count INTEGER NOT NULL,
	locked_until TEXT,
	updated_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS recipes (
	id              INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	title           TEXT NOT NULL,
	description     TEXT NOT NULL DEFAULT '',
	cooking_minutes INTEGER,
	servings        INTEGER,
	created_at      TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS recipe_ingredients (
	id        INTEGER PRIMARY KEY AUTOINCREMENT,
	recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	position  INTEGER NOT NULL,
	name      TEXT NOT NULL,
	amount    TEXT NOT NULL DEFAULT '',
	UNIQUE (recipe_id, position)
);
CREATE TABLE IF NOT EXISTS recipe_steps (
	id        INTEGER PRIMARY KEY AUTOINCREMENT,
	recipe_id INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	position  INTEGER NOT NULL,
	body      TEXT NOT NULL,
	UNIQUE (recipe_id, position)
);
CREATE TABLE IF NOT EXISTS idempotency_keys (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	key        TEXT NOT NULL,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, key)
);
`

// OpenStore はデータベースを開き、表がなければ作る。
// dsn は接続先の文字列。ファイルの場所のほか、待ち時間などの設定を渡せる
func OpenStore(dsn string) (*Store, error) {
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("データベースを開けません: %w", err)
	}
	// SQLite は「同時に書けるのは 1 つだけ」。接続を 1 本にして、
	// 2 つの保存が重なったときの「database is locked」エラーを防ぐ（順番に処理される）。
	// 注意：トランザクションを開いている間は、ほかの処理がその接続を待つ。
	// トランザクションの中で、別の db.Query を呼ぶと止まってしまう（デッドロック）ので、中では tx だけを使う
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("表を作れません: %w", err)
	}
	return &Store{db: db}, nil
}

// DB は、テストが中身を確かめるための入口
func (s *Store) DB() *sql.DB { return s.db }

// Close はデータベースを閉じる
func (s *Store) Close() error { return s.db.Close() }

// isUniqueViolation は、ユニーク制約に断られたエラーで、列の名前が column をふくむか調べる
func isUniqueViolation(err error, column string) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "UNIQUE constraint failed") && strings.Contains(msg, column)
}
