package main

// 壊れた入力の一括テスト（機械の仕組み 2。決まりの本体は docs/scenarios-broken-inputs.md）。
//
// 全部の道（下の bsRoutes）に、「入れる場所」×「壊れ方」の全マスを流して、次の 4 つを確かめる。
//
//	E1  5xx にならない（panic も 500 も許さない）。入力を断る場所では 4xx
//	E2  400 以上の返事は、JSON で code がある（英語の text/plain にならない）
//	E3  何も保存されない（番号の進み sqlite_sequence を含む全部の表が、前と同じ。login_attempts は、ログインの道だけ見ない）。
//	    設計で受け入れたマスは、壊れた字が保存されていないことを確かめる
//	E4  ログに ERROR・panic・JSON でない行が出ない。全員のパスワード・札がログに出ない
//
// 状態番号は 4xx であればよい（400 か 404 かなどの食いちがいは、道ごとの既存のテストが見る。ユーザー決定 A、2026-11-21）。
// 「受け入れてよい」は、道・欄の名前・値の組で 1 つずつ宣言する（bsNullOK など）。
// 表にない道がソースに増えたら落ちる（TestBrokenSweep_RoutesMatchSource）。

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
	"unicode/utf8"
)

// ---------------------------------------------------------------------------
// 入れる場所・壊れ方
// ---------------------------------------------------------------------------

type bsPlace string

const (
	plBody  bsPlace = "本文全体"
	plField bsPlace = "本文の欄の値"
	plPath  bsPlace = "URL のパス"
	plQuery bsPlace = "?の値"
	plKey   bsPlace = "Idempotency-Key"
	plAuth  bsPlace = "Authorization"
	plCT    bsPlace = "Content-Type"
	// plMethod は、決まっていない・使わないメソッド（HEAD・OPTIONS・PATCH・TRACE・知らない名前）。
	// POST・PUT・DELETE は、同じ道の本物の道になることがあり、成功して状態が変わるので入れない
	plMethod bsPlace = "メソッド"
)

// bsMode は、その場所に壊れた値を入れたときの期待。
type bsMode int

const (
	modeReject bsMode = iota // 断る（4xx）
	modeIgnore               // その道は読まない（GET だけ流す。5xx・形・保存・ログだけ確かめる）
)

// bsRoute は、1 つの道（メソッド込み）。
type bsRoute struct {
	name   string
	method string
	// tmpl は道。{id} が番号の場所（idOf が "r" ならレシピ、"c" なら記録、"t" ならコツの番号に置きかえる）
	tmpl string
	idOf string
	// source は、この道がソースに現れる "/api/…" の文字列（TestBrokenSweep_RoutesMatchSource の突き合わせ用）
	source []string
	// body は、正しい本文（nil なら本文を読まない道）
	body func(c *bsCtx) map[string]any
	// multipart は、JSON でない正しい本文（写真の道。3-5）。本文・Content-Type を返す。JSON の本文を壊す場所（plBody・plField・plCT）は
	// 流さない（body が nil なので bsCells が飛ばす）。壊れた multipart・形式・大きさは photos_input_test.go と全マスの表（photos_matrix_test.go）が見る
	multipart func(c *bsCtx) (body, ctype string)
	// user は札の持ち主（"A"・"B"・"C"。空なら札なし）。readsAuth が true なら、札の確認がある道
	user      string
	readsAuth bool
	keyed     bool     // Idempotency-Key を読む
	queries   []string // 値を読む ? の名前
	// tolerant が空でなければ、この道の文字の欄は、文字でない値・NUL を含む文字でも、ちょうど 204 になる（理由）。
	// null・空の文字・本文の中の壊れた字（読めない並び・対でないサロゲート）は 400
	tolerant string
	// want は、正しい入力のときの状態番号
	want int
}

// bsCtx は、1 つの環境（A＝レシピの作者、B＝作ってみたを書く人、C＝リフレッシュ用）。
type bsCtx struct {
	*testEnv
	buf     *lgBuf
	a, b, c session
	r, ck   int64          // A のレシピ・B の記録
	tip     int64          // B の記録 ck のコツ（なるほどの道の番号。作者は B なので、C が付けられる）
	ar      int64          // r のアレンジ（子。差分の道はアレンジにだけある）
	fail    int64          // A の r への fail の記録（アレンジの投稿の revengeOf に入れる。3-2 の PR ②・RV32）
	comment int64          // B の r へのコメント（消す道の相手。3-4）
	parent  map[string]any // アレンジの投稿に使う、親（r）の詳細（版 1 のとき）
}

func newBsCtx(t *testing.T) *bsCtx {
	t.Helper()
	t.Setenv(envPhotoDir, t.TempDir()) // 写真の道（3-5）の置き場。newApp が読む（photo_store.go）
	e, buf := lgEnv(t)
	c := &bsCtx{testEnv: e, buf: buf}
	c.a, c.b, c.c = e.signup(t, 1), e.signup(t, 2), e.signup(t, 3)
	c.r = asInt(e.mustRecipe(t, c.a.access, validRecipe())["id"])
	c.parent = e.getRecipe(t, c.r)
	c.ar = asInt(e.arrangeFrom(t, c.a.access, c.r, nil)["id"])
	m := okMap(t, e.call("POST", fmt.Sprintf("/api/recipes/%d/cooks", c.r), map[string]any{"result": "good"}, c.b.access, "Idempotency-Key", "bs-seed"), 201)
	c.ck = asInt(dig(m, "cook", "id"))
	if c.ck == 0 {
		t.Fatalf("作ってみたの返事に cook.id がない: %v", m)
	}
	// A の fail の記録（アレンジの投稿を、リベンジ版として送るため。revengeOf の欄も壊せるように）
	mf := okMap(t, e.call("POST", fmt.Sprintf("/api/recipes/%d/cooks", c.r), map[string]any{"result": "fail"}, c.a.access, "Idempotency-Key", "bs-seed-fail"), 201)
	if c.fail = asInt(dig(mf, "cook", "id")); c.fail == 0 {
		t.Fatalf("fail の記録の返事に cook.id がない: %v", mf)
	}
	// B の記録にコツを付ける（なるほどの道の相手。ここは今ある道＝PUT /api/cooks/{id}/tip）
	assertStatus(t, e.call("PUT", fmt.Sprintf("/api/cooks/%d/tip", c.ck), map[string]any{"body": "土台のコツ"}, c.b.access), 204)
	c.tip = int64(e.count(t, "SELECT id FROM tips WHERE cook_id = ?", c.ck))
	// B のコメント（コメントを消す道の相手）
	mc := okMap(t, e.call("POST", fmt.Sprintf("/api/recipes/%d/comments", c.r), map[string]any{"body": "土台のコメント"}, c.b.access, "Idempotency-Key", "bs-seed-comment"), 201)
	if c.comment = asInt(mc["id"]); c.comment <= 0 {
		t.Fatalf("コメントの返事に id がない: %v", mc)
	}
	return c
}

func (c *bsCtx) token(user string) string {
	switch user {
	case "A":
		return c.a.access
	case "B":
		return c.b.access
	case "C":
		return c.c.access
	}
	return ""
}

func (c *bsCtx) idFor(r *bsRoute) string {
	switch r.idOf {
	case "r":
		return fmt.Sprint(c.r)
	case "c":
		return fmt.Sprint(c.ck)
	case "a":
		return fmt.Sprint(c.ar)
	case "t":
		return fmt.Sprint(c.tip)
	case "m":
		return fmt.Sprint(c.comment) // B のコメント（3-4。消す道の相手）
	case "f":
		return fmt.Sprint(c.fail) // A の fail の記録（3-3 の dismiss の相手。本人の fail の記録だけが相手になる）
	case "u":
		return fmt.Sprint(c.b.id) // B（3-6 のフォローの相手。A が B をフォローする）
	}
	return ""
}

// 正しい本文（道ごと）
func bsRegister(c *bsCtx) map[string]any { return defaultReg(50) }
func bsLogin(c *bsCtx) map[string]any {
	return map[string]any{"email": c.a.email, "password": c.a.password}
}
func bsRefresh(c *bsCtx) map[string]any { return map[string]any{"refreshToken": c.c.refresh} }
func bsRecipe(c *bsCtx) map[string]any  { return validRecipe() }

// 編集（PUT）は、読んだときの版（version）を付ける。新しいレシピは版 1
func bsRecipePut(c *bsCtx) map[string]any {
	return withOver(validRecipe(), map[string]any{"version": 1})
}

// アレンジの投稿：親の詳細を読んだとおりに送る（parentRecipeId・parentVersion・parentCopy つき）。
// 3-2 の PR ②から、revengeOf（A の fail の記録の番号）も付けて、リベンジ版として送る（revengeOf の欄も壊す。RV32）
func bsArrange(c *bsCtx) map[string]any {
	return arrangeBody(c.parent, map[string]any{"revengeOf": c.fail})
}
func bsCookGood(c *bsCtx) map[string]any {
	// 理由（reasons）は、うまくいった記録では空の配列だけ許される。欄を全部つけて、全部の欄を壊せるようにする
	// （note は、うまくいった記録に付けると 400、tip は失敗の記録に付けると 400 の決まりなので、good に note・fail に tip は付けない）
	return map[string]any{"result": "good", "tip": "水を少なめに", "reasons": []string{}}
}
func bsCookFail(c *bsCtx) map[string]any {
	return map[string]any{"result": "fail", "reasons": []string{"taste"}, "note": "しょっぱかった"}
}
func bsTip(c *bsCtx) map[string]any     { return map[string]any{"body": "弱火でじっくり"} }
func bsComment(c *bsCtx) map[string]any { return map[string]any{"body": "おいしそうです"} }

// 写真（3-5）：欄 file に、本物の小さな JPEG を 1 枚
func bsPhoto(c *bsCtx) (string, string) {
	b, ct := phBody(phAuto(phJPEG(16, 16)))
	return string(b), ct
}

// bsRoutes は、道の全部（表の本体。道を足したら、ここに足す）。並びは「正しい入力」を順に通せる順（壊す前に DELETE が来ない）。
var bsRoutes = []*bsRoute{
	{name: "healthz", method: "GET", tmpl: "/api/healthz", source: []string{"/api/healthz"}, want: 200},
	{name: "register", method: "POST", tmpl: "/api/auth/register", source: []string{"/api/auth/register"}, body: bsRegister, want: 201},
	{name: "login", method: "POST", tmpl: "/api/auth/login", source: []string{"/api/auth/login"}, body: bsLogin, want: 200},
	{name: "refresh", method: "POST", tmpl: "/api/auth/refresh", source: []string{"/api/auth/refresh"}, body: bsRefresh, want: 200},
	{name: "me", method: "GET", tmpl: "/api/auth/me", source: []string{"/api/auth/me"}, user: "A", readsAuth: true, want: 200},
	{name: "list", method: "GET", tmpl: "/api/recipes", source: []string{"/api/recipes"}, queries: []string{"sort", "before"}, want: 200},
	{name: "post recipe", method: "POST", tmpl: "/api/recipes", source: []string{"/api/recipes"}, body: bsRecipe, user: "A", readsAuth: true, keyed: true, want: 201},
	// アレンジの投稿は、親の版が 1 のうちに通す（このあとの「put recipe」で版が上がる）
	{name: "post arrange", method: "POST", tmpl: "/api/recipes", source: []string{"/api/recipes"}, body: bsArrange, user: "A", readsAuth: true, keyed: true, want: 201},
	{name: "detail", method: "GET", tmpl: "/api/recipes/{id}", idOf: "r", source: []string{"/api/recipes/"}, user: "A", readsAuth: true, want: 200},
	{name: "diff", method: "GET", tmpl: "/api/recipes/{id}/diff", idOf: "a", source: []string{"/api/recipes/"}, want: 200},
	{name: "family", method: "GET", tmpl: "/api/recipes/{id}/family", idOf: "r", source: []string{"/api/recipes/"}, want: 200},
	{name: "put recipe", method: "PUT", tmpl: "/api/recipes/{id}", idOf: "r", source: []string{"/api/recipes/"}, body: bsRecipePut, user: "A", readsAuth: true, keyed: false, want: 200},
	{name: "post cook good", method: "POST", tmpl: "/api/recipes/{id}/cooks", idOf: "r", source: []string{"/api/recipes/"}, body: bsCookGood, user: "B", readsAuth: true, keyed: true, want: 201},
	{name: "post cook fail", method: "POST", tmpl: "/api/recipes/{id}/cooks", idOf: "r", source: []string{"/api/recipes/"}, body: bsCookFail, user: "B", readsAuth: true, keyed: true, want: 201},
	{name: "my cooks", method: "GET", tmpl: "/api/recipes/{id}/cooks/mine", idOf: "r", source: []string{"/api/recipes/"}, user: "B", readsAuth: true, want: 200},
	{name: "put tip", method: "PUT", tmpl: "/api/cooks/{id}/tip", idOf: "c", source: []string{"/api/cooks/"}, body: bsTip, user: "B", readsAuth: true, want: 204},
	// 3-2 の PR ①：コツの一覧・なるほど・届いたこと・コツの削除。並びは、なるほどの付け外しのあとに、コツの削除（コツが消えると、なるほどの道は 404）
	{name: "list tips", method: "GET", tmpl: "/api/recipes/{id}/tips", idOf: "r", source: []string{"/api/recipes/"}, queries: []string{"before"}, user: "B", readsAuth: true, want: 200},
	{name: "put thanks", method: "PUT", tmpl: "/api/tips/{id}/thanks", idOf: "t", source: []string{"/api/tips/"}, user: "C", readsAuth: true, want: 204},
	{name: "delete thanks", method: "DELETE", tmpl: "/api/tips/{id}/thanks", idOf: "t", source: []string{"/api/tips/"}, user: "C", readsAuth: true, want: 204},
	{name: "received", method: "GET", tmpl: "/api/me/received", source: []string{"/api/me/received"}, queries: []string{"recipe"}, user: "A", readsAuth: true, want: 200},
	// 3-2 の PR ②：物語を読む（RV32。決まりの本体は api-design-stage3.md の 3 節「物語を読む」。before は半角数字だけ）
	{name: "stories", method: "GET", tmpl: "/api/me/stories", source: []string{"/api/me/stories"}, queries: []string{"before"}, user: "A", readsAuth: true, want: 200},
	// 3-3 の ①：定番・作りたい・リベンジ待ち・もう気にしない（MR21。決まりの本体は api-design-stage3.md の 5 節。before は、
	// リベンジ待ちは半角数字だけ・定番と作りたいは「<秒>-<レシピ番号>」）。並びは、付ける→読む→外す→dismiss（レシピ r は最後に消すので、その前）
	{name: "put staple", method: "PUT", tmpl: "/api/recipes/{id}/staple", idOf: "r", source: []string{"/api/recipes/"}, user: "A", readsAuth: true, want: 204},
	{name: "put want", method: "PUT", tmpl: "/api/recipes/{id}/want", idOf: "r", source: []string{"/api/recipes/"}, user: "A", readsAuth: true, want: 204},
	{name: "my staples", method: "GET", tmpl: "/api/me/staples", source: []string{"/api/me/staples"}, queries: []string{"before"}, user: "A", readsAuth: true, want: 200},
	{name: "my wants", method: "GET", tmpl: "/api/me/wants", source: []string{"/api/me/wants"}, queries: []string{"before"}, user: "A", readsAuth: true, want: 200},
	{name: "delete staple", method: "DELETE", tmpl: "/api/recipes/{id}/staple", idOf: "r", source: []string{"/api/recipes/"}, user: "A", readsAuth: true, want: 204},
	{name: "delete want", method: "DELETE", tmpl: "/api/recipes/{id}/want", idOf: "r", source: []string{"/api/recipes/"}, user: "A", readsAuth: true, want: 204},
	// 3-4：お気に入りとコメント（決まりの本体は api-design-stage3.md の 6 節）。並びは、付ける→読む→外す・書く→読む→消す（レシピ r は最後に消すので、その前）
	{name: "put favorite", method: "PUT", tmpl: "/api/recipes/{id}/favorite", idOf: "r", source: []string{"/api/recipes/"}, user: "A", readsAuth: true, want: 204},
	{name: "my favorites", method: "GET", tmpl: "/api/me/favorites", source: []string{"/api/me/favorites"}, queries: []string{"before"}, user: "A", readsAuth: true, want: 200},
	{name: "delete favorite", method: "DELETE", tmpl: "/api/recipes/{id}/favorite", idOf: "r", source: []string{"/api/recipes/"}, user: "A", readsAuth: true, want: 204},
	{name: "post comment", method: "POST", tmpl: "/api/recipes/{id}/comments", idOf: "r", source: []string{"/api/recipes/"}, body: bsComment, user: "B", readsAuth: true, keyed: true, want: 201},
	{name: "list comments", method: "GET", tmpl: "/api/recipes/{id}/comments", idOf: "r", source: []string{"/api/recipes/"}, queries: []string{"before"}, user: "B", readsAuth: true, want: 200},
	{name: "delete comment", method: "DELETE", tmpl: "/api/comments/{id}", idOf: "m", source: []string{"/api/comments/"}, user: "B", readsAuth: true, want: 204},
	// 3-6：フォロー（決まりの本体は api-design-stage3.md の 7 節。FL19）。A が B をフォローする。並びは、付ける→読む→外す。
	// ユーザーと人の一覧は札なしでも読める（readsAuth＝札が付いていて正しくないときは 401）。before は「<フォローした秒>-<番号>」
	{name: "put follow", method: "PUT", tmpl: "/api/users/{id}/follow", idOf: "u", source: []string{"/api/users/"}, user: "A", readsAuth: true, want: 204},
	{name: "user", method: "GET", tmpl: "/api/users/{id}", idOf: "u", source: []string{"/api/users/"}, user: "A", readsAuth: true, want: 200},
	{name: "followers", method: "GET", tmpl: "/api/users/{id}/followers", idOf: "u", source: []string{"/api/users/"}, queries: []string{"before"}, user: "A", readsAuth: true, want: 200},
	{name: "following", method: "GET", tmpl: "/api/users/{id}/following", idOf: "u", source: []string{"/api/users/"}, queries: []string{"before"}, user: "A", readsAuth: true, want: 200},
	{name: "delete follow", method: "DELETE", tmpl: "/api/users/{id}/follow", idOf: "u", source: []string{"/api/users/"}, user: "A", readsAuth: true, want: 204},
	{name: "revenge waiting", method: "GET", tmpl: "/api/me/revenge-waiting", source: []string{"/api/me/revenge-waiting"}, queries: []string{"before"}, user: "A", readsAuth: true, want: 200},
	{name: "put dismiss", method: "PUT", tmpl: "/api/cooks/{id}/dismiss", idOf: "f", source: []string{"/api/cooks/"}, user: "A", readsAuth: true, want: 204},
	{name: "delete dismiss", method: "DELETE", tmpl: "/api/cooks/{id}/dismiss", idOf: "f", source: []string{"/api/cooks/"}, user: "A", readsAuth: true, want: 204},
	{name: "delete tip", method: "DELETE", tmpl: "/api/cooks/{id}/tip", idOf: "c", source: []string{"/api/cooks/"}, user: "B", readsAuth: true, want: 204},
	// 3-5：写真を付ける・消す（決まりの本体は docs/photo-design.md の 3 節。判定の順は P12：読めない番号 404 → 札 401 → … → 番号札 400）。
	// 付けるは番号札が要る（keyed）。消すは番号札を読まない。並びは付ける→消す（レシピ r は最後に消すので、その前）
	{name: "put photo", method: "PUT", tmpl: "/api/recipes/{id}/photo", idOf: "r", source: []string{"/api/recipes/"}, multipart: bsPhoto, user: "A", readsAuth: true, keyed: true, want: 201},
	{name: "delete photo", method: "DELETE", tmpl: "/api/recipes/{id}/photo", idOf: "r", source: []string{"/api/recipes/"}, user: "A", readsAuth: true, want: 204},
	{name: "logout", method: "POST", tmpl: "/api/auth/logout", source: []string{"/api/auth/logout"}, body: bsRefresh, want: 204,
		tolerant: "logout は、知らない札・読めない札・文字でない値でも 204 にする決まり（2 回押しでも 204。api-design-minimum.md の logout の行）"},
	{name: "delete cook", method: "DELETE", tmpl: "/api/cooks/{id}", idOf: "c", source: []string{"/api/cooks/"}, user: "B", readsAuth: true, want: 204},
	{name: "delete recipe", method: "DELETE", tmpl: "/api/recipes/{id}", idOf: "r", source: []string{"/api/recipes/"}, user: "A", readsAuth: true, want: 204},
}

// routeSuffixCalls は、ソースの strings.CutSuffix の呼び出し数。/api/recipes/{id}/diff・family（arrange_family.go の recipeSubPath）、
// /cooks・/cooks/mine（cooks.go の cookRoute）、/api/cooks/{id}/tip（cooks.go の cookTipID）、
// /api/recipes/{id}/tips（tips.go の recipeTipsID）、/api/tips/{id}/thanks（tips.go の tipThanksID）、
// /api/recipes/{id}/staple・want（mine.go の recipeMarkRoute。2 つの末尾を 1 つの繰り返しで読むので、呼び出しは 1 つ）、
// /api/cooks/{id}/dismiss（mine.go の cookDismissID）、/api/recipes/{id}/photo（photos.go の recipePhotoID。3-5）、
// /api/recipes/{id}/comments（social.go の recipeCommentsID。3-4。お気に入りは recipeMarkRoute）の 9 つ。
// 増えたら、道の読み分けが増えたということなので、bsRoutes に足してこの数を直す
const routeSuffixCalls = 9

// routeReaderFuncs は、道の後ろの部分・番号を読み分ける関数（それぞれ宣言は 1 つ）。
// 新しい読み分けの関数が足されたら、bsRoutes と一緒にここへ足す（宣言の数は、足した名前だけ確かめる）
var routeReaderFuncs = []string{"recipeSubPath", "cookRoute", "cookItemID", "cookTipID", "recipeTipsID", "tipThanksID", "recipeMarkRoute", "cookDismissID", "recipePhotoID", "recipeCommentsID", "commentItemID", "parseRecipeID"}

// nonRouteLiterals は、"/api…" の文字列のうち、道ではないもの（画面の道かどうかの判定に使う接頭辞）
var nonRouteLiterals = map[string]string{
	"/api":  "web.go の isAPIPath：/api ちょうど",
	"/api/": "web.go の isAPIPath：/api/ で始まる",
	// logging.go の routeLabel：ログに書く道の名前（{id} を含む。道そのものではない）
	"/api/cooks/{id}/tip":          "logging.go のログ用の道の名前",
	"/api/cooks/{id}/dismiss":      "logging.go のログ用の道の名前（3-3 の ①）",
	"/api/recipes/{id}/staple":     "mine.go の markStaple.route（ログ用の道の名前。3-3 の ①）",
	"/api/recipes/{id}/want":       "mine.go の markWant.route（ログ用の道の名前。3-3 の ①）",
	"/api/recipes/{id}/photo":      "photos.go の routePhoto（ログ用の道の名前。3-5）",
	"/api/recipes/{id}/favorite":   "mine.go の markFavorite.route（ログ用の道の名前。3-4）",
	"/api/recipes/{id}/comments":   "social.go の routeRecipeComments（ログ用の道の名前。3-4）",
	"/api/comments/{id}":           "social.go の routeComment（ログ用の道の名前。3-4）",
	"/api/users/{id}":              "ログ用の道の名前（3-6 のフォロー。ユーザーを読む）",
	"/api/users/{id}/follow":       "ログ用の道の名前（3-6 のフォロー。付ける・外す）",
	"/api/users/{id}/followers":    "ログ用の道の名前（3-6 のフォロー。フォロワーの一覧）",
	"/api/users/{id}/following":    "ログ用の道の名前（3-6 のフォロー。フォロー中の一覧）",
	"/api/tips/{id}/thanks":        "logging.go のログ用の道の名前",
	"/api/recipes/{id}/tips":       "logging.go のログ用の道の名前",
	"/api/cooks/{id}":              "logging.go のログ用の道の名前",
	"/api/recipes/{id}/cooks/mine": "logging.go のログ用の道の名前",
	"/api/recipes/{id}/cooks":      "logging.go のログ用の道の名前",
	"/api/recipes/{id}":            "logging.go のログ用の道の名前",
	"/api/recipes/{id}/":           "logging.go のログ用の道の名前（diff・family をつなぐ）",
}

// ---------------------------------------------------------------------------
// 壊れた値
// ---------------------------------------------------------------------------

// 字・バイトの壊れ方。名前は、失敗の報告に出る
var bsBadBytes = []struct{ name, raw string }{
	{"NUL", "a\x00b"},
	{"生の不正バイト FF", "a\xffb"},
	{"UTF-8 で書いたサロゲート", "\xed\xa0\x80"},
	{"長すぎる符号化", "\xc0\xaf"},
}

// 本文の欄に入れる JSON の文字列（そのまま本文に入る）。対でないサロゲートの \u エスケープは、header・パスには入れられない
var bsFieldStrings = []struct{ name, raw string }{
	{"NUL のエスケープ", `"a\u0000b"`},
	{"上位サロゲートだけ", `"\ud800"`},
	{"下位サロゲートだけ", `"\udc00"`},
	{"上位サロゲート＋文字", `"\ud800a"`},
	{"生の不正バイト FF", "\"a\xffb\""},
	{"UTF-8 で書いたサロゲート", "\"\xed\xa0\x80\""},
	{"長すぎる符号化", "\"\xc0\xaf\""},
	{"長すぎる文字列（63000 字）", `"` + strings.Repeat("a", 63000) + `"`},
}

// 型ちがい
var (
	bsTypeForString = []string{`123`, `[]`, `{}`, `true`, `[1]`, `{"a":1}`, `1e999`, `99999999999999999999`, `-1e999`, `null`}
	bsTypeForNumber = []string{`"abc"`, `[]`, `{}`, `true`, `1e999`, `99999999999999999999`, `9223372036854775808`, `-9223372036854775809`, `"1"`, `-1`, `0`, `1.5`, `1e3`, `null`}
	// 配列の欄（材料・手順・理由）。{} は配列ではない
	bsTypeForArray = []string{`"x"`, `123`, `true`, `{}`, `[1]`, `[[]]`, `[null]`, `null`}
	// オブジェクトの欄（材料の 1 行・parentCopy）。{} は「空の行」「中身のない写し」で、断らない場合があるので入れない
	bsTypeForObject = []string{`"x"`, `123`, `true`, `[1]`, `[[]]`, `[null]`, `null`}
)

// 本文全体の壊れ方（生のバイト）
var bsWholeBodies = []struct{ name, raw string }{
	{"空", ""},
	{"途中で切れた JSON", `{`},
	{"値のない欄", `{"a":`},
	{"配列", `[]`},
	{"数", `123`},
	{"文字列", `"x"`},
	{"null", `null`},
	{"true", `true`},
	{"空のオブジェクト", `{}`},
	{"末尾に別の JSON", `{"title":"x"} {"title":"y"}`},
	{"末尾に NUL", "{\"title\":\"x\"}\x00"},
	{"NUL だけ", "\x00"},
	{"不正バイトだけ", "\xff\xfe"},
	{"深すぎる入れ子", strings.Repeat("[", 20000)},
	{"大きすぎる本文（70000 バイト）", `{"title":"` + strings.Repeat("a", 70000) + `"}`},
}

// header の値の壊れ方（Authorization・Idempotency-Key・Content-Type）
func bsHeaderValues() []struct{ name, raw string } {
	out := []struct{ name, raw string }{}
	for _, b := range bsBadBytes {
		out = append(out, struct{ name, raw string }{b.name, b.raw})
	}
	out = append(out,
		struct{ name, raw string }{"制御文字 BEL", "a\x07b"},
		struct{ name, raw string }{"向きを変える字", "a‮b"},
		struct{ name, raw string }{"長すぎる（10 万字）", strings.Repeat("a", 100000)},
	)
	return out
}

// パスの番号の壊れ方（URL の書き方。{id} の場所に入る）
var bsPathIDs = []struct{ name, raw string }{
	{"NUL", "%00"},
	{"不正バイト FF", "%FF"},
	{"UTF-8 で書いたサロゲート", "%ED%A0%80"},
	{"長すぎる符号化", "%C0%AF"},
	{"桁あふれ", "99999999999999999999"},
	{"負の数", "-1"},
	{"0", "0"},
	{"符号つき", "+1"},
	{"全角の 1", "%EF%BC%91"},
	{"小数", "1.5"},
	{"空", ""},
	{"長すぎる（5000 桁）", strings.Repeat("9", 5000)},
	{"番号のあとに NUL", "1%00"},
}

// ? の値の壊れ方
var bsQueryValues = []struct{ name, raw string }{
	{"% だけ", "%"},
	{"% のあとが 16 進数でない", "%zz"},
	{"% のあとが 1 桁", "%0"},
	{"同じ名前の 2 つ目が NUL", "new&{n}=%00"},
	{"同じ名前の 1 つ目が NUL", "%00&{n}=1"},
	{"NUL", "%00"},
	{"不正バイト FF", "%FF"},
	{"UTF-8 で書いたサロゲート", "%ED%A0%80"},
	{"長すぎる符号化", "%C0%AF"},
	{"長すぎる（10 万字）", strings.Repeat("a", 100000)},
}

// ---------------------------------------------------------------------------
// 1 回ぶんの要求
// ---------------------------------------------------------------------------

type bsReq struct {
	label  string
	method string
	target string
	body   any // nil・string・[]byte
	token  string
	hdr    []string
	// lenient が空でなければ、設計で「受け入れてよい」マス（理由）。受け入れたとき（4xx でないとき）は、
	// 保存が変わってよい（断るはずという期待と E3 を外す）。5xx・返事の形・ログは、いつもどおり確かめる
	lenient string
	// exact が 0 でなければ、状態番号がちょうどこれであること（lenient の「受け入れる」を、決まった番号に縛る）。
	// このときは、保存が変わらないこと（E3）も確かめる
	exact int
}

// bsNullOK は、null が「ない」と同じになる省略できる欄（本文の最上段の名前。材料の量は行の中の欄）。
// ここにない欄の null は断る。必須の欄（title・email・password・result・body・version・parentRecipeId・parentVersion など）は断る
var bsNullOK = map[string]bool{
	"description": true, "cookingMinutes": true, "servings": true, "tip": true, "note": true, "reasons": true, "parentCopy": true,
	"revengeOf": true, // null は「ない」（普通のアレンジとして 201。api-design-stage3.md の 3 節「`revengeOf` の入力の決まり」）
}

// bsNullAmountPath は、材料の量の場所（量が空の行は有効なので、null は「ない」と同じ。行の数が変わっても追いつく）
var bsNullAmountPath = regexp.MustCompile(`^(parentCopy\.)?ingredients\.\d+\.amount$`)

// bsNullRowPath は、材料・手順の「1 行」の場所（null の行は、空の行と同じに取りのぞく）
var bsNullRowPath = regexp.MustCompile(`(^|\.)(ingredients|steps)\.\d+$`)

// bsRowsName は、場所の最後の名前が ingredients か steps か
func bsRowsName(path []any) bool {
	last, _ := path[len(path)-1].(string)
	return last == "ingredients" || last == "steps"
}

// 設計で受け入れる壊れた値（親がいるときの parentCopy の中身は、読まずに捨てる。null の行は空の行と同じに取りのぞく）
const (
	lenientParentCopy = "親がいるとき、parentCopy の中身は読まずに捨てる（api-design-arrange.md の「写しの中身」の決まり）"
	lenientNull       = "省略できる欄の null は「ない」と同じ（必須の欄は断る）"
	lenientNullRow    = "null の行は、空の行と同じに取りのぞく（api-design-minimum.md の「空の行」の決まり。2026-11-21 にユーザーが A で決定）"
)

const bsPlaceholder = "@@BROKEN@@"

// base は、正しい入力の要求（壊す前）
func (c *bsCtx) base(r *bsRoute) bsReq {
	req := bsReq{method: r.method, target: strings.ReplaceAll(r.tmpl, "{id}", c.idFor(r)), token: c.token(r.user)}
	if r.body != nil {
		buf, _ := json.Marshal(r.body(c))
		req.body = string(buf)
	}
	if r.multipart != nil {
		// 写真の道は、multipart の本文と、番号札（ないと 400）を付ける。壊す場所が hdr を置きかえると、両方とも外れる
		// （そのマスは、札・番号札・道の確認で、本文より先に断られる）
		b, ct := r.multipart(c)
		req.body = b
		req.hdr = []string{"Content-Type", ct, "Idempotency-Key", "bs-photo"}
	}
	return req
}

// bsLeaf は、本文の 1 つの場所（欄）と、その型。
type bsLeaf struct {
	path []any // string（欄の名前）か int（配列の番号）
	kind string
}

func bsWalk(v any, path []any, out *[]bsLeaf) {
	// 中に入れる欄（オブジェクト・配列）は、種類を分けて覚える（オブジェクトの行を {} にするのは「空の行」で、断らない決まり）
	kindOf := func(v any) string {
		switch v.(type) {
		case map[string]any:
			return "object"
		case []any:
			return "array"
		}
		return ""
	}
	switch x := v.(type) {
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			p := append(append([]any{}, path...), k)
			if kd := kindOf(x[k]); kd != "" {
				*out = append(*out, bsLeaf{p, kd})
			}
			bsWalk(x[k], p, out)
		}
	case []any:
		for i, e := range x {
			p := append(append([]any{}, path...), i)
			if kd := kindOf(e); kd != "" {
				*out = append(*out, bsLeaf{p, kd})
			}
			bsWalk(e, p, out)
		}
	case string:
		*out = append(*out, bsLeaf{path, "string"})
	case float64:
		*out = append(*out, bsLeaf{path, "number"})
	}
}

func bsSet(root any, path []any, val any) any {
	if len(path) == 0 {
		return val
	}
	switch k := path[0].(type) {
	case string:
		m := root.(map[string]any)
		m[k] = bsSet(m[k], path[1:], val)
	case int:
		a := root.([]any)
		a[k] = bsSet(a[k], path[1:], val)
	}
	return root
}

func bsPathName(p []any) string {
	var parts []string
	for _, e := range p {
		parts = append(parts, fmt.Sprint(e))
	}
	return strings.Join(parts, ".")
}

// bsFieldCells は、本文の欄ごとの壊れ方（全部の欄 × その型の壊れ方）
func bsFieldCells(t *testing.T, c *bsCtx, r *bsRoute) []bsReq {
	t.Helper()
	baseBuf, _ := json.Marshal(r.body(c))
	var generic any
	_ = json.Unmarshal(baseBuf, &generic)
	var leaves []bsLeaf
	bsWalk(generic, nil, &leaves)
	var out []bsReq
	for _, lf := range leaves {
		var raws []struct{ name, raw string }
		switch lf.kind {
		case "string":
			raws = append(raws, bsFieldStrings...)
			for _, v := range bsTypeForString {
				raws = append(raws, struct{ name, raw string }{"型ちがい " + v, v})
			}
		case "number":
			for _, v := range bsTypeForNumber {
				raws = append(raws, struct{ name, raw string }{"型ちがい " + v, v})
			}
		case "array":
			for _, v := range bsTypeForArray {
				raws = append(raws, struct{ name, raw string }{"型ちがい " + v, v})
			}
		case "object":
			for _, v := range bsTypeForObject {
				raws = append(raws, struct{ name, raw string }{"型ちがい " + v, v})
			}
		}
		for _, rv := range raws {
			var fresh any
			_ = json.Unmarshal(baseBuf, &fresh)
			fresh = bsSet(fresh, lf.path, bsPlaceholder)
			buf, _ := json.Marshal(fresh)
			body := strings.Replace(string(buf), `"`+bsPlaceholder+`"`, rv.raw, 1)
			req := c.base(r)
			req.body = body
			req.label = bsPathName(lf.path) + "＝" + rv.name
			// 親がいるときの parentCopy は、形（型）は見るが、字の中身（NUL・長さ）は読まずに捨てる。
			// 配列の中の null の行は、空の行と同じ（本文の材料・手順も、parentCopy も）
			key := bsPathName(lf.path)
			// 「受け入れてよい」は、道・欄の名前・値の組で、1 つずつ宣言する（広く一律にかけると、本物の欠陥を隠す）
			switch {
			case lf.path[0] == "parentCopy" && lf.kind == "string" && !strings.HasPrefix(rv.name, "型ちがい") && rv.raw != "null":
				req.lenient = lenientParentCopy // 親がいるときの parentCopy は、形（型）は見るが、字の中身（NUL・長さ）は読まずに捨てる
			case lf.path[0] == "parentCopy" && rv.raw == "null" && strings.HasSuffix(key, ".name"):
				req.lenient = lenientParentCopy // 名前が空で量だけの行は「中身」の誤り。親がいるときは読まずに捨てる
			case rv.raw == "null" && bsNullRowPath.MatchString(key):
				req.lenient = lenientNullRow // 材料・手順の 1 行が null
			case rv.raw == "[null]" && lf.kind == "array" && bsRowsName(lf.path) && lf.path[0] == "parentCopy":
				// parentCopy の配列が [null]（親がいれば写しは読まずに捨てて 201）。本文の [null] は 0 行で 400 なので、印を付けない
				req.lenient = lenientNullRow
			case rv.raw == "null" && (bsNullOK[key] || bsNullAmountPath.MatchString(key)):
				req.lenient = lenientNull // 省略できる欄
			}
			// revengeOf の壊れた値は、必ず「形のまちがい」の 400（readRevengeOf）。後ろの記録の検索（404）で落ちて合格する偽の合格を防ぐため、
			// ちょうど 400 に縛る（null は「ない」なので縛らない）
			if lf.path[0] == "revengeOf" && rv.raw != "null" {
				req.exact = 400
			}
			// 数の欄（調理時間・人数分・版）は整数だけ。0・負の数・小数・1e3 は断る（ParseInt）ので、受け入れの印は付けない。
			// logout の札の欄は、文字でない値・NUL を含む文字も「使えない札」として 204（auth.go の readRefreshToken）。
			// null と空の文字は 400。本文の中の壊れた字（読めない並び・対でないサロゲート）は、本文全体が 400
			if r.tolerant != "" && lf.kind == "string" {
				// 本文の中の壊れた字の見分け（hasBrokenText の近似）：表の値は、対でないサロゲートの \u エスケープか、読めない並びだけ。
				// 対になったサロゲート（😀 など、正しい絵文字）を表に足すときは、ここも直すこと
				if rv.raw == "null" || !utf8.ValidString(rv.raw) || strings.Contains(strings.ToLower(rv.raw), `\ud`) {
					req.lenient = "" // 断る（400）
				} else {
					req.lenient, req.exact = r.tolerant, 204 // ちょうど 204。保存は何も変わらない（E3 も確かめる）
				}
			}
			out = append(out, req)
		}
	}
	return out
}

// bsCells は、道・場所ごとの壊れた要求の全部（と、その場所の期待）
func bsCells(t *testing.T, c *bsCtx, r *bsRoute, place bsPlace) (cells []bsReq, mode bsMode, ok bool) {
	t.Helper()
	hasBody := r.body != nil
	get := r.method == "GET"
	switch place {
	case plMethod:
		for _, m := range []string{"HEAD", "OPTIONS", "PATCH", "TRACE", "BREW"} {
			if m == r.method {
				continue
			}
			req := c.base(r)
			req.method = m
			req.body = nil
			req.label = m
			cells = append(cells, req)
		}
		return cells, modeIgnore, true // 405 などになるはず。5xx・返事の形・保存・ログだけ確かめる（HEAD は GET と同じ道で 200 になってもよい）
	case plBody:
		if !hasBody {
			return nil, 0, false
		}
		for _, w := range bsWholeBodies {
			req := c.base(r)
			req.body = w.raw
			req.label = w.name
			cells = append(cells, req)
		}
		return cells, modeReject, true
	case plField:
		if !hasBody {
			return nil, 0, false
		}
		return bsFieldCells(t, c, r), modeReject, true
	case plCT:
		if !hasBody {
			return nil, 0, false
		}
		for _, h := range bsHeaderValues() {
			for _, v := range []string{h.raw, "text/" + h.raw} {
				req := c.base(r)
				req.hdr = []string{"Content-Type", v}
				req.label = h.name
				cells = append(cells, req)
			}
		}
		return cells, modeReject, true
	case plPath:
		if r.idOf == "" {
			return nil, 0, false
		}
		for _, id := range bsPathIDs {
			req := c.base(r)
			req.target = strings.ReplaceAll(r.tmpl, "{id}", id.raw)
			req.label = id.name
			cells = append(cells, req)
		}
		return cells, modeReject, true
	case plQuery:
		names := r.queries
		mode = modeReject
		if len(names) == 0 {
			if !get {
				return nil, 0, false
			}
			names, mode = []string{"x"}, modeIgnore
		}
		for _, n := range names {
			for _, q := range bsQueryValues {
				req := c.base(r)
				req.target += "?" + n + "=" + strings.ReplaceAll(q.raw, "{n}", n)
				req.label = n + "＝" + q.name
				cells = append(cells, req)
			}
		}
		return cells, mode, true
	case plKey:
		if !r.keyed && !get {
			return nil, 0, false
		}
		mode = modeReject
		if !r.keyed {
			mode = modeIgnore
		}
		for _, h := range bsHeaderValues() {
			req := c.base(r)
			req.hdr = []string{"Idempotency-Key", h.raw}
			req.label = h.name
			cells = append(cells, req)
		}
		return cells, mode, true
	case plAuth:
		if !r.readsAuth && !get {
			return nil, 0, false
		}
		mode = modeReject
		if !r.readsAuth {
			mode = modeIgnore
		}
		// 札つきの道は、札がないときの 401 と取りちがえないよう、壊れた値だけを入れる（札なしは別の既存のテスト）
		for _, h := range bsHeaderValues() {
			for _, v := range []string{"Bearer " + h.raw, h.raw} {
				req := c.base(r)
				req.token = ""
				req.hdr = []string{"Authorization", v}
				req.label = h.name
				cells = append(cells, req)
			}
		}
		return cells, mode, true
	}
	return nil, 0, false
}

// ---------------------------------------------------------------------------
// 保存・ログの確かめ
// ---------------------------------------------------------------------------

// bsSnapshot は、全部の表の中身を、表ごとの指紋にする（番号の進みを見るため sqlite_sequence も含める）。
// skipLogin が true のときだけ login_attempts を見ない：ログインの道は、失敗した試みを数えるので、壊れた入力で増えてよい
// （ほかの道が login_attempts を増やしたら、差になる）
func (e *testEnv) bsSnapshot(t *testing.T, skipLogin bool) map[string]string {
	t.Helper()
	db := e.store.DB()
	q := `SELECT name FROM sqlite_master WHERE type = 'table' AND (name NOT LIKE 'sqlite\_%' ESCAPE '\' OR name = 'sqlite_sequence')`
	if skipLogin {
		q += " AND name <> 'login_attempts'"
	}
	rows, err := db.Query(q + " ORDER BY name")
	if err != nil {
		t.Fatalf("表の一覧: %v", err)
	}
	var tables []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		tables = append(tables, n)
	}
	rows.Close()
	snap := map[string]string{}
	for _, tb := range tables {
		query := "SELECT * FROM " + tb
		if tb == "sqlite_sequence" && skipLogin {
			query += " WHERE name <> 'login_attempts'" // login_attempts の番号の進みも、ログインの道では見ない
		}
		rs, err := db.Query(query)
		if err != nil {
			t.Fatalf("%s: %v", tb, err)
		}
		cols, _ := rs.Columns()
		var lines []string
		for rs.Next() {
			vals := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if err := rs.Scan(ptrs...); err != nil {
				t.Fatal(err)
			}
			var sb strings.Builder
			for _, v := range vals {
				if b, ok := v.([]byte); ok {
					v = string(b)
				}
				fmt.Fprintf(&sb, "%T:%v|", v, v)
			}
			lines = append(lines, sb.String())
		}
		rs.Close()
		sort.Strings(lines) // 並びが変わっても同じ中身は同じ指紋
		sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
		snap[tb] = fmt.Sprintf("%d行:%s", len(lines), hex.EncodeToString(sum[:6]))
	}
	return snap
}

// bsBrokenStored は、全部の表の文字の値に、壊れた字（NUL・UTF-8 として読めない並び・黙って置きかえられた U+FFFD）が
// 入っていないかを調べ、入っている「表.列」を返す（設計で受け入れたマスで、壊れた字が保存されていないことを確かめるため）
func (e *testEnv) bsBrokenStored(t *testing.T) []string {
	t.Helper()
	db := e.store.DB()
	rows, err := db.Query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")
	if err != nil {
		t.Fatalf("表の一覧: %v", err)
	}
	var tables []string
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			t.Fatal(err)
		}
		tables = append(tables, n)
	}
	rows.Close()
	var bad []string
	for _, tb := range tables {
		rs, err := db.Query("SELECT * FROM " + tb)
		if err != nil {
			t.Fatalf("%s: %v", tb, err)
		}
		cols, _ := rs.Columns()
		for rs.Next() {
			vals := make([]any, len(cols))
			ptrs := make([]any, len(cols))
			for i := range vals {
				ptrs[i] = &vals[i]
			}
			if err := rs.Scan(ptrs...); err != nil {
				t.Fatal(err)
			}
			for i, v := range vals {
				var s string
				switch x := v.(type) {
				case string:
					s = x
				case []byte:
					s = string(x)
				default:
					continue
				}
				if strings.ContainsRune(s, 0) || !utf8.ValidString(s) || strings.ContainsRune(s, '�') {
					bad = append(bad, tb+"."+cols[i])
				}
			}
		}
		rs.Close()
	}
	sort.Strings(bad)
	return bad
}

func bsDiff(before, after map[string]string) []string {
	var out []string
	for tb, v := range after {
		if before[tb] != v {
			out = append(out, tb+"（"+before[tb]+" → "+v+"）")
		}
	}
	sort.Strings(out)
	return out
}

// ---------------------------------------------------------------------------
// テスト
// ---------------------------------------------------------------------------

var bsAllPlaces = []bsPlace{plBody, plField, plCT, plPath, plQuery, plKey, plAuth, plMethod}

// bsCheck は、1 マスを流して E1〜E4 を確かめる。失敗の文（どのマスかつき）を返す。通れば空
func (c *bsCtx) bsCheck(t *testing.T, r *bsRoute, place bsPlace, mode bsMode, req bsReq) string {
	t.Helper()
	// 速さの上限（ログインの失敗 5 回・投稿 30 件／時間・書き込み）の記録を、1 マスごとに空にする。
	// 時計を止めているので、残すと、前のマスで数えられた分で上限に当たり、後ろのマスが「429＝断られた」で
	// 検証されないまま合格に見えてしまう（レビューの指摘 M4）。流す前に空にするので、E3 の前後の比べには影響しない
	for _, tb := range []string{"login_attempts", "post_log", "write_log"} {
		c.exec(t, "DELETE FROM "+tb)
	}
	skipLogin := r.name == "login"
	before := c.bsSnapshot(t, skipLogin)
	c.buf.Reset()
	name := fmt.Sprintf("[%s／%s／%s] ", r.name, place, req.label)
	// 道の中の panic は、ログの包みが記録したあと投げ直す（接続を切らせるため）ので、ここで受けて 1 マスの失敗にする
	var rec *httptest.ResponseRecorder
	var panicked any
	func() {
		defer func() { panicked = recover() }()
		rec = c.call(req.method, req.target, req.body, req.token, req.hdr...)
	}()
	if panicked != nil {
		return name + fmt.Sprintf("E1：panic した: %v", panicked)
	}
	after := c.bsSnapshot(t, skipLogin)

	if rec.Code >= 500 {
		return name + fmt.Sprintf("E1：%d になった。本文: %.200s", rec.Code, rec.Body.String())
	}
	if rec.Code == 429 {
		// 上限・ロックに当たると、壊れた入力そのものが検証されない。記録は流す前に空にしているので、ここに来たら道の作りの変化
		return name + fmt.Sprintf("E1：429（上限・ロック）になった。壊れた入力が検証されていない: %.200s", rec.Body.String())
	}
	// exact のマスは、ちょうどその状態番号であること（それ以外は失敗）。保存が変わらないことも、ほかのマスと同じに確かめる
	if req.exact != 0 && rec.Code != req.exact {
		return name + fmt.Sprintf("E1：ちょうど %d のはずが %d になった。本文: %.200s", req.exact, rec.Code, rec.Body.String())
	}
	accepted := req.lenient != "" && req.exact == 0 && rec.Code < 400 // 設計で受け入れるマスを、受け入れた
	if mode == modeReject && req.exact == 0 && !accepted && (rec.Code < 400 || rec.Code >= 500) {
		return name + fmt.Sprintf("E1：断るはずが %d になった。本文: %.200s", rec.Code, rec.Body.String())
	}
	if rec.Code >= 400 {
		ct := strings.ToLower(strings.ReplaceAll(rec.Header().Get("Content-Type"), " ", ""))
		var m map[string]any
		if ct != "application/json;charset=utf-8" || json.Unmarshal(rec.Body.Bytes(), &m) != nil {
			return name + fmt.Sprintf("E2：JSON の返事ではない（Content-Type=%q 本文=%.100q）", rec.Header().Get("Content-Type"), rec.Body.String())
		}
		if code, _ := m["code"].(string); code == "" {
			return name + fmt.Sprintf("E2：code がない: %.200s", rec.Body.String())
		}
	}
	if d := bsDiff(before, after); len(d) > 0 && !accepted {
		return name + fmt.Sprintf("E3：保存が変わった（状態番号 %d）: %s", rec.Code, strings.Join(d, "、"))
	}
	// 受け入れたマスで、壊れた字（NUL・読めない並び・黙って置きかえられた U+FFFD）が保存されていないこと（E3 を外した代わり）
	if accepted {
		if bad := c.bsBrokenStored(t); len(bad) > 0 {
			return name + "E3：受け入れた入力の壊れた字が保存された: " + strings.Join(bad, "、")
		}
	}
	raw := c.buf.String()
	for _, ln := range strings.Split(strings.TrimSpace(raw), "\n") {
		if ln == "" {
			continue
		}
		var m map[string]any
		// ログは 1 行 1 件の JSON のはず。JSON でない行は、入力に混ぜた改行などで偽のログ行を差しこまれた形
		if json.Unmarshal([]byte(ln), &m) != nil {
			return name + fmt.Sprintf("E4：ログに JSON でない行がある: %.200q", ln)
		}
		if m["level"] == "ERROR" {
			return name + "E4：ログに ERROR が出た: " + ln
		}
	}
	if strings.Contains(strings.ToLower(raw), "panic") {
		return name + "E4：ログに panic が出た"
	}
	// 全員の札・パスワードが、ログに出ないこと
	secrets := []string{"password1"}
	for _, s := range []session{c.a, c.b, c.c} {
		secrets = append(secrets, s.password, s.access, s.refresh)
	}
	for _, secret := range secrets {
		if secret != "" && strings.Contains(raw, secret) {
			return name + "E4：パスワード・札がログに出た"
		}
	}
	return ""
}

// 全マス：道 × 入れる場所 × 壊れ方
func TestBrokenSweep_AllCells(t *testing.T) {
	c := newBsCtx(t)
	total := 0
	perPlace := map[bsPlace]int{}
	var failures []string
	for _, r := range bsRoutes {
		for _, place := range bsAllPlaces {
			cells, mode, ok := bsCells(t, c, r, place)
			if !ok {
				continue // ありえない組み合わせ：読まない場所で、成功すると状態が変わる（GET 以外）。理由は docs/scenarios-broken-inputs.md の 3 節
			}
			for _, req := range cells {
				if msg := c.bsCheck(t, r, place, mode, req); msg != "" {
					failures = append(failures, msg)
				}
				total++
				perPlace[place]++
			}
		}
	}
	// 知らない道（どの道にも当たらない）：全部の入り方で 404 など 4xx。場所の数とは別に数える
	unknown := 0
	for _, m := range []string{"GET", "HEAD", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"} {
		for _, p := range bsUnknownPaths {
			r := &bsRoute{name: "知らない道 " + m, method: m}
			req := bsReq{label: p[:min(len(p), 40)], method: m, target: p}
			if msg := c.bsCheck(t, r, plPath, modeReject, req); msg != "" {
				failures = append(failures, msg)
			}
			total++
			unknown++
		}
	}
	// 全マスを流したあとの保存に、壊れた字が 1 つも入っていない（受け入れたマスの確かめの、最後の確認）
	if bad := c.bsBrokenStored(t); len(bad) > 0 {
		failures = append(failures, "E3：全マスのあとの保存に壊れた字がある: "+strings.Join(bad, "、"))
	}
	for _, f := range failures {
		t.Error(f)
	}
	t.Logf("流したマス：%d（場所ごと %v・知らない道 %d）", total, perPlace, unknown)
	// 全マスを流せたかの数（拾い漏れ・空の繰り返しで「全部通った」と見えるのを防ぐ）。
	// 下限は、2026-11-21 に流せた数（場所ごとに実数）。道・欄を足せば増えるだけなので、減ったら（拾い漏れ・欄の欠け）落ちる。
	// 知らない道は場所の数に混ぜない（混ぜると、パスの場所が全部消えても、下限を知らない道だけで超えてしまう）
	for place, min := range bsMinCells {
		if perPlace[place] < min {
			t.Errorf("%s のマスが %d 個しかない（%d 個以上のはず）。表の作りが変わっていないか", place, perPlace[place], min)
		}
	}
	if unknown < bsMinUnknown {
		t.Errorf("知らない道のマスが %d 個しかない（%d 個以上のはず）", unknown, bsMinUnknown)
	}
}

// bsUnknownPaths は、どの道にも当たらない（4xx になるはずの）パス。{id} つきの実在の道を壊した形は、各道の plPath のマスが見る。
// 実在する番号（1）の道に、後ろを足した・大文字にした・末尾に / を付けた形を含む（%2F は、URL の中で / に戻って実在の道になるので入れない）
var bsUnknownPaths = []string{
	"/api/nope", "/api/auth", "/api/auth/", "/api/", "/api", "/api/healthz/x", "/API/recipes/1", "/api/Recipes/1",
	"/api/recipes/1/extra", "/api/recipes/1/cooks/extra", "/api/recipes/1/cooks/mine/x", "/api/recipes/1/diff/", "/api/recipes/1/Diff",
	"/api/recipes/1/cooks/", "/api/recipes/1/", "/api/recipes/1//", "/api/cooks/1/extra", "/api/cooks/1/tip/", "/api/cooks/", "/api/recipes//cooks",
	// 3-2 の PR ①：なるほど・コツの一覧・届いたこと
	"/api/tips", "/api/tips/", "/api/tips/1", "/api/tips/1/", "/api/tips/1/thank", "/api/tips/1/thanks/", "/api/tips/1/thanks/x", "/api/tips/1/Thanks", "/api/tips/%00/thanks", "/api/tips/%FF/thanks",
	"/api/recipes/1/tips/", "/api/recipes/1/tips/x", "/api/recipes/1/Tips", "/api/recipes/%FF/tips", "/api/me", "/api/me/", "/api/me/received/", "/api/me/received/x", "/api/me/Received", "/api/me/%00",
	// 3-2 の PR ②：物語（RV32）
	"/api/me/stories/", "/api/me/stories/x", "/api/me/Stories", "/api/me/stories%00", "/api/me/%FFstories",
	// 3-3 の ①：リベンジ待ち・定番・作りたい・もう気にしない（MR21）
	"/api/me/revenge-waiting/", "/api/me/revenge-waiting/x", "/api/me/Revenge-waiting", "/api/me/staples/", "/api/me/staples/x", "/api/me/Staples", "/api/me/staple",
	"/api/me/wants/", "/api/me/wants/x", "/api/me/Wants", "/api/me/want", "/api/me/wants%00", "/api/me/%FFstaples",
	"/api/recipes/1/staple/", "/api/recipes/1/staples", "/api/recipes/1/Staple", "/api/recipes/1/staple/x", "/api/recipes/%00/staple", "/api/recipes/%FF/staple",
	"/api/recipes/1/want/", "/api/recipes/1/wants", "/api/recipes/1/Want", "/api/recipes/1/want/x", "/api/recipes/%00/want", "/api/recipes/%FF/want",
	"/api/cooks/1/dismiss/", "/api/cooks/1/dismissed", "/api/cooks/1/Dismiss", "/api/cooks/1/dismiss/x", "/api/cooks/%00/dismiss", "/api/cooks/%FF/dismiss",
	// 3-5：写真
	"/api/recipes/1/photo/", "/api/recipes/1/photos", "/api/recipes/1/Photo", "/api/recipes/1/photo/x", "/api/recipes/%00/photo", "/api/recipes/%FF/photo", "/api/recipes/1/cooks/photo",
	// 3-6：フォロー（FL19）
	"/api/users", "/api/users/", "/api/users/1/", "/api/users/1/x", "/api/users/1/follow/", "/api/users/1/Follow", "/api/users/1/follows", "/api/users/1/followers/",
	"/api/users/1/following/x", "/api/users/1/follow/x", "/api/users/%00/follow", "/api/users/%FF", "/api/users/%FF/followers", "/api/Users/1", "/api/me/follow",
	"/api/%00", "/api/%FF", "/api/%ED%A0%80", "/api/recipes/%FF/cooks/mine", "/api/cooks/%00/tip",
	"/api/" + strings.Repeat("a", 100000),
}

// bsMinCells は、場所ごとの流すマス数の下限（実数。2026-11-21 に作り、2026-11-24 に 3-3 の ①の道を足して、そのとき流せた数に合わせ直した）
const bsMinUnknown = 574 // 知らない道のマスの下限（実数。パスの一覧が空・短くなったら落ちる）

var bsMinCells = map[bsPlace]int{plBody: 150, plField: 1075, plCT: 140, plPath: 260, plQuery: 140, plKey: 119, plAuth: 420, plMethod: 170}

// 「ある」の対：正しい入力は、全部の道で通る（壊れた入力が断られたのは、壊れていたからで、元の要求が悪いからではない）
func TestBrokenSweep_ValidBaseRequestsSucceed(t *testing.T) {
	c := newBsCtx(t)
	for _, r := range bsRoutes {
		req := c.base(r)
		rec := c.call(req.method, req.target, req.body, req.token, req.hdr...)
		if rec.Code != r.want {
			t.Errorf("[%s] 正しい入力の状態番号 = %d、期待 %d。本文: %.200s", r.name, rec.Code, r.want, rec.Body.String())
		}
	}
}

// 表にない道が、ソースに増えたら落ちる（Q2 の A：ソースの "/api/…" の文字列を拾って突き合わせる）
func TestBrokenSweep_RoutesMatchSource(t *testing.T) {
	files, err := filepath.Glob("*.go")
	if err != nil || len(files) == 0 {
		t.Fatalf("ソースが読めない: %v", err)
	}
	re := regexp.MustCompile(`"(/api[^"]*)"`)
	found := map[string][]string{}
	cutSuffix := 0
	readerSeen := map[string]int{}
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		// コメントの行は、道の文字列も CutSuffix も数えない（コメントに書いただけで「ソースにある」扱いになるのを防ぐ）
		for _, ln := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(strings.TrimSpace(ln), "//") {
				continue
			}
			for _, m := range re.FindAllStringSubmatch(ln, -1) {
				found[m[1]] = append(found[m[1]], f)
			}
			cutSuffix += strings.Count(ln, "strings.CutSuffix(")
			// 道を読み分ける関数の宣言（名前と数）。別の書き方（HasSuffix・Split など）で道を足しても、関数が増えれば気づく
			for _, fn := range routeReaderFuncs {
				if strings.HasPrefix(ln, "func "+fn+"(") {
					readerSeen[fn]++
				}
			}
		}
	}
	for _, fn := range routeReaderFuncs {
		if readerSeen[fn] != 1 {
			t.Errorf("道を読み分ける関数 %s の宣言が %d 個（1 個のはず）。道の読み分けが変わった。bsRoutes を見直して routeReaderFuncs を直すこと", fn, readerSeen[fn])
		}
	}
	// 拾えた数の確かめ（拾い方が壊れて 0 件になっても「全部一致」に見えるのを防ぐ）
	if len(found) < 9 {
		t.Fatalf("ソースから拾えた \"/api…\" が %d 種類しかない（9 種類以上のはず）: %v", len(found), found)
	}
	known := map[string]bool{}
	for lit := range nonRouteLiterals {
		known[lit] = true
		// ソースから消えた（古くなった）行は、表に残さない
		if _, ok := found[lit]; !ok {
			t.Errorf("nonRouteLiterals の %q が、ソースに見つからない（消えたので表からも消すこと）", lit)
		}
	}
	for _, r := range bsRoutes {
		if len(r.source) == 0 {
			t.Errorf("[%s] source がない", r.name)
		}
		for _, s := range r.source {
			known[s] = true
			if _, ok := found[s]; !ok {
				t.Errorf("[%s] 表にある %q が、ソースに見つからない（道が変わった・消えた）", r.name, s)
			}
		}
	}
	for lit, files := range found {
		if !known[lit] {
			t.Errorf("ソースに道 %q がある（%v）のに、bsRoutes にない。壊れた入力の表に足すこと", lit, files)
		}
	}
	if cutSuffix != routeSuffixCalls {
		t.Errorf("strings.CutSuffix の呼び出しが %d 個（表が前提にしているのは %d 個）。道の読み分けが増減した。bsRoutes を見直して routeSuffixCalls を直すこと", cutSuffix, routeSuffixCalls)
	}
}

// null の行は、空の行と同じに取りのぞく（ユーザー決定 A。api-design-minimum.md の「空の行」）。
// 一括テストの lenientNullRow の根拠：取りのぞいた結果が、空の行を送ったときと同じで、ほかの行は残る
func TestBrokenSweep_NullRowsAreDroppedLikeEmptyRows(t *testing.T) {
	c := newBsCtx(t)
	post := func(body string) map[string]any {
		return recipeOf(t, okMap(t, c.postRecipe(c.a.access, body, nextKey()), 201))
	}
	same := func(what string, got, want map[string]any) {
		t.Helper()
		for _, key := range []string{"ingredients", "steps"} {
			a, _ := json.Marshal(got[key])
			b, _ := json.Marshal(want[key])
			if string(a) != string(b) || len(got[key].([]any)) != 1 {
				t.Errorf("%s／%s：null の行 %s、空の行 %s（同じ 1 行になるはず）", what, key, a, b)
			}
		}
	}
	// 投稿の本文：行ごと null・名前と量が null の行
	withEmpty := post(`{"title":"x","ingredients":[{"name":"","amount":""},{"name":"塩","amount":"少々"}],"steps":["","混ぜる"]}`)
	same("行が null", post(`{"title":"x","ingredients":[null,{"name":"塩","amount":"少々"}],"steps":[null,"混ぜる"]}`), withEmpty)
	same("名前と量が null", post(`{"title":"x","ingredients":[{"name":null,"amount":null},{"name":"塩","amount":"少々"}],"steps":["","混ぜる"]}`), withEmpty)

	// 編集（PUT）も同じ
	put := func(body string) map[string]any {
		return recipeOf(t, okMap(t, c.call("PUT", fmt.Sprintf("/api/recipes/%d", c.r), body, c.a.access), 200))
	}
	same("PUT", put(`{"title":"x","ingredients":[null,{"name":"塩","amount":"少々"}],"steps":[null,"混ぜる"],"version":1}`), withEmpty)

	// アレンジ：親がいるとき（写しは読まずに捨てる）も、親が削除済みで写しを使うときも、null の行は空の行と同じ
	copyNull := map[string]any{"ingredients": []any{nil, map[string]any{"name": "塩", "amount": "少々"}}, "steps": []any{nil, "混ぜる"}}
	// 親がいるとき：親の写しの中の null の行があっても 201（写しは読まずに捨てる）
	liveParent := c.getRecipe(t, asInt(c.mustRecipe(t, c.a.access, validRecipe())["id"])) // 編集で版が上がった c.r は使わず、新しい親
	okMap(t, c.postRecipe(c.a.access, arrangeBody(liveParent, map[string]any{"parentCopy": copyNull}), nextKey()), 201)
	// 親が削除済みのとき：子は写しから作る。null の行が取りのぞかれて 1 行ずつ残ることを、保存された写し（base_snapshot）で確かめる
	gone := asInt(c.mustRecipe(t, c.a.access, validRecipe())["id"])
	goneDetail := c.getRecipe(t, gone)
	c.mustDelete(t, c.a.access, gone)
	child := recipeOf(t, okMap(t, c.postRecipe(c.a.access, arrangeBody(goneDetail, map[string]any{"parentCopy": copyNull}), nextKey()), 201))
	snap := c.queryString(t, "SELECT base_snapshot FROM recipes WHERE id = ?", asInt(child["id"]))
	var parsed struct {
		Ingredients []map[string]string `json:"ingredients"`
		Steps       []string            `json:"steps"`
	}
	if err := json.Unmarshal([]byte(snap), &parsed); err != nil {
		t.Fatalf("base_snapshot が読めない: %v（%s）", err, snap)
	}
	if len(parsed.Ingredients) != 1 || len(parsed.Steps) != 1 {
		t.Errorf("親が削除済みの写し：null の行が取りのぞかれていない（材料 %d 行・手順 %d 個。どちらも 1 のはず）: %s", len(parsed.Ingredients), len(parsed.Steps), snap)
	}
}

// E3 の道具（bsSnapshot）が、保存の変化を本当に見られるか（「ない」だけでなく「ある」の対）。
// 表の中身が変わる・行が増える・番号だけが進む（作って消した）は見える。
// login_attempts は、ログインの道（skipLogin）のときだけ見ない（失敗した試みを数える表なので、増えてよい）。ほかの道では差になる
func TestBrokenSweep_SnapshotSeesChanges(t *testing.T) {
	c := newBsCtx(t)
	s0 := c.bsSnapshot(t, false)
	if d := bsDiff(s0, c.bsSnapshot(t, false)); len(d) != 0 {
		t.Fatalf("何もしていないのに差が出た: %v", d)
	}
	c.exec(t, "UPDATE recipes SET title = 'ちがう' WHERE id = ?", c.r)
	if d := bsDiff(s0, c.bsSnapshot(t, false)); len(d) != 1 || !strings.HasPrefix(d[0], "recipes") {
		t.Errorf("行の中身の変更が見えない: %v", d)
	}
	s1 := c.bsSnapshot(t, false)
	c.exec(t, "INSERT INTO idempotency_keys (user_id, key, recipe_id, created_at) VALUES (1, 'k', ?, '2026-11-21T00:00:00Z')", c.r)
	if d := bsDiff(s1, c.bsSnapshot(t, false)); len(d) != 1 || !strings.HasPrefix(d[0], "idempotency_keys") {
		t.Errorf("行の追加が見えない: %v", d)
	}
	// 作って消した：行は元どおりでも、番号（sqlite_sequence）だけ進む
	s2 := c.bsSnapshot(t, false)
	id := asInt(c.mustRecipe(t, c.a.access, validRecipe())["id"])
	c.mustDelete(t, c.a.access, id)
	d := bsDiff(s2, c.bsSnapshot(t, false))
	hasSeq := false
	for _, x := range d {
		hasSeq = hasSeq || strings.HasPrefix(x, "sqlite_sequence")
	}
	if !hasSeq {
		t.Errorf("作って消したときの番号の進み（sqlite_sequence）が見えない: %v", d)
	}
	// 失敗したログイン：login_attempts が増える。ログインの道では見ず、ほかの道では差になる
	s3, s3login := c.bsSnapshot(t, false), c.bsSnapshot(t, true)
	c.login(c.a.email, "ちがうパスワード1")
	if n := c.count(t, "SELECT COUNT(*) FROM login_attempts"); n == 0 {
		t.Fatal("失敗したログインが login_attempts に記録されていない（この確かめの前提）")
	}
	if d := bsDiff(s3login, c.bsSnapshot(t, true)); len(d) != 0 {
		t.Errorf("ログインの道で、login_attempts の増加が差になった: %v", d)
	}
	if d := bsDiff(s3, c.bsSnapshot(t, false)); len(d) == 0 {
		t.Error("ログイン以外の道では、login_attempts の増加が差にならない（見逃す）")
	}
}

// logout の refreshToken の決まり（api-design-minimum.md の logout・refresh の行。シナリオ H9）：
// 文字でない値・NUL を含む文字・空白だけは「使えない札」＝ logout は 204（保存は何も変わらず、ほかの人の札は生きている）、
// 取り直しは 401。null・空の文字・欄なし・本文の中の壊れた字は 400。一括テストの「logout は受け入れてよい」の根拠
func TestBrokenSweep_LogoutRefreshTokenForms(t *testing.T) {
	c := newBsCtx(t)
	for _, raw := range []string{`123`, `1e999`, `-1e999`, `99999999999999999999`, `[]`, `{}`, `true`, `"a\u0000b"`, `"   "`, `"` + strings.Repeat("a", 63000) + `"`} {
		body := `{"refreshToken":` + raw + `}`
		before := c.bsSnapshot(t, false)
		if rec := c.call("POST", "/api/auth/logout", body, ""); rec.Code != 204 {
			t.Errorf("logout %.40s：状態番号 %d（204 のはず）: %.200s", body, rec.Code, rec.Body.String())
		}
		if d := bsDiff(before, c.bsSnapshot(t, false)); len(d) != 0 {
			t.Errorf("logout %.40s：保存が変わった: %v", body, d)
		}
		assertErr(t, c.call("POST", "/api/auth/refresh", body, ""), 401, "unauthorized")
	}
	// A が、有効なアクセストークンを付けて、使えない札で logout：204。A のアクセストークンを作ったログイン（端末）が終わる
	// （決まり。4-1 の見直しの F5 で、ログアウトは「そのログインの札の行を取り消す」になった）ので、同じログインの
	// 取り直しの札も 401。ほかの人（B）の札は巻き込まれない
	if rec := c.call("POST", "/api/auth/logout", `{"refreshToken":1e999}`, c.a.access); rec.Code != 204 {
		t.Errorf("A のアクセストークンつきの logout が %d（204 のはず）", rec.Code)
	}
	c.assertUnauthorized(t, c.a.access)
	if rec := c.refresh(c.a.refresh); rec.Code != 401 {
		t.Errorf("A のアクセストークンつきの logout のあと、同じログインの取り直しの札がまだ使える（%d。401 のはず）", rec.Code)
	}
	// ほかの人（B）の札が、生きている
	c.assertMeOK(t, c.b.access, c.b.id)
	if rec := c.refresh(c.b.refresh); rec.Code != 200 {
		t.Errorf("B の取り直しが %d（200 のはず）", rec.Code)
	}
	for _, body := range []string{`{"refreshToken":null}`, `{"refreshToken":""}`, `{}`, `{"refreshToken":"\ud800"}`, "{\"refreshToken\":\"\xff\"}"} {
		assertErr(t, c.call("POST", "/api/auth/logout", body, ""), 400, "invalid")
		assertErr(t, c.call("POST", "/api/auth/refresh", body, ""), 400, "invalid")
	}
}

// 省略できる欄の null は「ない」と同じ（一括テストの lenientNull の根拠）。値が正しく保存される：
// description は空、調理時間・人数分は null、材料の量は空。必須の欄（title）の null は 400
func TestBrokenSweep_OptionalNullsMeanOmitted(t *testing.T) {
	c := newBsCtx(t)
	m := recipeOf(t, okMap(t, c.postRecipe(c.a.access,
		`{"title":"x","description":null,"ingredients":[{"name":"塩","amount":null}],"steps":["s"],"cookingMinutes":null,"servings":null}`, nextKey()), 201))
	if m["description"] != "" || m["cookingMinutes"] != nil || m["servings"] != nil {
		t.Errorf("省略と同じにならない: description=%v cookingMinutes=%v servings=%v", m["description"], m["cookingMinutes"], m["servings"])
	}
	if ing, _ := m["ingredients"].([]any); len(ing) != 1 || ing[0].(map[string]any)["amount"] != "" {
		t.Errorf("材料の量が null のとき、空になっていない: %v", m["ingredients"])
	}
	assertErr(t, c.postRecipe(c.a.access, `{"title":null,"ingredients":[{"name":"塩","amount":"1"}],"steps":["s"]}`, nextKey()), 400, "invalid")

	// 材料の量：どの行でも同じ（1 行目だけでなく 2 行目も）
	m2 := recipeOf(t, okMap(t, c.postRecipe(c.a.access,
		`{"title":"x","ingredients":[{"name":"塩","amount":"1"},{"name":"胡椒","amount":null}],"steps":["s"]}`, nextKey()), 201))
	if ing, _ := m2["ingredients"].([]any); len(ing) != 2 || ing[1].(map[string]any)["amount"] != "" {
		t.Errorf("2 行目の量が null のとき、空になっていない: %v", m2["ingredients"])
	}

	// 作ってみた：tip・note・reasons が null のとき、省略した記録と同じに保存される（コツが文字「null」で残るなどが起きない）
	cookKeys := []string{"result", "tip", "note", "reasons"}
	cookOf := func(body string) string {
		m := okMap(t, c.call("POST", fmt.Sprintf("/api/recipes/%d/cooks", c.r), body, c.b.access, "Idempotency-Key", nextKey()), 201)
		ck, _ := m["cook"].(map[string]any)
		var parts []string
		for _, k := range cookKeys {
			parts = append(parts, fmt.Sprintf("%s=%v", k, ck[k]))
		}
		return strings.Join(parts, " ")
	}
	for _, pair := range [][2]string{
		{`{"result":"good","tip":null,"reasons":null}`, `{"result":"good"}`},
		{`{"result":"fail","reasons":["taste"],"note":null}`, `{"result":"fail","reasons":["taste"]}`},
		{`{"result":"fail","reasons":null,"note":"しょっぱい"}`, `{"result":"fail","note":"しょっぱい"}`},
	} {
		if got, want := cookOf(pair[0]), cookOf(pair[1]); got != want {
			t.Errorf("null が省略と同じにならない: %s → %q、省略 → %q", pair[0], got, want)
		}
	}
	// 保存された tip に、文字「null」が入っていない
	if n := c.count(t, "SELECT (SELECT COUNT(*) FROM tips WHERE body = 'null') + (SELECT COUNT(*) FROM cooks WHERE note = 'null')"); n != 0 {
		t.Errorf("tip・note に文字「null」が保存された（%d 件）", n)
	}

	// アレンジ：親がいるとき、parentCopy が null は、書かないのと同じ（子の材料・手順は、送った本文のまま）
	liveParent := c.getRecipe(t, asInt(c.mustRecipe(t, c.a.access, validRecipe())["id"]))
	withNull := recipeOf(t, okMap(t, c.postRecipe(c.a.access, arrangeBody(liveParent, map[string]any{"parentCopy": nil}), nextKey()), 201))
	without := recipeOf(t, okMap(t, c.postRecipe(c.a.access, arrangeBody(liveParent, map[string]any{"parentCopy": omit{}}), nextKey()), 201))
	for _, key := range []string{"ingredients", "steps"} {
		a, _ := json.Marshal(withNull[key])
		b, _ := json.Marshal(without[key])
		if string(a) != string(b) {
			t.Errorf("parentCopy が null のときの %s が、書かないときとちがう: %s／%s", key, a, b)
		}
	}
	// リベンジ版の revengeOf が null は、書かないのと同じ（普通のアレンジ：kind は arrange・revenge_links に行を作らない。3-2 の PR ②）
	linksBefore := c.count(t, "SELECT COUNT(*) FROM revenge_links")
	for name, over := range map[string]map[string]any{"null": {"revengeOf": nil}, "書かない": {"revengeOf": omit{}}} {
		got := recipeOf(t, okMap(t, c.postRecipe(c.a.access, arrangeBody(liveParent, over), nextKey()), 201))
		if k := got["arrange"].(map[string]any)["kind"]; k != "arrange" {
			t.Errorf("revengeOf が %s のときの kind = %v、期待 arrange（普通のアレンジ）", name, k)
		}
	}
	if n := c.count(t, "SELECT COUNT(*) FROM revenge_links"); n != linksBefore {
		t.Errorf("revengeOf が null・書かないのに revenge_links が %d → %d 行", linksBefore, n)
	}
}

// 壊れた字を保存してしまった形を、本当に見つけられるか（M2 の道具の「ある」の対）
func TestBrokenSweep_BrokenStoredSeesBadText(t *testing.T) {
	c := newBsCtx(t)
	if bad := c.bsBrokenStored(t); len(bad) != 0 {
		t.Fatalf("何もしていないのに壊れた字がある: %v", bad)
	}
	for name, v := range map[string]string{"NUL": "a\x00b", "不正バイト": "a\xffb", "置きかえ字": "a�b"} {
		c.exec(t, "UPDATE recipes SET description = ? WHERE id = ?", v, c.r)
		if bad := c.bsBrokenStored(t); len(bad) != 1 || bad[0] != "recipes.description" {
			t.Errorf("%s が見えない: %v", name, bad)
		}
	}
}
