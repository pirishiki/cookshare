// 負荷テストの純粋な部品（pure.mjs）のテスト（docs/performance-test.md の 8 節 KP-10〜KP-25 と、線が止めること）。
// 実行：node --test scripts/perf/lib/
// 方針（checklist-before-writing.md 共通の手順 3）：
//   - 部品は「悪い例の表」（わざと壊した入力）に当てて、止まることを確かめる。実物にだけ当てない
//   - 「ない」を確かめるテストには、「ある」の対（正しい入力が通る）を必ず付ける
//   - 数・状態番号は「ちょうど」で縛る（「1 件以上」にしない）
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TARGET, checkTarget,
  ROUTES, classifyStatus,
  MIXED_MIX, WRITES_MIX, validateMix, pickByMix,
  reconcile, reconcileAll,
  M, KEYS429, KEYS201, c429Name, c201Name, readSummary, judge, rate429Verdict,
  checkCount, checkWindowShifted, tokenBudget, finalize,
  PERF_PASSWORD, userName, userEmail, formatTS,
  PROBE_HOSTS, classifyProbe, confirmChildAlive, checkAtLeastOne,
  FULL_STAGES, SMOKE_STAGES, FULL_USERS, SMOKE_USERS, stagesTotalSeconds, k6TimeoutMs, BUILD_TIMEOUT_MS,
  compareSnapshots,
} from './pure.mjs'

// ---------------------------------------------------------------------------
// KP-10・KP-11：向き先の確かめ
// ---------------------------------------------------------------------------
test('KP-10 向き先：測る専用の http://127.0.0.1:18090 だけが通る（ある）', () => {
  assert.equal(TARGET, 'http://127.0.0.1:18090')
  const r = checkTarget('http://127.0.0.1:18090')
  assert.deepEqual(r, { ok: true, reason: '' })
})

test('KP-11 向き先：悪い例の表（全部止まり、理由が付く）', () => {
  const bad = [
    ['ふだんの開発用（8080）', 'http://127.0.0.1:8080'],
    ['e2e 用（8080 の localhost）', 'http://localhost:8080'],
    ['localhost（名前がちがう）', 'http://localhost:18090'],
    ['https', 'https://127.0.0.1:18090'],
    ['本物のドメイン', 'https://cookshare.example.com'],
    ['http の本物のドメイン', 'http://cookshare.example.com'],
    ['ポートの後ろに別の字（x）', 'http://127.0.0.1:18090x'],
    ['ポートの後ろに数字（180900）', 'http://127.0.0.1:180900'],
    ['ポートの後ろにドメイン風', 'http://127.0.0.1:18090.evil.example.com'],
    ['@ で別のホストへ', 'http://127.0.0.1:18090@evil.example.com'],
    ['後ろにスラッシュ', 'http://127.0.0.1:18090/'],
    ['後ろに空白', 'http://127.0.0.1:18090 '],
    ['前に空白', ' http://127.0.0.1:18090'],
    ['大文字の HTTP', 'HTTP://127.0.0.1:18090'],
    ['別のアドレス', 'http://127.0.0.2:18090'],
    ['ポートなし', 'http://127.0.0.1'],
    ['空', ''],
    ['null', null],
    ['undefined', undefined],
    ['数', 18090],
  ]
  for (const [name, url] of bad) {
    const r = checkTarget(url)
    assert.equal(r.ok, false, `${name}（${String(url)}）は止まる`)
    assert.ok(typeof r.reason === 'string' && r.reason.length > 0, `${name}：理由が付く`)
  }
})

// ---------------------------------------------------------------------------
// KP-12〜KP-17：状態番号の分け方
// ---------------------------------------------------------------------------
const ROUTES_429 = ['recipes_post', 'cooks_post', 'comments_post', 'favorite_put', 'want_put', 'follow_put']
const ROUTES_NO_429 = ['read', 'favorite_delete', 'want_delete', 'follow_delete', 'healthz']

test('道の一覧は、設計書 4 節の「見込んでいる返事」のとおり（ちょうど）', () => {
  assert.deepEqual(Object.keys(ROUTES).sort(),
    [...ROUTES_429, ...ROUTES_NO_429].sort())
  assert.deepEqual(ROUTES.read.expect, [200])
  assert.deepEqual(ROUTES.healthz.expect, [200])
  for (const k of ['recipes_post', 'cooks_post', 'comments_post']) assert.deepEqual(ROUTES[k].expect, [201], k)
  for (const k of ['favorite_put', 'want_put', 'follow_put', 'favorite_delete', 'want_delete', 'follow_delete']) {
    assert.deepEqual(ROUTES[k].expect, [204], k)
  }
  assert.deepEqual(KEYS429, ROUTES_429)
  assert.deepEqual(KEYS201, ['recipes_post', 'cooks_post', 'comments_post'])
})

test('KP-12 状態番号：道ごとの見込みの番号は「成功」', () => {
  const expected = { read: 200, healthz: 200, recipes_post: 201, cooks_post: 201, comments_post: 201,
    favorite_put: 204, want_put: 204, follow_put: 204, favorite_delete: 204, want_delete: 204, follow_delete: 204 }
  for (const [route, status] of Object.entries(expected)) {
    assert.equal(classifyStatus(route, status), 'ok', `${route} ${status}`)
  }
})

test('KP-13 状態番号：429 を返す決まりの道の 429 は「429」（失敗に入れない）', () => {
  for (const route of ROUTES_429) {
    assert.equal(classifyStatus(route, 429), '429', route)
    assert.notEqual(classifyStatus(route, 429), 'ok', `${route}：429 は成功ではない`)
  }
})

test('KP-14 状態番号：429 を返さない道（読む・DELETE・healthz）の 429 は「見込んでいない」', () => {
  for (const route of ROUTES_NO_429) {
    assert.equal(classifyStatus(route, 429), 'unexpected', route)
  }
})

test('KP-15 状態番号：500・502・503（5xx の端も）は「5xx」', () => {
  for (const route of Object.keys(ROUTES)) {
    for (const s of [500, 502, 503, 504, 599]) assert.equal(classifyStatus(route, s), '5xx', `${route} ${s}`)
  }
  // 対：499・600 は 5xx ではない
  assert.equal(classifyStatus('read', 499), 'unexpected')
  assert.equal(classifyStatus('read', 600), 'unexpected')
})

test('KP-16 状態番号：0（通信の失敗）は「通信の失敗」', () => {
  for (const route of Object.keys(ROUTES)) assert.equal(classifyStatus(route, 0), 'network', route)
})

test('KP-17 状態番号：400・401・403・404・409 は、どの道でも「見込んでいない」', () => {
  for (const route of Object.keys(ROUTES)) {
    for (const s of [400, 401, 403, 404, 409]) assert.equal(classifyStatus(route, s), 'unexpected', `${route} ${s}`)
  }
})

test('状態番号：その道の見込みでない 2xx も「見込んでいない」（200 と 201 と 204 の取りちがい）', () => {
  assert.equal(classifyStatus('recipes_post', 200), 'unexpected') // 番号札の再送の返事。新しい札で送るので返らないはず
  assert.equal(classifyStatus('read', 201), 'unexpected')
  assert.equal(classifyStatus('read', 204), 'unexpected')
  assert.equal(classifyStatus('favorite_put', 200), 'unexpected')
  assert.equal(classifyStatus('healthz', 204), 'unexpected')
})

test('状態番号：知らない道・読めない状態番号は、分けずに止まる（黙って成功や失敗にしない）', () => {
  assert.throws(() => classifyStatus('nope', 200))
  assert.throws(() => classifyStatus(undefined, 200))
  for (const s of [NaN, null, undefined, '200', 1.5, -1, Infinity]) {
    assert.throws(() => classifyStatus('read', s), `${String(s)} は止まる`)
  }
})

// ---------------------------------------------------------------------------
// KP-20・KP-21：割合の表
// ---------------------------------------------------------------------------
const mk = (...ws) => ws.map((w, i) => ({ name: `op${i}`, weight: w }))

test('KP-20 割合の表：設計書 6 節の 2 つの表は合計 100 で通る（ある）', () => {
  assert.doesNotThrow(() => validateMix(MIXED_MIX))
  assert.doesNotThrow(() => validateMix(WRITES_MIX))
  // 設計書 6.1・6.2 の割合のとおり（ちょうど）
  assert.deepEqual(MIXED_MIX.map((e) => e.weight), [30, 25, 10, 15, 6, 5, 4, 3, 2])
  assert.deepEqual(MIXED_MIX.map((e) => e.name),
    ['list', 'detail', 'family_diff', 'mine', 'mark', 'cook', 'comment', 'post', 'follow'])
  assert.deepEqual(WRITES_MIX.map((e) => e.weight), [30, 30, 20, 20])
  assert.deepEqual(WRITES_MIX.map((e) => e.name), ['post', 'cook', 'comment', 'mark_follow'])
})

test('KP-20 割合の表：悪い例の表（合計が 100 でない・形がおかしい）は止まる', () => {
  const bad = [
    ['合計 99', mk(30, 25, 44)],
    ['合計 101', mk(30, 25, 46)],
    ['合計 0（空）', []],
    ['合計 200', mk(100, 100)],
    ['負の重み（合計は 100）', mk(110, -10)],
    ['重みが 0', mk(100, 0)],
    ['小数の重み', mk(33.3, 66.7)],
    ['NaN', mk(NaN, 100)],
    ['文字の重み', [{ name: 'a', weight: '100' }]],
    ['名前なし', [{ weight: 100 }]],
    ['名前が重なる', [{ name: 'a', weight: 50 }, { name: 'a', weight: 50 }]],
    ['配列でない', { a: 100 }],
    ['null', null],
  ]
  for (const [name, table] of bad) assert.throws(() => validateMix(table), name)
})

test('KP-21 割合の選び方：乱数の端（0・0.2999…・0.3・0.9999…）は表のとおり', () => {
  const pick = (r) => pickByMix(MIXED_MIX, r)
  assert.equal(pick(0), 'list')
  assert.equal(pick(0.2999999999), 'list')
  assert.equal(pick(0.3), 'detail') // 境目は次の操作に入る
  assert.equal(pick(0.5499999999), 'detail')
  assert.equal(pick(0.55), 'family_diff')
  assert.equal(pick(0.65), 'mine')
  assert.equal(pick(0.8), 'mark')
  assert.equal(pick(0.86), 'cook')
  assert.equal(pick(0.91), 'comment')
  assert.equal(pick(0.95), 'post')
  assert.equal(pick(0.98), 'follow')
  assert.equal(pick(0.9999999999999999), 'follow') // 1 未満の最大
  assert.equal(pickByMix(WRITES_MIX, 0.3), 'cook')
  assert.equal(pickByMix(WRITES_MIX, 0.6), 'comment')
  assert.equal(pickByMix(WRITES_MIX, 0.8), 'mark_follow')
})

test('KP-21 割合の選び方：0.00〜0.99 を 0.01 刻みで全部流すと、数が割合とちょうど同じ', () => {
  for (const table of [MIXED_MIX, WRITES_MIX]) {
    const counts = new Map(table.map((e) => [e.name, 0]))
    for (let k = 0; k < 100; k++) {
      const name = pickByMix(table, k / 100)
      counts.set(name, counts.get(name) + 1)
    }
    for (const e of table) assert.equal(counts.get(e.name), e.weight, e.name)
  }
})

test('KP-21 割合の選び方：範囲の外・読めない乱数は、黙って最後の操作にせず止まる', () => {
  for (const r of [1, 1.0000001, -0.0000001, -1, NaN, null, undefined, '0.5', Infinity]) {
    assert.throws(() => pickByMix(MIXED_MIX, r), `${String(r)} は止まる`)
  }
  // 悪い表を渡しても止まる（選ぶ前に表を確かめる）
  assert.throws(() => pickByMix(mk(50, 40), 0.1))
})

// ---------------------------------------------------------------------------
// KP-18・KP-19：突き合わせ
// ---------------------------------------------------------------------------
test('KP-18 突き合わせ：201 の数と行の増えた数が同じなら「合う」', () => {
  assert.deepEqual(reconcile(100, 100), { ok: true, verdict: 'match' })
  assert.deepEqual(reconcile(0, 0), { ok: true, verdict: 'match' }) // 1 件も書かなかったのも合う
})

test('KP-19 突き合わせ：1 多い＝二重、1 少ない＝消えた、読めない＝読めない（言い分ける）', () => {
  assert.deepEqual(reconcile(100, 101), { ok: false, verdict: 'duplicate' })
  assert.deepEqual(reconcile(100, 99), { ok: false, verdict: 'lost' })
  assert.deepEqual(reconcile(0, 1), { ok: false, verdict: 'duplicate' })
  assert.deepEqual(reconcile(1, 0), { ok: false, verdict: 'lost' })
  const bad = [null, undefined, NaN, '100', 1.5, -1, Infinity, {}]
  for (const v of bad) {
    assert.deepEqual(reconcile(v, 100), { ok: false, verdict: 'unreadable' }, `201 の数が ${String(v)}`)
    assert.deepEqual(reconcile(100, v), { ok: false, verdict: 'unreadable' }, `行の数が ${String(v)}`)
  }
})

test('KP-19 突き合わせ（まとめ）：前後の行の数から増えた数を出し、1 つでも合わなければ全体が失敗', () => {
  const items = (o = {}) => [
    { name: 'recipes', created: 10, rowsBefore: 2000, rowsAfter: 2010, ...o.recipes },
    { name: 'cooks', created: 5, rowsBefore: 2000, rowsAfter: 2005, ...o.cooks },
    { name: 'comments', created: 7, rowsBefore: 1000, rowsAfter: 1007, ...o.comments },
  ]
  const ok = reconcileAll(items())
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.results.map((r) => r.verdict), ['match', 'match', 'match'])

  const dup = reconcileAll(items({ cooks: { rowsAfter: 2006 } }))
  assert.equal(dup.ok, false)
  assert.deepEqual(dup.results.map((r) => r.verdict), ['match', 'duplicate', 'match'])
  assert.equal(dup.results[1].delta, 6)

  const lost = reconcileAll(items({ comments: { rowsAfter: 1006 } }))
  assert.equal(lost.ok, false)
  assert.deepEqual(lost.results.map((r) => r.verdict), ['match', 'match', 'lost'])

  // 行の数が読めない（null）・減った（負の増え）は、合うことにしない
  assert.equal(reconcileAll(items({ recipes: { rowsAfter: null } })).results[0].verdict, 'unreadable')
  assert.equal(reconcileAll(items({ recipes: { rowsAfter: 1990 } })).results[0].verdict, 'unreadable')
  // 空の一覧は「全部合う」ではなく止まる
  assert.throws(() => reconcileAll([]))
})

// ---------------------------------------------------------------------------
// KP-22：k6 の集計の読み取り
// ---------------------------------------------------------------------------
const counter = (count) => ({ type: 'counter', contains: 'default', values: { count, rate: 0 } })
const trend = (p95, max = p95) => ({ type: 'trend', contains: 'time', values: { 'p(95)': p95, max, count: 10, min: 1, med: 2 } })

// 全部そろった、合格する集計（テストごとに、ここから 1 つだけ変える）
function goodSummary() {
  const metrics = {
    [M.fail5xx]: counter(0),
    [M.network]: counter(0),
    [M.unexpected]: counter(0),
    [M.writes]: counter(1000),
    [M.iterError]: counter(0),
    [M.healthOk]: counter(440),
    [M.healthBad]: counter(0),
    [M.readMs]: trend(120),
    [M.writeMs]: trend(300),
    [M.healthMs]: trend(20, 200),
  }
  for (const k of KEYS429) metrics[c429Name(k)] = counter(0)
  for (const k of KEYS201) metrics[c201Name(k)] = counter(100)
  return { metrics }
}
const withMetric = (name, m) => { const s = goodSummary(); s.metrics[name] = m; return s }
const without = (name) => { const s = goodSummary(); delete s.metrics[name]; return s }

test('KP-22 集計の読み取り：全部そろっていれば、数を取り出せる（ある）', () => {
  const r = readSummary(goodSummary(), { reads: true })
  assert.equal(r.ok, true)
  assert.equal(r.value.fail5xx, 0)
  assert.equal(r.value.writes, 1000)
  assert.equal(r.value.readP95, 120)
  assert.equal(r.value.writeP95, 300)
  assert.equal(r.value.healthP95, 20)
  assert.equal(r.value.healthMax, 200)
  assert.equal(r.value.healthOk, 440)
  assert.deepEqual(Object.keys(r.value.c429).sort(), [...KEYS429].sort())
  assert.deepEqual(Object.keys(r.value.c201).sort(), [...KEYS201].sort())
  assert.equal(r.value.c201.recipes_post, 100)
})

test('KP-22 集計の読み取り：要る数が 1 つでも欠けたら、0 と読まず止まる（1 つずつ欠かす）', () => {
  const required = [M.fail5xx, M.network, M.unexpected, M.writes, M.iterError, M.healthOk, M.healthBad, M.writeMs, M.healthMs, M.readMs,
    ...KEYS429.map(c429Name), ...KEYS201.map(c201Name)]
  for (const name of required) {
    const r = readSummary(without(name), { reads: true })
    assert.equal(r.ok, false, `${name} が欠けたら止まる`)
    assert.deepEqual(r.missing, [name], `${name} だけが欠けたと言う`)
    assert.equal('value' in r, false, `${name}：数を返さない（0 と読ませない）`)
  }
})

test('KP-22 集計の読み取り：数が読めない値（null・NaN・文字）や p(95) の欠けも、欠けと同じに止まる', () => {
  for (const bad of [null, NaN, '0', undefined, Infinity]) {
    const r = readSummary(withMetric(M.fail5xx, { type: 'counter', values: { count: bad } }), { reads: true })
    assert.equal(r.ok, false, `5xx の count が ${String(bad)}`)
  }
  assert.equal(readSummary(withMetric(M.fail5xx, { type: 'counter' }), { reads: true }).ok, false) // values がない
  const noP95 = { type: 'trend', values: { max: 5, count: 3 } }
  assert.equal(readSummary(withMetric(M.writeMs, noP95), { reads: true }).ok, false)
  const noMax = { type: 'trend', values: { 'p(95)': 5, count: 3 } }
  assert.equal(readSummary(withMetric(M.healthMs, noMax), { reads: true }).ok, false)
  // data 自体が壊れている
  for (const d of [null, undefined, {}, { metrics: null }, 'x']) assert.equal(readSummary(d, { reads: true }).ok, false)
})

test('KP-22 集計の読み取り：読む操作のない台本（reads:false）は、読む時間がなくてよい。あるのに読めなければ止まる', () => {
  assert.equal(readSummary(without(M.readMs), { reads: false }).ok, true)
  assert.equal(readSummary(without(M.readMs), { reads: false }).value.readP95, null)
  assert.equal(readSummary(without(M.readMs), { reads: true }).ok, false) // 対
})

test('KP-22 judge：5xx・通信の失敗・見込んでいない返事・healthz の悪い返事は、1 件でも「失敗」', () => {
  const run = (patch) => {
    const s = goodSummary()
    for (const [k, v] of Object.entries(patch)) s.metrics[k] = v
    const r = readSummary(s, { reads: true })
    assert.equal(r.ok, true)
    return judge(r.value, { reads: true })
  }
  const base = run({})
  assert.equal(base.pass, true)
  assert.deepEqual(base.failures, [])
  assert.deepEqual(base.watches, [])
  assert.equal(base.notMeasured, false)

  for (const [name, patch] of [
    ['5xx が 1 件', { [M.fail5xx]: counter(1) }],
    ['通信の失敗が 1 件', { [M.network]: counter(1) }],
    ['見込んでいない返事が 1 件', { [M.unexpected]: counter(1) }],
    ['healthz の 503 が 1 件', { [M.healthBad]: counter(1) }],
    ['healthz が 1 回も測れていない', { [M.healthOk]: counter(0) }],
    ['healthz のいちばん遅い 1 回が 8 秒ちょうど', { [M.healthMs]: trend(20, 8000) }],
  ]) {
    const r = run(patch)
    assert.equal(r.pass, false, name)
    assert.equal(r.failures.length, 1, `${name}：失敗の言い分はちょうど 1 つ`)
  }
  // 対：8 秒未満（7999）は合格
  assert.equal(run({ [M.healthMs]: trend(20, 7999) }).pass, true)
  // 429 の件数は失敗に入れない（別の数）
  const with429 = run({ [c429Name('recipes_post')]: counter(10) })
  assert.equal(with429.pass, true)
  assert.deepEqual(with429.failures, [])
})

test('KP-22 judge：見張り（読む 500ms・書く 1 秒・healthz 1 秒の 95%）は、外れても合格のまま印だけ付く', () => {
  const run = (patch) => {
    const s = goodSummary()
    for (const [k, v] of Object.entries(patch)) s.metrics[k] = v
    return judge(readSummary(s, { reads: true }).value, { reads: true })
  }
  for (const [name, patch] of [
    ['読む 500ms ちょうど', { [M.readMs]: trend(500) }],
    ['書く 1000ms ちょうど', { [M.writeMs]: trend(1000) }],
    ['healthz 1000ms ちょうど', { [M.healthMs]: trend(1000, 1000) }],
  ]) {
    const r = run(patch)
    assert.equal(r.pass, true, `${name}：止めない`)
    assert.equal(r.watches.length, 1, `${name}：印がちょうど 1 つ`)
  }
  // 対：未満なら印なし
  assert.deepEqual(run({ [M.readMs]: trend(499.9), [M.writeMs]: trend(999.9), [M.healthMs]: trend(999.9, 999.9) }).watches, [])
  // reads:false の台本では、読む操作の印を出さない
  const s = without(M.readMs)
  assert.deepEqual(judge(readSummary(s, { reads: false }).value, { reads: false }).watches, [])
})

// ---------------------------------------------------------------------------
// KP-23：429 の割合
// ---------------------------------------------------------------------------
test('KP-23 429 の割合：書く操作の 5% を超えたときだけ「測れていない」', () => {
  assert.equal(rate429Verdict(51, 1000).notMeasured, true) // 超える
  assert.equal(rate429Verdict(50, 1000).notMeasured, false) // ちょうど 5%
  assert.equal(rate429Verdict(49, 1000).notMeasured, false) // 下
  assert.equal(rate429Verdict(0, 1000).notMeasured, false)
  assert.equal(rate429Verdict(1000, 1000).notMeasured, true)
  assert.equal(rate429Verdict(1, 20).notMeasured, false) // 20 回に 1 回＝ちょうど 5%
  assert.equal(rate429Verdict(2, 20).notMeasured, true)
})

test('KP-23 429 の割合：書く操作が 0 件・数が読めないときは、測れたことにしない', () => {
  assert.equal(rate429Verdict(0, 0).notMeasured, true)
  for (const bad of [null, NaN, -1, 1.5, '1']) {
    assert.throws(() => rate429Verdict(bad, 100))
    assert.throws(() => rate429Verdict(1, bad))
  }
})

test('KP-23 judge：429 が多いと notMeasured が立つが、失敗（pass=false）にはしない。件数は道ごとに出る', () => {
  const s = goodSummary()
  s.metrics[c429Name('recipes_post')] = counter(40)
  s.metrics[c429Name('follow_put')] = counter(11) // 合計 51 ／ 1000
  const r = judge(readSummary(s, { reads: true }).value, { reads: true })
  assert.equal(r.pass, true)
  assert.equal(r.notMeasured, true)
  assert.equal(r.c429Total, 51)
  assert.equal(r.c429.recipes_post, 40)
  assert.equal(r.c429.follow_put, 11)
  // 対：合計 50（ちょうど 5%）は立たない
  s.metrics[c429Name('follow_put')] = counter(10)
  assert.equal(judge(readSummary(s, { reads: true }).value, { reads: true }).notMeasured, false)
})

// ---------------------------------------------------------------------------
// KP-24・KP-25：準備の確かめ
// ---------------------------------------------------------------------------
test('KP-24 人を入れたあとの人数：ちょうど 1,000 でなければ止まる', () => {
  assert.equal(checkCount('人数', 1000, 1000).ok, true) // ある
  for (const n of [999, 1001, 0, 1, null, NaN, undefined, '1000', 1000.5]) {
    const r = checkCount('人数', n, 1000)
    assert.equal(r.ok, false, `${String(n)} は止まる`)
    assert.ok(r.reason.length > 0)
  }
})

test('KP-25 時刻をずらしたあと：1 時間以内の行が 1 件でも残っていれば止まる', () => {
  assert.equal(checkWindowShifted({ post_log: 0, write_log: 0 }).ok, true) // ある
  for (const c of [{ post_log: 1, write_log: 0 }, { post_log: 0, write_log: 1 }, { post_log: 5, write_log: 9 }]) {
    const r = checkWindowShifted(c)
    assert.equal(r.ok, false, JSON.stringify(c))
    assert.ok(r.reason.length > 0)
  }
  for (const c of [{ post_log: null, write_log: 0 }, { post_log: 0 }, {}, null, { post_log: NaN, write_log: 0 }]) {
    assert.equal(checkWindowShifted(c).ok, false, `読めない ${JSON.stringify(c)} は止まる`)
  }
})

// ---------------------------------------------------------------------------
// ログインの札の残り（設計書 6 節。8 分より短ければ流さずに止まる）
// ---------------------------------------------------------------------------
test('札の残り：ログインから 15 分の札が、あと 8 分より短ければ止まる（境目は 8 分ちょうどが通る）', () => {
  const min = 60 * 1000
  assert.equal(tokenBudget(0).ok, true)
  assert.equal(tokenBudget(7 * min).ok, true) // 残り 8 分ちょうど
  assert.equal(tokenBudget(7 * min + 1).ok, false) // 残り 8 分より 1 ミリ秒短い
  assert.equal(tokenBudget(15 * min).ok, false)
  for (const bad of [-1, NaN, null, undefined, '1']) assert.throws(() => tokenBudget(bad))
})

// ---------------------------------------------------------------------------
// 人の名前・時刻の形（サーバーの書式と同じか。Q5）
// ---------------------------------------------------------------------------
test('人の名前とメール：perf0001〜perf1000 の形（ある）と、範囲の外・読めない番号は止まる', () => {
  assert.equal(userName(1), 'perf0001')
  assert.equal(userName(1000), 'perf1000')
  assert.equal(userEmail(42), 'perf0042@example.com')
  for (const bad of [0, -1, 1.5, '1', null, NaN, 10000]) assert.throws(() => userName(bad), String(bad))
  // メールは小文字（サーバーが小文字にして保存するので、ログインの鍵と食いちがわない）
  assert.equal(userEmail(7), userEmail(7).toLowerCase())
  // パスワードは検査（8 文字以上・半角の英字と数字を含む・72 バイト以内）を通る形
  assert.ok(PERF_PASSWORD.length >= 8 && /[A-Za-z]/.test(PERF_PASSWORD) && /[0-9]/.test(PERF_PASSWORD) && PERF_PASSWORD.length <= 72)
})

test('日時の形：サーバーの「2006-01-02T15:04:05Z」（UTC・秒まで・秒の途中は切り捨て）と同じ', () => {
  assert.equal(formatTS(Date.UTC(2026, 11, 2, 3, 4, 5, 0)), '2026-12-02T03:04:05Z')
  assert.equal(formatTS(Date.UTC(2026, 11, 2, 3, 4, 5, 999)), '2026-12-02T03:04:05Z') // 切り捨て（四捨五入しない）
  assert.equal(formatTS(Date.UTC(2026, 0, 1, 0, 0, 0, 0)), '2026-01-01T00:00:00Z')
  assert.match(formatTS(Date.now()), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
  // 文字の順 ＝ 時刻の順（サーバーは created_at を文字で比べる）
  assert.ok(formatTS(Date.UTC(2026, 11, 2, 3, 4, 5)) < formatTS(Date.UTC(2026, 11, 2, 3, 4, 6)))
  for (const bad of [-1, NaN, null, '1', Infinity]) assert.throws(() => formatTS(bad), String(bad))
})

// ---------------------------------------------------------------------------
// 全体の合否（線が本当に止めること。KP-29 の部品側）
// ---------------------------------------------------------------------------
test('合否：全部そろえば合格。どれか 1 つでも崩れると失敗（k6 の終了コード・突き合わせ・失敗の線）', () => {
  const okJudged = judge(readSummary(goodSummary(), { reads: true }).value, { reads: true })
  const okRec = reconcileAll([{ name: 'recipes', created: 3, rowsBefore: 0, rowsAfter: 3 }])
  const good = finalize({ judged: okJudged, reconciled: okRec, k6Exit: 0 })
  assert.equal(good.pass, true)
  assert.deepEqual(good.failures, [])

  // 突き合わせの数を 1 ずらす（KP-29）
  const badRec = reconcileAll([{ name: 'recipes', created: 3, rowsBefore: 0, rowsAfter: 4 }])
  const r1 = finalize({ judged: okJudged, reconciled: badRec, k6Exit: 0 })
  assert.equal(r1.pass, false)
  assert.ok(r1.failures.some((f) => f.includes('二重')), '二重と言う')

  // k6 が 0 以外で終わった・殺された（null）
  for (const code of [1, 99, 107, null, undefined]) {
    const r = finalize({ judged: okJudged, reconciled: okRec, k6Exit: code })
    assert.equal(r.pass, false, `k6 の終了コード ${String(code)}`)
  }
  // 失敗の線が外れた
  const s = goodSummary()
  s.metrics[M.fail5xx] = counter(1)
  const r3 = finalize({ judged: judge(readSummary(s, { reads: true }).value, { reads: true }), reconciled: okRec, k6Exit: 0 })
  assert.equal(r3.pass, false)

  // 見張り・測れていないは、合格のまま運ばれる
  const s4 = goodSummary()
  s4.metrics[M.writeMs] = trend(2000)
  s4.metrics[c429Name('cooks_post')] = counter(100)
  const r4 = finalize({ judged: judge(readSummary(s4, { reads: true }).value, { reads: true }), reconciled: okRec, k6Exit: 0 })
  assert.equal(r4.pass, true)
  assert.equal(r4.watches.length, 1)
  assert.equal(r4.notMeasured, true)
})

// ---------------------------------------------------------------------------
// M1：1 件も送らなくても「合格」になる偽の合格を止める（0 件・空は、自動的に通さない）
// ---------------------------------------------------------------------------
// patch の値が undefined の名前は集計から消す。reads の指定に合わせて読み、必ず読めること（欠けでないこと）を確かめる
function runJudge(patch, opts = { reads: true }) {
  const s = goodSummary()
  for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete s.metrics[k]; else s.metrics[k] = v }
  const r = readSummary(s, opts)
  assert.equal(r.ok, true, `読めること：${JSON.stringify(r)}`)
  return judge(r.value, opts)
}
const trendCount = (count) => ({ type: 'trend', values: { 'p(95)': 0, max: 0, count, min: 0, med: 0 } })

test('M1 judge：書く操作が 0 件なら失敗（ある：1000 件なら合格）', () => {
  assert.equal(runJudge({}).pass, true)
  const r = runJudge({ [M.writes]: counter(0) })
  assert.equal(r.pass, false)
  assert.equal(r.failures.length, 1)
  assert.ok(r.failures[0].includes('書く操作'))
})

test('M1 judge：201 が 3 種類（投稿・作ってみた・コメント）のどれか 0 件なら失敗（1 つずつ 0 にする）', () => {
  for (const k of KEYS201) {
    const r = runJudge({ [c201Name(k)]: counter(0) })
    assert.equal(r.pass, false, `${k} が 0 件`)
    assert.equal(r.failures.length, 1, `${k}：失敗の言い分はちょうど 1 つ`)
    assert.ok(r.failures[0].includes(k), `${k} の名前を言う`)
  }
})

test('M1 judge：読む操作が 0 件なら失敗（reads の台本）。読む操作のない台本（writes）では言わない（対）', () => {
  const zero = { [M.readMs]: trendCount(0) }
  const r = runJudge(zero)
  assert.equal(r.pass, false)
  assert.equal(r.failures.length, 1)
  assert.ok(r.failures[0].includes('読む操作'))
  // 読めた値の形：読む操作の回数
  assert.equal(readSummary(goodSummary(), { reads: true }).value.readCount, 10)
  assert.equal(readSummary(without(M.readMs), { reads: false }).value.readCount, null)
  // 対：読む操作のない台本は、読む時間がなくても、読む操作の失敗は出ない
  assert.equal(runJudge({ [M.readMs]: undefined }, { reads: false }).pass, true)
})

test('M1 judge：k6 の反復の例外（perf_iter_error）が 1 件でもあれば失敗。集計から欠けたら止まる', () => {
  const r = runJudge({ [M.iterError]: counter(1) })
  assert.equal(r.pass, false)
  assert.equal(r.failures.length, 1)
  assert.ok(r.failures[0].includes('例外'))
  assert.equal(readSummary(without(M.iterError), { reads: true }).ok, false)
})

test('M1 judge：healthz の測った回数（Trend の count）が 0 なら失敗。欠けたら止まる', () => {
  const r = runJudge({ [M.healthMs]: trendCount(0), [M.healthOk]: counter(440) })
  assert.equal(r.pass, false)
  assert.ok(r.failures.some((f) => f.includes('healthz')))
  assert.equal(readSummary(withMetric(M.healthMs, { type: 'trend', values: { 'p(95)': 1, max: 1 } }), { reads: true }).ok, false)
})

test('M1 台本のまちがいで全部の反復が例外になった集計（1 件も送っていない）は、healthz だけ 200 でも「失敗」', () => {
  // 例外が全反復で起き、書く・読む・201 が全部 0、healthz だけ 200 が 440 回
  const nothing = {
    [M.writes]: counter(0), [M.iterError]: counter(5000), [M.readMs]: trendCount(0), [M.writeMs]: trendCount(0),
  }
  for (const k of KEYS201) nothing[c201Name(k)] = counter(0)
  const j = runJudge(nothing)
  assert.equal(j.pass, false)
  // 失敗の言い分：例外・書く 0・読む 0・201 が 3 種類 0 ＝ちょうど 6
  assert.equal(j.failures.length, 6, j.failures.join(' ／ '))
  // 突き合わせは (0,0) で「合う」のまま（突き合わせとしては正しい）。それでも全体は、judge の失敗で止まる
  assert.deepEqual(reconcile(0, 0), { ok: true, verdict: 'match' })
  const rec = reconcileAll([{ name: 'recipes', created: 0, rowsBefore: 5, rowsAfter: 5 }])
  assert.equal(rec.ok, true)
  assert.equal(finalize({ judged: j, reconciled: rec, k6Exit: 0 }).pass, false)
  // k6 が 0 で終わり、突き合わせが合っても、judge が先に失敗にする（k6 は反復の例外では 0 以外で終わらない）
  const f = finalize({ judged: j, reconciled: rec, k6Exit: 0 })
  assert.ok(f.failures.length >= 6)
})

test('M1 finalize：突き合わせが 1 件もない（空）は、合ったことにしない。k6 の時間切れの印は失敗に入る', () => {
  const okJudged = judge(readSummary(goodSummary(), { reads: true }).value, { reads: true })
  const r = finalize({ judged: okJudged, reconciled: { ok: true, results: [] }, k6Exit: 0 })
  assert.equal(r.pass, false)
  assert.ok(r.failures.some((f) => f.includes('突き合わせ')))
  const okRec = reconcileAll([{ name: 'recipes', created: 3, rowsBefore: 0, rowsAfter: 3 }])
  const t = finalize({ judged: okJudged, reconciled: okRec, k6Exit: null, k6Note: 'k6 が 920 秒の時間切れで止めました' })
  assert.equal(t.pass, false)
  assert.ok(t.failures.some((f) => f.includes('時間切れ')))
  // 対：印がなく k6 が 0 なら合格
  assert.equal(finalize({ judged: okJudged, reconciled: okRec, k6Exit: 0 }).pass, true)
})

test('M1 checkAtLeastOne：準備の行（post_log・write_log）が 0 件なら、ずらしたことにならないので止まる（ある・ない・読めない）', () => {
  assert.equal(checkAtLeastOne('post_log の行', 2000).ok, true)
  assert.equal(checkAtLeastOne('post_log の行', 1).ok, true)
  for (const bad of [0, -1, null, NaN, undefined, '1', 1.5]) {
    const r = checkAtLeastOne('post_log の行', bad)
    assert.equal(r.ok, false, String(bad))
    assert.ok(r.reason.includes('post_log'))
  }
})

// ---------------------------------------------------------------------------
// M2：18090 が使われているかを「つながるか」で調べる（bind だけでは 0.0.0.0・[::] の相手を見逃す）
// ---------------------------------------------------------------------------
test('M2 つながるかの確かめ：調べる先は 127.0.0.1・::1・localhost の 3 つ。つながれば使われている', () => {
  assert.deepEqual(PROBE_HOSTS, ['127.0.0.1', '::1', 'localhost'])
  assert.equal(classifyProbe({ connected: true }).inUse, true)
})

test('M2 つながるかの確かめ：「誰もいない」と確かな拒否（ECONNREFUSED・IPv6 がない）だけが空き。時間切れ・不明は使われている扱い', () => {
  for (const code of ['ECONNREFUSED', 'EADDRNOTAVAIL', 'EAFNOSUPPORT', 'ENETUNREACH', 'ENOTFOUND']) {
    assert.equal(classifyProbe({ connected: false, code }).inUse, false, code)
  }
  for (const code of ['TIMEOUT', 'ETIMEDOUT', 'EACCES', 'ECONNRESET', undefined, '', 'ESOMETHING']) {
    const r = classifyProbe({ connected: false, code })
    assert.equal(r.inUse, true, `${String(code)} は、空きと言い切れないので使われている扱い`)
    assert.ok(r.reason.length > 0)
  }
})

test('M2 自分が起動した子が、healthz が通ったあともまだ生きているか（少し待って 2 回確かめる）', async () => {
  const alive = () => ({ exitCode: null, signalCode: null })
  const noSleep = async () => {}
  assert.equal((await confirmChildAlive(alive(), noSleep, 1000)).ok, true) // ある
  // 最初から終わっている（相手のサーバーが healthz に答えただけ）
  assert.equal((await confirmChildAlive({ exitCode: 1, signalCode: null }, noSleep, 1000)).ok, false)
  assert.equal((await confirmChildAlive({ exitCode: null, signalCode: 'SIGTERM' }, noSleep, 1000)).ok, false)
  // 待っている間に終わった（bind に失敗して少しあとに終わる）
  const dying = alive()
  let waited = null
  const r = await confirmChildAlive(dying, async (ms) => { waited = ms; dying.exitCode = 1 }, 1000)
  assert.equal(r.ok, false)
  assert.equal(waited, 1000, '待ちの長さを渡す')
  assert.ok(r.reason.includes('終了コード 1'))
  // 待つ前に 1 回、待ったあとに 1 回、確かめる（sleep が呼ばれたことの確かめ）
  let slept = 0
  assert.equal((await confirmChildAlive(alive(), async () => { slept++ }, 1000)).ok, true)
  assert.equal(slept, 1)
})

// ---------------------------------------------------------------------------
// S2：時間切れの長さ（段階・人数・k6 全体）
// ---------------------------------------------------------------------------
test('S2 段階：合計は設計書 2 節のとおり（本番 7 分 20 秒＝440 秒・smoke 30 秒）。読めない長さは止まる', () => {
  assert.equal(stagesTotalSeconds(FULL_STAGES), 440)
  assert.equal(stagesTotalSeconds(SMOKE_STAGES), 30)
  assert.equal(stagesTotalSeconds([{ duration: '2m', target: 1 }, { duration: '1m30s', target: 1 }]), 210)
  for (const bad of [[{ duration: '20', target: 1 }], [{ duration: 'x', target: 1 }], [{ duration: '', target: 1 }], [], null]) {
    assert.throws(() => stagesTotalSeconds(bad), JSON.stringify(bad))
  }
})

test('S2 k6 全体の時間切れ：段階の合計＋ setup の見込み（1 人 0.5 秒）＋ 3 分。build は 5 分', () => {
  assert.deepEqual(FULL_USERS, { mixed: 200, writes: 600 })
  assert.equal(SMOKE_USERS, 12)
  assert.equal(BUILD_TIMEOUT_MS, 5 * 60 * 1000)
  assert.equal(k6TimeoutMs({ smoke: true, users: SMOKE_USERS }), (30 + 6 + 180) * 1000)
  assert.equal(k6TimeoutMs({ smoke: false, users: FULL_USERS.mixed }), (440 + 100 + 180) * 1000)
  assert.equal(k6TimeoutMs({ smoke: false, users: FULL_USERS.writes }), (440 + 300 + 180) * 1000)
  for (const bad of [{ smoke: false, users: 0 }, { smoke: false, users: -1 }, { smoke: false, users: NaN }, { smoke: 1, users: 5 }, { users: 5 }, null]) {
    assert.throws(() => k6TimeoutMs(bad), JSON.stringify(bad))
  }
})

// ---------------------------------------------------------------------------
// S4：ふだんの DB（backend/cookshare.db と -wal・-shm）が、実行の前後で変わっていないか（KP-28）
// ---------------------------------------------------------------------------
const present = (name, mtime = '100', size = '4096') => ({ name, state: 'present', mtime, size })
const absent = (name) => ({ name, state: 'absent' })
const unreadable = (name) => ({ name, state: 'unreadable', error: 'EPERM' })

test('S4 DB の前後の比べ：同じなら通る（ある）。ファイルがないまま（absent→absent）も通る', () => {
  assert.deepEqual(compareSnapshots([present('cookshare.db'), absent('cookshare.db-wal')], [present('cookshare.db'), absent('cookshare.db-wal')]), { ok: true, problems: [] })
  assert.equal(compareSnapshots([absent('a')], [absent('a')]).ok, true)
})

test('S4 DB の前後の比べ：更新時刻・大きさの変化・現れた・消えたは失敗。「読めない」は「ない」と分けて、これも失敗', () => {
  const cases = [
    ['更新時刻が変わった', [present('db', '100')], [present('db', '101')]],
    ['大きさが変わった', [present('db', '100', '4096')], [present('db', '100', '8192')]],
    ['なかった -wal が現れた', [absent('db-wal')], [present('db-wal')]],
    ['あったファイルが消えた', [present('db')], [absent('db')]],
    ['前に読めなかった', [unreadable('db')], [unreadable('db')]],
    ['あとで読めなかった', [present('db')], [unreadable('db')]],
    ['ないものが読めなくなった', [absent('db')], [unreadable('db')]],
  ]
  for (const [name, before, after] of cases) {
    const r = compareSnapshots(before, after)
    assert.equal(r.ok, false, name)
    assert.ok(r.problems.length >= 1 && r.problems[0].includes('db'), `${name}：どのファイルかを言う`)
  }
  // 「ない」と「読めない」は言い分ける
  assert.ok(compareSnapshots([unreadable('db')], [unreadable('db')]).problems[0].includes('読めません'))
  assert.ok(compareSnapshots([present('db')], [absent('db')]).problems[0].includes('なくなりました'))
  // 1 つだけ変わったら、変わったものだけを言う（ちょうど 1 つ）
  const one = compareSnapshots([present('db', '1'), present('db-wal', '1')], [present('db', '1'), present('db-wal', '2')])
  assert.equal(one.problems.length, 1)
  // 前後で一覧の形がちがう・空は止まる（黙って通さない）
  assert.throws(() => compareSnapshots([present('a')], [present('b')]))
  assert.throws(() => compareSnapshots([present('a')], []))
  assert.throws(() => compareSnapshots([], []))
})
