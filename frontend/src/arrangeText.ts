// 差分・家系図の画面で使う記号。見た目が似た字（＋ − ～ →）を取りちがえないよう、コード番号で作る
// （テストの SYM と同じ字。ソースに直接書いて、別の字に化けるのを避ける）
export const PLUS = String.fromCharCode(0xff0b) // ＋ 足した
export const MINUS = String.fromCharCode(0x2212) // − 減らした
export const TILDE = String.fromCharCode(0xff5e) // ～ 変えた
export const ARROW = String.fromCharCode(0x2192) // →
