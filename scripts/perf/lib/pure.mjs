// 負荷テスト（k6〔ケーシックス〕）の純粋な部品。決まりの本体は docs/performance-test.md（4・6・8 節）。
// k6 の台本（mixed.js・writes.js）からも、Node の実行役（run.mjs）・テスト（pure.test.mjs）からも import できるよう、
// Node の組み込み（node:fs など）も k6 の部品（k6/http など）も import しない。入れるのは、計算だけ。
// 入力が読めないときは、黙って「合う」「0」「成功」にせず、止まる（throw するか、ok:false で理由を返す）。

// ---------------------------------------------------------------------------
// 向き先の守り（K3・KP-03・KP-10・KP-11）
// ---------------------------------------------------------------------------

// 測る専用のポート 18090（ふだんの開発 8080・e2e 8080 とは別）。これと文字までぴったり同じでなければ、1 件も送らない
export const TARGET = 'http://127.0.0.1:18090'

// remote（11 節の R1）：本物の向き先は、自分のデプロイの CloudFront の URL だけ。
// 末尾の $ は必須：外すと「.cloudfront.net の後ろに別のドメイン」（cloudfront.net.example.com）が通る。
// JS の $ は m フラグなしなら入力の最後だけに当たる（末尾の改行の手前には当たらない）ので、末尾の改行つきも止まる
const REMOTE_URL_RE = /^https:\/\/[a-z0-9]+\.cloudfront\.net$/
export function checkRemoteTarget(url) {
  if (typeof url !== 'string' || url === '') {
    return { ok: false, reason: `本物の向き先が読めません（${typeof url === 'string' ? '空' : typeof url}）` }
  }
  if (!REMOTE_URL_RE.test(url)) {
    return { ok: false, reason: '本物の向き先が https://<英小文字と数字>.cloudfront.net の形（後ろに / ・パス・ポートなし）ではありません' }
  }
  return { ok: true, reason: '' }
}

// remote：渡された URL（実行役が SSM から読んで確かめたもの）を、2 つ目の引数に渡す。1 つ目だけの呼び方の結果は変わらない
export function checkTarget(url, remote) {
  if (typeof url !== 'string' || url === '') {
    return { ok: false, reason: `向き先が読めません（${String(url)}）。${TARGET} だけを許します` }
  }
  // 18090 番なら、渡された URL の有無・形に関係なく今までどおり通す
  if (url === TARGET) return { ok: true, reason: '' }
  // 本物の向き先：渡された URL の形が正しく、向き先がそれとぴったり同じ（1 字でもちがえば止まる）ときだけ
  if (remote !== undefined && remote !== null && remote !== '') {
    const form = checkRemoteTarget(remote)
    if (!form.ok) return { ok: false, reason: `渡された URL が使えません：${form.reason}` }
    if (url === remote) return { ok: true, reason: '' }
    return { ok: false, reason: `向き先 ${JSON.stringify(url)} が、渡された URL とちがいます（ぴったり同じだけを許します）` }
  }
  // 前方一致・部分一致にしない：「18090 の後ろに別の字」「@ で別のホストへ」を通さないため、ぴったり同じだけを通す
  return { ok: false, reason: `向き先 ${JSON.stringify(url)} は許していません。測る専用の ${TARGET} だけを許します（本物のサーバー・開発用・e2e 用に負荷をかけないため）` }
}

// ---------------------------------------------------------------------------
// 状態番号の分け方（4 節の見込んでいる返事・KP-12〜KP-17）
// ---------------------------------------------------------------------------

// 道の種類ごとに、見込んでいる成功の番号と、429 を返す決まりがあるか。write は「書く操作」（429 の割合の分母）
export const ROUTES = {
  read: { expect: [200], allow429: false, write: false },
  healthz: { expect: [200], allow429: false, write: false },
  recipes_post: { expect: [201], allow429: true, write: true },
  cooks_post: { expect: [201], allow429: true, write: true },
  comments_post: { expect: [201], allow429: true, write: true },
  favorite_put: { expect: [204], allow429: true, write: true },
  want_put: { expect: [204], allow429: true, write: true },
  follow_put: { expect: [204], allow429: true, write: true },
  favorite_delete: { expect: [204], allow429: false, write: true },
  want_delete: { expect: [204], allow429: false, write: true },
  follow_delete: { expect: [204], allow429: false, write: true },
}

// 429 を道ごとに数える道（ROUTES で allow429 の道）と、201 を数える道（突き合わせの相手）
export const KEYS429 = Object.keys(ROUTES).filter((k) => ROUTES[k].allow429)
export const KEYS201 = ['recipes_post', 'cooks_post', 'comments_post']

// 返す分け：'ok'（成功）・'429'（決まりどおりの上限。失敗に入れない）・'5xx'・'network'（通信の失敗）・'unexpected'（見込んでいない返事）
export function classifyStatus(route, status) {
  const r = Object.hasOwn(ROUTES, route) ? ROUTES[route] : undefined
  if (!r) throw new Error(`知らない道の種類です：${String(route)}`)
  // 読めない状態番号（NaN・文字・小数・負・null）を、黙って成功や失敗にしない
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 0) {
    throw new Error(`状態番号が読めません：${String(status)}`)
  }
  if (status === 0) return 'network' // k6 は、返事がない（接続できない・時間切れ）とき 0 を入れる
  if (status >= 500 && status <= 599) return '5xx'
  if (r.expect.includes(status)) return 'ok'
  if (status === 429 && r.allow429) return '429'
  return 'unexpected'
}

// ---------------------------------------------------------------------------
// 割合の表（6 節・KP-20・KP-21）
// ---------------------------------------------------------------------------

// 6.1 ふだんの使い方（読む 8：書く 2）。割合は設計書の表のとおり
export const MIXED_MIX = [
  { name: 'list', weight: 30 },
  { name: 'detail', weight: 25 },
  { name: 'family_diff', weight: 10 },
  { name: 'mine', weight: 15 },
  { name: 'mark', weight: 6 },
  { name: 'cook', weight: 5 },
  { name: 'comment', weight: 4 },
  { name: 'post', weight: 3 },
  { name: 'follow', weight: 2 },
]

// 6.2 書きだけ集中
export const WRITES_MIX = [
  { name: 'post', weight: 30 },
  { name: 'cook', weight: 30 },
  { name: 'comment', weight: 20 },
  { name: 'mark_follow', weight: 20 },
]

// 表の形と合計（ちょうど 100）を確かめる。まちがいなら throw
export function validateMix(table) {
  if (!Array.isArray(table) || table.length === 0) throw new Error('割合の表が空か、配列ではありません')
  const names = new Set()
  let sum = 0
  for (const e of table) {
    if (e === null || typeof e !== 'object' || typeof e.name !== 'string' || e.name === '') {
      throw new Error('割合の表に、名前のない行があります')
    }
    if (names.has(e.name)) throw new Error(`割合の表に、名前が重なる行があります：${e.name}`)
    names.add(e.name)
    // 重みは 1 以上の整数（0・負・小数・文字は、合計がたまたま 100 になっても通さない）
    if (typeof e.weight !== 'number' || !Number.isInteger(e.weight) || e.weight < 1) {
      throw new Error(`割合の重みが 1 以上の整数ではありません：${e.name}=${String(e.weight)}`)
    }
    sum += e.weight
  }
  if (sum !== 100) throw new Error(`割合の合計が 100 ではありません：${sum}`)
}

// 0 以上 1 未満の乱数 r から、表のとおりの操作の名前を選ぶ。境目（r = 累計/100 ちょうど）は次の操作に入る。
// r < 累計/100 で比べる（r * 100 に直すと、0.3 * 100 のような誤差で境目がずれるため、割り算の側で比べる）
export function pickByMix(table, r) {
  validateMix(table)
  if (typeof r !== 'number' || !Number.isFinite(r) || r < 0 || r >= 1) {
    throw new Error(`乱数は 0 以上 1 未満でなければなりません：${String(r)}`)
  }
  let cum = 0
  for (const e of table) {
    cum += e.weight
    if (r < cum / 100) return e.name
  }
  // 合計が 100 で r < 1 なら、ここには来ない。来たら表か比べ方がおかしいので、最後の操作にせず止まる
  throw new Error('操作を選べませんでした（割合の表と乱数が合いません）')
}

// ---------------------------------------------------------------------------
// 突き合わせ（5 節・KP-18・KP-19）
// ---------------------------------------------------------------------------

const isCount = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0

// k6 が数えた 201 の数（created）と、DB の行の増えた数（delta）を比べる。ちょうど同じでなければ失敗
// 多い＝二重（1 回の成功が 2 行になった）、少ない＝消えた（成功と返したのに残っていない）、読めない
export function reconcile(created, delta) {
  if (!isCount(created) || !isCount(delta)) return { ok: false, verdict: 'unreadable' }
  if (delta > created) return { ok: false, verdict: 'duplicate' }
  if (delta < created) return { ok: false, verdict: 'lost' }
  return { ok: true, verdict: 'match' }
}

// items：[{name, created, rowsBefore, rowsAfter}]。増えた数 ＝ 後 − 前（減ったら読めない扱い）
export function reconcileAll(items) {
  if (!Array.isArray(items) || items.length === 0) throw new Error('突き合わせる項目がありません')
  const results = items.map((it) => {
    if (!isCount(it.rowsBefore) || !isCount(it.rowsAfter) || it.rowsAfter < it.rowsBefore) {
      return { name: it.name, created: it.created, delta: null, ok: false, verdict: 'unreadable' }
    }
    const delta = it.rowsAfter - it.rowsBefore
    return { name: it.name, created: it.created, delta, ...reconcile(it.created, delta) }
  })
  return { ok: results.every((r) => r.ok), results }
}

// ---------------------------------------------------------------------------
// k6 の集計の読み取りと合否（4 節・KP-22・KP-23）
// ---------------------------------------------------------------------------

// k6 の台本が作る数（Counter・Trend）の名前。台本（k6-common.js）と読み取りで同じ名前を使うため、ここに 1 か所
export const M = {
  fail5xx: 'perf_5xx',
  network: 'perf_network',
  unexpected: 'perf_unexpected',
  writes: 'perf_writes', // 書く操作を送った回数（429 の割合の分母）
  iterError: 'perf_iter_error', // 台本の 1 回の反復が、例外で終わった回数（k6 は反復の例外では 0 以外で終わらないので、自分で数える）
  healthOk: 'perf_healthz_ok',
  healthBad: 'perf_healthz_bad',
  readMs: 'perf_read_ms',
  writeMs: 'perf_write_ms',
  healthMs: 'perf_healthz_ms',
}
export const c429Name = (key) => `perf_429_${key}`
export const c201Name = (key) => `perf_201_${key}`

const isNum = (v) => typeof v === 'number' && Number.isFinite(v)

// k6 の handleSummary の data を読む。要る数が 1 つでも読めなければ { ok:false, missing:[名前] }（0 と読まない）
// opts.reads：読む操作のある台本か（writes.js は読まないので、読む時間はなくてよい）
export function readSummary(data, opts = {}) {
  const reads = opts.reads !== false
  const metrics = data && typeof data === 'object' ? data.metrics : null
  if (!metrics || typeof metrics !== 'object') return { ok: false, missing: ['metrics'] }
  const missing = []
  // 同じ名前（Trend の p(95) と count など）が欠けても、名前は 1 回だけ書く
  const lack = (name) => { if (!missing.includes(name)) missing.push(name); return null }
  const count = (name) => {
    const c = metrics[name]?.values?.count
    return isNum(c) ? c : lack(name)
  }
  const stat = (name, key) => {
    const v = metrics[name]?.values?.[key]
    return isNum(v) ? v : lack(name)
  }
  const value = {
    fail5xx: count(M.fail5xx),
    network: count(M.network),
    unexpected: count(M.unexpected),
    writes: count(M.writes),
    iterErrors: count(M.iterError),
    healthOk: count(M.healthOk),
    healthBad: count(M.healthBad),
    writeP95: stat(M.writeMs, 'p(95)'),
    healthP95: stat(M.healthMs, 'p(95)'),
    healthMax: stat(M.healthMs, 'max'),
    healthCount: stat(M.healthMs, 'count'), // healthz を測った回数（Trend の count）
    readP95: reads ? stat(M.readMs, 'p(95)') : null,
    readCount: reads ? stat(M.readMs, 'count') : null, // 読む操作を測った回数（読む操作のない台本は null）
    c429: {},
    c201: {},
  }
  for (const k of KEYS429) value.c429[k] = count(c429Name(k))
  for (const k of KEYS201) value.c201[k] = count(c201Name(k))
  if (missing.length > 0) return { ok: false, missing }
  return { ok: true, value }
}

// 429 が、書く操作の 5% を超えたか。超えたときだけ「測れていない」（ちょうど 5% は測れている）
// 整数で比べる（count / writes > 0.05 の小数の誤差を避ける：count * 20 > writes）
export function rate429Verdict(count429, writes) {
  if (!isCount(count429) || !isCount(writes)) throw new Error(`429 の数・書く操作の数が読めません：${String(count429)}・${String(writes)}`)
  if (writes === 0) return { notMeasured: true, ratio: null, reason: '書く操作が 1 件もないので、測れていません' }
  const ratio = count429 / writes
  return {
    notMeasured: count429 * 20 > writes,
    ratio,
    reason: count429 * 20 > writes ? `429 が書く操作の ${(ratio * 100).toFixed(1)}% で、5% を超えています（上限に当たってばかりで、同時の書きこみを測れていません）` : '',
  }
}

// 失敗の線・見張り・測れていないの判定。value は readSummary の value
export function judge(value, opts = {}) {
  const reads = opts.reads !== false
  const failures = []
  const watches = []
  if (value.fail5xx > 0) failures.push(`5xx の返事が ${value.fail5xx} 件（0 件でなければ失敗）`)
  if (value.network > 0) failures.push(`通信の失敗が ${value.network} 件（0 件でなければ失敗）`)
  if (value.unexpected > 0) failures.push(`見込んでいない返事が ${value.unexpected} 件（0 件でなければ失敗）`)
  if (value.healthBad > 0) failures.push(`healthz が 200 でない返事・時間切れが ${value.healthBad} 件（全部 200 でなければ失敗）`)
  if (value.healthOk === 0) failures.push('healthz が 1 回も 200 で測れていません')
  if (value.healthCount === 0) failures.push('healthz を 1 回も測れていません（測った回数が 0）')
  // 偽の合格を止める（M1）：1 件も送らなくても、healthz さえ 200 なら上の線は全部通ってしまう。
  // 台本のまちがいで全部の反復が例外になっても k6 は 0 で終わるので、例外の数と「送った数が 0」を、ここで失敗にする
  if (value.iterErrors > 0) failures.push(`台本の反復が例外で終わったのが ${value.iterErrors} 件（0 件でなければ失敗。台本のまちがいか、想定外の返事）`)
  if (value.writes === 0) failures.push('書く操作を 1 件も送れていません（0 件では何も測れていないので失敗）')
  if (reads && value.readCount === 0) failures.push('読む操作を 1 件も送れていません（0 件では何も測れていないので失敗）')
  for (const k of KEYS201) {
    if (value.c201[k] === 0) failures.push(`${k} の 201 が 0 件です（突き合わせが 0＝0 で「合う」だけになるので失敗）`)
  }
  if (value.healthMax >= 8000) failures.push(`healthz のいちばん遅い 1 回が ${Math.round(value.healthMax)} ミリ秒（8 秒未満でなければ失敗）`)
  // 見張り：外れても止めない（同じ PC の速さは目安）
  if (reads && value.readP95 >= 500) watches.push(`読む操作の 95% が ${Math.round(value.readP95)} ミリ秒（目安は 500 ミリ秒未満）`)
  if (value.writeP95 >= 1000) watches.push(`書く操作の 95% が ${Math.round(value.writeP95)} ミリ秒（目安は 1 秒未満）`)
  if (value.healthP95 >= 1000) watches.push(`healthz の 95% が ${Math.round(value.healthP95)} ミリ秒（目安は 1 秒未満）`)
  // 429 は道ごとの件数を出すだけ。ただし多すぎるときは「測れていない」（失敗にはしない）
  const c429 = { ...value.c429 }
  const c429Total = Object.values(c429).reduce((a, b) => a + b, 0)
  const rate = rate429Verdict(c429Total, value.writes)
  return {
    pass: failures.length === 0,
    failures,
    watches,
    notMeasured: rate.notMeasured,
    notMeasuredReason: rate.reason,
    c429,
    c429Total,
  }
}

// ---------------------------------------------------------------------------
// 準備の確かめ（KP-24・KP-25）と札の残り
// ---------------------------------------------------------------------------

// 数が期待どおりか（ちょうど）。読めない値（null・NaN・文字）も止める
export function checkCount(what, actual, expected) {
  if (!isCount(actual)) return { ok: false, reason: `${what}が読めません（${String(actual)}）` }
  if (actual !== expected) return { ok: false, reason: `${what}が ${actual} です（ちょうど ${expected} でなければ止まります）` }
  return { ok: true, reason: '' }
}

// 時刻をずらしたあと、「いまから 1 時間より前でない行」が post_log・write_log の両方で 0 件か
export function checkWindowShifted(counts) {
  const names = ['post_log', 'write_log']
  if (counts === null || typeof counts !== 'object') return { ok: false, reason: '1 時間以内の行の数が読めません' }
  for (const n of names) {
    if (!isCount(counts[n])) return { ok: false, reason: `${n} の 1 時間以内の行の数が読めません（${String(counts[n])}）` }
  }
  const left = names.filter((n) => counts[n] > 0).map((n) => `${n} に ${counts[n]} 件`)
  if (left.length > 0) return { ok: false, reason: `時刻をずらしたあとも、1 時間以内の行が残っています（${left.join('・')}）。最初から 429 ばかりになるので止まります` }
  return { ok: true, reason: '' }
}

// アクセストークンは 15 分で切れる。ログインにかかった時間（最初のログインからの経過）を引いて、
// 残りが 8 分（7 分 20 秒の測定＋余裕）より短ければ流さない（途中で 401 になる）。8 分ちょうどは通る
export const TOKEN_TTL_MS = 15 * 60 * 1000
export const NEED_MS = 8 * 60 * 1000
export function tokenBudget(elapsedMs) {
  if (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
    throw new Error(`ログインにかかった時間が読めません：${String(elapsedMs)}`)
  }
  const left = TOKEN_TTL_MS - elapsedMs
  return { ok: left >= NEED_MS, leftMs: left }
}

// ---------------------------------------------------------------------------
// テスト用の人・時刻の形（5 節。準備と台本が同じ形を使うため 1 か所）
// ---------------------------------------------------------------------------

// 測る専用のパスワード（Git に入れてよい。全員同じ）。8 文字以上で、半角の英字と数字を含む（validatePassword を通る形）
export const PERF_PASSWORD = 'PerfTest12345'
export const USER_COUNT = 1000

// i は 1 始まり。perf0001〜perf1000（人の番号 id も同じ 1〜1000 になるよう、順に入れる）
export function userName(i) {
  if (!Number.isInteger(i) || i < 1 || i > 9999) throw new Error(`人の番号が読めません：${String(i)}`)
  return `perf${String(i).padStart(4, '0')}`
}
export const userEmail = (i) => `${userName(i)}@example.com`

// サーバーが DB に書く日時の形（backend/clock.go の tsFormat「2006-01-02T15:04:05Z」・UTC・秒まで。秒の途中は切り捨て）
export function formatTS(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) throw new Error(`時刻が読めません：${String(ms)}`)
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z')
}

// ---------------------------------------------------------------------------
// 全体の合否（7 節の「終わりの 1 行」の元）
// ---------------------------------------------------------------------------

const VERDICT_TEXT = {
  duplicate: '二重（201 の数より、DB の行が多い）',
  lost: '消えた（201 と返したのに、DB の行が少ない）',
  unreadable: '読めない（行の数が取れない）',
}

// k6 の終了コードが 0 でない（null＝殺された・落ちた）・突き合わせが合わない・失敗の線が外れた、のどれかで失敗
// k6Note：k6 を時間切れで止めたなど、終了コードだけでは分からない理由（あれば失敗に書く）
export function finalize({ judged, reconciled, k6Exit, k6Note }) {
  const failures = [...judged.failures]
  // 突き合わせが 1 件もないのは「全部合う」ではない（空の一覧は every が true になる）
  if (reconciled.results.length === 0) failures.push('突き合わせた項目が 1 件もありません（空では「合う」と言えないので失敗）')
  for (const r of reconciled.results) {
    if (!r.ok) failures.push(`突き合わせ（${r.name}）：${VERDICT_TEXT[r.verdict]}。201=${String(r.created)}・増えた行=${String(r.delta)}`)
  }
  if (k6Exit !== 0) failures.push(`k6 が終了コード ${String(k6Exit)} で終わりました（0 でなければ失敗）`)
  if (typeof k6Note === 'string' && k6Note !== '') failures.push(k6Note)
  return {
    pass: failures.length === 0,
    failures,
    watches: judged.watches,
    notMeasured: judged.notMeasured,
    notMeasuredReason: judged.notMeasuredReason,
  }
}

// ---------------------------------------------------------------------------
// 「1 件以上」の確かめ（M1。0 件・空が、黙って通らないように）
// ---------------------------------------------------------------------------

// 数が 1 以上の整数か。0・読めない値は止まる（準備の行が 0 件のまま「ずらした」ことにしない）
export function checkAtLeastOne(what, actual) {
  if (!isCount(actual) || actual < 1) return { ok: false, reason: `${what}が 1 件以上ありません（${String(actual)}）` }
  return { ok: true, reason: '' }
}

// ---------------------------------------------------------------------------
// 18090 番が使われているかの確かめ（M2・KP-04）
// ---------------------------------------------------------------------------

// bind を試すだけでは、別のプロセスが 0.0.0.0:18090 や [::]:18090 を握っているのを見逃す（Windows で確認）。
// そこで、この 3 つの宛先へ「つなぐ」。1 つでもつながれば、使われている
export const PROBE_HOSTS = ['127.0.0.1', '::1', 'localhost']

// 「誰も待っていない」と言い切れる返事（確かな拒否・その宛先の種類がこの PC にない）だけを空きとする
// EHOSTUNREACH：IPv6 のない Windows で、::1 へつなごうとすると返ることがある（宛先に届く道がない＝誰も待っていない）。
// これを空きに入れないと、その PC では、いつも「使われている」と出て動かない。127.0.0.1 は別に直接確かめるので、見落としにはならない
const FREE_CODES = ['ECONNREFUSED', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND']

// result：{ connected:boolean, code?:string }（つなごうとした結果）。時間切れ・不明なエラーは、空きと言い切れないので「使われている」扱い
export function classifyProbe(result) {
  if (result.connected === true) return { inUse: true, reason: 'つながりました（誰かが待っています）' }
  if (FREE_CODES.includes(result.code)) return { inUse: false, reason: '' }
  return { inUse: true, reason: `つながるか確かめられませんでした（${result.code ? result.code : '原因不明'}）。空きとは言い切れないので、使われている扱いにします` }
}

// healthz が 200 になったあとも、自分が起動した子がまだ生きているか。待つ前と待ったあとの 2 回確かめる。
// 子が bind に失敗して終わっているのに、別のプロセスが healthz に 200 を返しているだけ、という形を止める。
// child：{exitCode, signalCode}（Node の ChildProcess と同じ。生きている間はどちらも null）。sleep は待ちの関数（テストで差し替える）
export async function confirmChildAlive(child, sleep, waitMs) {
  const dead = (c) => c.exitCode !== null || c.signalCode !== null
  const how = (c) => (c.exitCode !== null ? `終了コード ${String(c.exitCode)}` : `シグナル ${String(c.signalCode)}`)
  if (dead(child)) return { ok: false, reason: `自分が起動したサーバーが、healthz が通った時点で終わっています（${how(child)}）` }
  await sleep(waitMs)
  if (dead(child)) return { ok: false, reason: `自分が起動したサーバーが、起動の直後に終わりました（${how(child)}）。healthz に答えたのは別のプロセスです` }
  return { ok: true, reason: '' }
}

// ---------------------------------------------------------------------------
// 段階・人数・時間切れ（S2）。k6 の台本（k6-common.js）と実行役（run.mjs）が同じ数を使うため、1 か所に置く
// ---------------------------------------------------------------------------

// 段階（人数と時間。設計書 2 節）。smoke は 3 人・30 秒
export const FULL_STAGES = [
  { duration: '20s', target: 10 }, { duration: '2m', target: 10 },
  { duration: '20s', target: 30 }, { duration: '2m', target: 30 },
  { duration: '20s', target: 50 }, { duration: '2m', target: 50 },
  { duration: '20s', target: 0 },
]
export const SMOKE_STAGES = [
  { duration: '5s', target: 3 }, { duration: '20s', target: 3 }, { duration: '5s', target: 0 },
]
// 本番の測定でログインする人数（K5）と smoke の人数
export const FULL_USERS = { mixed: 200, writes: 600 }
export const SMOKE_USERS = 12

// '20s'・'2m'・'1m30s' の形だけ読む。読めない長さは止まる（黙って 0 秒にしない）
function durationSeconds(d) {
  const m = typeof d === 'string' ? /^(?:(\d+)m)?(?:(\d+)s)?$/.exec(d) : null
  if (!m || (m[1] === undefined && m[2] === undefined)) throw new Error(`段階の長さが読めません：${JSON.stringify(d)}`)
  return Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0)
}
export function stagesTotalSeconds(stages) {
  if (!Array.isArray(stages) || stages.length === 0) throw new Error('段階が空か、配列ではありません')
  return stages.reduce((sum, s) => sum + durationSeconds(s?.duration), 0)
}

export const BUILD_TIMEOUT_MS = 5 * 60 * 1000 // go build の時間切れ（5 分）
const SETUP_SECONDS_PER_USER = 0.5 // setup のログイン 1 人あたりの見込み（bcrypt は 1 回約 0.1 秒を 10 人ずつ同時。多めに見る）
const K6_EXTRA_SECONDS = 180 // 止まるときの待ち（gracefulStop 15 秒など）の余裕

// k6 の実行全体の時間切れ：段階の合計 ＋ setup の見込み ＋ 3 分。これを超えたら、子を止めて失敗にする
export function k6TimeoutMs(opts) {
  if (opts === null || typeof opts !== 'object' || typeof opts.smoke !== 'boolean' || !Number.isInteger(opts.users) || opts.users < 1) {
    throw new Error(`k6 の時間切れを決められません：${JSON.stringify(opts)}`)
  }
  // opts.stages：remote のように、段階を自分で決める流し方（なければ今までどおり smoke か本番の表）
  const stages = opts.stages !== undefined ? opts.stages : opts.smoke ? SMOKE_STAGES : FULL_STAGES
  const seconds = stagesTotalSeconds(stages) + opts.users * SETUP_SECONDS_PER_USER + K6_EXTRA_SECONDS
  return seconds * 1000
}

// ---------------------------------------------------------------------------
// ふだんの DB が実行の前後で変わっていないか（S4・KP-28）
// ---------------------------------------------------------------------------

// 控えの形：{ name, state:'absent'|'present'|'unreadable', mtime?, size?, error? }。
// 「ない（absent）」と「読めない（unreadable）」を分ける。読めないものは、変わっていないと確かめられないので失敗にする
export function compareSnapshots(before, after) {
  if (!Array.isArray(before) || !Array.isArray(after) || before.length === 0 || before.length !== after.length) {
    throw new Error('DB の控えの一覧が、空か、前後で数がちがいます')
  }
  const problems = []
  before.forEach((b, i) => {
    const a = after[i]
    if (b.name !== a.name) throw new Error(`DB の控えの並びが前後でちがいます：${b.name}・${a.name}`)
    if (b.state === 'unreadable' || a.state === 'unreadable') {
      problems.push(`${b.name}：読めません（前：${b.state === 'unreadable' ? b.error : b.state}／後：${a.state === 'unreadable' ? a.error : a.state}）。変わっていないと確かめられません`)
    } else if (b.state === 'absent' && a.state === 'absent') {
      // 前も後もない：変わっていない
    } else if (b.state === 'present' && a.state === 'absent') {
      problems.push(`${b.name}：なくなりました`)
    } else if (b.state === 'absent' && a.state === 'present') {
      problems.push(`${b.name}：新しくできました`)
    } else if (b.mtime !== a.mtime || b.size !== a.size) {
      problems.push(`${b.name}：更新時刻か大きさが変わりました（前：${b.mtime}・${b.size} → 後：${a.mtime}・${a.size}）`)
    }
  })
  return { ok: problems.length === 0, problems }
}

// ---------------------------------------------------------------------------
// 本物の EC2 に短く流す（remote。docs/performance-test.md の 11 節・KP-37〜KP-49）
// ---------------------------------------------------------------------------

// 人数と段階（R2・R3）。1 か所に置き、台本（k6-common.js）・実行役（run.mjs）・時間切れの計算が同じ値を使う
export const REMOTE = {
  users: 15, // 本物の API で登録する人数（仮想の利用者は users − 1 人。残りの 1 人は healthz 専用）
  keepForPeople: 5, // 人の操作（動画・画面の確かめ）のために、登録の上限から空けておく人数
  signupLimit: 20, // 登録は全体で 1 時間 20 人まで（api-design-limits.md の L4）
  stages: [
    { duration: '20s', target: 5 }, { duration: '1m', target: 5 },
    { duration: '20s', target: 10 }, { duration: '1m', target: 10 },
    { duration: '20s', target: 14 }, { duration: '1m', target: 14 },
    { duration: '20s', target: 0 },
  ],
}

const isPosInt = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 1

// 人数の決まりの確かめ（KP-46）。登録する人数＋人に空ける数が上限を超えない・仮想の利用者の最大が「人数 − 1」
export function checkRemotePlan(plan) {
  if (plan === null || typeof plan !== 'object') return { ok: false, reason: '人数の決まりが読めません' }
  for (const k of ['users', 'keepForPeople', 'signupLimit']) {
    if (!isPosInt(plan[k])) return { ok: false, reason: `人数の決まりの ${k} が 1 以上の整数ではありません（${String(plan[k])}）` }
  }
  if (plan.users + plan.keepForPeople > plan.signupLimit) {
    return { ok: false, reason: `登録する ${plan.users} 人＋人に空ける ${plan.keepForPeople} 人が、登録の上限 ${plan.signupLimit} 人を超えます` }
  }
  if (!Array.isArray(plan.stages) || plan.stages.length === 0) return { ok: false, reason: '段階が空か、配列ではありません' }
  let max = 0
  for (const s of plan.stages) {
    if (s === null || typeof s !== 'object' || typeof s.target !== 'number' || !Number.isInteger(s.target) || s.target < 0) {
      return { ok: false, reason: `段階の target が 0 以上の整数ではありません（${JSON.stringify(s)}）` }
    }
    max = Math.max(max, s.target)
  }
  try { stagesTotalSeconds(plan.stages) } catch (e) { return { ok: false, reason: e.message } }
  // 15 人目は healthz 専用なので、本体の仮想の利用者は最大でも users − 1 人（1 人の仮想の利用者が 1 人だけを使う）
  if (max !== plan.users - 1) return { ok: false, reason: `仮想の利用者の最大が ${max} 人です（人数 ${plan.users} − 1 ＝ ${plan.users - 1} 人でなければ止まります）` }
  return { ok: true, reason: '' }
}

// 引数の読み取り（KP-47）。remote は単独だけ。今までの組み合わせ（なし・mixed・writes・smoke・smoke mixed・smoke writes）は変えない
export function parseArgs(args) {
  if (!Array.isArray(args)) return { ok: false, reason: '引数が読めません' }
  const usage = '使い方：node scripts/perf/run.mjs [mixed|writes|smoke [mixed|writes]|remote]（付けなければ mixed と writes の 2 本。remote はほかの語と一緒に使えません）'
  if (args.length === 0) return { ok: true, remote: false, smoke: false, scripts: ['mixed', 'writes'] }
  if (args.length === 1) {
    if (args[0] === 'remote') return { ok: true, remote: true, smoke: false, scripts: ['mixed'] }
    if (args[0] === 'mixed') return { ok: true, remote: false, smoke: false, scripts: ['mixed'] }
    if (args[0] === 'writes') return { ok: true, remote: false, smoke: false, scripts: ['writes'] }
    if (args[0] === 'smoke') return { ok: true, remote: false, smoke: true, scripts: ['mixed', 'writes'] }
  }
  if (args.length === 2 && args[0] === 'smoke' && (args[1] === 'mixed' || args[1] === 'writes')) {
    return { ok: true, remote: false, smoke: true, scripts: [args[1]] }
  }
  return { ok: false, reason: usage }
}

// aws の出力の末尾の改行 1 つだけを取る（「\n」か Windows の「\r\n」）。それ以外の空白・改行は取らずに、あとの形の確かめで止める
function stripOneNewline(raw) {
  if (raw.endsWith('\r\n')) return raw.slice(0, -2)
  if (raw.endsWith('\n')) return raw.slice(0, -1)
  return raw
}

// SSM の /cookshare/edge-url から読んだ値（KP-41）。読めない・空・形がちがえば止まる（url を返さない）
export function parseEdgeUrl(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: `SSM の URL が読めません（${typeof raw}）` }
  const value = stripOneNewline(raw)
  const t = checkRemoteTarget(value)
  if (!t.ok) return { ok: false, reason: `SSM の URL が使えません：${t.reason}` }
  return { ok: true, url: value, reason: '' }
}

// SSM の /cookshare/active-instance から読んだ EC2 の番号。命令の引数に埋めるので、i- ＋ 16 進（8 字か 17 字）だけを通す
// （末尾の $ が必須：外すと「番号 ; 別の命令」が通る）
const INSTANCE_RE = /^i-(?:[0-9a-f]{8}|[0-9a-f]{17})$/
export function parseInstanceId(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: `EC2 の番号が読めません（${typeof raw}）` }
  const value = stripOneNewline(raw)
  if (!INSTANCE_RE.test(value)) return { ok: false, reason: 'EC2 の番号が i- ＋ 16 進（8 字か 17 字）の形ではありません' }
  return { ok: true, id: value, reason: '' }
}

// 台本に渡すレシピの番号（KP-49）。空・数でない・重なる・アレンジ版がレシピの中にない、は止まる
export function checkRecipeData(data) {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: '準備のデータが読めません' }
  const names = { recipeIds: 'レシピの番号', arrangedIds: 'アレンジ版の番号' }
  for (const k of ['recipeIds', 'arrangedIds']) {
    const list = data[k]
    if (!Array.isArray(list) || list.length === 0) return { ok: false, reason: `${names[k]}の一覧が空か、配列ではありません（1 件以上要ります）` }
    if (!list.every(isPosInt)) return { ok: false, reason: `${names[k]}に、1 以上の整数でないものがあります` }
    if (new Set(list).size !== list.length) return { ok: false, reason: `${names[k]}に、同じ番号が 2 回あります` }
  }
  const all = new Set(data.recipeIds)
  if (!data.arrangedIds.every((id) => all.has(id))) return { ok: false, reason: 'アレンジ版の番号に、レシピの一覧にない番号があります' }
  return { ok: true, reason: '' }
}

// 台本に渡す人の一覧（ちょうど n 人・名前が重ならない・欄が全部ある）。理由にパスワードの中身を入れない
export function checkRemotePeople(list, n) {
  if (!isPosInt(n)) return { ok: false, reason: `人数が読めません（${String(n)}）` }
  if (!Array.isArray(list)) return { ok: false, reason: '人の一覧が配列ではありません' }
  if (list.length !== n) return { ok: false, reason: `人の一覧が ${list.length} 人です（${n} 人でなければ止まります）` }
  const names = new Set()
  for (const [i, p] of list.entries()) {
    if (p === null || typeof p !== 'object') return { ok: false, reason: `${i + 1} 人目が読めません` }
    for (const k of ['username', 'email', 'password']) {
      if (typeof p[k] !== 'string' || p[k] === '') return { ok: false, reason: `${i + 1} 人目の ${k} が空か、文字ではありません` }
    }
    if (names.has(p.username)) return { ok: false, reason: `${i + 1} 人目の名前が、前の人と重なります` }
    names.add(p.username)
  }
  return { ok: true, reason: '' }
}

// 登録の返事の判定（KP-42）。201 だけ続ける。429 の signup_rate は、登録できた人数と「1 時間」を出して止まる。
// registered：ここまでに登録できた人数。code：返事の本文の code（なければ undefined）
export function signupVerdict(status, code, registered) {
  if (status === 201) return { ok: true, stop: false, reason: '' }
  if (status === 429 && code === 'signup_rate') {
    return {
      ok: false, stop: true,
      reason: `登録の上限（全体で 1 時間 20 人）に当たりました。登録できたのは ${registered} 人です。1 時間たってから、もう一度流してください`,
    }
  }
  const c = typeof code === 'string' && code !== '' ? code.slice(0, 40) : 'なし'
  return { ok: false, stop: true, reason: `登録が見込んでいない返事で止まりました（状態番号 ${String(status)}・code ${c}）。ここまでに登録できたのは ${registered} 人です` }
}

// テスト用の人の名前（R2）。pr ＋ 実行ごとの英小文字と数字 4 字 ＋ 2 桁の番号（1〜99）
export function remoteUserName(runId, i) {
  if (typeof runId !== 'string' || !/^[a-z0-9]{4}$/.test(runId)) throw new Error(`実行の識別子が読めません：${String(runId)}`)
  if (typeof i !== 'number' || !Number.isInteger(i) || i < 1 || i > 99) throw new Error(`人の番号が読めません：${String(i)}`)
  return `pr${runId}${String(i).padStart(2, '0')}`
}

// 行を数える命令（R5）。読むだけ（-readonly）・サーバーのユーザー（cookshare）で・DB は /var/lib/cookshare/cookshare.db
export const ROW_COUNT_COMMAND = `sudo -u cookshare sqlite3 -readonly /var/lib/cookshare/cookshare.db "SELECT 'recipes='||(SELECT COUNT(*) FROM recipes)||' cooks='||(SELECT COUNT(*) FROM cooks)||' comments='||(SELECT COUNT(*) FROM comments)"`

// SSM の Run Command の状態（get-command-invocation の Status）。待つのは、終わっていない 3 つだけ。
// 成功は Success だけ。ほかの終わり・知らない値は、成功に倒さず failed（合図で待つ。時間では判断しない）
export function classifyInvocationStatus(status) {
  if (status === 'Pending' || status === 'InProgress' || status === 'Delayed') return 'wait'
  if (status === 'Success') return 'success'
  return 'failed'
}

// 行を数える命令の出力の読み取り（KP-43・KP-44）。recipes・cooks・comments が 1 回ずつ、半角の数字だけ。
// 空白・タブ・改行（CRLF もふくむ）で区切る。欠けた名前を 0 と読まない
export function parseRowCounts(text) {
  if (typeof text !== 'string') return { ok: false, reason: `行の数の出力が読めません（${typeof text}）` }
  const tokens = text.split(/[ \t\r\n]+/).filter((t) => t !== '')
  if (tokens.length === 0) return { ok: false, reason: '行の数の出力が空です' }
  const counts = {}
  for (const t of tokens) {
    // 数は 0 か、頭が 0 でない数字の並び（+・-・小数点・指数・全角・頭に 0 の付いた数は通さない）
    const m = /^(recipes|cooks|comments)=(0|[1-9][0-9]*)$/.exec(t)
    if (!m) return { ok: false, reason: `行の数の出力に、読めない部分があります：${JSON.stringify(t.slice(0, 40))}` }
    if (Object.hasOwn(counts, m[1])) return { ok: false, reason: `行の数の出力に、同じ名前が 2 回あります：${m[1]}` }
    const n = Number(m[2])
    if (!Number.isSafeInteger(n)) return { ok: false, reason: `行の数が大きすぎて読めません：${m[1]}` }
    counts[m[1]] = n
  }
  const lacking = ['recipes', 'cooks', 'comments'].filter((k) => !Object.hasOwn(counts, k))
  if (lacking.length > 0) return { ok: false, reason: `行の数の出力に、欠けた名前があります：${lacking.join('・')}` }
  return { ok: true, counts }
}

// remote の合否（R5・KP-45・KP-48）。judged：judge の結果。before・after：parseRowCounts の結果。created201：k6 が数えた 201 の数。
// 4 節の合格の線（judged）に、突き合わせを足す。数えられなかった・減った・ずれた・3 つとも 0＝0 は、全部失敗
export function remoteVerdict({ judged, before, after, created201 }) {
  if (judged === null || typeof judged !== 'object' || !Array.isArray(judged.failures)) throw new Error('合否の入力（judged）が読めません')
  const failures = [...judged.failures]
  const rows = [['recipes', '投稿'], ['cooks', '作ってみた'], ['comments', 'コメント']]
  if (!before || before.ok !== true || !before.counts) failures.push(`準備のあとの行を数えられなかったので、突き合わせできません（確かめていないので失敗）${before && before.reason ? `：${before.reason}` : ''}`)
  if (!after || after.ok !== true || !after.counts) failures.push(`流したあとの行を数えられなかったので、突き合わせできません（確かめていないので失敗）${after && after.reason ? `：${after.reason}` : ''}`)
  const readable = before && before.ok === true && before.counts && after && after.ok === true && after.counts
  if (readable) {
    let allZero = true
    for (const [key, label] of rows) {
      const made = created201 ? created201[key] : undefined
      if (!isCount(made)) {
        failures.push(`突き合わせ（${key}・${label}）：201 の数が読めません（${String(made)}）`)
        continue
      }
      if (made !== 0) allZero = false
      const delta = after.counts[key] - before.counts[key]
      if (delta < 0) {
        failures.push(`突き合わせ（${key}・${label}）：消えた（行が減りました。前 ${before.counts[key]} → 後 ${after.counts[key]}）`)
      } else if (delta > made) {
        failures.push(`突き合わせ（${key}・${label}）：二重（201 は ${made} 件なのに、行が ${delta} 件増えました）`)
      } else if (delta < made) {
        failures.push(`突き合わせ（${key}・${label}）：消えた（201 と返したのは ${made} 件なのに、行は ${delta} 件しか増えていません）`)
      }
    }
    // 3 つとも 0＝0 は「合う」ではなく、何も測れていない（二重の守り。4 節の線とは別に、ここでも止める）
    if (allZero) failures.push('突き合わせ：3 つの道とも 201 が 0 件です（1 件も送れていないので、0＝0 で「合う」だけになる。失敗）')
  }
  return { ok: failures.length === 0, failures }
}

// 結果のファイル・画面に出す文字に、秘密（パスワード・URL・EC2 の番号）が混ざっていないか。混ざっていれば止まる。
// 理由には、秘密そのものを書かない（何種類混ざっていたかだけ）。空の秘密は全部の文字に当たるので、黙って通さず throw する
export function checkNoLeaks(text, secrets) {
  if (typeof text !== 'string') throw new Error('調べる文字が文字ではありません')
  if (!Array.isArray(secrets) || secrets.length === 0 || !secrets.every((s) => typeof s === 'string' && s !== '')) {
    throw new Error('秘密の一覧が、空か、空の文字・文字でないものをふくみます')
  }
  const hit = secrets.filter((s) => text.includes(s)).length
  if (hit > 0) return { ok: false, reason: `結果に、書いてはいけない文字（パスワード・URL・EC2 の番号）が ${hit} 種類混ざっています` }
  if (hasTokenShape(text)) return { ok: false, reason: TOKEN_SHAPE_REASON }
  return { ok: true, reason: '' }
}

export const TOKEN_SHAPE_REASON = '結果に、札（ログインの印。JWT の形の字）が混ざっています'
/**
 * 文字の中に、札（JWT）の形があるか。札は k6 の中で作られ、実行役は値を知らないので、形で止める：
 * 「eyJ」で始まる 3 つの部分が点でつながったもの（頭の部分は {" を base64 にした字で始まる。短い「eyJ」だけ・点が 1 つだけの字は札ではない）。
 * 手元の測定の結果（秘密の一覧がない）も、書く前にこれで確かめる。
 */
export function hasTokenShape(text) {
  if (typeof text !== 'string') throw new Error('調べる文字が文字ではありません')
  return /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(text)
}

/**
 * k6 の集計から、準備の中身（setup_data）を外した写しを返す（もとの集計は変えない）。
 * setup_data には、準備（setup）が返したもの＝作った人の札（JWT）がそのまま入る。結果のファイルに書くと、札が残る
 * （2026-12-04、PR 前のレビューの必須 1。本物の EC2 に流した結果のファイルに、15 人分の札が入っていた）。
 * 例えると、試験の答案を配る前に、裏に書いてあった合いかぎの番号を切り取る。
 * 集計でないもの（読めなかった・配列・文字）は throw する（黙って通すと、切り取ったつもりで書いてしまう）。
 */
export function withoutSetupData(summary) {
  if (summary === null || typeof summary !== 'object' || Array.isArray(summary)) throw new Error('k6 の集計が、オブジェクトではありません')
  const out = { ...summary }
  delete out.setup_data
  return out
}
