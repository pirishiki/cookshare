// 実行役（run.mjs）の、Node 専用の小さな部品。テスト（node-parts.test.mjs）に当てるため、run.mjs から取り出した。
// k6 の台本からは import しない（node:fs などを使うため）。判断の中身（「使われている」の分け方など）は pure.mjs にある。
import fs from 'node:fs'
import net from 'node:net'
import { PROBE_HOSTS, classifyProbe } from './pure.mjs'

// 複数の文を 1 つのトランザクションで実行する。途中で失敗したら全部 ROLLBACK して、その失敗を投げる（半分だけ変わったまま残さない）。
// db は node:sqlite の DatabaseSync。fn の返した値を返す
export function inTransaction(db, fn) {
  db.exec('BEGIN')
  let out
  try {
    out = fn()
  } catch (e) {
    // ROLLBACK 自体が失敗しても、元の失敗を隠さない
    try { db.exec('ROLLBACK') } catch { /* 元の失敗を優先する */ }
    throw e
  }
  db.exec('COMMIT')
  return out
}

// ファイルの控え。「ない（ENOENT だけ）」と「読めない（それ以外のエラー）」を分ける。更新時刻はナノ秒の整数を文字で持つ（丸めない）
export function snapshotFile(name, filePath) {
  try {
    const st = fs.statSync(filePath, { bigint: true })
    return { name, state: 'present', mtime: String(st.mtimeNs), size: String(st.size) }
  } catch (e) {
    if (e && e.code === 'ENOENT') return { name, state: 'absent' }
    return { name, state: 'unreadable', error: `${e && e.code ? e.code : 'error'}：${e && e.message ? e.message : String(e)}` }
  }
}

// 1 つの宛先へ TCP でつなぐ。つながったら、すぐ切る（1 バイトも送らない）。2 秒でつながらなければ TIMEOUT
function tryConnect(host, port) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port })
    let done = false
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); s.destroy(); resolve(r) }
    const timer = setTimeout(() => finish({ connected: false, code: 'TIMEOUT' }), 2000)
    s.once('connect', () => finish({ connected: true }))
    s.once('error', (e) => finish({ connected: false, code: e.code }))
  })
}

// port に、誰かが待っているか。PROBE_HOSTS の全部へつなぎ、1 つでもつながれば（または確かめられなければ）使われている。
// bind だけで調べない理由は、pure.mjs の PROBE_HOSTS の注のとおり
export async function probePort(port, hosts = PROBE_HOSTS) {
  const reasons = []
  for (const host of hosts) {
    const c = classifyProbe(await tryConnect(host, port))
    if (c.inUse) reasons.push(`${host}:${port} ${c.reason}`)
  }
  return { inUse: reasons.length > 0, reason: reasons.join('／') }
}
