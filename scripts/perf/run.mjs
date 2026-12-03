// 負荷テスト（k6〔ケーシックス〕）の実行役。決まりの本体は docs/performance-test.md（3・5・7・8 節）。
//   node scripts/perf/run.mjs            2 本とも（約 20 分）
//   node scripts/perf/run.mjs mixed      ふだんの使い方だけ
//   node scripts/perf/run.mjs writes     書きだけ集中
//   node scripts/perf/run.mjs smoke      道具の確かめ（3 人・30 秒。数字は 9 節に写さない）
//   node scripts/perf/run.mjs smoke mixed   smoke を 1 本だけ（mixed か writes）
//   node scripts/perf/run.mjs remote     本物の EC2 に短く流す（11 節。ほかの語と一緒には使えない。AWS_PROFILE が要る）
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
  stagesTotalSeconds, parseArgs, REMOTE, checkRemotePlan, parseEdgeUrl, parseInstanceId, checkRecipeData, checkRemotePeople,
  signupVerdict, remoteUserName, ROW_COUNT_COMMAND, classifyInvocationStatus, parseRowCounts, remoteVerdict, checkNoLeaks, withoutSetupData, hasTokenShape, TOKEN_SHAPE_REASON,
} from './lib/pure.mjs'
import { inTransaction, snapshotFile, probePort } from './lib/node-parts.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const PORT = 18090 // 測る専用のポート（TARGET と同じ。ふだんの開発 8080・e2e 8080 とは別）
let BASE = TARGET // remote のときだけ、SSM から読んで形を確かめた URL に変える（runRemoteFlow）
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
// 引数の読み取りは pure.mjs の parseArgs（KP-47：remote は単独だけ。ほかの語と一緒なら、何も動かさず終了コード 2）
const parsedArgs = parseArgs(process.argv.slice(2))
if (!parsedArgs.ok) {
  console.error(`${parsedArgs.reason}。何も動かしていません。`)
  process.exit(2)
}
const SMOKE = parsedArgs.smoke
const SCRIPTS = parsedArgs.scripts
const REMOTE_MODE = parsedArgs.remote

if (REMOTE_MODE) {
  // 人数の決まり（KP-46）と AWS_PROFILE（プロファイルの名前は文書・コードに書かず、環境変数から）。足りなければ、何も動かさず止まる
  const plan = checkRemotePlan(REMOTE)
  if (!plan.ok) { console.error(`remote の人数の決まりがまちがっています：${plan.reason}。何も動かしていません。`); process.exit(2) }
  if (typeof process.env.AWS_PROFILE !== 'string' || process.env.AWS_PROFILE.trim() === '') {
    console.error('remote には AWS_PROFILE（AWS のプロファイル名の環境変数）が要ります。何も動かしていません。')
    process.exit(2)
  }
} else {
  // 向き先は、準備の送信にも同じ守りをかける（KP-03）。remote は、SSM から URL を読んだあとに同じ守りをかける
  const t = checkTarget(BASE)
  if (!t.ok) { console.error(t.reason); process.exit(2) }
}

// Go が PATH にないとき（新しくインストールした直後）の備え（e2e/run.mjs と同じ）
const env = { ...process.env }
const goBin = 'C:\\Program Files\\Go\\bin'
if (process.platform === 'win32' && fs.existsSync(goBin)) env.PATH = goBin + path.delimiter + (env.PATH ?? '')

const missing = []
// remote は、サーバーをビルド・起動しない（相手は動いている本番のサーバー。R7）ので、Go も node:sqlite も要らない
const goOut = REMOTE_MODE ? null : spawnSync('go', ['version'], { env, encoding: 'utf8', timeout: 30000 })
if (goOut && goOut.status !== 0) missing.push('Go（go version が動きません。PATH を確かめてください）')
let K6 = ''
for (const c of [process.env.K6_PATH, 'k6', 'C:\\Program Files\\k6\\k6.exe'].filter(Boolean)) {
  const r = spawnSync(c, ['version'], { encoding: 'utf8', timeout: 30000 })
  if (r.status === 0) { K6 = c; break }
}
if (!K6) missing.push('k6（PATH にも C:\\Program Files\\k6 にもありません。K6_PATH で場所を渡せます）')
let DatabaseSync
if (!REMOTE_MODE) {
  try { ({ DatabaseSync } = await import('node:sqlite')) } catch {
    missing.push(`Node の node:sqlite（${process.version} では使えません。新しい Node にしてください）`)
  }
}
if (missing.length > 0) {
  console.error('要るものが足りません。何も動かしていません：\n  - ' + missing.join('\n  - '))
  process.exit(2)
}
const k6Version = spawnSync(K6, ['version'], { encoding: 'utf8' }).stdout.trim().split('\n')[0]
const goVersion = goOut ? goOut.stdout.trim() : ''

// KP-04：18090 番が使われていたら、何も起動せずに止まる（ポートを変えて逃げない）。remote は 18090 番を使わない
if (!REMOTE_MODE) {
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
    // 転送について行かない（転送された先の 200 を「動いている」と数えない。3xx は ok でないので、待ち続けて時間切れで止まる）
    return (await fetch(`${BASE}/api/healthz`, { signal: AbortSignal.timeout(5000), redirect: 'manual' })).ok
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
  // リダイレクトは追わない（fetch の redirect を manual に）：向き先の守りは最初の URL だけを見るので、追うと、確かめていない先に札や本文を送る。
  // API はリダイレクトを返さないので、3xx は「見込んでいない返事」として must が止める
  const res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000), redirect: 'manual' })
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
// 準備の大きさ。手元（5 節の 4）は作者 100 人×20 件・別の 100 人が作ってみた 20・コメント 10・お気に入り 20。
// remote（11 節の R4）は、作者 5 人×6 件・別の 5 人が作ってみた 4・コメント 2・お気に入り 4。
// 人は「番号」で指す（手元は perf の番号。remote は 1〜10 の並び）。tokenOf：番号 → 札。keyPrefix：番号札（Idempotency-Key）の頭
const LOCAL_PREP = {
  authors: range(1, 100), perAuthor: 20, others: range(101, 200), cooks: 20, comments: 10, favorites: 20,
  concurrency: 8, keyPrefix: 'prep', tokenOf: (u) => login(u),
}
async function prepareContent(spec = LOCAL_PREP) {
  const authorIds = new Map() // 作者の番号 → 作ったレシピの番号の並び
  // 手元：作者 100 人（perf0001〜perf0100）が 20 件ずつ（2,000 件）。4 件に 1 件は、前のレシピのアレンジ
  await pool(spec.authors, spec.concurrency, async (u) => {
    const token = await spec.tokenOf(u)
    const ids = []
    for (let j = 1; j <= spec.perAuthor; j++) {
      const body = {
        title: `準備のレシピ ${u}-${j}`,
        description: '負荷テストの準備で作ったレシピです',
        ingredients: [{ name: '玉ねぎ', amount: '1 個' }, { name: '塩', amount: '少々' }, { name: '水', amount: '200ml' }],
        steps: ['切る', '煮る', '盛る'],
        cookingMinutes: 10 + j,
        servings: 2,
      }
      if (j % 4 === 0) { body.parentRecipeId = ids[j - 2]; body.parentVersion = 1 } // 直前のレシピのアレンジ（親は編集しないので版は 1）
      const r = await must(201, 'POST', '/api/recipes', { token, body, key: `${spec.keyPrefix}-recipe-${u}-${j}` })
      ids.push(r.json.recipe.id)
    }
    authorIds.set(u, ids)
  })
  const recipeIds = [...authorIds.values()].flat().sort((a, b) => a - b)
  // アレンジ版（j が 4 の倍数のレシピ）の番号。差分（/diff）は、親のあるレシピにしかない（親のないレシピは 404）ので、台本が選べるよう渡す
  const arrangedIds = [...authorIds.values()].flatMap((ids) => ids.filter((_, idx) => (idx + 1) % 4 === 0)).sort((a, b) => a - b)
  // 件数はちょうどでなければ止まる（手元は 500 と 2,000。remote は 5 と 30）。アレンジ版は 4 件に 1 件（j が 4 の倍数）
  const wantArranged = spec.authors.length * Math.floor(spec.perAuthor / 4)
  if (arrangedIds.length !== wantArranged) throw new Error(`準備で作ったアレンジが ${arrangedIds.length} 件です（${wantArranged} 件でなければ止まります）`)
  const N = recipeIds.length
  const wantRecipes = spec.authors.length * spec.perAuthor
  if (N !== wantRecipes) throw new Error(`準備で作ったレシピが ${N} 件です（${wantRecipes} 件でなければ止まります）`)

  // 別の人たち（手元は perf0101〜perf0200）が、作ってみた・コメント・お気に入り（1 人あたり）
  await pool(spec.others, spec.concurrency, async (u) => {
    const token = await spec.tokenOf(u)
    for (let k = 0; k < spec.cooks; k++) {
      const id = recipeIds[(u * 37 + k * 101) % N]
      // 成功と失敗を混ぜ、成功の半分にコツ（成功にメモ・失敗にコツは付けられない）
      const body = k % 2 === 0
        ? (k % 4 === 0 ? { result: 'good', tip: '弱火でじっくり' } : { result: 'good' })
        : { result: 'fail', reasons: ['taste'], note: 'しょっぱかった' }
      await must(201, 'POST', `/api/recipes/${id}/cooks`, { token, body, key: `${spec.keyPrefix}-cook-${u}-${k}` })
    }
    for (let k = 0; k < spec.comments; k++) {
      const id = recipeIds[(u * 53 + k * 211) % N]
      await must(201, 'POST', `/api/recipes/${id}/comments`, { token, body: { body: '準備のコメントです' }, key: `${spec.keyPrefix}-comment-${u}-${k}` })
    }
    for (let k = 0; k < spec.favorites; k++) {
      await must(204, 'PUT', `/api/recipes/${recipeIds[(u * 37 + k * 101) % N]}/favorite`, { token })
    }
  })
  return { recipeIds, arrangedIds }
}

// ---------------------------------------------------------------------------
// k6 を 1 本流す（手元・remote で共通）。時間切れ（timeoutMs）を超えたら止めて、印を返す。殺された・落ちたときの終了コードは null
// ---------------------------------------------------------------------------
async function runK6(name, k6env, timeoutMs) {
  let k6TimedOut = false
  const k6Exit = await new Promise((resolve) => {
    const k6 = spawn(K6, ['run', '-q', path.join(here, `${name}.js`)], {
      cwd: here,
      env: { ...env, ...k6env, K6_NO_USAGE_REPORT: 'true' },
      stdio: 'inherit',
    })
    live.add(k6)
    const timer = setTimeout(() => { k6TimedOut = true; try { k6.kill() } catch { /* すでに終わっている */ } }, timeoutMs)
    k6.once('exit', (code) => { clearTimeout(timer); live.delete(k6); resolve(code) })
    k6.once('error', () => { clearTimeout(timer); live.delete(k6); resolve(null) })
  })
  return { k6Exit, k6TimedOut }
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
    const { k6Exit, k6TimedOut } = await runK6(name, {
      PERF_BASE: BASE,
      PERF_DATA: dataPath.replaceAll('\\', '/'),
      PERF_SUMMARY: summaryPath.replaceAll('\\', '/'),
      PERF_SMOKE: SMOKE ? '1' : '0',
    }, timeoutMs)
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
  const json = JSON.stringify({ meta, verdict, judged, reconciled, errorLines, k6Summary: data === null ? null : withoutSetupData(data) }, null, 2)
  const md = renderMarkdown({ meta, verdict, judged, reconciled, errorLines, value: read.ok ? read.value : null })
  // 書く前に、札（ログインの印）の形が混ざっていないかを確かめる。混ざっていたら、書かずに止まる（手元の結果でも、札をファイルに残さない）
  if (hasTokenShape(json + '\n' + md)) throw new Error(`[${name}] 結果のファイルを書きませんでした：${TOKEN_SHAPE_REASON}`)
  fs.writeFileSync(`${base}.json`, json)
  fs.writeFileSync(`${base}.md`, md)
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
// remote：本物の EC2 に短く流す（11 節。R1〜R7）
// ---------------------------------------------------------------------------
// 止まる理由つきの例外。exitCode：2＝何も送る前に止まった（読めない・形がちがう・AWS が使えない）／1＝送ったあとの失敗
class Stop extends Error {
  constructor(message, exitCode) { super(message); this.exitCode = exitCode }
}

// aws を呼ぶ。シェルを通さず、引数は配列で渡す（Windows の引用符で壊れない）。時間切れつき。
// 理由には、stderr の最初の 1 行（12 桁の数字＝アカウント番号らしいものは伏せる）だけを使う
function awsRun(args, timeoutMs) {
  const r = spawnSync('aws', args, { encoding: 'utf8', timeout: timeoutMs, env: process.env, windowsHide: true })
  if (r.error) {
    if (r.error.code === 'ETIMEDOUT') throw new Error(`aws が ${timeoutMs / 1000} 秒たっても終わりません`)
    throw new Error(`aws を実行できませんでした（${r.error.code ?? 'error'}。AWS CLI が入っていて、PATH にあるか確かめてください）`)
  }
  if (r.status !== 0) {
    const first = String(r.stderr ?? '').trim().split('\n')[0].replace(/\d{12}/g, '************').slice(0, 200)
    throw new Error(`aws がエラーで終わりました（終了コード ${String(r.status)}）：${first}`)
  }
  return String(r.stdout ?? '')
}
const ssmGet = (name) => awsRun(['ssm', 'get-parameter', '--name', name, '--query', 'Parameter.Value', '--output', 'text'], 30000)

// EC2 の中で、recipes・cooks・comments の行を数える（R5）。SSM の Run Command を送り、状態の値（Pending・InProgress・Delayed は待つ）で
// 終わるのを待つ。全体の時間切れは 90 秒。数えられなかったとき（命令の失敗・時間切れ・読めない出力）は ok:false を返す（合格にしない）
async function countRows(instanceId, work) {
  try {
    const paramsPath = path.join(work, 'ssm-params.json')
    // --parameters は JSON のファイル（file://）で渡す：Windows で、命令の中の引用符が壊れない
    fs.writeFileSync(paramsPath, JSON.stringify({ commands: [ROW_COUNT_COMMAND] }))
    const sent = awsRun(['ssm', 'send-command', '--instance-ids', instanceId, '--document-name', 'AWS-RunShellScript',
      '--parameters', `file://${paramsPath.replaceAll('\\', '/')}`, '--timeout-seconds', '30',
      '--query', 'Command.CommandId', '--output', 'text'], 30000).trim()
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sent)) return { ok: false, reason: '命令の番号が読めません' }
    const end = Date.now() + 90000
    let lastErr = ''
    while (Date.now() < end) {
      stopIfShuttingDown()
      let out = null
      try {
        out = awsRun(['ssm', 'get-command-invocation', '--command-id', sent, '--instance-id', instanceId,
          '--query', '[Status,StandardOutputContent]', '--output', 'json'], 30000)
      } catch (e) { lastErr = e.message } // 送った直後は、まだ見つからないことがある（InvocationDoesNotExist）。90 秒の中でやり直す
      if (out !== null) {
        let pair = null
        try { pair = JSON.parse(out) } catch { /* 読めない */ }
        if (!Array.isArray(pair) || pair.length !== 2) return { ok: false, reason: '命令の状態が読めません' }
        const kind = classifyInvocationStatus(pair[0])
        if (kind === 'success') return parseRowCounts(pair[1])
        if (kind === 'failed') return { ok: false, reason: `命令が ${String(pair[0]).slice(0, 30)} で終わりました（成功ではありません）` }
      }
      await sleepMs(2000)
    }
    return { ok: false, reason: `命令が 90 秒たっても終わりません${lastErr ? `（最後のエラー：${lastErr}）` : ''}` }
  } catch (e) {
    if (shuttingDown) throw e // 止める合図のときは、数えられなかったことにせず、そのまま止める
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}

async function loginWith(email, password, username) {
  const r = await must(200, 'POST', '/api/auth/login', { body: { email, password } })
  if (r.json.user.username !== username) throw new Error(`ログインした人の名前がちがいます：${username}`)
  return r.json.accessToken
}

// 準備の大きさ（R4）：作者 5 人が 6 件ずつ（30 件）、別の 5 人が作ってみた 4・コメント 2・お気に入り 4。人は 1〜10 番（登録した順）
const REMOTE_PREP = { authors: range(1, 5), perAuthor: 6, others: range(6, 10), cooks: 4, comments: 2, favorites: 4, concurrency: 3 }

function renderRemoteMarkdown({ meta, pass, failures, watches, notMeasured, notMeasuredReason, value, judged, created201, before, after }) {
  const L = []
  L.push('# 負荷テストの結果：remote（本物の EC2 に短く流した）', '')
  L.push(`- 結果：**${pass ? '合格' : '失敗'}**${notMeasured ? '（ただし「測れていない」）' : ''}`)
  L.push(`- 日付：${meta.startedAt} 〜 ${meta.finishedAt}`)
  L.push('- 向き先：自分のデプロイの CloudFront')
  L.push(`- 版：k6 ${meta.k6}／Node ${meta.node}`)
  L.push(`- 人数：登録 ${meta.users} 人（仮想の利用者は最大 ${meta.maxVus} 人。残りの 1 人は healthz 専用）。作った人の名前の頭：${meta.namePrefix}`)
  L.push(`- 段階：${meta.stages.map((s) => `${s.duration} で ${s.target} 人`).join('・')}（合計 ${meta.totalSeconds} 秒）`)
  L.push(`- 台本：①ふだんの使い方（mixed）だけ。考える時間は 1〜3 秒`)
  L.push('- **k6 は手元の PC からインターネット越しに送った**ので、速さには通信の時間が入る。数字は目安', '')
  if (failures.length > 0) L.push('## 失敗', ...failures.map((f) => `- ${f}`), '')
  if (watches.length > 0) L.push('## 見張り（外れたもの。止めない）', ...watches.map((f) => `- ${f}`), '')
  if (notMeasured) L.push('## 測れていない', `- ${notMeasuredReason}`, '')
  if (value) {
    L.push('## 数', '', '| 項目 | 値 |', '| --- | --- |')
    L.push(`| 5xx | ${value.fail5xx} |`, `| 通信の失敗 | ${value.network} |`, `| 見込んでいない返事 | ${value.unexpected} |`, `| 台本の反復の例外 | ${value.iterErrors} |`)
    L.push(`| 書く操作（送った回数） | ${value.writes} |`, `| 読む操作の回数 | ${value.readCount} |`, `| healthz 200 / 悪い返事 | ${value.healthOk} / ${value.healthBad} |`)
    L.push(`| healthz 95% / 最大 | ${value.healthP95.toFixed(1)} ms / ${value.healthMax.toFixed(1)} ms |`)
    L.push(`| 読む操作の 95% | ${value.readP95.toFixed(1)} ms |`, `| 書く操作の 95% | ${value.writeP95.toFixed(1)} ms |`, '')
    L.push('## 429（決まりどおりの上限。失敗に入れない）', '', '| 道 | 件数 |', '| --- | --- |')
    for (const [k, v] of Object.entries(judged.c429)) L.push(`| ${k} | ${v} |`)
    L.push(`| 合計 | ${judged.c429Total}（書く操作の ${value.writes === 0 ? '-' : ((judged.c429Total / value.writes) * 100).toFixed(2) + '%'}） |`, '')
  }
  L.push('## 突き合わせ（201 の数と、EC2 の中の行の増えた数。ちょうど同じでなければ失敗）', '', '| 項目 | 流す前 | 流したあと | 201 の数 |', '| --- | --- | --- | --- |')
  for (const k of ['recipes', 'cooks', 'comments']) {
    L.push(`| ${k} | ${before.ok ? before.counts[k] : '数えられなかった'} | ${after.ok ? after.counts[k] : '数えられなかった'} | ${String(created201[k])} |`)
  }
  L.push('')
  return L.join('\n')
}

async function runRemoteFlow() {
  const tag = '[remote]'
  const step = (m) => { stopIfShuttingDown(); console.log(`${tag} ${m}`) }
  const startedAt = new Date()
  // パスワードの入るファイルは、この一時フォルダだけに置く（どんな終わり方でも、本体の finally と止める合図の後片づけが消す）
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cookshare-perf-remote-'))
  works.add(work)
  const secrets = [] // 結果・画面に出してはいけない文字（URL・EC2 の番号・パスワード）

  // R1：向き先は SSM の /cookshare/edge-url から読み、形（https://<英小文字と数字>.cloudfront.net）を確かめる（KP-41）
  step('SSM から、向き先（自分のデプロイの CloudFront の URL）を読みます')
  let edge
  try { edge = parseEdgeUrl(ssmGet('/cookshare/edge-url')) } catch (e) { throw new Stop(`向き先を読めません：${e.message}。何も送っていません`, 2) }
  if (!edge.ok) throw new Stop(`${edge.reason}。何も送っていません`, 2)
  const url = edge.url
  const guard = checkTarget(url, url)
  if (!guard.ok) throw new Stop(`${guard.reason}。何も送っていません`, 2)
  BASE = url // 準備の送信（api）も、この URL にだけ送る
  secrets.push(url, url.replace(/^https:\/\//, ''))

  // R5：行を数える相手の EC2。命令の引数に埋めるので、形（i- ＋ 16 進）を確かめる
  step('SSM から、動いている EC2 の番号を読みます')
  let inst
  try { inst = parseInstanceId(ssmGet('/cookshare/active-instance')) } catch (e) { throw new Stop(`EC2 の番号を読めません：${e.message}。何も送っていません`, 2) }
  if (!inst.ok) throw new Stop(`${inst.reason}。何も送っていません`, 2)
  secrets.push(inst.id)

  step('healthz が 200 か確かめます')
  let hs
  try { hs = (await fetch(`${BASE}/api/healthz`, { signal: AbortSignal.timeout(15000), redirect: 'manual' })).status } catch (e) {
    throw new Stop(`healthz につながれません（${e.name}）。何も送っていません`, 2)
  }
  if (hs !== 200) throw new Stop(`healthz が ${hs} です（200 でなければ流しません）。何も送っていません`, 2)

  // R2：15 人を本物の API で登録する。名前は実行ごとにちがう。パスワードは実行ごとに乱数で作り、結果・ログ・画面に出さない
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const runId = Array.from({ length: 4 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('')
  step(`${REMOTE.users} 人を登録します（名前の頭：pr${runId}）`)
  const people = []
  for (let i = 1; i <= REMOTE.users; i++) {
    const username = remoteUserName(runId, i)
    const email = `${username}@example.com` // 実在しないドメイン（手元の準備の userEmail と同じ流儀）
    // 先頭に英大文字・英小文字・数字を足してから乱数を続ける（パスワードの規則：8 文字以上で英字と数字を含む）
    const password = 'Pw1' + crypto.randomBytes(16).toString('hex')
    secrets.push(password)
    let r
    try {
      r = await api('POST', '/api/auth/register', { body: { email, password, username, displayName: username } })
    } catch (e) {
      // 送ったあとの通信切れ・時間切れ：登録できたかは分からない。黙って続けない
      throw new Stop(`${i} 人目の登録の結果が分かりません（${e.name}）。登録できたと確かめられたのは ${people.length} 人です。登録は全体で 1 時間 20 人までなので、確かめてからやり直してください`, 1)
    }
    const v = signupVerdict(r.status, r.json?.code, people.length)
    if (!v.ok) throw new Stop(v.reason, 1) // 準備も k6 も始めない
    people.push({ username, email, password })
  }
  const pc = checkRemotePeople(people, REMOTE.users)
  if (!pc.ok) throw new Stop(pc.reason, 1)

  // R4：準備（本物の API で小さく作る）。受け取ったレシピの番号・アレンジ版の番号は、台本にファイルで渡す
  step('準備：レシピなどを API で作ります')
  const tokens = []
  for (const p of people) tokens.push(await loginWith(p.email, p.password, p.username))
  if (REMOTE_PREP.authors.length + REMOTE_PREP.others.length > REMOTE.users) throw new Stop('準備に使う人数が、登録した人数より多いです', 1)
  const { recipeIds, arrangedIds } = await prepareContent({ ...REMOTE_PREP, keyPrefix: `prep-${runId}`, tokenOf: async (u) => tokens[u - 1] })
  const dc = checkRecipeData({ recipeIds, arrangedIds })
  if (!dc.ok) throw new Stop(`準備のデータが使えません：${dc.reason}`, 1)
  const dataPath = path.join(work, 'data.json')
  const peoplePath = path.join(work, 'people.json')
  const summaryPath = path.join(work, 'summary.json')
  fs.writeFileSync(dataPath, JSON.stringify({ recipeIds, arrangedIds }))
  fs.writeFileSync(peoplePath, JSON.stringify(people), { mode: 0o600 }) // パスワードの入るファイル。k6 が読んだら、すぐ消す

  // R5：流す前の行を数える。数えられなければ、突き合わせられない負荷を送らず、ここで止まる
  step('行を数えます（流す前。SSM の Run Command）')
  const before = await countRows(inst.id, work)
  if (!before.ok) throw new Stop(`流す前の行を数えられなかったので、k6 を流しません（確かめていないので失敗）：${before.reason}`, 1)

  step(`k6 を流します（${stagesTotalSeconds(REMOTE.stages)} 秒。手元の PC からインターネット越し。流している間は、人がアプリに書かないでください）`)
  const timeoutMs = k6TimeoutMs({ smoke: false, users: REMOTE.users, stages: REMOTE.stages })
  const { k6Exit, k6TimedOut } = await runK6('mixed', {
    PERF_BASE: url, PERF_REMOTE: url,
    PERF_DATA: dataPath.replaceAll('\\', '/'), PERF_PEOPLE: peoplePath.replaceAll('\\', '/'),
    PERF_SUMMARY: summaryPath.replaceAll('\\', '/'), PERF_SMOKE: '0',
  }, timeoutMs)
  try { fs.rmSync(peoplePath, { force: true }) } catch { /* 後片づけの removeWorks が、フォルダごと消す */ }
  const k6Note = k6TimedOut ? `k6 が ${Math.round(timeoutMs / 1000)} 秒の時間切れで、止めました` : ''

  step('行を数え直します（流したあと）')
  const after = await countRows(inst.id, work)

  // 合否：4 節の線（judge）＋ 突き合わせ（remoteVerdict）＋ k6 の終了コード
  let data = null
  try { data = JSON.parse(fs.readFileSync(summaryPath, 'utf8')) } catch { /* k6 が落ちて、集計が書かれなかった */ }
  const read = readSummary(data, { reads: true })
  const judged = read.ok
    ? judge(read.value, { reads: true })
    : { pass: false, failures: [`k6 の集計から要る数が読めません：${read.missing.join('・')}`], watches: [], notMeasured: false, notMeasuredReason: '', c429: {}, c429Total: 0 }
  // 集計が読めないときの 201 の数は null（「読めない」と言い分ける。0 と読んで「二重」と言わない）
  const created201 = read.ok
    ? { recipes: read.value.c201.recipes_post, cooks: read.value.c201.cooks_post, comments: read.value.c201.comments_post }
    : { recipes: null, cooks: null, comments: null }
  const rv = remoteVerdict({ judged, before, after, created201 })
  const failures = [...rv.failures]
  if (k6Exit !== 0) failures.push(`k6 が終了コード ${String(k6Exit)} で終わりました（0 でなければ失敗）`)
  if (k6Note) failures.push(k6Note)
  const pass = failures.length === 0

  const finishedAt = new Date()
  const meta = {
    startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), k6: k6Version, node: process.version,
    users: REMOTE.users, maxVus: REMOTE.users - 1, namePrefix: `pr${runId}`, stages: REMOTE.stages, totalSeconds: stagesTotalSeconds(REMOTE.stages),
  }
  const md = renderRemoteMarkdown({
    meta, pass, failures, watches: judged.watches, notMeasured: judged.notMeasured, notMeasuredReason: judged.notMeasuredReason,
    value: read.ok ? read.value : null, judged, created201, before, after,
  })
  const json = JSON.stringify({
    meta: { ...meta, target: '自分のデプロイの CloudFront', from: '手元の PC からインターネット越し' },
    verdict: { pass, failures, watches: judged.watches, notMeasured: judged.notMeasured },
    judged, created201, rowsBefore: before.ok ? before.counts : before, rowsAfter: after.ok ? after.counts : after, k6Summary: data === null ? null : withoutSetupData(data), // 集計が書かれなかった（k6 が落ちた）ときは null のまま
  }, null, 2)
  // 書く前に、パスワード・URL・EC2 の番号が混ざっていないかを確かめる。混ざっていたら、書かずに失敗にする
  const leak = checkNoLeaks(json + '\n' + md, secrets)
  let wrote = false
  if (!leak.ok) {
    console.error(`${tag} 結果のファイルを書きませんでした：${leak.reason}`)
  } else {
    const outDir = path.join(here, 'results')
    fs.mkdirSync(outDir, { recursive: true })
    const base = path.join(outDir, `remote-${stamp()}`)
    fs.writeFileSync(`${base}.json`, json)
    fs.writeFileSync(`${base}.md`, md)
    console.log(`${tag} 結果を書きました：${base}.json・${base}.md`)
    wrote = true
  }
  console.log(`${tag} ${pass ? '合格' : '失敗'}${judged.notMeasured ? `（測れていない：${judged.notMeasuredReason}）` : ''}`)
  for (const f of failures) console.log(`${tag}   失敗：${f}`)
  for (const w of judged.watches) console.log(`${tag}   見張りに外れ：${w}`)
  if (read.ok) console.log(`${tag}   5xx=${read.value.fail5xx} 通信の失敗=${read.value.network} 見込んでいない返事=${read.value.unexpected} 429=${judged.c429Total} 201（投稿・作ってみた・コメント）=${created201.recipes}・${created201.cooks}・${created201.comments}`)
  console.log(`${tag} 作った人の名前の頭：pr${runId}（テスト用の人とデータは消しません。R6）`)
  return pass && wrote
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
  const outcomes = []
  let runsPass
  if (REMOTE_MODE) {
    // R7：サーバーのビルドと起動・18090 番・時刻をずらす・人を DB に直接入れる、は行わない。ふだんの DB の前後の比べ（KP-09）は行う
    runsPass = await runRemoteFlow()
  } else {
    buildServer()
    for (const name of SCRIPTS) {
      stopIfShuttingDown()
      outcomes.push(await runScript(name))
    }
    // 1 本も流していない（空）なら「全部合格」にしない
    runsPass = outcomes.length > 0 && outcomes.every((o) => o.verdict.pass)
  }
  stopIfShuttingDown() // 合図のあとに「合格」と出さない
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
  // 何も送る前に止まった形（Stop の 2）は、終了コード 2。それ以外は 1
  exitCode = e instanceof Stop ? e.exitCode : 1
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
