// 2-6：手元の本物の Chrome で、画面を通しで確かめる（1 コマンド：e2e フォルダで `npm run e2e`）。
// やること：サーバー（Go）と画面（Vite）を起動 → 暗い色・明るい色の順に通す → 必ず止める。
// 全部を動かすのは手元（画面を変えたとき・デプロイの前。scripts/precheck.sh --e2e）。CI は、E2E_ONLY=flow で
// 画面だけでたどる通し 1 本だけを動かす（.github/workflows/ci.yml の chrome-flow）。結果の画像は e2e/out/ に出る（Git には入れない）。
import { chromium } from 'playwright-core'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { runScenarios } from './scenarios.mjs'
import { runPhotoScenarios } from './photo-scenarios.mjs'
import { runFlowScenario } from './flow-scenario.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const API_PORT = 8080 // vite.config.ts の転送先が 8080 に決め打ちなので変えられない
const WEB_PORT = 5180
const API = `http://localhost:${API_PORT}`
const WEB = `http://localhost:${WEB_PORT}`

const results = []
const log = (name, ok, detail) => {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'OK ' : 'NG '} ${name}${detail ? ' … ' + detail : ''}`)
}

// ポートが空いているか。使われていたら、止めずに理由を出して終わる（他のものを巻き込んで壊さない）
const portFree = (port) => new Promise((resolve) => {
  const s = net.createServer()
  s.once('error', () => resolve(false))
  s.once('listening', () => s.close(() => resolve(true)))
  s.listen(port, '127.0.0.1')
})
async function waitUntil(fn, ms, what) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try { if (await fn()) return } catch { /* まだ起動中 */ }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error(`${what} が ${ms / 1000} 秒以内に起動しませんでした`)
}

// E2E_ONLY：一部だけを動かす指定（直している間の、速い確かめ用。全部の確かめの代わりにはならない）。
//   flow＝画面だけでたどる通し 1 本（暗い色）／mine＝マイ記録の場面（2 つの色）。
// 知らない値（書きまちがい）は、黙って全部を動かさず、何も動かさずに理由を出して終わる
const ONLY = process.env.E2E_ONLY ?? ''
if (!['', 'flow', 'mine'].includes(ONLY)) {
  console.error(`E2E_ONLY=${ONLY} は知らない指定です。使えるのは flow・mine（付けなければ全部）。何も動かしていません。`)
  process.exit(2)
}
for (const p of [API_PORT, WEB_PORT]) {
  if (!(await portFree(p))) {
    console.error(`${p} 番はすでに使われています。使っているサーバーを止めてから、もう一度実行してください。`)
    process.exit(2)
  }
}
if (!fs.existsSync(path.join(root, 'frontend', 'node_modules'))) {
  console.error('frontend で `npm install` をしてください（画面の部品が入っていません）。')
  process.exit(2)
}

// 作業用フォルダ（確認用 DB と exe）。終わったら必ず消す。本物の DB（cookshare.db）には触らない
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cookshare-e2e-'))
const children = []
let exitCode = 1
try {
  // Go が PATH にないとき（新しくインストールした直後）の備え
  const env = { ...process.env }
  const goBin = 'C:\\Program Files\\Go\\bin'
  if (process.platform === 'win32' && fs.existsSync(goBin)) env.PATH = goBin + path.delimiter + (env.PATH ?? '')

  const exe = path.join(work, process.platform === 'win32' ? 'cookshare-e2e.exe' : 'cookshare-e2e')
  console.log('サーバーをビルドしています…')
  const b = spawnSync('go', ['build', '-o', exe, '.'], { cwd: path.join(root, 'backend'), env, stdio: 'inherit' })
  if (b.status !== 0) throw new Error('go build に失敗しました')

  // サーバーは、色（暗い・明るい）ごとに、空の DB と空の写真の置き場で起動し直す（4-2 で変えた）。
  // 前は 1 つの DB を 2 つの色で使い回していて、暗い色の回のレシピが明るい色の回の一覧に混ざり、
  // 「一覧の先頭 20 件に、印のないカードがある」の確かめ（E2）が、場面を足すだけで落ちる形だった
  const photoDirOf = (scheme) => path.join(work, `photo-store-${scheme}`)
  const startServer = async (scheme) => {
    const s = spawn(exe, [], {
      cwd: work,
      env: {
        ...env,
        JWT_SECRET: crypto.randomBytes(24).toString('hex'), // 毎回使い捨ての鍵（48 文字）
        COOKSHARE_DB: path.join(work, `e2e-${scheme}.db`),
        COOKSHARE_ADDR: `:${API_PORT}`,
        COOKSHARE_DEV_NO_WEB: '1', // 画面は Vite が配る
        COOKSHARE_PHOTO_DIR: photoDirOf(scheme), // 写真の置き場（手元はフォルダ）
      },
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    children.push(s)
    // Avast が新しい exe を調べて遅れることがあるので、長めに待つ
    await waitUntil(async () => (await fetch(`${API}/api/healthz`)).ok, 90000, 'サーバー')
    return s
  }
  // 止めたあと、ポートが空くまで待つ（空く前に次を起動すると、次のサーバーが起動に失敗する）
  // 待ちの失敗は、ここでは投げない（場面の途中で出た元のエラーを、止めるときのエラーで隠さないため）。
  // 空かなかったときは false を返し、呼んだ側が NG として記録する（次の色のサーバーは、起動の待ちで失敗して理由が出る）
  const stopServer = async (s) => {
    try { s.kill() } catch { /* すでに止まっている */ }
    return waitUntil(() => portFree(API_PORT), 20000, 'サーバーの停止').then(() => true, () => false)
  }
  const vite = spawn(process.execPath, [path.join(root, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(WEB_PORT), '--strictPort'], {
    cwd: path.join(root, 'frontend'), env, stdio: ['ignore', 'ignore', 'inherit'],
  })
  children.push(vite)
  await waitUntil(async () => (await fetch(WEB)).ok, 60000, '画面（Vite）')

  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const consoleErrors = []
  try {
    // 暗い色を先頭にする（普段スマホは暗い色で使うため）
    for (const SCHEME of ['dark', 'light']) {
      if (ONLY === 'flow' && SCHEME !== 'dark') continue
      const server = await startServer(SCHEME)
      try {
        // runScenarios は、E2E_ONLY=mine のとき、マイ記録の場面だけを動かす（scenarios.mjs の先頭の準備のあと）
        if (ONLY !== 'flow') await runScenarios({ browser, WEB, API, SCHEME, OUT: path.join(here, 'out', SCHEME), log, consoleErrors })
        if (ONLY === '') await runPhotoScenarios({ browser, WEB, API, SCHEME, OUT: path.join(here, 'out', SCHEME), PHOTO_DIR: photoDirOf(SCHEME), log, consoleErrors })
        // 画面だけでたどる通し 1 本（4-2）。動きの確かめなので、先頭の色（暗い色）で 1 回だけ（理由は flow-scenario.mjs の冒頭）
        if (ONLY !== 'mine' && SCHEME === 'dark') await runFlowScenario({ browser, WEB, SCHEME, OUT: path.join(here, 'out', SCHEME), log, consoleErrors })
      } finally {
        const stopped = await stopServer(server)
        if (!stopped) log(`[${SCHEME}] サーバーを止めたあと、${API_PORT} 番が空く`, false, '20 秒待っても空かなかった')
      }
    }
  } finally {
    await browser.close()
  }
  // わざと起こした 409・404・Offline の通信ログは除く。JS の例外だけを数える
  const realErrors = consoleErrors.filter((m) => !/Failed to load resource/.test(m))
  log('Console の JS エラー 0 件', realErrors.length === 0, realErrors.slice(0, 5).join(' / '))

  fs.mkdirSync(path.join(here, 'out'), { recursive: true })
  // 一部だけを動かしたときは、全部の結果のファイル（results.json）を上書きしない
  fs.writeFileSync(path.join(here, 'out', ONLY === '' ? 'results.json' : `results-only-${ONLY}.json`), JSON.stringify(results, null, 2))
  const ng = results.filter((r) => !r.ok).length
  console.log(`\n結果：${results.length - ng} OK / ${ng} NG（画像は e2e/out/）`)
  if (ONLY !== '') console.log(`※ E2E_ONLY=${ONLY} で、一部だけを動かしました。全部の確かめは、E2E_ONLY を付けずに動かしてください`)
  exitCode = ng === 0 ? 0 : 1
} catch (e) {
  console.error('実行できませんでした：', e instanceof Error ? e.message : e)
} finally {
  // 起動したものは必ず止める（途中で失敗しても残さない）
  for (const c of children) { try { c.kill() } catch { /* すでに止まっている */ } }
  await new Promise((r) => setTimeout(r, 1000))
  try { fs.rmSync(work, { recursive: true, force: true }) } catch { /* Avast などで掴まれていたら、OS の一時フォルダに残るだけ */ }
}
process.exit(exitCode)
