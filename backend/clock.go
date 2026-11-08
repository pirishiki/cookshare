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

func parseTS(s string) (time.Time, error) { return time.Parse(tsFormat, s) }
