package main

// 3-2 の PR ① で足した道の、アクセスログの道の名前（logging.go の routeOf）。名前を取りちがえると集計が混ざるので、表で 1 つずつ確かめる。
// 番号として読めない道は routeUnmatch（serve の振り分けで 404 になるのと同じ決まり）。

import (
	"fmt"
	"testing"
)

func TestTips_RouteOfNames(t *testing.T) {
	cases := []struct{ path, want string }{
		{"/api/recipes/5/tips", "/api/recipes/{id}/tips"},
		{"/api/tips/7/thanks", "/api/tips/{id}/thanks"},
		{"/api/cooks/3/tip", "/api/cooks/{id}/tip"}, // PUT・DELETE とも同じ名前（メソッドはログの別の欄）
		{"/api/cooks/3", "/api/cooks/{id}"},
		{"/api/me/received", "/api/me/received"}, // ?recipe= 付きも同じ（? のあとは URL のパスに入らない。下の HTTP 越しのテスト）
		{"/api/recipes/5/cooks", "/api/recipes/{id}/cooks"},
		{"/api/recipes/5", "/api/recipes/{id}"},
		// 読めない番号・ちがう下の道は routeUnmatch
		{"/api/recipes/abc/tips", routeUnmatch},
		{"/api/recipes/0/tips", routeUnmatch},
		{"/api/tips/abc/thanks", routeUnmatch},
		{"/api/tips/0/thanks", routeUnmatch},
		{"/api/tips/7", routeUnmatch},
		{"/api/tips/7/thanks/", routeUnmatch},
		{"/api/tips/", routeUnmatch},
		{"/api/me/received/", routeUnmatch},
		{"/api/me", routeUnmatch},
		{"/api/cooks/abc/tip", routeUnmatch},
	}
	for _, c := range cases {
		if got := routeOf(c.path); got != c.want {
			t.Errorf("routeOf(%q) = %q、期待 %q", c.path, got, c.want)
		}
	}
	// 「ある」の対：表の名前は、どれも別々（2 つの道が同じ名前になっていない）
	seen := map[string]string{}
	for _, c := range cases {
		if c.want == routeUnmatch {
			continue
		}
		if p, ok := seen[c.want]; ok && p != c.path {
			t.Errorf("道 %q と %q が同じ名前 %q", p, c.path, c.want)
		}
		seen[c.want] = c.path
	}
}

// HTTP 越しに、アクセスログの route を確かめる（routeOf を通す所で取りちがえていないか）。?recipe= 付きの届いたことも /api/me/received
func TestTips_RouteInAccessLog(t *testing.T) {
	buf := lgCapture(t) // NewHandler が差しかえ後のログを取るよう、環境より先に
	e := newCkEnv(t)
	noRates(t)
	a := e.signup(t, 2)
	cook, tip := e.newTip(t, a.access, "コツ")
	cases := []struct {
		method, target, token string
		status                int
		route                 string
	}{
		{"GET", fmt.Sprintf("/api/recipes/%d/tips", e.r), "", 200, "/api/recipes/{id}/tips"},
		{"PUT", fmt.Sprintf("/api/tips/%d/thanks", tip), e.o.access, 204, "/api/tips/{id}/thanks"},
		{"DELETE", fmt.Sprintf("/api/tips/%d/thanks", tip), e.o.access, 204, "/api/tips/{id}/thanks"},
		{"GET", "/api/me/received", e.o.access, 200, "/api/me/received"},
		{"GET", fmt.Sprintf("/api/me/received?recipe=%d", e.r), e.o.access, 200, "/api/me/received"},
		{"DELETE", fmt.Sprintf("/api/cooks/%d/tip", cook), a.access, 204, "/api/cooks/{id}/tip"},
		{"GET", "/api/tips/abc/thanks", e.o.access, 404, routeUnmatch},
	}
	for _, c := range cases {
		buf.Reset()
		assertStatus(t, e.call(c.method, c.target, nil, c.token), c.status)
		acc := lgAccess(lgLines(t, buf))
		if len(acc) != 1 {
			t.Fatalf("%s %s：アクセスログが %d 行", c.method, c.target, len(acc))
		}
		if acc[0]["route"] != c.route {
			t.Errorf("%s %s：route = %v、期待 %q", c.method, c.target, acc[0]["route"], c.route)
		}
	}
}
