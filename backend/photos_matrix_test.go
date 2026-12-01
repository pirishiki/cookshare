package main

// 3-5 写真（サーバー）の「全マスの表」。docs/photo-design.md の 7 節の軸を、そのまま機械にしたテスト。
// 「道 × 送るもの × 誰が × レシピ × 状況」の全部の組み合わせを数え、ありえない組み合わせは phImpossible に理由つきで書く（黙って除かない）。
// 残りのマスを 1 マスずつ別の人・別のレシピで流し、返事（状態番号・code）と、そのあとの置き場・DB の中身を phWant の期待と突き合わせる。
// 結果の軸（201・200・400・413・415・403・404・429・502・結果が分からない）は、phWant が出す値として、全部が出ることを確かめる。
//
// 表にないマス：軸に足した値（phItem）が phWant・phImpossible のどちらでも答えられないと、その場で落ちる。
// 設計書の軸との突き合わせ：TestPhotosMatrix_AxesMatchDesignDoc が、設計書 7 節の表の値と、ここの軸を 1 つずつ比べる
// （設計書にあるのにここにない値・ここだけにある値〔phExtra〕の両方を見つける）。
//
// 設計書の 7 節にない値を、この表が足したもの（phExtra）：
//   送るもの  「なし」（DELETE の値）。「file が 0 個」・結果の「500（DB 失敗）」は、2026-11-26 に設計書 7 節の軸へ足された（表の側も軸に移した）
//   状況      なし（「S3 に置けない」は、3-5 のレビュー 2 回目の R4 で設計書 7 節の状況へ移した）。「1 時間 20 回」「1 人 200 枚」「全体 2 GiB」
//             「替えるとき古い分を引く」「同じ札で別のレシピ」は、3-5 のレビュー 1 回目（2026-11-26）で、設計書 7 節の状況へ移した
//   送るもの  「PNG（メタ情報つき）」「WebP（EXIF つき）」「WebP の縦横の食いちがい」「WebP（動く印だけ）」は、レビュー 2 回目の R3 で 7 節へ足した
//   結果      「結果が分からない」は、状況「送っている間に離れた」のあとで確かめる（サーバーから見ると、相手が離れて読み取りが途中で切れること）
//   誰が      「札が取り直せる／取り直せない」は、サーバーから見ると 401 のあとに refresh で取り直せる・取り直せない、の 2 通りとして流す

import (
	"bytes"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// 軸
// ---------------------------------------------------------------------------

// phItem は、設計書 7 節の「軸の値」の 1 つ（doc は設計書の文字そのまま。vals は、そのうち流す値）
type phItem struct {
	doc  string
	vals []string
}

const (
	rPutNew  = "PUT（初めて）"
	rPutRep  = "PUT（替える）"
	rDelHas  = "DELETE（ある）"
	rDelNone = "DELETE（ない）"

	iJPEG    = "JPEG"
	iPNG     = "PNG"
	iWebP    = "WebP"
	i2MB     = "2 MB ちょうど"
	i2MBp1   = "2 MB + 1 バイト"
	iEmpty   = "空"
	iTwo     = "2 つ"
	iZero    = "file が 0 個"
	iGIF     = "GIF"
	iSVG     = "SVG"
	iHEIC    = "HEIC"
	iFake    = "拡張子だけ偽装"
	iBomb    = "画素数が多すぎる（小さなファイル）"
	iCut     = "途中で切れた"
	iEXIF    = "EXIF／位置情報つき"
	iPNGMeta = "PNG（メタ情報つき）"
	iWebPExf = "WebP（EXIF つき）"
	iWebPDim = "WebP の縦横の食いちがい"
	iWebPAni = "WebP（動く印だけ）"
	iHugeCL  = "巨大な Content-Length"
	iNoInput = "なし"

	wAuthor  = "作者"
	wOther   = "他人（403）"
	wNone    = "ログインなし（401）"
	wRetry   = "札が取り直せる"
	wNoRetry = "札が取り直せない"

	rcExists = "ある"
	rcGone   = "消えた（404）"
	rcVanish = "送っている間に消えた"

	sSame       = "そのまま"
	sSecond     = "同じ札の 2 回目"
	sLeave      = "送っている間に離れた"
	sOtherUser  = "人が変わった"
	sConcurrent = "替えている間に別の替え"
	sDBFail     = "DB の失敗（S3 の物を消す）"
	sStuckDel   = "S3 の削除に失敗（孤児→掃除）"
	sSweep      = "掃除と書き込みが重なった（24 時間未満は消さない）"
	sRestore    = "バックアップから戻した直後"
	sRate       = "1 時間 20 回に達している"
	sColl       = "1 人 200 枚に達している"
	sFull       = "全体 2 GiB に達している"
	sFits       = "替えるとき古い分を引く（ちょうど 2 GiB まで通る）"
	sOtherKey   = "同じ札で別のレシピ"
	sNoPlace    = "S3 に置けない"
	// 設計書 7 節の文字そのまま（括弧の中は、結果の 502 の元だという説明。軸の値の名前は sNoPlace）
	sNoPlaceDoc = "S3 に置けない（結果の 502 の元）"
)

var (
	phRoads = []phItem{
		{rPutNew, []string{rPutNew}}, {rPutRep, []string{rPutRep}}, {rDelHas, []string{rDelHas}}, {rDelNone, []string{rDelNone}},
	}
	phInputs = []phItem{
		{"正しい JPEG／PNG／WebP", []string{iJPEG, iPNG, iWebP}},
		{iZero, []string{iZero}},
		{"2 MB ちょうど／+1 バイト", []string{i2MB, i2MBp1}},
		{"空", []string{iEmpty}},
		{"2 つ", []string{iTwo}},
		{"GIF／SVG／HEIC", []string{iGIF, iSVG, iHEIC}},
		{"拡張子だけ偽装", []string{iFake}},
		{iBomb, []string{iBomb}},
		{"途中で切れた", []string{iCut}},
		{iEXIF, []string{iEXIF}},
		{iPNGMeta, []string{iPNGMeta}},
		{iWebPExf, []string{iWebPExf}},
		{iWebPDim, []string{iWebPDim}},
		{iWebPAni, []string{iWebPAni}},
		{"巨大な Content-Length", []string{iHugeCL}},
	}
	phInputsExtra = []string{iNoInput} // 設計書 7 節にない値は「なし」（DELETE の値）だけ。「file が 0 個」は設計書の軸にある
	phWho         = []phItem{
		{"作者", []string{wAuthor}}, {"他人（403）", []string{wOther}}, {"ログインなし（401）", []string{wNone}},
		{"札が取り直せる／取り直せない", []string{wRetry, wNoRetry}},
	}
	phRecipes = []phItem{
		{"ある", []string{rcExists}}, {"消えた（404）", []string{rcGone}}, {"送っている間に消えた", []string{rcVanish}},
	}
	phSits = []phItem{
		{"そのまま", []string{sSame}}, {"同じ札の 2 回目", []string{sSecond}}, {"送っている間に離れた", []string{sLeave}}, {"人が変わった", []string{sOtherUser}}, {"替えている間に別の替え", []string{sConcurrent}},
		{sDBFail, []string{sDBFail}}, {sNoPlaceDoc, []string{sNoPlace}}, {sStuckDel, []string{sStuckDel}}, {sSweep, []string{sSweep}}, {"バックアップから戻した直後", []string{sRestore}},
		{sRate, []string{sRate}}, {sColl, []string{sColl}}, {sFull, []string{sFull}}, {sFits, []string{sFits}}, {sOtherKey, []string{sOtherKey}},
	}
	phSitsExtra []string // 設計書 7 節にない状況は、もうない（「S3 に置けない」は R4 で 7 節へ移した）。値を足すなら、設計書にも足す
	// 設計書の結果の軸。phWant が、全部を（結果が分からない＝sLeave のあとの送り直しを含め）出すことを確かめる
	phResults = []string{"201", "200", "400", "413", "415", "403", "404", "409", "429", "502", "500", "結果が分からない"}
)

func phFlat(items []phItem, extra []string) []string {
	var out []string
	for _, it := range items {
		out = append(out, it.vals...)
	}
	return append(out, extra...)
}

// phCell は、表の 1 マス
type phCell struct{ road, input, who, recipe, sit string }

func (c phCell) String() string {
	return fmt.Sprintf("[%s｜%s｜%s｜レシピ%s｜%s]", c.road, c.input, c.who, c.recipe, c.sit)
}

func phAllCells() []phCell {
	var out []phCell
	for _, r := range phFlat(phRoads, nil) {
		for _, in := range phFlat(phInputs, phInputsExtra) {
			for _, w := range phFlat(phWho, nil) {
				for _, rc := range phFlat(phRecipes, nil) {
					for _, s := range phFlat(phSits, phSitsExtra) {
						out = append(out, phCell{r, in, w, rc, s})
					}
				}
			}
		}
	}
	return out
}

var phValidInputs = map[string]bool{iJPEG: true, iPNG: true, iWebP: true, i2MB: true, iEXIF: true, iPNGMeta: true, iWebPExf: true}

// phMetaInputs は、メタ情報（残ってはいけない目印）を中に入れた「送るもの」。保存された物に目印が残らず、残すもの（ICC）は残ることを、全マスで確かめる
var phMetaInputs = map[string]bool{iEXIF: true, iPNGMeta: true, iWebPExf: true}

func phIsPut(c phCell) bool { return strings.HasPrefix(c.road, "PUT") }

// phImpossible は、ありえない組み合わせの理由（空ならありえる）。ここに書いたものだけを表から除く
func phImpossible(c phCell) string {
	put := phIsPut(c)
	// 2026-11-27：「PUT は file を送る」「DELETE は本文を送らない」で、本文のない PUT・本文つきの DELETE を除いていた。どちらも送れる要求なので流す
	// （本文のない PUT は「ファイルがない」の 400。DELETE は本文を読まない＝deletePhoto は r を受けとらない）
	validIn := phValidInputs[c.input]
	// 2026-11-28：「札が取り直せる」は、最初の 401 のあと refresh で取り直し、作者として最後まで進む（runCell の wRetry）。
	// 作者だけを奥まで進むとして、取り直す人の置き場・DB の状況と「途中で消える」を除いていた（除きすぎ）ので、作者と同じに数える
	author := c.who == wAuthor || c.who == wRetry
	// 置く・消すところまで進める組み合わせ。「途中で消える」も、消すのは差しこみ口（置いたあと）なので、そこまでは「ある」と同じ所を通る
	deep := author && (c.recipe == rcExists || c.recipe == rcVanish)
	// 状況の多くは、サーバーの処理の途中に差しこむ失敗（hook）。要求がその所まで進まなければ、その状況そのものが起きない（定義上ない）
	const needDeepValid = "置く・消す所まで進む（作者か札を取り直した人・レシピがあるか途中で消える・検査を通る入力）ときの状況"
	switch c.sit {
	case sLeave:
		if !put {
			return "定義上ない：「送っている間に離れる」は、サーバーが本文を読んでいる間の状況。DELETE は本文を読まずに返す（deletePhoto は本文を受けとらない）ので、その間がない"
		}
	case sOtherUser:
		if c.who != wOther {
			return "定義上ない：「人が変わった」は、送る人が作者から他人に変わること。誰が＝他人のときだけの状況"
		}
	case sConcurrent, sSweep, sNoPlace:
		if !(put && deep && validIn) {
			return "定義上ない：置き場に置く途中の状況（PUT・作者か札を取り直した人・レシピがあるか途中で消える・検査を通る入力のときだけ、置く所まで進む）"
		}
	case sDBFail:
		if !((put && deep && validIn) || (c.road == rDelHas && deep)) {
			return "定義上ない：DB のトランザクションの中の失敗（" + needDeepValid + "。DELETE は行があるとき）"
		}
	case sStuckDel:
		if !((c.road == rPutRep && deep && validIn) || (c.road == rDelHas && deep)) {
			return "定義上ない：古い物を消す途中の状況。消す古い物がある（PUT の替える・DELETE のある）道で、そこまで進むときだけ"
		}
	case sRestore:
		if !((c.road == rPutRep && deep && validIn) || (c.road == rDelHas && deep)) {
			return "定義上ない：「戻したあとに行はあるが S3 に物がない」は、写真の行がある道（替える PUT・ある DELETE）で、置く・消す所まで進むときの状況。ほかの道・断られる要求には、その行を読む所がない"
		}
	// 上限（速さ・枚数・合計）は、送る人・レシピによらず、その状態にできる（断られる要求でも送れる）ので除かない。期待は phWant の判定の順で決まる
	case sFits:
		if !(c.road == rPutRep && deep && validIn) {
			return "定義上ない：「替えるとき古い分を引く」は、写真がすでにある PUT（替える）で、検査を通って合計を数える所まで進むときの状況。ほかの道には引く古い分がなく、断られる要求は数える所まで進まない"
		}
	case sOtherKey:
		if !put {
			return "定義上ない：「番号札がほかの要求に使われた」は、サーバーの番号札の記録の状況。DELETE は番号札を読まず記録もしないので、その記録がない"
		}
	}
	if c.recipe == rcVanish {
		// この表の「送っている間に消えた」は、PUT が置き場に置いたあと・保存の前の差しこみ口（photos.go の runBeforeTxHook("photo")）でレシピを消すこと。
		// putPhoto の判定の順（札 401 → レシピ 404・他人 403 → 番号札が済み 409／200 → 本文の検査 → 上限の前確認 429 → 置き場 502 → 差しこみ口 → savePhotoRow）で、
		// 差しこみ口より前に返る要求には、その時点がない。差しこみ口まで進む状況（替え・掃除・DB・削除の失敗・戻し・上限の境目）は vanishWith で流す
		const at = "定義上ない：「途中でレシピが消える」は、置き場に置いたあと・保存の前の差しこみ口（runBeforeTxHook(\"photo\")）で消す状況。"
		switch {
		case !put:
			return at + "DELETE はその所を通らない（読む・消すが 1 つのトランザクション）"
		case !author:
			return at + "401・403 の要求は、判定の順で差しこみ口より前に返る"
		case !validIn:
			return at + "検査で断られる入力は、判定の順で差しこみ口より前に返る（本文の検査は置き場より前）"
		case c.sit == sLeave:
			return at + "送っている間に離れた要求は、本文を読み切る前に切れ、差しこみ口まで進まない"
		case c.sit == sNoPlace:
			return at + "置き場に置けない要求は、判定の順で差しこみ口の直前に 502 を返す"
		case c.sit == sRate || c.sit == sFull || (c.sit == sColl && c.road == rPutNew):
			return at + "上限に当たる要求は、置き場より前の上限の前確認で 429 を返す（替える PUT の 1 人 200 枚は枚数が増えないので通り、差しこみ口まで進む）"
		case c.sit == sOtherKey:
			return at + "別のレシピで済んだ番号札は、本文を読む前の番号札の確認で 409 を返す"
		}
	}
	return ""
}

// phRes は、1 マスの期待（status が 0 でなければ code が空のものは成功）
type phRes struct {
	status int
	code   string
}

// phInputResult は、受け取りの検査の結果（通る入力は status 0）
func phInputResult(in string) phRes {
	switch in {
	case i2MBp1, iHugeCL:
		return phRes{413, phCodeTooLarge}
	case iEmpty, iTwo, iZero, iBomb, iCut, iWebPDim, iWebPAni, iNoInput: // 縦横の食いちがい・動く印だけ（最上位に画像がある動く WebP）は壊れた画像として 400（P20）。本文のない PUT は「ファイルがない」の 400
		return phRes{400, phCodeInvalid}
	case iGIF, iSVG, iHEIC, iFake:
		return phRes{415, phCodeUnsupported}
	}
	return phRes{}
}

// phWant は、1 マスの期待（ありえないマスは呼ばない）。判定の順：札 401 → レシピ 404／他人 403 → 検査 → 上限・DB・置き場 → 保存
func phWant(c phCell) phRes {
	who := c.who
	if who == wRetry {
		who = wAuthor // 取り直したあとの結果（最初の 401 は、流す側が別に確かめる）
	}
	switch {
	case who == wNone || who == wNoRetry:
		return phRes{401, "unauthorized"}
	case c.recipe == rcGone || c.recipe == rcVanish:
		return phRes{404, "not_found"}
	case who == wOther:
		return phRes{403, "forbidden"}
	}
	if !phIsPut(c) {
		if c.sit == sDBFail {
			return phRes{500, phCodeServer}
		}
		return phRes{204, ""}
	}
	if c.sit == sOtherKey {
		return phRes{409, "conflict"} // 番号札の確認は本文を見る前（D2）。検査で断られる中身でも 409
	}
	if r := phInputResult(c.input); r.status != 0 {
		return r // 検査は上限・保存より先
	}
	switch c.sit {
	case sColl:
		if c.road == rPutNew {
			return phRes{429, phCodeCollection}
		}
		return phRes{200, ""} // 替えるのは枚数が増えないので通る
	case sFull:
		return phRes{429, phCodeStorageFull}
	case sFits:
		return phRes{200, ""} // 古い分を引いた「替えたあとの合計」がちょうど上限なので通る（P15）
	case sDBFail:
		return phRes{500, phCodeServer}
	case sNoPlace:
		return phRes{502, phCodeBadGateway}
	case sRate:
		return phRes{429, phCodeWriteRate}
	case sConcurrent:
		return phRes{200, ""} // 先に別の替えが入るので、「初めて」のつもりでも替えになる
	}
	if c.road == rPutNew {
		return phRes{201, ""}
	}
	return phRes{200, ""}
}

// phSecondStatus は、「同じ札の 2 回目」の期待：最初が成功なら 200（最初の返事）、失敗なら同じ失敗
func phSecondRes(first phRes) phRes {
	if first.status == 201 || first.status == 200 {
		return phRes{200, ""}
	}
	return first
}

// ---------------------------------------------------------------------------
// 表そのものの確かめ（数・軸・設計書）
// ---------------------------------------------------------------------------

type phCounts struct{ all, impossible, run, put, del int }

func phCount() phCounts {
	var c phCounts
	for _, cell := range phAllCells() {
		c.all++
		if phImpossible(cell) != "" {
			c.impossible++
			continue
		}
		c.run++
		if phIsPut(cell) {
			c.put++
		} else {
			c.del++
		}
	}
	return c
}

// マスの数は、軸の積と、ありえない組み合わせの数と、流すマスの数を「ちょうど」で縛る（軸に値を足したら、ここも直す）
func TestPhotosMatrix_CountsAreExact(t *testing.T) {
	c := phCount()
	roads, inputs, who, recipes, sits := len(phFlat(phRoads, nil)), len(phFlat(phInputs, phInputsExtra)), len(phFlat(phWho, nil)), len(phFlat(phRecipes, nil)), len(phFlat(phSits, phSitsExtra))
	if want := roads * inputs * who * recipes * sits; c.all != want {
		t.Errorf("全マス = %d、期待 道 %d × 送るもの %d × 誰が %d × レシピ %d × 状況 %d ＝ %d", c.all, roads, inputs, who, recipes, sits, want)
	}
	if c.impossible+c.run != c.all {
		t.Errorf("ありえない %d ＋ 流す %d ＝ %d、全マス %d と合わない", c.impossible, c.run, c.impossible+c.run, c.all)
	}
	// 流すマスの内訳（送るもの 21 個＝PUT の 20 ＋「なし」）：DELETE（なし）の分 53 ＋ 検査を通る PUT の送るもの 7 個 × 105 ＋ 検査で断られる PUT の送るもの 13 個 × 90 ＝ 1958。
	//   検査を通る 1 個ぶん 105 ＝ PUT（初めて）51 ＋ PUT（替える）54。検査で断られる 1 個ぶん 90 ＝ 45 × PUT の 2 道（置く所まで進まない状況は除かれる）。
	//   この前の版（送るもの 17 個）は、5 × 105 ＋ 11 × 90 ＋ 53 ＝ 1568 だった（R3 で通る 2 個・断られる 2 個を足した）。
	// 1568 の内訳（前の版）：前の 1175 ＋ 新しい状況の分 393 ＝ 1568。
	//   同じ札で別のレシピ：PUT の 2 道 × 送るもの 16 × 誰が 5 × レシピ（ある・消えた）2 ＝ 320
	//   1 人 200 枚・全体 2 GiB：作者・レシピあり・送るもの（PUT 2 道 × 16 ＋ DELETE 2 道 × 1 ＝ 34）が各 34 ＝ 68
	//   替えるとき古い分を引く：PUT（替える）× 検査を通る送るもの 5 ＝ 5
	// 2026-11-27：上限の 3 つの状況（速さ・枚数・合計）を、作者でない・レシピがない要求でも流すようにした（断られる要求でも、上限の状態にはできる。
	//   「結果がほかのマスと同じ」は除く理由にならない＝impossible_kinds_test.go）。足したのは 状況 3 × 誰が×レシピ 9 組（途中で消えるを除く 2 レシピ × 5 人 − 作者×あり）× 道と送るもの 42（PUT 2 道 × 20 ＋ DELETE 2 道 × 1）＝ 1134
	// 同じ日：本文のない PUT（検査で断られる送るものと同じ 90）・本文つきの DELETE（どの送るものでも、DELETE の 53）も流すようにした。
	//   DELETE 53 × 送るもの 21 ＋ 検査を通る PUT 7 × 105 ＋ 検査で断られる PUT 14（13 ＋ なし）× 90 ＋ 上限 3 × 9 組 × 道と送るもの 84（4 道 × 21）＝ 5376
	// 2026-11-28：「札が取り直せる」を作者と同じに奥まで流し、「途中で消える」を差しこみ口まで進む状況でも流すようにした（＋308）。
	//   札を取り直した人 × レシピあり：検査を通る 1 個ぶん 11（PUT（初めて）の 替え・掃除・置けない・DB の 4 ＋ PUT（替える）の 4 と 削除の失敗・戻し・古い分を引く の 3）、
	//     DELETE（ある）の DB・削除の失敗・戻し 3 × 送るもの 21。合わせて 11 × 7 ＋ 3 × 21 ＝ 140
	//   途中で消える × 作者・札を取り直した人：検査を通る 1 個ぶん 各 14（PUT（初めて）の そのまま・2 回目・替え・掃除・DB の 5 ＋ PUT（替える）の 5 と 削除の失敗・戻し・古い分を引く・200 枚 の 4）。
	//     前は作者の そのまま・2 回目 × 2 道 の 4 だけだったので、1 個ぶん 14 × 2 − 4 ＝ 24。24 × 7 ＝ 168
	//   検査を通る PUT 1 個ぶん 105 ＋ 11 ＋ 24 ＝ 140。DELETE 1 個ぶん 53 ＋ 3 ＝ 56。
	//   DELETE 56 × 送るもの 21 ＋ 検査を通る PUT 7 × 140 ＋ 検査で断られる PUT 14 × 90 ＋ 上限 3 × 9 組 × 84 ＝ 5684
	const wantRun = 56*21 + 7*140 + 14*90 + 3*9*84
	const wantAll, wantImpossible = 4 * 21 * 5 * 3 * 15, 18900 - wantRun
	if c.all != wantAll || c.impossible != wantImpossible || c.run != wantRun {
		t.Errorf("全マス %d（期待 %d）・ありえない %d（期待 %d）・流す %d（期待 %d）。軸か phImpossible を変えたら、数をここで確かめて直す",
			c.all, wantAll, c.impossible, wantImpossible, c.run, wantRun)
	}
}

// ありえない組み合わせには、必ず理由がある（空の理由で除かない）。流すマスには、phWant が答えられる
func TestPhotosMatrix_EveryCellHasAnAnswer(t *testing.T) {
	results := map[string]bool{}
	for _, c := range phAllCells() {
		if why := phImpossible(c); why != "" {
			if strings.TrimSpace(why) == "" {
				t.Errorf("%s：理由が空", c)
			}
			continue
		}
		w := phWant(c)
		if w.status == 0 {
			t.Errorf("%s：phWant が答えられない（表にないマス）", c)
			continue
		}
		results[fmt.Sprint(w.status)] = true
		if c.sit == sLeave {
			results["結果が分からない"] = true // 切れた送り直しのあとに、普通の結果が出る（流す側で確かめる）
		}
	}
	for _, r := range phResults {
		if !results[r] {
			t.Errorf("設計書の結果 %q が、流すマスの期待のどこにも出ない", r)
		}
	}
}

var phDocLine = regexp.MustCompile("^\\|\\s*(道|送るもの|誰が|レシピ|結果|状況)\\s*\\|\\s*(.+?)\\s*\\|\\s*$")

// 設計書 7 節の軸の値と、この表の軸が、1 つずつ同じ（設計書にあるのにない・ここだけにある、の両方で落ちる）
func TestPhotosMatrix_AxesMatchDesignDoc(t *testing.T) {
	b, err := os.ReadFile("../docs/photo-design.md")
	if err != nil {
		t.Fatalf("設計書を読めない: %v", err)
	}
	doc := strings.ReplaceAll(string(b), "\r", "")
	i := strings.Index(doc, "## 7. 全マス表の軸")
	j := strings.Index(doc, "## 8.")
	if i < 0 || j < i {
		t.Fatalf("設計書に「7. 全マス表の軸」の節が見つからない")
	}
	got := map[string][]string{}
	for _, ln := range strings.Split(doc[i:j], "\n") {
		if m := phDocLine.FindStringSubmatch(ln); m != nil {
			v := strings.ReplaceAll(m[2], "`", "")
			got[m[1]] = strings.Split(v, "・")
		}
	}
	mine := map[string][]phItem{"道": phRoads, "送るもの": phInputs, "誰が": phWho, "レシピ": phRecipes, "状況": phSits}
	for axis, items := range mine {
		docItems := got[axis]
		if len(docItems) == 0 {
			t.Errorf("設計書 7 節に軸「%s」の行がない", axis)
			continue
		}
		var mineDocs []string
		for _, it := range items {
			mineDocs = append(mineDocs, it.doc)
		}
		if axis == "状況" {
			// 設計書の最初の値「そのまま」は表の先頭に書いてある
			if docItems[0] != "そのまま" {
				t.Errorf("設計書の状況の先頭が %q（「そのまま」のはず）", docItems[0])
			}
		}
		if strings.Join(docItems, "・") != strings.Join(mineDocs, "・") {
			t.Errorf("軸「%s」が設計書とちがう。\n設計書: %v\nここ  : %v", axis, docItems, mineDocs)
		}
	}
	// 結果の軸
	var gotRes []string
	for _, r := range got["結果"] {
		gotRes = append(gotRes, strings.TrimSpace(regexp.MustCompile(`（.*?）`).ReplaceAllString(r, "")))
	}
	if strings.Join(gotRes, ",") != strings.Join(phResults, ",") {
		t.Errorf("結果の軸が設計書とちがう。設計書 %v、ここ %v", gotRes, phResults)
	}
	// ここだけの値は、設計書に書かれていない（書かれたら、軸の側へ移す）
	inDoc := map[string]bool{}
	for _, vs := range got {
		for _, v := range vs {
			inDoc[v] = true
		}
	}
	for _, x := range append(append([]string{}, phInputsExtra...), phSitsExtra...) {
		if inDoc[x] {
			t.Errorf("表だけの値 %q が設計書 7 節に書かれた。軸（phItem）の側へ移すこと", x)
		}
	}
}

// ---------------------------------------------------------------------------
// 1 マスを流す
// ---------------------------------------------------------------------------

var (
	phBigOnce       sync.Once
	phBig2MB, phBig []byte
	phCutPNG        []byte
)

func phBigInit() {
	phBigOnce.Do(func() {
		base := phJPEG(32, 32)
		phBig2MB = phPadJPEG(base, phMaxFile)
		phBig = phPadJPEG(base, phMaxFile+1)
		p := phPNGReal(64, 64)
		phCutPNG = p[:len(p)/2]
	})
}

// phCellFile は、検査を通る「送るもの」（JPEG・PNG・WebP・2 MB ちょうど・EXIF つき）のファイルそのもの
func phCellFile(in string) []byte {
	phBigInit()
	switch in {
	case iJPEG:
		return phJPEG(12, 12)
	case iPNG:
		return phPNGReal(12, 12)
	case iWebP:
		return phWebPBuild(phVP8L(12, 12))
	case i2MB:
		return phBig2MB
	case iEXIF:
		d, _ := phJPEGWithMeta(phJPEG(12, 12))
		return d
	case iPNGMeta:
		d, _ := phPNGWithMeta(phPNGReal(12, 12))
		return d
	case iWebPExf:
		d, _ := phWebPWithMeta(12, 12)
		return d
	}
	panic("検査を通る送るものではない: " + in)
}

// phCellReq は、「送るもの」ごとの 1 回分の要求。本文のバイト列（読めないときは nil）も返す
func phCellReq(in string) (phReq, []byte) {
	phBigInit()
	one := func(parts ...phPart) (phReq, []byte) {
		b, ct := phBody(parts...)
		return phReq{body: bytes.NewReader(b), ctype: ct, cl: int64(len(b))}, b
	}
	switch in {
	case iJPEG, iPNG, iWebP, i2MB, iEXIF, iPNGMeta, iWebPExf:
		return one(phAuto(phCellFile(in)))
	case iWebPDim: // 動かない WebP で、キャンバス（12×12）と中の画像（10×10）が食いちがう（範囲の中。P20）
		return one(phAuto(phWebPBuild(phVP8X(0, 12, 12), phVP8L(10, 10))))
	case iWebPAni: // 動く印（VP8X の旗 0x02）だけが立ち、最上位に画像（VP8L）がある（R1）
		return one(phAuto(phWebPBuild(phVP8X(0x02, 10, 10), phVP8L(10, 10))))
	case i2MBp1:
		return one(phAuto(phBig))
	case iEmpty:
		return one(phFile("a.jpg", "image/jpeg", nil))
	case iTwo:
		return one(phAuto(phJPEG(8, 8)), phAuto(phJPEG(9, 9)))
	case iZero:
		return one(phPart{"note", "", "", []byte("hi")})
	case iGIF:
		return one(phFile("a.gif", "image/gif", append([]byte("GIF89a\x01\x00\x01\x00"), make([]byte, 20)...)))
	case iSVG:
		return one(phFile("a.svg", "image/svg+xml", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`)))
	case iHEIC:
		return one(phFile("a.heic", "image/heic", append([]byte{0, 0, 0, 0x18}, []byte("ftypheic\x00\x00\x00\x00mif1heic")...)))
	case iFake:
		return one(phFile("a.jpg", "image/jpeg", append([]byte("GIF89a\x01\x00\x01\x00"), make([]byte, 20)...)))
	case iBomb:
		return one(phAuto(phFakePNG(4096, 4096)))
	case iCut:
		return one(phAuto(phCutPNG))
	case iHugeCL:
		return phReq{body: &phEndless{}, ctype: "multipart/form-data; boundary=xx", cl: 1 << 40}, nil
	case iNoInput:
		return phReq{}, nil // 本文も Content-Type もない
	}
	panic("知らない送るもの: " + in)
}

func (e *phEnv) checkRes(t *testing.T, c phCell, rec *httptest.ResponseRecorder, w phRes, what string) {
	t.Helper()
	switch {
	case w.code == "" && w.status == 204:
		assertStatus(t, rec, 204)
		if rec.Body.Len() != 0 {
			t.Errorf("%s %s：204 なのに本文がある", c, what)
		}
	case w.code == "":
		if rec.Code != w.status {
			t.Errorf("%s %s：状態番号 %d、期待 %d。本文: %s", c, what, rec.Code, w.status, rec.Body.String())
			return
		}
		phPhoto(t, rec)
	case w.status == 409:
		phAssertKeyConflict(t, rec, c.String()+what)
	case w.status == 429:
		phAssertRate(t, rec, w.code, w.code == phCodeWriteRate) // Retry-After は 1 時間の回数の上限だけ
	case w.status == 400:
		phAssertFileField(t, rec, c.String()+what)
	default:
		phAssertErr(t, rec, w.status, w.code)
	}
}

// runCell は、1 マスを流して、返事とそのあとの置き場・DB を確かめる（t は、そのマスの名前で失敗を出す）
func (e *phEnv) runCell(t *testing.T, c phCell) {
	t.Helper()
	w := phWant(c)
	put := phIsPut(c)
	hasPhoto := c.road == rPutRep || c.road == rDelHas

	// ---- 準備：人・レシピ・もとの写真・上限 ----
	author := e.signup(t, e.nextUser())
	var other session
	if c.who == wOther {
		other = e.signup(t, e.nextUser())
	}
	rid := e.newRecipe(t, author)
	if hasPhoto {
		e.putOK(t, author.access, rid, phJPEG(10, 10))
	}
	if c.sit == sRate {
		need := 20
		if hasPhoto {
			need = 19 // もとの写真の分が 1 回
		}
		// 1 時間の回数は write_log の kind=photo の行で数える（photos.go の checkPhotoLimits）。その行を直接入れて、上限に達した状態にする
		// （2026-12-02、PR #49 の CI：前は 1 マスごとにレシピを作って写真を 20 回置いていて、この表の時間の 3 分の 2 を使い、
		// go test -race の rest の組が 10 分の時間切れになった。HTTP で 20 回置くと 20 回で止まることは、TestPhotos_Limit_TwentyPerHour が確かめる）
		for i := 0; i < need; i++ {
			e.exec(t, "INSERT INTO write_log (user_id, kind, created_at) VALUES (?, ?, ?)", author.id, writeKindPhoto, formatTS(e.clock.Now()))
		}
	}
	// 同じ札で別のレシピ：作者が、別のレシピに先にこの札で写真を付けておく（そのあと rid に同じ札を使う）
	preKey := ""
	if c.sit == sOtherKey {
		preKey = nextKey()
		assertStatus(t, e.putImg(author.access, e.newRecipe(t, author), preKey, phTinyJPEG()), 201)
	}
	oldKey := ""
	if r, ok := e.row(t, rid); ok {
		oldKey = r.key
	}
	if c.recipe == rcGone {
		assertStatus(t, e.deleteRecipe(author.access, rid), 204)
	}
	token := author.access
	switch c.who {
	case wOther:
		token = other.access
	case wNone:
		token = ""
	case wRetry, wNoRetry:
		token = phExpired(t, author.access)
	}
	send := func(tok, key string) *httptest.ResponseRecorder {
		if !put {
			if c.input == iNoInput {
				return e.del(tok, rid)
			}
			rq, _ := phCellReq(c.input) // 本文つきの DELETE（サーバーは本文を読まない）
			return e.raw("DELETE", rid, tok, "", rq)
		}
		rq, _ := phCellReq(c.input)
		return e.raw("PUT", rid, tok, key, rq)
	}
	before := e.state(t)

	// 札が取り直せる／取り直せない：期限切れの札は 401（何も変えない）→ refresh で取り直せる／取り直せない
	switch c.who {
	case wRetry:
		e.checkRes(t, c, send(token, nextKey()), phRes{401, "unauthorized"}, "期限切れの札")
		e.assertSame(t, c.String()+" 期限切れの札", before)
		m := okMap(t, e.refresh(author.refresh), 200)
		token, _ = m["accessToken"].(string)
		if token == "" {
			t.Fatalf("%s：refresh の返事に accessToken がない", c)
		}
	case wNoRetry:
		e.checkRes(t, c, send(token, nextKey()), phRes{401, "unauthorized"}, "期限切れの札")
		assertStatus(t, e.logout(author.access, author.refresh), 204)
		phAssertErr(t, e.refresh(author.refresh), 401, "unauthorized")
		before = e.state(t)
	}

	after := func(what string) { // 失敗は、何も変えない（置き場も DB も）
		t.Helper()
		e.assertSame(t, c.String()+" "+what, before)
	}
	success := w.code == "" && (w.status == 201 || w.status == 200 || w.status == 204)

	// ---- 途中で消える × ほかの状況：状況を差しこんだあとにレシピを消す（そのまま・2 回目は下の switch で流す） ----
	if c.recipe == rcVanish && c.sit != sSame && c.sit != sSecond {
		e.vanishWith(t, c, author, rid, oldKey, token, send)
		return // 行がない（レシピごと消えた）ので、下の「行が指す物」の確かめは当てはまらない。消えたことは vanishWith が確かめる
	}

	// ---- 状況ごとに流す ----
	switch c.sit {
	case sSame, sSecond:
		var called bool
		if c.recipe == rcVanish {
			e.onPhoto(&called, func() { assertStatus(t, e.deleteRecipe(author.access, rid), 204) })
		}
		key := nextKey()
		rec := send(token, key)
		e.checkRes(t, c, rec, w, "1 回目")
		firstURL := ""
		if success && put {
			firstURL, _, _ = phPhoto(t, rec)
		}
		if c.recipe == rcVanish {
			if !called {
				t.Fatalf("%s：beforeTxHook(\"photo\") が呼ばれていない", c)
			}
			if got := e.objectKeys(t); strings.Join(got, ",") != strings.Join(before.keys, ",") {
				t.Errorf("%s：レシピが途中で消えたのに、置いた物が残った/もとの物が消えた。前 %v 後 %v", c, before.keys, got)
			}
			if n := e.count(t, "SELECT COUNT(*) FROM photos WHERE recipe_id = ?", rid); n != 0 || e.photoKeyRows(t) != before.keyRows {
				t.Errorf("%s：途中で消えたあとの このレシピの行 %d・番号札 %d、期待 0・%d", c, n, e.photoKeyRows(t), before.keyRows)
			}
		} else if !success {
			after("1 回目の失敗")
		}
		if c.sit == sSecond {
			mid := e.state(t)
			rec2 := send(token, key)
			w2 := phSecondRes(w)
			if !put && success {
				w2 = w
			}
			e.checkRes(t, c, rec2, w2, "2 回目")
			if put && success {
				if u2, _, _ := phPhoto(t, rec2); u2 != firstURL {
					t.Errorf("%s：2 回目の url = %s、期待 最初と同じ %s", c, u2, firstURL)
				}
			}
			e.assertSame(t, c.String()+" 2 回目（置き場にも DB にも 2 回目を足さない）", mid)
		}

	case sLeave:
		rq, raw := phCellReq(c.input)
		key := nextKey()
		if raw != nil {
			rq = phReq{body: phCutReader(raw, len(raw)/2), ctype: rq.ctype, cl: int64(len(raw))}
		}
		rec := e.raw("PUT", rid, token, key, rq)
		if rec.Code < 400 {
			t.Errorf("%s：途中で切れた本文なのに %d が返った（保存した疑い）: %s", c, rec.Code, rec.Body.String())
		}
		after("送っている途中で離れた（何も保存しない）")
		// 結果が分からない → 同じ札でもう一度送ると、普通の結果になる
		e.checkRes(t, c, send(token, key), w, "送り直し")
		if !success {
			after("送り直しの失敗")
		}

	case sOtherUser:
		// 作者が同じ札で先に送り終えている（レシピが残っていれば）。そのあとに、別の人が同じ札・同じ要求を送る
		if c.recipe == rcGone {
			e.checkRes(t, c, send(token, nextKey()), w, "別の人")
			after("別の人（レシピなし）")
			break
		}
		key := nextKey()
		if put {
			assertStatus(t, e.putImg(author.access, rid, key, phTinyJPEG()), map[bool]int{true: 200, false: 201}[hasPhoto])
		}
		mid := e.state(t)
		e.checkRes(t, c, send(token, key), w, "別の人")
		e.assertSame(t, c.String()+" 別の人（作者の写真は変わらない）", mid)

	case sConcurrent:
		var called bool
		wantB := map[string]int{rPutNew: 201, rPutRep: 200}[c.road]
		e.onPhoto(&called, func() {
			recB := e.putImg(author.access, rid, nextKey(), phPNGReal(9, 9))
			if recB.Code != wantB {
				t.Errorf("%s：間に入った替えの状態番号 %d、期待 %d。%s", c, recB.Code, wantB, recB.Body.String())
			}
		})
		e.checkRes(t, c, send(token, nextKey()), w, "先に始めた側")
		if !called {
			t.Fatalf("%s：beforeTxHook(\"photo\") が呼ばれていない", c)
		}
		cur, ok := e.row(t, rid)
		if !ok {
			t.Fatalf("%s：行がない", c)
		}
		// 残る物は、行が指す 1 個だけ（古い物も、間に入った側の物も、読み直した古いキーで消えている）
		var mine []string
		for _, k := range e.objectKeys(t) {
			if !phHas(before.keys, k) {
				mine = append(mine, k)
			}
		}
		if len(mine) != 1 || mine[0] != cur.key {
			t.Errorf("%s：このマスで増えた置き場の物 %v、期待 行が指す %s の 1 個だけ", c, mine, cur.key)
		}
		if oldKey != "" && phHas(e.objectKeys(t), oldKey) {
			t.Errorf("%s：古いキー %s が置き場に残っている", c, oldKey)
		}

	case sDBFail:
		drop := func() {
			for _, d := range []string{"ph_fail_ins", "ph_fail_upd", "ph_fail_del"} {
				e.exec(t, "DROP TRIGGER IF EXISTS "+d)
			}
		}
		if put {
			e.exec(t, `CREATE TRIGGER ph_fail_ins BEFORE INSERT ON photos BEGIN SELECT RAISE(ABORT, 'ph-test'); END`)
			e.exec(t, `CREATE TRIGGER ph_fail_upd BEFORE UPDATE ON photos BEGIN SELECT RAISE(ABORT, 'ph-test'); END`)
		} else {
			e.exec(t, `CREATE TRIGGER ph_fail_del BEFORE DELETE ON photos BEGIN SELECT RAISE(ABORT, 'ph-test'); END`)
		}
		key := nextKey()
		e.checkRes(t, c, send(token, key), w, "DB の失敗")
		after("DB の失敗（今置いた物を消す・古い写真はそのまま）")
		drop()
		okRes := map[string]phRes{rPutNew: {201, ""}, rPutRep: {200, ""}, rDelHas: {204, ""}}[c.road]
		e.checkRes(t, c, send(token, key), okRes, "直したあとの同じ札")

	case sStuckDel:
		e.stuckDelete(t, oldKey)
		e.checkRes(t, c, send(token, nextKey()), w, "S3 の削除に失敗")
		if _, err := os.Stat(filepath.Join(e.dir, filepath.FromSlash(oldKey))); err != nil {
			t.Errorf("%s：消せなかった古い物（孤児）が見えない: %v", c, err)
		}
		if cur, ok := e.row(t, rid); put && (!ok || cur.key == oldKey) {
			t.Errorf("%s：DB が新しいキーになっていない: %+v", c, cur)
		} else if !put && ok {
			t.Errorf("%s：消す道なのに行が残った", c)
		}
		_ = os.RemoveAll(filepath.Join(e.dir, filepath.FromSlash(oldKey))) // 表の後始末（消せない形にした物を片づける）

	case sSweep:
		stale := phNewKey("jpg")
		e.place(t, stale, []byte("orphan"), e.clock.Now().Add(-25*time.Hour))
		var called bool
		var mid []string
		e.onPhoto(&called, func() { e.sweep(); mid = e.objectKeys(t) })
		e.checkRes(t, c, send(token, nextKey()), w, "掃除と重なる")
		if !called {
			t.Fatalf("%s：beforeTxHook(\"photo\") が呼ばれていない", c)
		}
		cur, ok := e.row(t, rid)
		if !ok || !phHas(e.objectKeys(t), cur.key) {
			t.Errorf("%s：行 %+v が指す物が置き場にない（置いている最中に掃除が消した）", c, cur)
		}
		if phHas(mid, stale) {
			t.Errorf("%s：掃除が動いていない（24 時間以上たった孤児が残った。重なりを確かめられない）", c)
		}

	case sRestore:
		_ = os.Remove(filepath.Join(e.dir, filepath.FromSlash(oldKey))) // S3 にない物を指す行（戻した直後）
		e.markRestore(t, e.clock.Now())
		// 戻しの印は、この 1 マスの間だけ（残すと、後ろのマスの掃除が 24 時間止まって、重なりの確かめがすり抜ける）
		defer os.Remove(filepath.Join(e.dbDir, ".restore-done"))
		e.checkRes(t, c, send(token, nextKey()), w, "戻した直後")
		if cur, ok := e.row(t, rid); put && (!ok || cur.key == oldKey || !phHas(e.objectKeys(t), cur.key)) {
			t.Errorf("%s：替えたあとの行 %+v が、置き場の物を指していない", c, cur)
		} else if !put && ok {
			t.Errorf("%s：消す道なのに行が残った", c)
		}

	case sNoPlace:
		saved := e.breakDir(t)
		key := nextKey()
		e.checkRes(t, c, send(token, key), w, "置けない")
		// 置き場が壊れている間は置き場の一覧が読めないので、DB のほうだけ見る
		if rows, keyRows := e.dbState(t); rows != before.rows || keyRows != before.keyRows {
			t.Errorf("%s：502 なのに DB が変わった。前 %q・番号札 %d 後 %q・番号札 %d", c, before.rows, before.keyRows, rows, keyRows)
		}
		e.repairDir(t, saved)
		after("置き場を直したあと")
		e.checkRes(t, c, send(token, key), phRes{map[string]int{rPutNew: 201, rPutRep: 200}[c.road], ""}, "同じ札の送り直し")

	case sRate:
		e.checkRes(t, c, send(token, nextKey()), w, "上限")
		if !success {
			after("上限・検査の断り")
		}

	case sColl, sFull, sFits:
		defer e.setLimit(t, c, rid)()
		e.checkRes(t, c, send(token, nextKey()), w, "上限")
		if !success {
			after("上限の断り")
		}

	case sOtherKey:
		// 作者が別のレシピに使った札を、rid に使う。認可（401・403・404）が先なので、そちらの結果が出るマスもある。どれも何も変えない
		e.checkRes(t, c, send(token, preKey), w, "別のレシピで使った札")
		after("同じ札で別のレシピ")

	default:
		t.Fatalf("%s：知らない状況", c)
	}

	// ---- メタ情報つきの送るもの：このマスで新しく保存された物（行のキーが、マスの前と変わった）に、目印が残らず、残すもの（ICC）は残る ----
	// 他人のマスは対象外（断られ、行は作者が先に入れた別の写真のまま）
	if r, ok := e.row(t, rid); put && phMetaInputs[c.input] && c.who != wOther && ok && r.key != oldKey {
		obj, err := os.ReadFile(filepath.Join(e.dir, filepath.FromSlash(r.key)))
		switch {
		case err != nil:
			t.Errorf("%s：保存された物 %s を読めない: %v", c, r.key, err)
		case phContains(obj, phSentinelPrefix):
			t.Errorf("%s：保存された物に、残ってはいけないメタ情報の目印が残った（%s）", c, c.input)
		case !phContains(obj, phICCKeep):
			t.Errorf("%s：保存された物から、残すもの（ICC）まで消えた（%s）", c, c.input)
		default:
			phMetaChecked[c.input]++
		}
	}

	// ---- どのマスでも：行が指す物は置き場にある。このマスが増やした物で、行が指さない物（漏れ）は、ないものだけ ----
	if r, ok := e.row(t, rid); ok && !phHas(e.objectKeys(t), r.key) {
		t.Errorf("%s：行 %s が指す物が置き場にない", c, r.key)
	}
	_ = other
}

// setLimit は、上限の値を、このマスの間だけ差しかえる（package 変数）。戻す関数を返す（呼ぶ側が defer で呼ぶ）。
// 枚数：いまの枚数ちょうどを上限にする（新しく付けるなら 1 枚増えて超える。替えるのは増えない）
// 合計：保存したあとの合計が、必ず上限を 1 バイト超える／ちょうどになるように、古い分を引いた値で決める
func (e *phEnv) setLimit(t *testing.T, c phCell, rid int64) (restore func()) {
	t.Helper()
	total := int64(e.count(t, "SELECT COALESCE(SUM(bytes), 0) FROM photos"))
	oldBytes := int64(e.count(t, "SELECT COALESCE(SUM(bytes), 0) FROM photos WHERE recipe_id = ?", rid))
	switch c.sit {
	case sColl:
		n := e.count(t, "SELECT COUNT(*) FROM photos WHERE user_id = (SELECT user_id FROM recipes WHERE id = ?)", rid)
		oldMax := maxPhotosPerUser
		maxPhotosPerUser = n
		return func() { maxPhotosPerUser = oldMax }
	case sFull:
		oldMax := maxPhotoTotalBytes
		maxPhotoTotalBytes = total - oldBytes
		return func() { maxPhotoTotalBytes = oldMax }
	case sFits:
		clean, err := inspectPhoto(phCellFile(c.input))
		if err != nil {
			t.Fatalf("%s：検査を通る入力のはずが通らない: %v", c, err)
		}
		oldMax := maxPhotoTotalBytes
		maxPhotoTotalBytes = total - oldBytes + int64(len(clean.data))
		return func() { maxPhotoTotalBytes = oldMax }
	}
	t.Fatalf("%s：setLimit が知らない状況", c)
	return func() {}
}

// vanishWith は、「途中で消える」× 差しこみ口まで進む状況（替え・掃除・DB の失敗・削除の失敗・戻し・上限の境目）の 1 マスを流す。
// 状況を整え、差しこみ口（runBeforeTxHook("photo")）で、状況の出来事（間に入る替え・掃除）を起こしたあとにレシピを消す。
// 期待：404・このレシピの行がない・番号札は差しこみ口のあとから増えない・今置いた物は置き場に残らない（漏れない）・
// 置き場で増えた物は、差しこみ口で状況が置いた物だけ（間に入った替えの物。レシピを消すと孤児になり、掃除が消す＝設計書 8 節の P10）
func (e *phEnv) vanishWith(t *testing.T, c phCell, author session, rid int64, oldKey, token string, send func(tok, key string) *httptest.ResponseRecorder) {
	t.Helper()
	w := phWant(c)
	if w.status != 404 {
		t.Fatalf("%s：途中で消えるマスの期待が %d（404 のはず）", c, w.status)
	}

	// ---- 状況の準備（差しこみ口で起こす出来事は inject） ----
	var inject func()
	var stale string
	dropTriggers := func() {}
	switch c.sit {
	case sConcurrent:
		wantB := map[string]int{rPutNew: 201, rPutRep: 200}[c.road]
		inject = func() {
			recB := e.putImg(author.access, rid, nextKey(), phPNGReal(9, 9))
			if recB.Code != wantB {
				t.Errorf("%s：間に入った替えの状態番号 %d、期待 %d。%s", c, recB.Code, wantB, recB.Body.String())
			}
		}
	case sSweep:
		stale = phNewKey("jpg")
		e.place(t, stale, []byte("orphan"), e.clock.Now().Add(-25*time.Hour))
		inject = e.sweep
	case sDBFail:
		e.exec(t, `CREATE TRIGGER ph_fail_ins BEFORE INSERT ON photos BEGIN SELECT RAISE(ABORT, 'ph-test'); END`)
		e.exec(t, `CREATE TRIGGER ph_fail_upd BEFORE UPDATE ON photos BEGIN SELECT RAISE(ABORT, 'ph-test'); END`)
		dropTriggers = func() {
			e.exec(t, "DROP TRIGGER IF EXISTS ph_fail_ins")
			e.exec(t, "DROP TRIGGER IF EXISTS ph_fail_upd")
		}
		defer dropTriggers() // 途中で止まっても、後ろのマスに残さない（2 回目の DROP は IF EXISTS で何もしない）
	case sStuckDel:
		e.stuckDelete(t, oldKey)
		defer func() { _ = os.RemoveAll(filepath.Join(e.dir, filepath.FromSlash(oldKey))) }() // 表の後始末
	case sRestore:
		_ = os.Remove(filepath.Join(e.dir, filepath.FromSlash(oldKey))) // S3 にない物を指す行（戻した直後）
		e.markRestore(t, e.clock.Now())
		defer os.Remove(filepath.Join(e.dbDir, ".restore-done"))
	case sColl, sFits:
		defer e.setLimit(t, c, rid)()
	default:
		t.Fatalf("%s：vanishWith が知らない状況", c)
	}

	// ---- 差しこみ口：状況の出来事 → レシピを消す ----
	pre := e.objectKeys(t)
	var called bool
	var mid0, mid1 []string // 差しこみ口に入った時点（今置いた物がある）・状況の出来事のあと
	midKeyRows := 0
	e.onPhoto(&called, func() {
		mid0 = e.objectKeys(t)
		if inject != nil {
			inject()
		}
		mid1 = e.objectKeys(t)
		midKeyRows = e.photoKeyRows(t)
		assertStatus(t, e.deleteRecipe(author.access, rid), 204)
	})
	key := nextKey()
	e.checkRes(t, c, send(token, key), w, "途中で消える")
	if !called {
		t.Fatalf("%s：beforeTxHook(\"photo\") が呼ばれていない", c)
	}

	// ---- 確かめ ----
	ours := phMinus(mid0, pre) // 今の要求が置いた物（1 個ちょうど。0 個なら、下の「漏れない」が何も見ずに通る）
	if len(ours) != 1 {
		t.Fatalf("%s：差しこみ口の時点で、今の要求が置いた物が %v（1 個のはず）", c, ours)
	}
	if !phHas(mid1, ours[0]) {
		t.Errorf("%s：状況の出来事（%s）が、置いている最中の物 %s を消した", c, c.sit, ours[0])
	}
	got := e.objectKeys(t)
	if phHas(got, ours[0]) {
		t.Errorf("%s：レシピが途中で消えたのに、今置いた物 %s が置き場に残った（漏れ）", c, ours[0])
	}
	if gone := phMinus(mid1, got); len(gone) != 1 || gone[0] != ours[0] {
		t.Errorf("%s：差しこみ口のあとに置き場から消えた物 %v、期待 今置いた物 %s だけ", c, gone, ours[0])
	}
	if extra := phMinus(got, mid1); len(extra) != 0 {
		t.Errorf("%s：差しこみ口のあとに置き場に増えた物 %v（ないはず）", c, extra)
	}
	if n := e.count(t, "SELECT COUNT(*) FROM photos WHERE recipe_id = ?", rid); n != 0 {
		t.Errorf("%s：レシピが消えたのに、このレシピの写真の行が %d", c, n)
	}
	if n := e.photoKeyRows(t); n != midKeyRows {
		t.Errorf("%s：番号札の行 %d、期待 差しこみ口の時点の %d（断った要求の札は記録しない）", c, n, midKeyRows)
	}
	// 状況の出来事が本当に起きたか（起きていないと、そのマスは「そのまま」と同じ所しか見ていない）
	switch c.sit {
	case sConcurrent:
		if added := phMinus(mid1, mid0); len(added) != 1 {
			t.Errorf("%s：間に入った替えの物が %v（1 個のはず）", c, added)
		}
	case sSweep:
		if phHas(mid1, stale) {
			t.Errorf("%s：掃除が動いていない（24 時間以上たった孤児 %s が残った）", c, stale)
		}
	case sDBFail:
		// 直したあとに同じ札で送り直しても、レシピはもうないので 404。何も変えない
		dropTriggers()
		mid := e.state(t)
		e.checkRes(t, c, send(token, key), w, "直したあとの同じ札")
		e.assertSame(t, c.String()+" 直したあとの同じ札（レシピがない）", mid)
	case sStuckDel:
		if _, err := os.Stat(filepath.Join(e.dir, filepath.FromSlash(oldKey))); err != nil {
			t.Errorf("%s：消せない形にした古い物が見えない: %v", c, err)
		}
	}
}

// phMinus は、xs にあって ys にないもの（並びは xs のまま）
func phMinus(xs, ys []string) []string {
	var out []string
	for _, x := range xs {
		if !phHas(ys, x) {
			out = append(out, x)
		}
	}
	return out
}

func phHas(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}

// phMetaChecked は、メタ情報つきの送るものごとに、「保存された物に目印が残らない」を確かめたマスの数（確かめが 1 回も走らない形を見つける）
var phMetaChecked = map[string]int{}

// 全マスを流す。道 × 誰が ごとにまとめて、失敗の名前でどのマスかが分かるようにする
func TestPhotosMatrix_AllCells(t *testing.T) {
	phMetaChecked = map[string]int{}
	defer func() {
		for in := range phMetaInputs {
			if phMetaChecked[in] < 10 { // PUT 2 道 × 作者・レシピあり・そのまま／2 回目／札の取り直しなど、少なくとも 10 マスは通る
				t.Errorf("メタ情報つきの送るもの %q の確かめが %d マスしか走っていない（保存された物の中身を見る確かめが、すり抜けている）", in, phMetaChecked[in])
			}
		}
	}()
	for _, road := range phFlat(phRoads, nil) {
		for _, who := range phFlat(phWho, nil) {
			t.Run(road+"・"+who, func(t *testing.T) {
				e := newPhEnv(t)
				for _, c := range phAllCells() {
					if c.road != road || c.who != who || phImpossible(c) != "" {
						continue
					}
					e.runCell(t, c)
				}
			})
		}
	}
}
