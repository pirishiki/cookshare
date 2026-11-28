package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	// 先頭の _ は「この部品は、名前を直接使わず、読み込むだけ（SQLite の接続方法を登録する）」の印
	_ "modernc.org/sqlite"
)

// Store はデータベースの入れ物。SQL は、このファイルと auth.go・recipes.go にまとめる
type Store struct {
	db *sql.DB

	// テスト用の足場：本番では nil。nil でなければ、本物の DB を閉じるのに成功したときだけ呼び、その戻り値を Close の結果にする。
	// 本物の Close が失敗したら hook は呼ばない（失敗を hook の nil で上書きして消さないため）。
	// sql.DB の Close を確実に失敗させる方法がないので、「DB を閉じられない」ときのログをテストするために使う
	closeHook func() error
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
	created_at      TEXT NOT NULL,
	updated_at      TEXT NOT NULL DEFAULT '',
	version         INTEGER NOT NULL DEFAULT 1,
	parent_recipe_id INTEGER,
	root_recipe_id   INTEGER,
	generation       INTEGER NOT NULL DEFAULT 0,
	base_snapshot    TEXT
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
CREATE TABLE IF NOT EXISTS idempotency_keys ` + idempotencyKeysColumns + `;
`

// アレンジ（第 2 段階）で recipes に足した 4 列（docs/api-design-arrange.md 2.1 節）。
// 新しい DB は schema の CREATE TABLE で作り、前の形の DB は migrate が ALTER TABLE で足す（どちらも同じ型・既定値）。
// 親・元の番号には REFERENCES を付けない（親が削除されても子は残す。D2）。
// generation は既定 0 にして、前の版のバイナリ（この列を書かない INSERT）でも通るようにする
var arrangeColumns = []struct{ name, def string }{
	{"parent_recipe_id", "INTEGER"},
	{"root_recipe_id", "INTEGER"},
	{"generation", "INTEGER NOT NULL DEFAULT 0"},
	{"base_snapshot", "TEXT"},
}

// 削除の記録（docs/api-design-arrange.md 2.6 節）。番号・元の番号・世代だけを持ち、レシピの中身は入れない。
// schema ではなく migrate の中（1 つのトランザクション）で作る：移行が途中で失敗したとき、この表も残さないため（MG3）。
// scripts/test の S3 は、このファイルの「CREATE TABLE IF NOT EXISTS <名前>」から表の一覧を取るので、この書き方を変えない
const deletedRecipesTable = `CREATE TABLE IF NOT EXISTS deleted_recipes (
	id             INTEGER PRIMARY KEY,
	root_recipe_id INTEGER NOT NULL,
	generation     INTEGER NOT NULL
)`

// 削除の記録を書くトリガー（docs/api-design-arrange.md 2.6 節）。recipes の行が消える直前に、同じ文（同じトランザクション）の中で 1 行書く。
// アプリの削除の道だけで書くと、古い版のバイナリの削除・利用者の削除の CASCADE・手作業の DELETE で記録が残らず、
// その番号を親にした投稿が「元のレシピだった」扱いになって、本当の家族から外れ、世代の上限もこえられてしまうため（PR 前レビューの指摘 1）。
// 元の番号は arrangeRow.effectiveRoot と同じ決め方（親なし・親が自分なら自分、元の番号が NULL の子は親）。
// 同じ番号がすでにあれば置きかえる（INSERT OR REPLACE。手で DB を直した場合などに、削除を失敗させない）。
// 記録の書き込みが失敗すれば、DELETE の文ごと失敗し、レシピも消えない
const deletedRecipesTrigger = `CREATE TRIGGER IF NOT EXISTS recipes_record_deletion
	BEFORE DELETE ON recipes
	BEGIN
		INSERT OR REPLACE INTO deleted_recipes (id, root_recipe_id, generation) VALUES (
			OLD.id,
			CASE
				WHEN OLD.parent_recipe_id IS NULL OR OLD.parent_recipe_id = OLD.id THEN OLD.id
				WHEN OLD.root_recipe_id IS NOT NULL THEN OLD.root_recipe_id
				ELSE OLD.parent_recipe_id
			END,
			OLD.generation);
	END`

// 投稿の速さ（L3）の記録（docs/api-design-limits.md の「数え方と記録」）。レシピを保存したトランザクションの中で 1 行足し、
// レシピを削除しても消さない（作って消すを繰り返しても、1 時間の数が戻らない）。古い行は Cleanup が消す。
// user_id に REFERENCES を付けない：記録は 1 時間で消える数えるための行で、利用者の行とつなぐ必要がない。
// deleted_recipes と同じく、schema ではなく migrate の中（1 つのトランザクション）で作る（移行が途中で失敗したとき、表も残さない）。
// scripts/test の S3 が「CREATE TABLE IF NOT EXISTS <名前>」から表の一覧を取るので、この書き方を変えない
const postLogTable = `CREATE TABLE IF NOT EXISTS post_log (
	user_id    INTEGER NOT NULL,
	created_at TEXT NOT NULL
)`

// 第 3 段階の表（docs/api-design-stage3.md の 2 節。使う側は cooks.go・tips.go）。migrate の 1 つのトランザクションの中で作る。
// 表の一覧は scripts の ADDED_LATER_TABLES・scripts/test/lib.sh にも書く。
// scripts/test の S3 が store.go の「CREATE TABLE IF NOT EXISTS <名前>」から表の一覧を取るので、表の定義はこのファイルに置き、この書き方を変えない。
// cooks・cook_keys の recipe_id・cook_id には外部キーを付けない（レシピを消しても本人の記録を残す・消した記録を番号札で生き返らせない。9 節）
const (
	cooksTable = `CREATE TABLE IF NOT EXISTS cooks (
	id           INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id    INTEGER NOT NULL,
	recipe_title TEXT NOT NULL,
	result       TEXT NOT NULL CHECK (result IN ('good', 'fail')),
	reasons      TEXT NOT NULL DEFAULT '',
	note         TEXT NOT NULL DEFAULT '',
	dismissed_at TEXT,
	created_at   TEXT NOT NULL
)`
	cookKeysTable = `CREATE TABLE IF NOT EXISTS cook_keys (
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	key     TEXT NOT NULL,
	cook_id INTEGER NOT NULL,
	PRIMARY KEY (user_id, key)
)`
	tipsTable = `CREATE TABLE IF NOT EXISTS tips (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	cook_id    INTEGER NOT NULL UNIQUE REFERENCES cooks(id) ON DELETE CASCADE,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	body       TEXT NOT NULL,
	created_at TEXT NOT NULL
)`
	writeLogTable = `CREATE TABLE IF NOT EXISTS write_log (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	user_id    INTEGER NOT NULL,
	kind       TEXT NOT NULL,
	created_at TEXT NOT NULL
)`
	// 「なるほど」（3-2。docs/api-design-stage3.md の 2 節・4 節）。1 人 1 回を複合の主キーで守る（2 回押し・2 つのタブでも 1 行）。
	// 番号（id）は持たない（戻しで番号を進める表にも入らない。12 節）。
	// コツ・利用者が消えたら行も消える（ON DELETE CASCADE。コツは記録・レシピの削除でも CASCADE で消えるので、9 節の「tip_thanks も消える」はここで守る）
	tipThanksTable = `CREATE TABLE IF NOT EXISTS tip_thanks (
	tip_id  INTEGER NOT NULL REFERENCES tips(id) ON DELETE CASCADE,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	PRIMARY KEY (tip_id, user_id)
)`
	// リベンジ版（3-2 の PR ②。docs/api-design-stage3.md の 2 節の表・3 節「リベンジ版」）。このレシピ（recipe_id）は、この失敗の記録（cook_id）へのリベンジ版。
	// 1 レシピに 1 行（recipe_id が主キー）。同じ記録に何本作ってもよいので cook_id は一意にしない。
	// 外部キーは付けない：レシピ・記録を消しても行を残す（V が消えても物語は残る・記録が消えたら物語は成立しない。9 節）。
	// 番号（id）は持たない（戻しで番号を進める表にも入らない。12 節）
	revengeLinksTable = `CREATE TABLE IF NOT EXISTS revenge_links (
	recipe_id INTEGER PRIMARY KEY,
	cook_id   INTEGER NOT NULL
)`
	// 作りたい・定番（3-3 の PR ①。docs/api-design-stage3.md の 2 節の表・5 節「定番・作りたいの決まり」）。1 人 1 回を複合の主キー
	// (user_id, recipe_id) で守る（2 回押し・2 つのタブでも 1 行）。番号（id）は持たない（戻しで番号を進める表にも入らない。12 節）。
	// 利用者・レシピが消えたら行も消える（ON DELETE CASCADE。レシピの削除は 9 節のとおり）
	wantsTable = `CREATE TABLE IF NOT EXISTS wants (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, recipe_id)
)`
	staplesTable = `CREATE TABLE IF NOT EXISTS staples (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, recipe_id)
)`
	// お気に入り（3-4。docs/api-design-stage3.md の 2 節の表・6 節）。作りたい・定番と同じ作り（1 人 1 回を複合の主キーで守る・
	// 番号を持たない・利用者とレシピが消えたら行も消える）
	favoritesTable = `CREATE TABLE IF NOT EXISTS favorites (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, recipe_id)
)`
	// コメント（3-4）。番号は画面の「消す」と読み進めの目印に出るので AUTOINCREMENT（使い回さない。戻しで番号を進める表。12 節）。
	// 利用者・レシピが消えたら行も消える（9 節）
	commentsTable = `CREATE TABLE IF NOT EXISTS comments (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	recipe_id  INTEGER NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	body       TEXT NOT NULL,
	created_at TEXT NOT NULL
)`
	// コメントの番号札。comment_id には外部キーを付けない（消したコメントを同じ番号札で生き返らせないため、行を残す。Cleanup でも消さない）
	commentKeysTable = `CREATE TABLE IF NOT EXISTS comment_keys (
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	key        TEXT NOT NULL,
	comment_id INTEGER NOT NULL,
	PRIMARY KEY (user_id, key)
)`
	// フォロー（3-6。docs/api-design-stage3.md の 2 節・7 節）。1 人 1 回を複合の主キーで守る（2 回押し・2 つのタブでも 1 行）。
	// 自分自身は CHECK で入らない（API を通さず入れても失敗する）。番号（id）は持たない（戻しで番号を進める表に入らない。12 節）。
	// どちらの人が消えても行が消える（9 節。数はそのつど数えるので、自動で正しくなる）
	followsTable = `CREATE TABLE IF NOT EXISTS follows (
	follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	followee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	created_at  TEXT NOT NULL,
	PRIMARY KEY (follower_id, followee_id),
	CHECK (follower_id <> followee_id)
)`
	// 写真（3-5。docs/photo-design.md の 2 節）。1 つのレシピに 1 枚（recipe_id が一意）。画像のバイトは入れない（置き場に置く）。
	// 利用者・レシピが消えたら行も消える（ON DELETE CASCADE。置き場の物は、掃除が 24 時間後に消す＝P10）。
	// 番号（id）は外に出さない（返事は url・縦横だけ）ので AUTOINCREMENT にしない（戻しで番号を進める表に入らない。12 節）
	photosTable = `CREATE TABLE IF NOT EXISTS photos (
	id           INTEGER PRIMARY KEY,
	user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id    INTEGER NOT NULL UNIQUE REFERENCES recipes(id) ON DELETE CASCADE,
	key          TEXT NOT NULL,
	bytes        INTEGER NOT NULL,
	width        INTEGER NOT NULL,
	height       INTEGER NOT NULL,
	content_type TEXT NOT NULL,
	created_at   TEXT NOT NULL
)`
	// 写真の道の番号札（docs/photo-design.md の 4 節の 4）。最初の返事の photo を photo_json に持つ。(user_id, key) で 1 行。
	// recipe_id には外部キーを付けない（idempotency_keys と同じ：レシピを消しても札の行は残る）。期限は idempotencyKeyTTL（Cleanup が消す）
	photoKeysTable = `CREATE TABLE IF NOT EXISTS photo_keys (
	key        TEXT NOT NULL,
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	recipe_id  INTEGER NOT NULL,
	photo_json TEXT NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, key)
)`
)

// cookTableSteps は、migrate が作る表と索引（数える問い合わせを、表を全部読まずに答えるための索引つき）
var cookTableSteps = []string{
	cooksTable,
	"CREATE INDEX IF NOT EXISTS cooks_recipe_result ON cooks (recipe_id, result, user_id)",
	"CREATE INDEX IF NOT EXISTS cooks_user_recipe ON cooks (user_id, recipe_id, id)",
	// 3-3：リベンジ待ち（mine.go の waitingWalkQuery）が、自分の fail の記録を番号の大きい順に、並べ直さず・表を読まずにたどる索引
	// （result='fail' の行だけの部分索引。recipe_id と dismissed_at まで入れて、「外されていないか」を索引の中で見る。
	// good の行は入らないので、good の記録を足すときの書き込みは増えない。測った数は docs/api-design-stage3.md の 4 節の「速さ（測った数）」の箇条）
	"CREATE INDEX IF NOT EXISTS cooks_user_fail_id ON cooks (user_id, id, recipe_id, dismissed_at) WHERE result = 'fail'",
	cookKeysTable,
	// 3-2：届いたこと（tips.go の receivedAllQuery・receivedOneQuery）が、レシピごとの新しい good を番号の順に、
	// 表を読まずに索引だけで引く索引（user_id まで入れて、ほかの人の記録かを索引の中で見る。測った数は docs/api-design-stage3.md の 4 節の「速さ（測った数）」の箇条）
	"CREATE INDEX IF NOT EXISTS cooks_recipe_good_id ON cooks (recipe_id, result, id, user_id)",
	tipsTable,
	// 3-2：コツの一覧（レシピごと）を、表を全部読まずに引く索引。レシピの削除の CASCADE もこれで引く
	"CREATE INDEX IF NOT EXISTS tips_recipe_id ON tips (recipe_id, id)",
	// tip_thanks は write_log の索引より前に作る（移行の最後の文が失敗したときも、tip_thanks が残らないことを TP22 が確かめられるように）
	// user_id だけの索引は付けない：利用者を消す機能はなく（手で消したときの CASCADE が表を全部読むだけ）、
	// 索引があると、コツ・レシピの削除で消すなるほどの行ごとに索引も直すので、削除がかえって遅くなる（測った数は docs/api-design-stage3.md の 2 節の「索引」の箇条）
	tipThanksTable,
	// 3-2 の PR ②：物語（GET /api/me/stories）は、自分の fail の記録から revenge_links を cook_id で引く（表を全部読まない。
	// 測った数は docs/api-design-stage3.md の 4 節の「速さ（測った数）」の箇条）。write_log の索引より前に作る（tip_thanks と同じ理由）
	revengeLinksTable,
	"CREATE INDEX IF NOT EXISTS revenge_links_cook_id ON revenge_links (cook_id)",
	// 3-3 の PR ①：作りたい・定番。write_log の索引より前に作る（途中で失敗したとき、この 2 表も残らないことを MR20 が確かめられるように）。
	// 索引は 2 種類（5 節の「索引」の箇条）：recipe_id の索引（レシピを消すときの ON DELETE CASCADE が表全体を読まないため。主キーは
	// user_id が先頭なので recipe_id では引けない）と、一覧の並び用 (user_id, created_at, recipe_id)（付けた日時の新しい順・同じ秒は番号の大きい順を、並べ直さず引く）
	wantsTable,
	"CREATE INDEX IF NOT EXISTS wants_recipe_id ON wants (recipe_id)",
	"CREATE INDEX IF NOT EXISTS wants_user_created ON wants (user_id, created_at, recipe_id)",
	staplesTable,
	"CREATE INDEX IF NOT EXISTS staples_recipe_id ON staples (recipe_id)",
	"CREATE INDEX IF NOT EXISTS staples_user_created ON staples (user_id, created_at, recipe_id)",
	// 3-5：写真。write_log の索引より前に作る（移行の最後の文が失敗したとき、この 2 表も残らないように）。
	// photos_user_id は 1 人の枚数（P14）を表を全部読まずに数える索引（recipe_id は UNIQUE の索引で引く。
	// key は、ランダム 128 ビットで重ならないので UNIQUE にしない。掃除はキーを全部読むので索引は要らない）
	photosTable,
	"CREATE INDEX IF NOT EXISTS photos_user_id ON photos (user_id)",
	photoKeysTable,
	// 3-4：お気に入り・コメント。write_log の索引より前に作る（途中で失敗したとき、この 3 表も残らないように）。
	// favorites_recipe_id は、カードごとの数とレシピの削除の CASCADE、favorites_user_created は自分の一覧の並び、
	// comments_recipe_id は、レシピごとの一覧（番号の順）・1,000 件の数え・CASCADE を、表を全部読まずに引く
	favoritesTable,
	"CREATE INDEX IF NOT EXISTS favorites_recipe_id ON favorites (recipe_id)",
	"CREATE INDEX IF NOT EXISTS favorites_user_created ON favorites (user_id, created_at, recipe_id)",
	commentsTable,
	"CREATE INDEX IF NOT EXISTS comments_recipe_id ON comments (recipe_id, id)",
	commentKeysTable,
	// 3-6：フォロー。write_log の索引より前に作る（途中で失敗したとき、この表も残らないように）。
	// follows_followee_created はフォロワーの一覧・数、follows_follower_created はフォロー中の一覧（数は主キーの範囲で数える）
	followsTable,
	"CREATE INDEX IF NOT EXISTS follows_followee_created ON follows (followee_id, created_at, follower_id)",
	"CREATE INDEX IF NOT EXISTS follows_follower_created ON follows (follower_id, created_at, followee_id)",
	writeLogTable,
	"CREATE INDEX IF NOT EXISTS write_log_user_kind_created ON write_log (user_id, kind, created_at)",
}

// 番号札の表の列。recipe_id は、レシピとつながりを持たせない（REFERENCES をつけない）。
// レシピを消しても番号札の行は残し、同じ番号札の送り直しを 404 にするため（消したものを黙って作り直さない）。
// recipes の id は AUTOINCREMENT で使い回さないので、残った recipe_id が別のレシピを指すことはない
const idempotencyKeysColumns = `(
	user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	key        TEXT NOT NULL,
	recipe_id  INTEGER NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (user_id, key)
)`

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
	if err := migrate(db); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("表を新しい形にできません: %w", err)
	}
	return &Store{db: db}, nil
}

// migrate は、前の形で作られた DB を、いまの形にそろえる。何回動かしても同じ結果になる。
//   - recipes に updated_at・version がなければ足す（すでにある行は updated_at＝created_at、version＝1）
//   - idempotency_keys の recipe_id が recipes につながっていたら（消すと番号札の行まで消える形）、
//     つながりのない形に作り直す（行はそのまま移す）
//   - 更新順の一覧のための索引を作る
//   - アレンジの 4 列（parent_recipe_id・root_recipe_id・generation・base_snapshot）がなければ足し、
//     その索引 2 つと、削除の記録の表 deleted_recipes と、記録を書くトリガー recipes_record_deletion を作る
//   - 作成数の上限の記録の表 post_log と、上限を数えるための索引 3 つを作る
//
// 全部を 1 つのトランザクションで行う（途中で失敗したら、元の形のまま）。
// 2 つのプロセスが同時に起動しても、片方が「列がない」と見たあとに、もう片方が先に足して失敗、とならないように、
// 始めから書きこみの権利を取る（BEGIN IMMEDIATE。もう片方は busy_timeout の間待ってから、足し済みの形を見る）
func migrate(db *sql.DB) (err error) {
	ctx := context.Background()
	// 接続は 1 本だけなので、その 1 本を借りて、BEGIN から COMMIT まで同じ接続で流す
	conn, err := db.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			_, _ = conn.ExecContext(ctx, "ROLLBACK") // 途中で失敗したら、全部なかったことにする
		}
	}()

	cols, err := tableColumns(ctx, conn, "recipes")
	if err != nil {
		return err
	}
	if !cols["updated_at"] {
		// NOT NULL の列を足すには既定値が要るので、いったん '' で足して、すぐ created_at を入れる
		// （同じトランザクションの中なので、'' の行が外から見えることはない）
		if _, err := conn.ExecContext(ctx, "ALTER TABLE recipes ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''"); err != nil {
			return err
		}
		if _, err := conn.ExecContext(ctx, "UPDATE recipes SET updated_at = created_at"); err != nil {
			return err
		}
	}
	// 毎回の起動で、updated_at が既定値 '' のまま残っている行を直す。
	// 移行のあとに、前の版のバイナリ（updated_at を書かない INSERT）が投稿すると、'' の行ができる。
	// '' のままだと、更新順の一覧が読めず（500）、詳細の updatedAt も空になる
	if _, err := conn.ExecContext(ctx, "UPDATE recipes SET updated_at = created_at WHERE updated_at = ''"); err != nil {
		return err
	}
	// さらに、これ以降に前の版が入れる行も、入れた時点で直す（次の起動を待たない）。
	// 今の版は updated_at を必ず書くので、このトリガーは動かない
	if _, err := conn.ExecContext(ctx, `CREATE TRIGGER IF NOT EXISTS recipes_fix_empty_updated_at
		AFTER INSERT ON recipes WHEN NEW.updated_at = ''
		BEGIN
			UPDATE recipes SET updated_at = NEW.created_at WHERE id = NEW.id;
		END`); err != nil {
		return err
	}
	if !cols["version"] {
		// 既定値 1 で足すので、すでにある行は全部 version＝1 になる
		if _, err := conn.ExecContext(ctx, "ALTER TABLE recipes ADD COLUMN version INTEGER NOT NULL DEFAULT 1"); err != nil {
			return err
		}
	}

	linked, err := referencesTable(ctx, conn, "idempotency_keys", "recipes")
	if err != nil {
		return err
	}
	if linked {
		// SQLite は、列のつながり（REFERENCES）だけを外す ALTER がないので、表を作り直す。
		// 新しい表を作る → 行を全部写す → 古い表を消す → 新しい表の名前を変える。
		// idempotency_keys はほかの表から指されていないので、古い表を消しても、ほかの行は消えない
		steps := []string{
			"CREATE TABLE idempotency_keys_new " + idempotencyKeysColumns,
			"INSERT INTO idempotency_keys_new (user_id, key, recipe_id, created_at) SELECT user_id, key, recipe_id, created_at FROM idempotency_keys",
			"DROP TABLE idempotency_keys",
			"ALTER TABLE idempotency_keys_new RENAME TO idempotency_keys",
		}
		for _, q := range steps {
			if _, err := conn.ExecContext(ctx, q); err != nil {
				return err
			}
		}
	}

	// 更新順の一覧（updated_at の新しい順、同じ秒は id の大きい順）を、表を全部読まずに引けるように
	if _, err := conn.ExecContext(ctx, "CREATE INDEX IF NOT EXISTS recipes_updated_id ON recipes (updated_at, id)"); err != nil {
		return err
	}

	// アレンジの 4 列（docs/api-design-arrange.md 8 節）。既存の行は、親・元・写しが NULL、世代が 0（＝みんな元のレシピ）。
	// 列を足したあとでないと索引を作れないので、索引はこのあと
	for _, c := range arrangeColumns {
		if cols[c.name] {
			continue
		}
		if _, err := conn.ExecContext(ctx, "ALTER TABLE recipes ADD COLUMN "+c.name+" "+c.def); err != nil {
			return err
		}
	}
	// 家系図・家族の数（root_recipe_id）と、子の数（parent_recipe_id）を、表を全部読まずに数えるための索引
	if _, err := conn.ExecContext(ctx, "CREATE INDEX IF NOT EXISTS recipes_root_id ON recipes (root_recipe_id, generation, id)"); err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, "CREATE INDEX IF NOT EXISTS recipes_parent_id ON recipes (parent_recipe_id, id)"); err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, deletedRecipesTable); err != nil {
		return err
	}
	// 削除の記録は、DB のトリガーで書く（どの道で消しても残す。古い版のバイナリの削除・利用者の削除の CASCADE・手作業の DELETE も）
	if _, err := conn.ExecContext(ctx, deletedRecipesTrigger); err != nil {
		return err
	}

	// 作成数の上限（docs/api-design-limits.md）。前の版の DB では post_log が空から始まる（移行より前の投稿は数えない。最大 1 時間ぶんの甘さ）。
	//   - post_log と、その人の 1 時間の数を表を全部読まずに数える索引 post_log_user_created
	//   - L2（1 人のレシピ数）を数える索引 recipes_user_id、L4（1 時間の登録数）を数える索引 users_created_at
	//     （どちらも、投稿・登録のたびにトランザクションの中で数えるので、行が増えても全部を読まないように）
	limitSteps := []string{
		postLogTable,
		"CREATE INDEX IF NOT EXISTS post_log_user_created ON post_log (user_id, created_at)",
		"CREATE INDEX IF NOT EXISTS recipes_user_id ON recipes (user_id)",
		"CREATE INDEX IF NOT EXISTS users_created_at ON users (created_at)",
	}
	for _, q := range limitSteps {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			return err
		}
	}

	// 第 3 段階の表（3-1 の cooks・cook_keys・tips・write_log と、3-2 の tip_thanks・revenge_links。docs/api-design-stage3.md の 2 節）。同じトランザクションの中で作る
	for _, q := range cookTableSteps {
		if _, err := conn.ExecContext(ctx, q); err != nil {
			return err
		}
	}

	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		return err
	}
	committed = true
	return nil
}

// tableColumns は、表の列の名前の集まりを返す
func tableColumns(ctx context.Context, conn *sql.Conn, table string) (map[string]bool, error) {
	rows, err := conn.QueryContext(ctx, "SELECT name FROM pragma_table_info(?)", table)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols := map[string]bool{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		cols[name] = true
	}
	return cols, rows.Err()
}

// referencesTable は、表 table に、表 parent を指すつながり（REFERENCES）があるか調べる
func referencesTable(ctx context.Context, conn *sql.Conn, table, parent string) (bool, error) {
	var n int
	err := conn.QueryRowContext(ctx,
		"SELECT COUNT(*) FROM pragma_foreign_key_list(?) WHERE \"table\" = ? COLLATE NOCASE", table, parent).Scan(&n)
	return n > 0, err
}

// DB は、テストが中身を確かめるための入口
func (s *Store) DB() *sql.DB { return s.db }

// CheckReadable は、生きているかの確認（/api/healthz）のために、アプリの表（users）を 1 件だけ読む。
// SELECT 1 では DB のファイルや表が壊れていても通ってしまうので、本物の表を読む（docs/scenarios-web.md の A8）。
// 書き込まない・トランザクションを開かない。ただし接続は 1 本（SetMaxOpenConns(1)）なので、
// 本物の要求が接続を使っているあいだは待つ。呼ぶ側の待ちの上限（healthzTimeout＝8 秒）は busy_timeout（5 秒）より長いので、
// 本物の要求が通せるあいだは healthz も成功する。
// 行が 0 件（まだだれも登録していない）は、読めたので成功
func (s *Store) CheckReadable(ctx context.Context) error {
	var id int64
	err := s.db.QueryRowContext(ctx, "SELECT id FROM users LIMIT 1").Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	return err
}

// Close はデータベースを閉じる
func (s *Store) Close() error {
	err := s.db.Close()
	// 本物の失敗を消さない：hook は、本物の Close が成功したときだけ呼ぶ
	if err == nil && s.closeHook != nil {
		err = s.closeHook()
	}
	return err
}

// isUniqueViolation は、ユニーク制約に断られたエラーで、列の名前が column をふくむか調べる
func isUniqueViolation(err error, column string) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "UNIQUE constraint failed") && strings.Contains(msg, column)
}
