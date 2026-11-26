// 手順書（docs/infrastructure.md）で、サーバー（cookshare）を止めるところの検査。check-docs.sh の 9 が呼ぶ。
// 「手順書の順番が、自動で動くものと食いちがう」指摘が 3 回出たので機械にした（2026-11-27）。
// unit は有効（enable）のままなので、stop だけだと EC2 の再起動（AWS の保守でも起きる）でサーバーが動き出し、
// 古い DB で書き込みを受ける・古い中身を S3 に上げる・写真を消す。
//  (1) `systemctl stop … cookshare` の行は、<!-- stop-ok: 止めるだけでよい理由 --> が要る（なければ disable --now にする）
//  (2) cookshare を disable した節は、同じ節に `enable --now cookshare` か、<!-- disable-ok: 戻さない理由 --> が要る
// 見られないのはこの 2 つの形の抜けだけ（順番の正しさ・どちらの EC2 かは、人が見る）
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// 命令 1 つ（バッククォートか行の終わりまで）の中に、unit の名前 cookshare がある（cookshare-backup.timer などは数えない）
const command = (verb) => new RegExp(`systemctl ${verb}(?: --[a-z]+)*(?: [\\w.@-]+)*? cookshare(?![\\w-]|\\.timer)`)
const STOP = command('stop')
const DISABLE = command('disable')
const ENABLE_NOW = command('enable --now')
const marker = (name) => new RegExp(`<!-- ${name}: *[^ >-][^>]*-->`)

export function checkRunbook(text) {
  const problems = []
  let section = { title: '（最初）', disabled: 0, restored: false }
  const close = () => {
    if (section.disabled && !section.restored) {
      problems.push(`${section.disabled} 行目：節「${section.title}」で cookshare を disable したのに、同じ節に enable --now も <!-- disable-ok: 理由 --> もない`)
    }
  }
  text.split(/\r?\n/).forEach((line, i) => {
    const heading = /^#{2,4} (.*)$/.exec(line)
    if (heading) {
      close()
      section = { title: heading[1], disabled: 0, restored: false }
    }
    if (STOP.test(line) && !marker('stop-ok').test(line)) {
      problems.push(`${i + 1} 行目：systemctl stop だけだと再起動で動き出す（disable --now にするか、<!-- stop-ok: 理由 --> を書く）`)
    }
    if (DISABLE.test(line)) section.disabled ||= i + 1
    if (ENABLE_NOW.test(line) || marker('disable-ok').test(line)) section.restored = true
  })
  close()
  return problems
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? 'docs/infrastructure.md'
  const problems = checkRunbook(readFileSync(file, 'utf8'))
  for (const p of problems) console.log(`NG: ${file} の ${p}`)
  process.exit(problems.length ? 1 : 0)
}
