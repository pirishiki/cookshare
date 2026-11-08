package main

import "time"

// Clock は時計。テストでは、進められる時計に差しかえる
type Clock interface{ Now() time.Time }

// realClock は、本物の時計
type realClock struct{}

func (realClock) Now() time.Time { return time.Now() }

// 日時を DB に入れる・画面に返すときの形（UTC・秒まで）
const tsFormat = "2006-01-02T15:04:05Z"

func formatTS(t time.Time) string { return t.UTC().Truncate(time.Second).Format(tsFormat) }

// ceilSecond は、秒の途中の時刻を、次の秒ちょうどに切り上げる（秒ちょうどなら、そのまま）。
// 期限は「切り捨て」にすると、最大 1 秒早く切れて約束より短くなる（31.7 秒 + 1 分 → 31 秒になる）ので、
// 期限を作るときは、必ずこれを通す
func ceilSecond(t time.Time) time.Time {
	floor := t.Truncate(time.Second)
	if floor.Before(t) {
		return floor.Add(time.Second)
	}
	return floor
}

// formatExpiry は、期限の時刻を DB に入れる形にする（切り上げ）
func formatExpiry(t time.Time) string { return formatTS(ceilSecond(t)) }

func parseTS(s string) (time.Time, error) { return time.Parse(tsFormat, s) }
