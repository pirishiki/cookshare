// 表示用の整形

/** API の日時（UTC）を、端末のタイムゾーンの日付（YYYY-MM-DD）にする。日本時間の朝に日付が 1 日ずれて見えないように */
export function localDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
