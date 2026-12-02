// 負荷テスト（k6〔ケーシックス〕）の実行役。決まりの本体は docs/performance-test.md（3・5・7・8 節）。
//   node scripts/perf/run.mjs            2 本とも（約 20 分）
//   node scripts/perf/run.mjs mixed      ふだんの使い方だけ
//   node scripts/perf/run.mjs writes     書きだけ集中
//   node scripts/perf/run.mjs smoke      道具の確かめ（3 人・30 秒。数字は 9 節に写さない）
//   node scripts/perf/run.mjs smoke mixed   smoke を 1 本だけ（mixed か writes）
// やること：準備 1〜7（5 節）→ k6 → 突き合わせ → 結果の書き出し → 後片づけ。どんな終わり方でも、起動したサーバーを止める（KP-06）。
// e2e/run.mjs と同じ作り：go build → spawn → 終わりに kill。ふだんの backend/cookshare.db には触らない（KP-01）。
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  TARGET, checkTarget, PERF_PASSWORD, USER_COUNT, userName, userEmail, formatTS,
  checkCount, checkAtLeastOne, checkWindowShifted, reconcileAll, readSummary, judge, finalize,
  M, confirmChildAlive, FULL_USERS, SMOKE_USERS, k6TimeoutMs, BUILD_TIMEOUT_MS, compareSnapshots,
} from './lib/pure.mjs'
import { inTransaction, snapshotFile, probePort } from './lib/node-parts.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const PORT = 18090 // 測る専用のポート（TARGET と同じ。ふだんの開発 8080・e2e 8080 とは別）
const BASE = TARGET
const HOUR = 3600 * 1000

// ---------------------------------------------------------------------------
// 起動したものの控えと後片づけ（KP-06・KP-27）
// ---------------------------------------------------------------------------
const live = new Set() // 起動して、まだ止めていないプロセス（サーバー・k6）
const works = new Set() // 作った一時フォルダ
const killAll = () => { for (const c of live) { try { c.kill() } catch { /* すでに止まっている */ } } }
const removeWorks = () => {
  for (const w of [...works]) {
    // maxRetries：Avast などが一時的に掴んでいても、少し待ってやり直す
    try { fs.rmSync(w, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); works.delete(w) } catch (e) {
      // それでも消せなかったら、場所を出す（消せたことにしない）
      console.error(`一時フォルダを消せませんでした（手で消してください）：${w}`)
    }
  }
}
// 起動したもの（サーバー・k6）が全部終わるのを待つ。終わる前に一時フォルダを消すと、掴まれていて消せない。
// 終わったと見なすのは、exit を見て live から外れたときだけ（startServer・k6 の起動の所で外す）
async function waitAllGone(ms) {
  const end = Date.now() + ms
  while (live.size > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 100))
  return live.size === 0
}
process.on('exit', killAll)
// SIGHUP・SIGBREAK：Windows でコンソールを閉じたとき・Ctrl+Break のとき（SIGINT・SIGTERM だけだと、サーバーが残る）
let shuttingDown = false
function stopIfShuttingDown() {
  if (shuttingDown) throw new Error('止める合図を受けたので、途中でやめました')
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
  try {
    process.on(sig, async () => {
      if (shuttingDown) return // 2 回目以降の信号で、後片づけを二重にしない
      shuttingDown = true
      console.error(`\n${sig} を受けました。起動したサーバー・k6 を止めて、後片づけをします`)
      killAll()
      await waitAllGone(5000)
      removeWorks()
      process.exit(130)
    })
  } catch { /* この OS にない信号は、登録できなくてよい */ }
}

// ---------------------------------------------------------------------------
// 小さな道具
// ---------------------------------------------------------------------------
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitUntil(fn, ms, what) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try { if (await fn()) return } catch { /* まだ起動中 */ }
    await sleepMs(300)
  }
  throw new Error(`${what} が ${ms / 1000} 秒以内に終わりませんでした`)
}
// ポートが空いているか。使われていたら、止めずに理由を出して終わる（他のものを巻き込まない）。
// bind を試すだけでは、別のプロセスが 0.0.0.0:18090 や [::]:18090 を握っているのを見逃す（Windows で確認。M2）。
// そこで bind に加えて、127.0.0.1・::1・localhost へ「つないで」調べる。1 つでもつながれば、使われている
async function portCheck(port) {
  const bound = await new Promise((resolve) => {
    const s = net.createServer()
    s.once('error', () => resolve(false))
    s.once('listening', () => s.close(() => resolve(true)))
    s.listen(port, '127.0.0.1')
  })
  if (!bound) return { free: false, reason: `127.0.0.1:${port} に bind できません` }
  const p = await probePort(port)
  return { free: !p.inUse, reason: p.reason }
}
// 同時に limit 件まで実行する。1 件が失敗したら、残りは始めずに、その失敗を投げる
async function pool(items, limit, fn) {
  let next = 0
  let failed = null
  const worker = async () => {
    while (failed === null && next < items.length) {
      const item = items[next++]
      try { await fn(item) } catch (e) { failed = failed ?? e }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  if (failed !== null) throw failed
}
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

// ---------------------------------------------------------------------------
// 使い方・要るものの確かめ（7 節）
// ---------------------------------------------------------------------------
const arg = process.argv[2]
const arg2 = process.argv[3] // smoke のあとに mixed か writes を付けると、その 1 本だけ
const argOk = [undefined, 'mixed', 'writes', 'smoke'].includes(arg)
  && (process.argv.length <= 3 || (process.argv.length === 4 && arg === 'smoke' && ['mixed', 'writes'].includes(arg2)))
if (!argOk) {
  console.error('使い方：node scripts/perf/run.mjs [mixed|writes|smoke [mixed|writes]]（付けなければ mixed と writes の 2 本）。何も動かしていません。')
  process.exit(2)
}
const SMOKE = arg === 'smoke'
const SCRIPTS = arg === 'smoke' && arg2 ? [arg2] : arg === 'mixed' ? ['mixed'] : arg === 'writes' ? ['writes'] : ['mixed', 'writes']

// 向き先は、準備の送信にも同じ守りをかける（KP-03）
{
  const t = checkTarget(BASE)
  if (!t.ok) { console.error(t.reason); process.exit(2) }
}

// Go が PATH にないとき（新しくインストールした直後）の備え（e2e/run.mjs と同じ）
const env = { ...process.env }
const goBin = 'C:\\Program Files\\Go\\bin'
if (process.platform === 'win32' && fs.existsSync(goBin)) env.PATH = goBin + path.delimiter + (env.PATH ?? '')

const missing = []
const goOut = spawnSync('go', ['version'], { env, encoding: 'utf8', timeout: 30000 })
if (goOut.status !== 0) missing.push('Go（go version が動きません。PATH を確かめてください）')
let K6 = ''
for (const c of [process.env.K6_PATH, 'k6', 'C:\\Program Files\\k6\\k6.exe'].filter(Boolean)) {
  const r = spawnSync(c, ['version'], { encoding: 'utf8', timeout: 30000 })
  if (r.status === 0) { K6 = c; break }
}
if (!K6) missing.push('k6（PATH にも C:\\Program Files\\k6 にもありません。K6_PATH で場所を渡せます）')
let DatabaseSync
try { ({ DatabaseSync } = await import('node:sqlite')) } catch {
  missing.push(`Node の node:sqlite（${process.version} では使えません。新しい Node にしてください）`)
}
if (missing.length > 0) {
  console.error('要るものが足りません。何も動かしていません：\n  - ' + missing.join('\n  - '))
  process.exit(2)
}
const k6Version = spawnSync(K6, ['version'], { encoding: 'utf8' }).stdout.trim().split('\n')[0]
const goVersion = goOut.stdout.trim()

// KP-04：18090 番が使われていたら、何も起動せずに止まる（ポートを変えて逃げない）
{
  const p = await portCheck(PORT)
  if (!p.free) {
    console.error(`${PORT} 番はすでに使われています（${p.reason}）。使っているものを止めてから、もう一度実行してください。何も起動していません。`)
    process.exit(2)
  }
}

// ---------------------------------------------------------------------------
// サーバーの起動と停止（KP-02）
// ---------------------------------------------------------------------------
const exe = path.join(root, 'backend', 'bin', process.platform === 'win32' ? 'cookshare-perf.exe' : 'cookshare-perf')
const JWT_SECRET = crypto.randomBytes(24).toString('hex') // 毎回使い捨ての鍵（48 文字）

function buildServer() {
  // ビルドが失敗したとき、前回の実行ファイルが残って古い版を測らないよう、先に消す
  try { fs.rmSync(exe, { force: true }) } catch (e) { throw new Error(`前の実行ファイルを消せません（サーバーが残っていませんか）：${exe}`) }
  fs.mkdirSync(path.dirname(exe), { recursive: true })
  console.log('サーバーをビルドしています…')
  // 時間切れ（5 分）を付ける：超えたら go を止めて失敗にする（終わらない build で、いつまでも待たない）
  const b = spawnSync('go', ['build', '-o', exe, '.'], { cwd: path.join(root, 'backend'), env, stdio: 'inherit', timeout: BUILD_TIMEOUT_MS, killSignal: 'SIGKILL' })
  if (b.error && b.error.code === 'ETIMEDOUT') {
    // 止まるのは go 本体だけで、go が起動した compile・link が残っているかは、ここからは確かめられない。黙らずに、そう出す
    throw new Error(`go build が ${BUILD_TIMEOUT_MS / 60000} 分たっても終わらないので止めました（go が起動した compile・link が残っていないか、タスク マネージャーで確かめてください）`)
  }
  if (b.error) throw new Error(`go build を実行できませんでした：${b.error.message}`)
  if (b.status !== 0) throw new Error('go build に失敗しました')
}

// 起動して、healthz が 200 になるまで待つ。サーバーの出力は、一時フォルダのログに書く（失敗のとき ERROR の行を見るため）
async function startServer(ctx) {
  const pc = await portCheck(PORT)
  if (!pc.free) throw new Error(`${PORT} 番が使われていて、サーバーを起動できません（${pc.reason}）`)
  const logFd = fs.openSync(ctx.logPath, 'a')
  const child = spawn(exe, [], {
    cwd: ctx.work,
    env: {
      ...env,
      JWT_SECRET,
      COOKSHARE_ADDR: `:${PORT}`,
      COOKSHARE_DB: ctx.dbPath,
      COOKSHARE_DEV_NO_WEB: '1', // 画面は配らない
      COOKSHARE_PHOTO_DIR: ctx.photoDir,
    },
    stdio: ['ignore', logFd, logFd],
  })
  fs.closeSync(logFd) // 子に渡し済み。こちらの口は閉じる
  live.add(child)
  child.once('exit', () => live.delete(child))
  // Avast が新しい exe を調べて遅れることがあるので、長めに待つ
  // waitUntil は fn の例外を「まだ起動中」として握りつぶすので、子が終わっていたら例外ではなく、印を立てて抜ける
  let early = null
  await waitUntil(async () => {
    if (child.exitCode !== null || child.signalCode !== null) {
      early = `サーバーが起動の途中で終了しました（終了コード ${String(child.exitCode)}・シグナル ${String(child.signalCode)}）。${lastLog(ctx.logPath, 5)}`
      return true
    }
    return (await fetch(`${BASE}/api/healthz`, { signal: AbortSignal.timeout(5000) })).ok
  }, 90000, 'サーバー')
  if (early !== null) throw new Error(early)
  // healthz が 200 でも、答えたのは自分の子とは限らない（別のプロセスが 18090 を握っていると、自分の子は bind に失敗して終わる）。
  // 自分の子がまだ生きているかを、少し待って確かめる。終わっていたら、準備も負荷も相手に向かうので、失敗にする（M2）
  const alive = await confirmChildAlive(child, sleepMs, 1000)
  if (!alive.ok) {
    try { child.kill() } catch { /* すでに終わっている */ }
    throw new Error(`${alive.reason}。${lastLog(ctx.logPath, 5)}`)
  }
  return child
}

// 止めて、終わるのを待ち、ポートにつながらなくなるまで待つ（空く前に次を起動すると、次が失敗する）
// live から外すのは、exit を見たとき（startServer の once('exit')）だけ。終わりを確かめられなければ、外さずに失敗として投げる（あとの killAll が届く）
async function stopServer(child) {
  if (child.exitCode === null && child.signalCode === null) {
    const exited = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), 15000)
      child.once('exit', () => { clearTimeout(timer); resolve(true) })
      try { child.kill() } catch { clearTimeout(timer); resolve(child.exitCode !== null || child.signalCode !== null) }
    })
    if (!exited) throw new Error('サーバーが 15 秒たっても終わりません（後片づけで、もう一度止めます）')
  }
  // 「空いた」は、起動の前の確かめと同じ「つながるか」で見る（bind だけだと、別の相手がいても空いたと言ってしまう）
  await waitUntil(async () => !(await probePort(PORT)).inUse, 20000, 'サーバーの停止（ポートにつながらなくなること）')
}

function lastLog(logPath, n) {
  try { return '\nサーバーのログの最後：\n' + fs.readFileSync(logPath, 'utf8').trim().split('\n').slice(-n).join('\n') } catch { return '' }
}

// ---------------------------------------------------------------------------
// 準備用の API 呼び出し（どの要求も、見込んだ返事でなければ止まる。5 節の 4）
// ---------------------------------------------------------------------------
async function api(method, p, { token, body, key } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  if (key) headers['Idempotency-Key'] = key
  const res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000) })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* JSON でない返事 */ }
  return { status: res.status, json, text }
}
async function must(expected, method, p, opts) {
  const r = await api(method, p, opts)
  if (r.status !== expected) throw new Error(`準備で見込んでいない返事：${method} ${p} → ${r.status} ${r.text.slice(0, 200)}（見込みは ${expected}）`)
  return r
}
async function login(i) {
  const r = await must(200, 'POST', '/api/auth/login', { body: { email: userEmail(i), password: PERF_PASSWORD } })
  if (r.json.user.id !== i || r.json.user.username !== userName(i)) throw new Error(`ログインした人がちがいます：${userEmail(i)} → id=${r.json.user.id}`)
  return r.json.accessToken
}

// ---------------------------------------------------------------------------
// DB を直接触る準備（Node の node:sqlite。サーバーを止めているときだけ）
// ---------------------------------------------------------------------------
function withDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath)
  try { return fn(db) } finally { db.close() }
}
const countOf = (db, sql, ...params) => db.prepare(sql).get(...params).n

// 準備 3：perf0001 のハッシュを写して perf0002〜perf1000 を入れる（K1）。created_at は 2 時間前（L4 の数に入らない）
function insertUsers(dbPath) {
  withDb(dbPath, (db) => {
    const first = db.prepare('SELECT id, password_hash AS h FROM users WHERE username = ?').get(userName(1))
    if (!first || first.id !== 1 || !first.h) throw new Error('準備 2 で登録した perf0001 が、id=1 で見つかりません')
    const createdAt = formatTS(Date.now() - 2 * HOUR) // サーバーが書く形と同じ（pure.mjs の formatTS）
    // 実物の確かめ：サーバーが perf0001 に書いた created_at と、同じ形（桁・T・Z）か。ちがえば、サーバーが読めない／数えられない行になる
    const serverShape = db.prepare('SELECT created_at AS c FROM users WHERE id = 1').get().c
    const shape = (s) => s.replace(/\d/g, '9')
    if (shape(serverShape) !== shape(createdAt)) throw new Error(`日時の形がサーバーとちがいます：サーバー ${serverShape}・準備 ${createdAt}`)
    const ins = db.prepare('INSERT INTO users (email, password_hash, username, username_lower, display_name, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    // 途中で失敗したら、入れた分を全部戻す（ROLLBACK の失敗が元の失敗を隠さない形は、node-parts.mjs の inTransaction）
    inTransaction(db, () => {
      for (let i = 2; i <= USER_COUNT; i++) ins.run(userEmail(i), first.h, userName(i), userName(i).toLowerCase(), userName(i), createdAt)
    })
    // KP-24：入れたあと人数を数え、ちょうど 1,000 でなければ止まる
    const chk = checkCount('人の数', countOf(db, 'SELECT COUNT(*) AS n FROM users'), USER_COUNT)
    if (!chk.ok) throw new Error(chk.reason)
    // 人の番号（id）が名前の番号と同じ（フォローの相手を番号で選ぶため）
    const bad = countOf(db, 'SELECT COUNT(*) AS n FROM users WHERE id <> CAST(substr(username, 5) AS INTEGER)')
    if (bad !== 0) throw new Error(`人の番号（id）が名前の番号とちがう人が ${bad} 人います`)
  })
}

// 準備 5：post_log・write_log の時刻を 2 時間前にずらす（K2）。ずらしたあと、1 時間以内の行が 0 件であることを数える（KP-25）
function shiftLogs(dbPath) {
  return withDb(dbPath, (db) => {
    const old = formatTS(Date.now() - 2 * HOUR)
    // 2 つの UPDATE を 1 つのトランザクションに：片方だけ 2 時間前になって止まる（途中で失敗する）形を残さない。失敗したら全部戻して止まる
    inTransaction(db, () => {
      db.prepare('UPDATE post_log SET created_at = ?').run(old)
      db.prepare('UPDATE write_log SET created_at = ?').run(old)
    })
    const edge = formatTS(Date.now() - HOUR) // サーバーは「created_at > 今 − 1 時間」の行を数える
    const counts = {
      post_log: countOf(db, 'SELECT COUNT(*) AS n FROM post_log WHERE created_at > ?', edge),
      write_log: countOf(db, 'SELECT COUNT(*) AS n FROM write_log WHERE created_at > ?', edge),
    }
    const chk = checkWindowShifted(counts)
    if (!chk.ok) throw new Error(chk.reason)
    // 準備で投稿・書きこみをしたので、どちらの表にも行があるはず。0 件なら「1 時間以内が 0 件」は、ずらしたのでなく元から空（準備が何もしていない）
    const postLogRows = countOf(db, 'SELECT COUNT(*) AS n FROM post_log')
    const writeLogRows = countOf(db, 'SELECT COUNT(*) AS n FROM write_log')
    for (const [what, n] of [['post_log の行の数', postLogRows], ['write_log の行の数', writeLogRows]]) {
      const c = checkAtLeastOne(what, n)
      if (!c.ok) throw new Error(`${c.reason}。準備が何も書いていないので止まります`)
    }
    return { postLogRows, writeLogRows }
  })
}

// 準備のあとの件数（設計書 5 節の 4・K5）。ちょうどでなければ、件数がちがうまま測らない
const EXPECTED_BEFORE = { users: USER_COUNT, recipes: 2000, cooks: 2000, tips: 500, comments: 1000, favorites: 2000 }
function checkPrepared(before) {
  for (const [table, n] of Object.entries(EXPECTED_BEFORE)) {
    const c = checkCount(`準備のあとの ${table} の行の数`, before[table], n)
    if (!c.ok) throw new Error(c.reason)
  }
}

const TABLES = ['users', 'recipes', 'cooks', 'tips', 'comments', 'favorites', 'post_log', 'write_log']
const countsOf = (dbPath) => withDb(dbPath, (db) => Object.fromEntries(TABLES.map((t) => [t, countOf(db, `SELECT COUNT(*) AS n FROM ${t}`)])))

// ---------------------------------------------------------------------------
// 準備 4：API で、レシピ・作ってみた・コメント・お気に入りを作る
// ---------------------------------------------------------------------------
async function prepareContent() {
  const authorIds = new Map() // 作者の番号 → 作ったレシピの番号の並び
  // 作者 100 人（perf0001〜perf0100）が 20 件ずつ（2,000 件）。4 件に 1 件は、前のレシピのアレンジ
  await pool(range(1, 100), 8, async (u) => {
    const token = await login(u)
    const ids = []
    for (let j = 1; j <= 20; j++) {
      const body = {
        title: `準備のレシピ ${u}-${j}`,
        description: '負荷テストの準備で作ったレシピです',
        ingredients: [{ name: '玉ねぎ', amount: '1 個' }, { name: '塩', amount: '少々' }, { name: '水', amount: '200ml' }],
        steps: ['切る', '煮る', '盛る'],
        cookingMinutes: 10 + j,
        servings: 2,
      }
      if (j % 4 === 0) { body.parentRecipeId = ids[j - 2]; body.parentVersion = 1 } // 直前のレシピのアレンジ（親は編集しないので版は 1）
      const r = await must(201, 'POST', '/api/recipes', { token, body, key: `prep-recipe-${u}-${j}` })
      ids.push(r.json.recipe.id)
    }
    authorIds.set(u, ids)
  })
  const recipeIds = [...authorIds.values()].flat().sort((a, b) => a - b)
  // アレンジ版（j が 4 の倍数のレシピ）の番号。差分（/diff）は、親のあるレシピにしかない（親のないレシピは 404）ので、台本が選べるよう渡す
  const arrangedIds = [...authorIds.values()].flatMap((ids) => ids.filter((_, idx) => (idx + 1) % 4 === 0)).sort((a, b) => a - b)
  if (arrangedIds.length !== 500) throw new Error(`準備で作ったアレンジが ${arrangedIds.length} 件です（500 件でなければ止まります）`)
  const N = recipeIds.length
  if (N !== 2000) throw new Error(`準備で作ったレシピが ${N} 件です（2,000 件でなければ止まります）`)

  // 別の 100 人（perf0101〜perf0200）が、作ってみた 20・コメント 10・お気に入り 20（1 人あたり）
  await pool(range(101, 200), 8, async (u) => {
    const token = await login(u)
    for (let k = 0; k < 20; k++) {
      const id = recipeIds[(u * 37 + k * 101) % N]
      // 成功と失敗を混ぜ、成功の半分にコツ（成功にメモ・失敗にコツは付けられない）
      const body = k % 2 === 0
        ? (k % 4 === 0 ? { result: 'good', tip: '弱火でじっくり' } : { result: 'good' })
        : { result: 'fail', reasons: ['taste'], note: 'しょっぱかった' }
      await must(201, 'POST', `/api/recipes/${id}/cooks`, { token, body, key: `prep-cook-${u}-${k}` })
    }
    for (let k = 0; k < 10; k++) {
      const id = recipeIds[(u * 53 + k * 211) % N]
      await must(201, 'POST', `/api/recipes/${id}/comments`, { token, body: { body: '準備のコメントです' }, key: `prep-comment-${u}-${k}` })
    }
    for (let k = 0; k < 20; k++) {
      await must(204, 'PUT', `/api/recipes/${recipeIds[(u * 37 + k * 101) % N]}/favorite`, { token })
    }
  })
  return { recipeIds, arrangedIds }
}

// ---------------------------------------------------------------------------
// 1 本の台本を流す（準備 1〜7）
// ---------------------------------------------------------------------------
async function runScript(name) {
  const tag = `[${name}]`
  // 止める合図（Ctrl+C など）を受けたあとは、新しい段を始めない。始めると、合図の後片づけ（子を止める・一時フォルダを消す）と重なって、
  // 次の台本のサーバーや一時フォルダが残る
  const step = (m) => { stopIfShuttingDown(); console.log(`${tag} ${m}`) }
  stopIfShuttingDown()
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cookshare-perf-')) // KP-01：リポジトリの外。毎回新しく作る
  works.add(work)
  const ctx = {
    work, dbPath: path.join(work, 'perf.db'), photoDir: path.join(work, 'photos'),
    logPath: path.join(work, 'server.log'),
  }
  fs.mkdirSync(ctx.photoDir)
  const dataPath = path.join(work, 'data.json')
  const summaryPath = path.join(work, 'summary.json')
  const startedAt = new Date()
  let server = null
  let result
  try {
    // 準備 1・2：空の DB で起動 → perf0001 を API で 1 人だけ登録
    step('準備 1・2：空の DB で起動し、perf0001 を登録します')
    server = await startServer(ctx)
    await must(201, 'POST', '/api/auth/register', {
      body: { email: userEmail(1), password: PERF_PASSWORD, username: userName(1), displayName: userName(1) },
    })
    // 準備 3：止めて、DB に人を直接入れる
    await stopServer(server); server = null
    step('準備 3：perf0002〜perf1000 を DB に入れます（K1）')
    insertUsers(ctx.dbPath)
    // 準備 4：起動し直して、入れた人で本当にログインできることを確かめてから、API でレシピなどを作る
    server = await startServer(ctx)
    for (const i of [2, 3, 500, 999, 1000]) await login(i)
    step('準備 4：API でレシピ 2,000・作ってみた・コメント・お気に入りを作ります（数分かかります）')
    const { recipeIds, arrangedIds } = await prepareContent()
    // 準備 5：止めて、準備で使った回数を戻す（K2）
    await stopServer(server); server = null
    step('準備 5：post_log・write_log の時刻を 2 時間前にずらします（K2）')
    const shifted = shiftLogs(ctx.dbPath)
    const before = countsOf(ctx.dbPath)
    checkPrepared(before)
    fs.writeFileSync(dataPath, JSON.stringify({ recipeIds, arrangedIds }))
    step(`準備のあとの件数：${JSON.stringify(before)}`)
    // 準備 6：起動して k6 を流す
    server = await startServer(ctx)
    step(`準備 6：k6 を流します${SMOKE ? '（smoke：3 人・30 秒）' : '（7 分 20 秒）'}`)
    // k6 全体の時間切れ（段階の合計＋ setup の見込み＋ 3 分）。超えたら k6 を止めて、失敗にする
    const timeoutMs = k6TimeoutMs({ smoke: SMOKE, users: SMOKE ? SMOKE_USERS : FULL_USERS[name] })
    let k6TimedOut = false
    const k6Exit = await new Promise((resolve) => {
      const k6 = spawn(K6, ['run', '-q', path.join(here, `${name}.js`)], {
        cwd: here,
        env: {
          ...env,
          PERF_BASE: BASE,
          PERF_DATA: dataPath.replaceAll('\\', '/'),
          PERF_SUMMARY: summaryPath.replaceAll('\\', '/'),
          PERF_SMOKE: SMOKE ? '1' : '0',
          K6_NO_USAGE_REPORT: 'true',
        },
        stdio: 'inherit',
      })
      live.add(k6)
      const timer = setTimeout(() => { k6TimedOut = true; try { k6.kill() } catch { /* すでに終わっている */ } }, timeoutMs)
      k6.once('exit', (code) => { clearTimeout(timer); live.delete(k6); resolve(code) }) // 殺された・落ちたときは code が null
      k6.once('error', () => { clearTimeout(timer); live.delete(k6); resolve(null) })
    })
    const k6Note = k6TimedOut ? `k6 が ${Math.round(timeoutMs / 1000)} 秒の時間切れで、止めました（段階の合計＋ setup の見込み＋ 3 分）` : ''
    // 準備 7：止めて、突き合わせ
    await stopServer(server); server = null
    step('準備 7：サーバーを止めて、突き合わせをします')
    const after = countsOf(ctx.dbPath)
    result = judgeRun({ name, k6Exit, k6Note, summaryPath, before, after, shifted, startedAt, ctx })
  } finally {
    // 途中のエラー・Ctrl+C でも、起動したサーバーを止めて、一時フォルダを消す（KP-06）
    if (server) { try { await stopServer(server) } catch (e) { console.error(`${tag} サーバーを止められませんでした：${e.message}`); killAll() } }
  }
  const finishedLogCopy = result.errorLines
  await waitAllGone(5000) // サーバー・k6 が終わってから消す（掴まれていると消せない）
  removeWorks() // 結果を書き出したあとに消す（judgeRun が書き出し済み）
  return { ...result, errorLines: finishedLogCopy }
}

// 集計を読み、合否を決め、結果のファイルを書く
function judgeRun({ name, k6Exit, k6Note, summaryPath, before, after, shifted, startedAt, ctx }) {
  let data = null
  try { data = JSON.parse(fs.readFileSync(summaryPath, 'utf8')) } catch { /* k6 が落ちて、集計が書かれなかった */ }
  const reads = name === 'mixed' // writes.js は読む操作がない
  const read = readSummary(data, { reads })
  let judged
  let reconciled
  let verdict
  if (!read.ok) {
    // 要る数が読めないときは、「合格」と言わず、失敗にする（0 と読まない）
    // 1 件も送れなかった台本は、時間の数（Trend）が集計に出ないので、ここに来る。原因の手がかりに、反復の例外の数が読めれば添える
    const iterErr = data?.metrics?.[M.iterError]?.values?.count
    const iterNote = typeof iterErr === 'number' && iterErr > 0 ? [`台本の反復が例外で終わったのが ${iterErr} 件（最初の数件の中身は k6 の出力に出ています）`] : []
    judged = { pass: false, failures: [`k6 の集計から要る数が読めません：${read.missing.join('・')}`, ...iterNote], watches: [], notMeasured: false, notMeasuredReason: '', c429: {}, c429Total: 0 }
    reconciled = { ok: false, results: [] }
    verdict = { pass: false, failures: [...judged.failures, ...(k6Exit === 0 ? [] : [`k6 が終了コード ${String(k6Exit)} で終わりました`]), ...(k6Note ? [k6Note] : [])], watches: [], notMeasured: false, notMeasuredReason: '' }
  } else {
    judged = judge(read.value, { reads })
    reconciled = reconcileAll([
      { name: 'recipes（投稿）', created: read.value.c201.recipes_post, rowsBefore: before.recipes, rowsAfter: after.recipes },
      { name: 'cooks（作ってみた）', created: read.value.c201.cooks_post, rowsBefore: before.cooks, rowsAfter: after.cooks },
      { name: 'comments（コメント）', created: read.value.c201.comments_post, rowsBefore: before.comments, rowsAfter: after.comments },
    ])
    verdict = finalize({ judged, reconciled, k6Exit, k6Note })
  }
  // 失敗のとき、サーバーのログの ERROR の行を最大 10 行、結果に写す（原因を探す手がかり）
  let errorLines = []
  try {
    errorLines = fs.readFileSync(ctx.logPath, 'utf8').split('\n').filter((l) => l.includes('"level":"ERROR"')).slice(0, 10)
  } catch { /* ログが読めない */ }

  const meta = {
    script: name, smoke: SMOKE, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(),
    pc: { os: `${os.type()} ${os.release()} ${os.arch()}`, cpu: `${os.cpus()[0]?.model ?? '?'} × ${os.cpus().length}`, memoryGB: Math.round(os.totalmem() / 2 ** 30) },
    versions: { k6: k6Version, go: goVersion, node: process.version },
    dataBefore: before, dataAfter: after, logRowsShiftedFrom: shifted,
  }
  const outDir = path.join(here, 'results')
  fs.mkdirSync(outDir, { recursive: true })
  const base = path.join(outDir, `${SMOKE ? 'smoke-' : ''}${stamp()}-${name}`)
  fs.writeFileSync(`${base}.json`, JSON.stringify({ meta, verdict, judged, reconciled, errorLines, k6Summary: data }, null, 2))
  fs.writeFileSync(`${base}.md`, renderMarkdown({ meta, verdict, judged, reconciled, errorLines, value: read.ok ? read.value : null }))
  console.log(`[${name}] 結果を書きました：${base}.json・${base}.md`)
  return { name, verdict, judged, reconciled, errorLines, value: read.ok ? read.value : null, base }
}

function renderMarkdown({ meta, verdict, judged, reconciled, errorLines, value }) {
  const L = []
  L.push(`# 負荷テストの結果：${meta.script}${meta.smoke ? '（smoke。数字は記録しない）' : ''}`, '')
  L.push(`- 結果：**${verdict.pass ? '合格' : '失敗'}**${verdict.notMeasured ? '（ただし「測れていない」）' : ''}`)
  L.push(`- 日付：${meta.startedAt} 〜 ${meta.finishedAt}`)
  L.push(`- PC：${meta.pc.os}・${meta.pc.cpu}・メモリ ${meta.pc.memoryGB} GB`)
  L.push(`- 版：k6 ${meta.versions.k6}／${meta.versions.go}／Node ${meta.versions.node}`)
  L.push(`- データの件数（流す前）：${JSON.stringify(meta.dataBefore)}`)
  L.push('- **k6 もサーバーも DB も同じ PC で動かしたので、数字は目安**（EC2〔t4g.micro〕にそのまま当てはまらない）', '')
  if (verdict.failures.length > 0) { L.push('## 失敗', ...verdict.failures.map((f) => `- ${f}`), '') }
  if (verdict.watches.length > 0) { L.push('## 見張り（外れたもの。止めない）', ...verdict.watches.map((f) => `- ${f}`), '') }
  if (verdict.notMeasured) L.push('## 測れていない', `- ${verdict.notMeasuredReason}`, '')
  if (value) {
    L.push('## 数', '', '| 項目 | 値 |', '| --- | --- |')
    L.push(`| 5xx | ${value.fail5xx} |`, `| 通信の失敗 | ${value.network} |`, `| 見込んでいない返事 | ${value.unexpected} |`, `| 台本の反復の例外 | ${value.iterErrors} |`)
    L.push(`| 書く操作（送った回数） | ${value.writes} |`, `| healthz 200 / 悪い返事 | ${value.healthOk} / ${value.healthBad} |`)
    L.push(`| healthz 95% / 最大 | ${value.healthP95.toFixed(1)} ms / ${value.healthMax.toFixed(1)} ms |`)
    L.push(`| 読む操作の 95% | ${value.readP95 === null ? '（読む操作なし）' : value.readP95.toFixed(1) + ' ms'} |`)
    L.push(`| 書く操作の 95% | ${value.writeP95.toFixed(1)} ms |`, '')
    L.push('## 429（決まりどおりの上限。失敗に入れない）', '', '| 道 | 件数 |', '| --- | --- |')
    for (const [k, v] of Object.entries(judged.c429)) L.push(`| ${k} | ${v} |`)
    L.push(`| 合計 | ${judged.c429Total}（書く操作の ${value.writes === 0 ? '-' : ((judged.c429Total / value.writes) * 100).toFixed(2) + '%'}） |`, '')
  }
  L.push('## 突き合わせ（201 の数と DB の行の増えた数。ちょうど同じでなければ失敗）', '', '| 項目 | 201 の数 | 行の増えた数 | 結果 |', '| --- | --- | --- | --- |')
  for (const r of reconciled.results) L.push(`| ${r.name} | ${String(r.created)} | ${String(r.delta)} | ${r.verdict} |`)
  L.push('')
  if (errorLines.length > 0) L.push('## サーバーのログの ERROR（最大 10 行）', '', '```', ...errorLines, '```', '')
  return L.join('\n')
}

// ---------------------------------------------------------------------------
// 本体
// ---------------------------------------------------------------------------
// S4（KP-28）：ふだんの DB（backend/cookshare.db と -wal・-shm）を、実行の前と後で比べる（更新時刻と大きさ）。
// ファイルがなければ「ない」と記録して通す。「読めない」は「ない」とは別で、変わっていないと確かめられないので失敗にする
const DEV_DB_FILES = ['cookshare.db', 'cookshare.db-wal', 'cookshare.db-shm']
const snapDevDb = () => DEV_DB_FILES.map((n) => snapshotFile(n, path.join(root, 'backend', n)))
const devDbBefore = snapDevDb()
console.log(`ふだんの DB の控え（実行の前）：${devDbBefore.map((s) => `${s.name}＝${s.state === 'present' ? `あり（${s.size} バイト）` : s.state === 'absent' ? 'なし' : `読めない（${s.error}）`}`).join('・')}`)
let devDbChecked = false
function checkDevDb() {
  devDbChecked = true
  try {
    const cmp = compareSnapshots(devDbBefore, snapDevDb())
    if (cmp.ok) { console.log('ふだんの DB は、実行の前後で変わっていません（更新時刻・大きさ）'); return true }
    console.error('ふだんの DB が変わっています（失敗）：\n  - ' + cmp.problems.join('\n  - ') + '\n  開発用のサーバーが動いていないか確かめてください')
  } catch (e) {
    console.error('ふだんの DB の前後を比べられませんでした（失敗）：', e instanceof Error ? e.message : e)
  }
  return false
}

let exitCode = 1
try {
  buildServer()
  const outcomes = []
  for (const name of SCRIPTS) {
    stopIfShuttingDown()
    outcomes.push(await runScript(name))
  }
  stopIfShuttingDown() // 合図のあとに「合格」と出さない
  // 1 本も流していない（空）なら「全部合格」にしない
  const runsPass = outcomes.length > 0 && outcomes.every((o) => o.verdict.pass)
  const devDbOk = checkDevDb()
  const allPass = runsPass && devDbOk
  for (const o of outcomes) {
    const v = o.verdict
    const parts = [`${o.name}：${v.pass ? '合格' : '失敗'}`]
    if (!v.pass) parts.push(`（${v.failures.join(' ／ ')}）`)
    if (v.watches.length > 0) parts.push(`見張りに外れ：${v.watches.join(' ／ ')}`)
    if (v.notMeasured) parts.push(`測れていない：${v.notMeasuredReason}`)
    console.log(parts.join(' '))
    if (o.value) console.log(`  5xx=${o.value.fail5xx} 通信の失敗=${o.value.network} 見込んでいない返事=${o.value.unexpected} 429=${o.judged.c429Total} 201（投稿・作ってみた・コメント）=${o.value.c201.recipes_post}・${o.value.c201.cooks_post}・${o.value.c201.comments_post}`)
    for (const r of o.reconciled.results) console.log(`  突き合わせ ${r.name}：201=${String(r.created)} 増えた行=${String(r.delta)} → ${r.verdict}`)
  }
  console.log(`\n結果：${allPass ? '合格' : '失敗'}${!devDbOk ? '（ふだんの DB が変わっています）' : ''}${outcomes.some((o) => o.verdict.notMeasured) ? '（測れていない所あり）' : ''}`)
  exitCode = allPass ? 0 : 1
} catch (e) {
  console.error('実行できませんでした：', e instanceof Error ? e.message : e)
  exitCode = 1
} finally {
  killAll()
  // 子が終わってから消す（掴まれていると消せない）。終わらなければ、場所を出す removeWorks に任せる
  if (!(await waitAllGone(5000))) {
    // 残ったままなら、合格でも終了コードを 0 にしない（見えない失敗にしない）
    console.error('終わらない子プロセスがあります（手で確かめてください）。失敗にします')
    exitCode = 1
  }
  removeWorks()
  if (!devDbChecked && !checkDevDb()) exitCode = 1 // 途中で失敗して終わった場合も、ふだんの DB を確かめる
}
process.exit(exitCode)
