// 負荷テストの k6〔ケーシックス〕の台本（mixed.js・writes.js）の共通部分。決まりの本体は docs/performance-test.md。
// k6 の中で動く（Node ではない）。計算は pure.mjs に取り出してあり、ここは「k6 の部品につなぐ」だけにしてある。
import http from 'k6/http'
import exec from 'k6/execution'
import { fail, sleep } from 'k6'
import { Counter, Trend } from 'k6/metrics'
import {
  TARGET, checkTarget, ROUTES, KEYS429, KEYS201, classifyStatus, M, c429Name, c201Name,
  PERF_PASSWORD, userEmail, tokenBudget,
  FULL_STAGES, SMOKE_STAGES, SMOKE_USERS, stagesTotalSeconds,
  REMOTE, checkRecipeData, checkRemotePeople, withoutSetupData,
} from './pure.mjs'

// ---------------------------------------------------------------------------
// 向き先・データ（init：台本を読み込む最初の段。ここでは 1 件も送らない）
// ---------------------------------------------------------------------------
export const BASE = __ENV.PERF_BASE ? __ENV.PERF_BASE : TARGET
const SMOKE = __ENV.PERF_SMOKE === '1'
// remote（11 節）：実行役が SSM から読んで形を確かめた URL。渡されたときだけ、本物の向き先（その URL とぴったり同じ）を許す。
// 手元の形（mixed・writes・smoke）では渡されないので、動きは変わらない
const REMOTE_URL = __ENV.PERF_REMOTE ? __ENV.PERF_REMOTE : undefined

// 準備が書いたデータ（作ったレシピの番号の一覧）。open は init でしか使えない
if (!__ENV.PERF_DATA) throw new Error('PERF_DATA（準備のデータのファイル）が渡されていません。scripts/perf/run.mjs から流してください')
const DATA = JSON.parse(open(__ENV.PERF_DATA))
// KP-49：番号が空・数でない・重なる・アレンジ版がレシピにない、のときは、1 件も送らずに止まる（init の例外）
{
  const dataCheck = checkRecipeData(DATA)
  if (!dataCheck.ok) throw new Error(`準備のデータが使えません：${dataCheck.reason}`)
}
// remote の人の一覧（名前・メール・パスワード）。実行役が一時フォルダのファイルに書いて渡す（環境変数・画面に出さない）。
// パスワードは k6 の集計・画面に出さない：ログインの失敗の文にも入れない
const PEOPLE = REMOTE_URL ? loadPeople() : null
function loadPeople() {
  if (!__ENV.PERF_PEOPLE) throw new Error('PERF_PEOPLE（人の一覧のファイル）が渡されていません。scripts/perf/run.mjs remote から流してください')
  const list = JSON.parse(open(__ENV.PERF_PEOPLE))
  const c = checkRemotePeople(list, REMOTE.users)
  if (!c.ok) throw new Error(`人の一覧が使えません：${c.reason}`)
  return list
}

// ---------------------------------------------------------------------------
// 数（Counter・Trend）。名前は pure.mjs の M・c429Name・c201Name と同じ（集計の読み取りが同じ名前を探す）
// ---------------------------------------------------------------------------
const cnt = {
  fail5xx: new Counter(M.fail5xx),
  network: new Counter(M.network),
  unexpected: new Counter(M.unexpected),
  writes: new Counter(M.writes),
  iterError: new Counter(M.iterError),
  healthOk: new Counter(M.healthOk),
  healthBad: new Counter(M.healthBad),
}
const c429 = {}
for (const k of KEYS429) c429[k] = new Counter(c429Name(k))
const c201 = {}
for (const k of KEYS201) c201[k] = new Counter(c201Name(k))
const tReadMs = new Trend(M.readMs, true)
const tWriteMs = new Trend(M.writeMs, true)
const tHealthMs = new Trend(M.healthMs, true)

// 2xx と、その道の決まりどおりの 429 は「成功」と k6 に教える（k6 自身の http_req_failed が 429 を失敗に数えないように）
const CALLBACKS = {}
for (const k of Object.keys(ROUTES)) {
  const r = ROUTES[k]
  CALLBACKS[k] = http.expectedStatuses(...r.expect, ...(r.allow429 ? [429] : []))
}

// ---------------------------------------------------------------------------
// 段階（人数と時間。2 節）。smoke は 3 人・30 秒
// ---------------------------------------------------------------------------
// 段階の表と人数は pure.mjs に 1 か所（実行役の時間切れも同じ表から出す）
// healthz の横のシナリオの長さ（本体の段階の合計に合わせる）
const STAGES = REMOTE_URL ? REMOTE.stages : SMOKE ? SMOKE_STAGES : FULL_STAGES
const TOTAL = `${stagesTotalSeconds(STAGES)}s`

export function buildOptions(mainExec) {
  return {
    summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'max', 'count'],
    // リダイレクトは追わない：向き先の守り（checkTarget）は最初の URL だけを見るので、追うと、確かめていない先に札を送る。
    // API はリダイレクトを返さないので、3xx は「見込んでいない返事」に数えられ、失敗になる
    maxRedirects: 0,
    scenarios: {
      main: {
        executor: 'ramping-vus', startVUs: 0, exec: mainExec,
        stages: STAGES,
        gracefulRampDown: '10s', gracefulStop: '15s',
      },
      // 見張りの curl の代わり：1 人・1 秒に 1 回・最初から最後まで
      healthz: { executor: 'constant-vus', vus: 1, duration: TOTAL, exec: 'healthz', gracefulStop: '15s' },
    },
    // 「失敗」の線（4 節）。1 つでも外れたら k6 が 0 以外で終わる。「見張り」は k6 の threshold にすると
    // 外れたとき終了コードが変わって「止めない」にならないので、pure.mjs の judge が集計から判定する
    thresholds: {
      [M.fail5xx]: ['count==0'],
      [M.network]: ['count==0'],
      [M.unexpected]: ['count==0'],
      [M.iterError]: ['count==0'], // 台本の反復が例外で終わった（k6 は反復の例外だけでは 0 以外で終わらない）
      [M.writes]: ['count>0'], // 1 件も書けていない（全部の反復が失敗した）なら失敗
      [M.healthBad]: ['count==0'],
      [M.healthOk]: ['count>0'],
      [M.healthMs]: ['max<8000'],
    },
  }
}

// ---------------------------------------------------------------------------
// setup：向き先の確かめ → ログイン（K5）→ 札の残りの確かめ
// ---------------------------------------------------------------------------
// fullUsers：本番の測定でログインする人数（台本①は 200、②は 600）。smoke は 12 人だけ
export function makeSetup(fullUsers) {
  return function setup() {
    // 最初の 1 件を送る前に向き先を確かめる（KP-03・K3）。違えば 1 件も送らずに止まる
    const t = checkTarget(BASE, REMOTE_URL)
    if (!t.ok) fail(t.reason)

    // 数を 0 で作っておく（1 回も起きなかった数が集計から消えて「読めない」になるのを防ぐ。0 件は 0 件として出す）
    for (const c of Object.values(cnt)) c.add(0)
    for (const k of KEYS429) c429[k].add(0)
    for (const k of KEYS201) c201[k].add(0)

    if (REMOTE_URL) return setupRemote()

    const n = SMOKE ? SMOKE_USERS : fullUsers
    const t0 = Date.now()
    const users = []
    const BATCH = 10 // bcrypt（パスワードの照合）は重いので、10 人ずつ同時に
    for (let from = 1; from <= n; from += BATCH) {
      const reqs = []
      for (let i = from; i < from + BATCH && i <= n; i++) {
        reqs.push(['POST', BASE + '/api/auth/login',
          JSON.stringify({ email: userEmail(i), password: PERF_PASSWORD }),
          { headers: { 'Content-Type': 'application/json' }, tags: { name: 'setup login' }, timeout: '60s' }])
      }
      const res = http.batch(reqs)
      for (let j = 0; j < res.length; j++) {
        const i = from + j
        if (res[j].status !== 200) fail(`ログインできません（${userEmail(i)}）：状態番号 ${res[j].status} ${String(res[j].body).slice(0, 200)}`)
        const body = res[j].json()
        // 人の番号が名前の番号と同じこと（フォローの相手を番号で選ぶため）を、ここでも確かめる
        if (body.user.id !== i) fail(`人の番号が名前の番号と食いちがいます：${userEmail(i)} の id=${body.user.id}`)
        users.push({ id: body.user.id, token: body.accessToken })
      }
    }
    // ログインした人が、ちょうど n 人であること（0 人・足りないまま、台本が人を割り当てられずに空回りしない）
    if (users.length !== n) fail(`ログインした人が ${users.length} 人です（${n} 人でなければ流しません）`)
    // アクセストークンは 15 分で切れる。ログインにかかった時間を引いて、残りが 8 分より短ければ流さない
    const b = tokenBudget(Date.now() - t0)
    if (!b.ok) fail(`ログインに時間がかかりすぎました。札の残りが ${Math.round(b.leftMs / 1000)} 秒で、8 分に足りません（途中で 401 になるので流しません）`)
    return { users, followIds: null }
  }
}

// remote のログイン：本物の API で登録した REMOTE.users 人（人の番号は 1〜 から並ばないので、名前で確かめる）
function setupRemote() {
  const t0 = Date.now()
  const users = []
  const BATCH = 5 // bcrypt は重く、EC2（t4g.micro）は小さいので、5 人ずつ
  for (let from = 0; from < PEOPLE.length; from += BATCH) {
    const group = PEOPLE.slice(from, from + BATCH)
    const res = http.batch(group.map((p) => ['POST', BASE + '/api/auth/login',
      JSON.stringify({ email: p.email, password: p.password }),
      { headers: { 'Content-Type': 'application/json' }, tags: { name: 'setup login' }, timeout: '60s' }]))
    for (let j = 0; j < res.length; j++) {
      // 失敗の文に、パスワードも返事の本文も入れない（状態番号と名前だけ）
      if (res[j].status !== 200) fail(`ログインできません（${group[j].username}）：状態番号 ${res[j].status}`)
      const body = res[j].json()
      if (body.user.username !== group[j].username) fail(`ログインした人の名前がちがいます（${group[j].username}）`)
      users.push({ id: body.user.id, token: body.accessToken })
    }
  }
  if (users.length !== REMOTE.users) fail(`ログインした人が ${users.length} 人です（${REMOTE.users} 人でなければ流しません）`)
  const b = tokenBudget(Date.now() - t0)
  if (!b.ok) fail(`ログインに時間がかかりすぎました。札の残りが ${Math.round(b.leftMs / 1000)} 秒で、8 分に足りません（途中で 401 になるので流しません）`)
  // フォローの相手は、この実行で作った人たちの番号から選ぶ（本物の DB には、ほかの人もいる）
  return { users, followIds: users.map((u) => u.id) }
}

// ---------------------------------------------------------------------------
// 1 件の送信：状態番号を分けて数える
// ---------------------------------------------------------------------------
let warned = 0 // 見込んでいない返事・5xx の中身を、仮想の利用者ごとに最初の数件だけ出す（原因を探す手がかり）

// routeKey：pure.mjs の ROUTES のキー。name：集計を道ごとにまとめる名前（URL の番号をそのまま入れると数が増えすぎる）
function send(routeKey, method, path, name, user, body, idemKey) {
  const headers = { 'Content-Type': 'application/json' }
  if (user) headers.Authorization = 'Bearer ' + user.token
  if (idemKey) headers['Idempotency-Key'] = idemKey
  const params = {
    headers, tags: { name }, responseCallback: CALLBACKS[routeKey],
    timeout: routeKey === 'healthz' ? '10s' : '30s', // healthz は見張りの curl --max-time 10 と同じ
  }
  const payload = body === undefined ? null : JSON.stringify(body)
  const res = http.request(method, BASE + path, payload, params)

  const r = ROUTES[routeKey]
  const cls = classifyStatus(routeKey, res.status)
  if (r.write) cnt.writes.add(1)
  // 通信の失敗の時間は意味がないので、時間の数には入れない（失敗の数に入る）
  if (cls !== 'network') {
    if (routeKey === 'healthz') tHealthMs.add(res.timings.duration)
    else if (r.write) tWriteMs.add(res.timings.duration)
    else tReadMs.add(res.timings.duration)
  }
  switch (cls) {
    case 'ok': if (c201[routeKey] && res.status === 201) c201[routeKey].add(1); break
    case '429': c429[routeKey].add(1); break
    case '5xx': cnt.fail5xx.add(1); break
    case 'network': cnt.network.add(1); break
    default: cnt.unexpected.add(1)
  }
  if (routeKey === 'healthz') {
    if (cls === 'ok') cnt.healthOk.add(1)
    else cnt.healthBad.add(1)
  }
  if ((cls === 'unexpected' || cls === '5xx' || cls === 'network') && warned < 20) {
    warned++
    console.warn(`${cls}：${method} ${path} → ${res.status} ${String(res.body).slice(0, 200)}`)
  }
  return { res, cls }
}

// 台本の 1 回の反復を包む。例外はにぎりつぶさず、数え（perf_iter_error）、最初の 5 件は中身を出す。
// k6 は、反復の途中の例外だけでは終了コードを変えない。台本のまちがいで全部の反復が例外になっても、
// healthz さえ 200 なら合格になってしまうので、数えて threshold（count==0）と実行役の判定（pure.mjs の judge）で失敗にする
let errorsShown = 0
export function guarded(body) {
  return function (data) {
    try {
      body(data)
    } catch (e) {
      cnt.iterError.add(1)
      if (errorsShown < 5) {
        errorsShown++
        console.error(`反復が例外で終わりました（${errorsShown} 件目。表示は 5 件まで）：${e && e.stack ? e.stack : String(e)}`)
      }
      sleep(0.5) // 毎回すぐ例外になる台本が、休みなしで空回りしないように
    }
  }
}

export const read = (path, name, user) => send('read', 'GET', path, name, user)
export function healthz() {
  send('healthz', 'GET', '/api/healthz', 'GET /api/healthz', null)
  sleep(1)
}

// ---------------------------------------------------------------------------
// 仮想の利用者ごとの状態（人の割り当て・付けたお気に入りなどの控え）
// ---------------------------------------------------------------------------
// 仮想の利用者の通し番号（1 始まり。healthz の 1 人もふくむ）は、最大でも 51（本体 50 ＋ healthz 1）。
// 番号 v の人は「人の通し番号 % 51 が v - 1 と同じ人たち」だけを使う。別の仮想の利用者と同じ人を使わない（1 人ずつ別の人）
// smoke は仮想の利用者が 3 人（＋ healthz 1 人）で、ログインするのも 12 人だけなので、4 で割り当てる（1 人あたり 3 人）
// remote は 15（仮想の利用者 14 人＋ healthz 1 人）。人も 15 人なので、1 人の仮想の利用者が 1 人だけを使う
const SLOTS = REMOTE_URL ? REMOTE.users : SMOKE ? 4 : 51
const state = { mine: null, cursor: 0, marks: [], count: 0 }

function nextUser(data) {
  if (state.mine === null) {
    const id = exec.vu.idInTest
    // fail() は、その 1 回の反復だけを止めて、全体は止めない（超えた仮想の利用者が黙って何もしなくなる）。
    // exec.test.abort() は、テスト全体を止める（k6 が 0 以外で終わる）。try/catch でも捕まえられない（k6 v2.3.0 で確かめた）
    if (id > SLOTS) exec.test.abort(`仮想の利用者が ${SLOTS} 人を超えました（id=${id}）。人の割り当てが重なるので止めます`)
    const list = []
    for (let i = id - 1; i < data.users.length; i += SLOTS) list.push(i)
    if (list.length === 0) list.push((id - 1) % data.users.length)
    state.mine = list
  }
  // 操作のたびに、自分に割り当てられた人たちを順番に使う（1 人あたりの上限に当たりにくくする）
  const idx = state.mine[state.cursor % state.mine.length]
  state.cursor++
  const u = data.users[idx]
  return { idx, id: u.id, token: u.token, followIds: data.followIds }
}
export { nextUser }

const pickRecipe = () => DATA.recipeIds[Math.floor(Math.random() * DATA.recipeIds.length)]
// 差分（/diff）は親のあるレシピ（アレンジ版）にしかない。親のないレシピは 404 になる（api-design-arrange.md の 5 節）ので、アレンジ版から選ぶ
const pickArranged = () => DATA.arrangedIds[Math.floor(Math.random() * DATA.arrangedIds.length)]
export { pickRecipe, pickArranged }

// 番号札（Idempotency-Key）は、1 回の操作ごとに新しく作る（同じ札を使い回すと 201 が 200 になり、数が合わなくなる）
function newKey() {
  return `perf-${exec.vu.idInTest}-${exec.scenario.iterationInTest}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`
}

// ---------------------------------------------------------------------------
// 書く操作
// ---------------------------------------------------------------------------
export function opPost(user) {
  state.count++
  const body = {
    title: `負荷テストのレシピ ${state.count}`,
    description: '負荷テストで作った、ためしのレシピです',
    ingredients: [{ name: '玉ねぎ', amount: '1 個' }, { name: '塩', amount: '少々' }],
    steps: ['切る', '焼く'],
    cookingMinutes: 20,
    servings: 2,
  }
  // 3 回に 1 回はアレンジ（準備で作ったレシピを親にする。親は編集しないので版は 1）
  if (state.count % 3 === 0) {
    body.parentRecipeId = pickRecipe()
    body.parentVersion = 1
  }
  return send('recipes_post', 'POST', '/api/recipes', 'POST /api/recipes', user, body, newKey())
}

export function opCook(user) {
  const good = Math.random() < 0.5
  const body = good ? { result: 'good' } : { result: 'fail', reasons: ['taste'], note: 'しょっぱかった' }
  return send('cooks_post', 'POST', `/api/recipes/${pickRecipe()}/cooks`, 'POST /api/recipes/{id}/cooks', user, body, newKey())
}

export function opComment(user) {
  return send('comments_post', 'POST', `/api/recipes/${pickRecipe()}/comments`, 'POST /api/recipes/{id}/comments', user,
    { body: '負荷テストのコメントです' }, newKey())
}

// お気に入り・作りたい・フォローを付ける／外す。付けたものは控えておき、外すときは控えから選ぶ
// （1 人ごと・種類ごとに最大 10 件。上限の 200・500 件に当たらない）
const MARK_PATH = {
  favorite: (t) => `/api/recipes/${t}/favorite`,
  want: (t) => `/api/recipes/${t}/want`,
  follow: (t) => `/api/users/${t}/follow`,
}
const MARK_NAME = {
  favorite: 'recipes/{id}/favorite', want: 'recipes/{id}/want', follow: 'users/{id}/follow',
}
export function opToggle(kind, user, totalUsers) {
  const own = state.marks.filter((m) => m.idx === user.idx && m.kind === kind)
  if (own.length > 0 && (own.length >= 10 || Math.random() < 0.5)) {
    const m = own[0]
    state.marks.splice(state.marks.indexOf(m), 1) // 外す（返事が何でも控えからは外す。外れ済みの DELETE も 204）
    return send(`${kind}_delete`, 'DELETE', MARK_PATH[kind](m.target), 'DELETE ' + MARK_NAME[kind], user)
  }
  let target
  if (kind === 'follow' && user.followIds) {
    // remote：相手は、この実行で作った人たちから選ぶ（自分自身は 400 になるので選ばない）
    const others = user.followIds.filter((x) => x !== user.id)
    if (others.length === 0) throw new Error('台本のまちがい：フォローできる相手がいません')
    target = others[Math.floor(Math.random() * others.length)]
  } else if (kind === 'follow') {
    // 相手の人の番号は 1〜全員。自分自身は 400 になるので選ばない
    do { target = 1 + Math.floor(Math.random() * totalUsers) } while (target === user.id)
  } else {
    target = pickRecipe()
  }
  const out = send(`${kind}_put`, 'PUT', MARK_PATH[kind](target), 'PUT ' + MARK_NAME[kind], user)
  if (out.cls === 'ok') state.marks.push({ idx: user.idx, kind, target })
  return out
}
export const TOTAL_USERS = 1000

// 考える時間（K6）。mixed は 1〜3 秒、writes は 0.3〜0.7 秒
// smoke（3 人・30 秒）は道具の確かめなので、考える時間を 0.1〜0.3 秒に縮める（30 秒で、全部の操作の道を 1 回以上通すため）
export const thinkMixed = () => sleep(SMOKE ? 0.1 + Math.random() * 0.2 : 1 + Math.random() * 2)
export const thinkWrites = () => sleep(SMOKE ? 0.1 + Math.random() * 0.2 : 0.3 + Math.random() * 0.4)

// ---------------------------------------------------------------------------
// 集計を JSON に書く（run.mjs が読む）。PERF_SUMMARY が決まっていなければ、画面に出すだけ
// ---------------------------------------------------------------------------
export function summaryHandler(data) {
  const out = {}
  // 準備の中身（setup_data＝作った人の札が入る）は、書く前に外す（pure.mjs の withoutSetupData。結果のファイルに札を残さない）
  if (__ENV.PERF_SUMMARY) out[__ENV.PERF_SUMMARY] = JSON.stringify(withoutSetupData(data))
  out.stdout = '\nk6 の集計を書きました：' + (__ENV.PERF_SUMMARY || '（PERF_SUMMARY がないので書いていません）') + '\n'
  return out
}
