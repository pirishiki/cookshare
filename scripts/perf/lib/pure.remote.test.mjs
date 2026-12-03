// 負荷テストの「本物の EC2 に短く流す（remote）」の純粋な部品のテスト（docs/performance-test.md の 11 節・KP-37〜KP-48）。
// 実行：node --test scripts/perf/lib/
// 方針は pure.test.mjs と同じ（checklist-before-writing.md 共通の手順 3）：
//   - 悪い例は表にして 1 行ずつ流し、どの行で落ちたか分かる名前を付ける。理由（reason）が空でないことも見る
//   - 「ない」を確かめるテストには「ある」の対を付ける。数は「ちょうど」で縛る
//   - 表の行の数そのものを assert する（表が空で、1 回も回らずに通る形を止める）
// この時点では pure.mjs に remote の部品がない：import が失敗して落ちる（落ちるテストを先に）。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TARGET, checkTarget, stagesTotalSeconds,
  checkRemoteTarget, REMOTE, checkRemotePlan, parseRowCounts,
  signupVerdict, remoteUserName, remoteVerdict,
} from './pure.mjs'

const nonEmpty = (s) => typeof s === 'string' && s.length > 0
const GOOD_URL = 'https://d111abc222xyz.cloudfront.net'

// ---------------------------------------------------------------------------
// KP-37・KP-38：本物の向き先の形
// ---------------------------------------------------------------------------
test('KP-37 本物の向き先：https ＋ 英小文字と数字 ＋ .cloudfront.net だけが通る（ある）', () => {
  const good = [
    ['設計書の例', GOOD_URL],
    ['数字だけ 1 字', 'https://1.cloudfront.net'],
    ['英字だけ 1 字', 'https://a.cloudfront.net'],
    ['英数字の長い名前', 'https://e1a2b3c4d5f6g7.cloudfront.net'],
  ]
  assert.equal(good.length, 4)
  for (const [name, url] of good) {
    assert.deepEqual(checkRemoteTarget(url), { ok: true, reason: '' }, name)
  }
})

test('KP-38 本物の向き先：悪い例の表（全部止まり、理由が付く）', () => {
  const bad = [
    ['http', 'http://d111abc222xyz.cloudfront.net'],
    ['後ろに /', `${GOOD_URL}/`],
    ['パスつき', `${GOOD_URL}/api/healthz`],
    ['ポートつき', `${GOOD_URL}:443`],
    ['大文字の名前', 'https://D111ABC222XYZ.cloudfront.net'],
    ['大文字の HTTPS', 'HTTPS://d111abc222xyz.cloudfront.net'],
    ['cloudfront.net の後ろに別のドメイン', 'https://d111abc222xyz.cloudfront.net.example.com'],
    ['名前の側に細工（cloudfront.net.example.com）', 'https://cloudfront.net.example.com'],
    ['@ つき（別のホストへ）', 'https://d111abc222xyz.cloudfront.net@evil.example.com'],
    ['@ が前（ユーザー情報）', 'https://evil.example.com@d111abc222xyz.cloudfront.net'],
    ['別のドメイン', 'https://cookshare.example.com'],
    ['名前が空', 'https://.cloudfront.net'],
    ['点を含む名前（サブドメイン）', 'https://a.b.cloudfront.net'],
    ['ハイフンを含む名前', 'https://d111-abc.cloudfront.net'],
    ['下線を含む名前', 'https://d111_abc.cloudfront.net'],
    ['後ろに改行', `${GOOD_URL}\n`],
    ['前に空白', ` ${GOOD_URL}`],
    ['後ろに空白', `${GOOD_URL} `],
    ['クエリつき', `${GOOD_URL}?x=1`],
    ['手元の測る専用の向き先', TARGET],
    ['空', ''],
    ['null', null],
    ['undefined', undefined],
    ['数', 18090],
    ['配列', [GOOD_URL]],
    ['オブジェクト', { url: GOOD_URL }],
  ]
  assert.equal(bad.length, 26)
  for (const [name, url] of bad) {
    const r = checkRemoteTarget(url)
    assert.equal(r.ok, false, `${name}（${String(url)}）は止まる`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
  }
})

// ---------------------------------------------------------------------------
// KP-39・KP-40：台本の守り（checkTarget の 2 つ目の引数）
// ---------------------------------------------------------------------------
test('KP-39 台本の守り：18090 番／渡された URL とぴったり同じ、は通る（ある）', () => {
  const good = [
    ['18090 番・渡された URL なし', [TARGET, undefined]],
    ['18090 番・渡された URL あり', [TARGET, GOOD_URL]],
    ['18090 番・渡された URL の形が悪くても 18090 番は今までどおり通る', [TARGET, 'http://evil.example.com']],
    ['渡された URL とぴったり同じ', [GOOD_URL, GOOD_URL]],
    ['別の形の正しい URL とぴったり同じ', ['https://1.cloudfront.net', 'https://1.cloudfront.net']],
  ]
  assert.equal(good.length, 5)
  for (const [name, [url, remote]] of good) {
    assert.deepEqual(checkTarget(url, remote), { ok: true, reason: '' }, name)
  }
})

test('KP-40 台本の守り：悪い例の表（全部止まり、理由が付く。1 件も送らない）', () => {
  const bad = [
    ['渡された URL がないのに向き先が CloudFront（引数なし）', [GOOD_URL, undefined]],
    ['渡された URL がないのに向き先が CloudFront（null）', [GOOD_URL, null]],
    ['渡された URL がないのに向き先が CloudFront（空）', [GOOD_URL, '']],
    ['渡された URL と 1 字ちがう（末尾の字）', ['https://d111abc222xyy.cloudfront.net', GOOD_URL]],
    ['渡された URL と 1 字ちがう（先頭の字）', ['https://e111abc222xyz.cloudfront.net', GOOD_URL]],
    ['渡された URL より 1 字長い', ['https://d111abc222xyz1.cloudfront.net', GOOD_URL]],
    ['渡された URL と後ろの / だけちがう', [`${GOOD_URL}/`, GOOD_URL]],
    ['渡された URL の形が悪い（http）。向き先も同じ文字', ['http://d111abc222xyz.cloudfront.net', 'http://d111abc222xyz.cloudfront.net']],
    ['渡された URL の形が悪い（後ろに /）。向き先も同じ文字', [`${GOOD_URL}/`, `${GOOD_URL}/`]],
    ['渡された URL の形が悪い（大文字）。向き先も同じ文字', ['https://D111.cloudfront.net', 'https://D111.cloudfront.net']],
    ['渡された URL の形が悪い（別のドメイン）。向き先も同じ文字', ['https://cookshare.example.com', 'https://cookshare.example.com']],
    ['渡された URL の形が悪い（空）。向き先も空', ['', '']],
    ['向き先が別のドメインで、渡された URL は正しい', ['https://cookshare.example.com', GOOD_URL]],
    ['向き先が 8080（渡された URL があっても）', ['http://127.0.0.1:8080', GOOD_URL]],
    ['向き先が null', [null, GOOD_URL]],
    ['向き先が undefined', [undefined, GOOD_URL]],
    ['渡された URL が文字でない（数）で、向き先が CloudFront', [GOOD_URL, 18090]],
  ]
  assert.equal(bad.length, 17)
  for (const [name, [url, remote]] of bad) {
    const r = checkTarget(url, remote)
    assert.equal(r.ok, false, `${name}は止まる`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
  }
})

test('KP-40 対：渡さない今までの呼び方の結果は変わらない（1 つ目の引数だけ・undefined を渡す、が同じ）', () => {
  const urls = [TARGET, 'http://127.0.0.1:8080', GOOD_URL, 'http://127.0.0.1:18090x', '', null, undefined, 18090]
  assert.equal(urls.length, 8)
  for (const u of urls) {
    assert.deepEqual(checkTarget(u), checkTarget(u, undefined), `${String(u)}：引数 1 つと undefined が同じ`)
  }
  // 今までの結果（ある・ない）がそのまま
  assert.deepEqual(checkTarget(TARGET), { ok: true, reason: '' })
  assert.equal(checkTarget(GOOD_URL).ok, false)
  assert.ok(nonEmpty(checkTarget(GOOD_URL).reason))
})

// ---------------------------------------------------------------------------
// KP-46：人数の決まり
// ---------------------------------------------------------------------------
test('KP-46 人数の決まり：REMOTE は設計書 11 節の R2・R3 のとおり（ちょうど）で、通る（ある）', () => {
  assert.equal(REMOTE.users, 15)
  assert.equal(REMOTE.keepForPeople, 5)
  assert.equal(REMOTE.signupLimit, 20)
  assert.deepEqual(REMOTE.stages, [
    { duration: '20s', target: 5 }, { duration: '1m', target: 5 },
    { duration: '20s', target: 10 }, { duration: '1m', target: 10 },
    { duration: '20s', target: 14 }, { duration: '1m', target: 14 },
    { duration: '20s', target: 0 },
  ])
  assert.equal(stagesTotalSeconds(REMOTE.stages), 260) // 4 分 20 秒
  assert.deepEqual(checkRemotePlan(REMOTE), { ok: true, reason: '' })
  // 15 ＋ 5 ＝ 20 ちょうどは通る（境目の「ある」）
  assert.equal(REMOTE.users + REMOTE.keepForPeople, REMOTE.signupLimit)
  // 仮想の利用者の最大は users − 1（15 人目は healthz 専用）
  assert.equal(Math.max(...REMOTE.stages.map((s) => s.target)), REMOTE.users - 1)
})

test('KP-46 人数の決まり：別の正しい計画も通る（定数だけを見ていない対）', () => {
  const plan = { users: 10, keepForPeople: 5, signupLimit: 20, stages: [{ duration: '10s', target: 9 }, { duration: '10s', target: 0 }] }
  assert.deepEqual(checkRemotePlan(plan), { ok: true, reason: '' })
})

test('KP-46 人数の決まり：悪い例の表（全部止まり、理由が付く）', () => {
  const ok = { ...REMOTE, stages: REMOTE.stages.map((s) => ({ ...s })) }
  const bad = [
    ['登録＋人に空ける数が上限を 1 超える（15＋6）', { ...ok, keepForPeople: 6 }],
    ['登録＋人に空ける数が上限を大きく超える（19＋5）', { ...ok, users: 19, stages: [{ duration: '1m', target: 18 }] }],
    ['上限が小さすぎる（15＋5 ＞ 19）', { ...ok, signupLimit: 19 }],
    ['最大が users − 1 より 1 大きい（15）', { ...ok, stages: [{ duration: '1m', target: 15 }, { duration: '20s', target: 0 }] }],
    ['最大が users − 1 より 1 小さい（13）', { ...ok, stages: [{ duration: '1m', target: 13 }, { duration: '20s', target: 0 }] }],
    ['最大が users − 1 より大きく上（50）', { ...ok, stages: [{ duration: '1m', target: 50 }] }],
    ['人数が 0', { ...ok, users: 0 }],
    ['人数が小数', { ...ok, users: 15.5 }],
    ['人数が負', { ...ok, users: -15 }],
    ['人数が文字', { ...ok, users: '15' }],
    ['人数が NaN', { ...ok, users: NaN }],
    ['人数が undefined', { ...ok, users: undefined }],
    ['人に空ける数が 0', { ...ok, keepForPeople: 0 }],
    ['人に空ける数が小数', { ...ok, keepForPeople: 4.5 }],
    ['人に空ける数が文字', { ...ok, keepForPeople: '5' }],
    ['人に空ける数が null', { ...ok, keepForPeople: null }],
    ['上限が 0', { ...ok, signupLimit: 0 }],
    ['上限が小数', { ...ok, signupLimit: 20.5 }],
    ['上限が文字', { ...ok, signupLimit: '20' }],
    ['上限が Infinity', { ...ok, signupLimit: Infinity }],
    ['段階が空', { ...ok, stages: [] }],
    ['段階が配列でない', { ...ok, stages: 'x' }],
    ['段階の target が数でない', { ...ok, stages: [{ duration: '1m', target: '14' }] }],
    ['計画が null', null],
    ['計画が undefined', undefined],
  ]
  assert.equal(bad.length, 25)
  for (const [name, plan] of bad) {
    const r = checkRemotePlan(plan)
    assert.equal(r.ok, false, `${name}は止まる`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
  }
})

// ---------------------------------------------------------------------------
// KP-43・KP-44：行の数の出力の読み取り
// ---------------------------------------------------------------------------
test('KP-43 行の数の出力：recipes=30 cooks=20 comments=10 の形は 3 つの数を読む（ある）', () => {
  const good = [
    ['空白区切り', 'recipes=30 cooks=20 comments=10', { recipes: 30, cooks: 20, comments: 10 }],
    ['末尾の改行', 'recipes=30 cooks=20 comments=10\n', { recipes: 30, cooks: 20, comments: 10 }],
    ['前後の空白と改行', '  \nrecipes=30 cooks=20 comments=10 \n\n', { recipes: 30, cooks: 20, comments: 10 }],
    ['改行区切り', 'recipes=30\ncooks=20\ncomments=10\n', { recipes: 30, cooks: 20, comments: 10 }],
    ['CRLF 区切り', 'recipes=30\r\ncooks=20\r\ncomments=10\r\n', { recipes: 30, cooks: 20, comments: 10 }],
    ['順番がちがう', 'comments=10 recipes=30 cooks=20', { recipes: 30, cooks: 20, comments: 10 }],
    ['空白が複数', 'recipes=30   cooks=20  comments=10', { recipes: 30, cooks: 20, comments: 10 }],
    ['全部 0（0 は正しい数）', 'recipes=0 cooks=0 comments=0', { recipes: 0, cooks: 0, comments: 0 }],
    ['桁が多い', 'recipes=12345 cooks=1 comments=987654', { recipes: 12345, cooks: 1, comments: 987654 }],
  ]
  assert.equal(good.length, 9)
  for (const [name, text, counts] of good) {
    const r = parseRowCounts(text)
    assert.equal(r.ok, true, `${name}：読める`)
    assert.deepEqual(r.counts, counts, `${name}：数はちょうど`)
  }
})

test('KP-44 行の数の出力：悪い例の表（全部 ok:false。理由が付く。0 と読まない）', () => {
  const bad = [
    ['recipes が欠けた', 'cooks=20 comments=10'],
    ['cooks が欠けた', 'recipes=30 comments=10'],
    ['comments が欠けた', 'recipes=30 cooks=20'],
    ['1 つだけ', 'recipes=30'],
    ['同じ名前が 2 回（同じ値）', 'recipes=30 recipes=30 cooks=20 comments=10'],
    ['同じ名前が 2 回（ちがう値）', 'recipes=30 cooks=20 comments=10 cooks=21'],
    ['知らない名前が足されている', 'recipes=30 cooks=20 comments=10 users=5'],
    ['知らない名前が欠けた名前の代わり', 'recipes=30 cooks=20 posts=10'],
    ['名前の大文字', 'Recipes=30 cooks=20 comments=10'],
    ['負の数', 'recipes=-1 cooks=20 comments=10'],
    ['小数', 'recipes=30.5 cooks=20 comments=10'],
    ['指数の形', 'recipes=1e3 cooks=20 comments=10'],
    ['符号つき', 'recipes=+30 cooks=20 comments=10'],
    ['数でない字', 'recipes=abc cooks=20 comments=10'],
    ['数の後ろに字', 'recipes=30x cooks=20 comments=10'],
    ['数が空', 'recipes= cooks=20 comments=10'],
    ['= がない', 'recipes30 cooks=20 comments=10'],
    ['カンマ区切り', 'recipes=30,cooks=20,comments=10'],
    ['余計な行（前）', 'sqlite3: warning\nrecipes=30 cooks=20 comments=10'],
    ['余計な行（後）', 'recipes=30 cooks=20 comments=10\nError: database is locked'],
    ['エラー文だけ', 'Error: unable to open database file'],
    ['空', ''],
    ['空白だけ', '  \n '],
    ['null', null],
    ['undefined', undefined],
    ['数', 30],
    ['配列', ['recipes=30 cooks=20 comments=10']],
    ['オブジェクト', { recipes: 30, cooks: 20, comments: 10 }],
  ]
  assert.equal(bad.length, 28)
  for (const [name, text] of bad) {
    const r = parseRowCounts(text)
    assert.equal(r.ok, false, `${name}は ok:false`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
    // 読めなかった数を、0 の入った counts として返さない（0 と読んで「合う」にしない）
    assert.ok(r.counts === undefined || r.counts === null, `${name}：counts を返さない`)
  }
})

// ---------------------------------------------------------------------------
// KP-42：登録の結果
// ---------------------------------------------------------------------------
test('KP-42 登録の結果：201 は続ける（ある）', () => {
  const r = signupVerdict(201, '', 3)
  assert.equal(r.ok, true)
  assert.equal(r.stop, false)
})

test('KP-42 登録の結果：429 の signup_rate は、登録できた人数と「1 時間」を出して止まる', () => {
  const people = [0, 1, 7, 14]
  assert.equal(people.length, 4)
  for (const n of people) {
    const r = signupVerdict(429, 'signup_rate', n)
    assert.equal(r.ok, false, `登録できた ${n} 人`)
    assert.equal(r.stop, true, `登録できた ${n} 人`)
    assert.ok(r.reason.includes(String(n)), `登録できた人数 ${n} が reason に入る：${r.reason}`)
    assert.ok(r.reason.includes('1 時間'), `「1 時間」が reason に入る：${r.reason}`)
  }
})

test('KP-42 登録の結果：それ以外は ok:false・stop:true で、状態番号が reason に入る', () => {
  const bad = [
    ['409（重なり）', 409, 'conflict'],
    ['500', 500, ''],
    ['503', 503, ''],
    ['0（通信の失敗）', 0, ''],
    ['400', 400, 'invalid'],
    ['429 だが code がちがう', 429, 'rate_limited'],
    ['429 で code がない', 429, ''],
    ['429 で code が undefined', 429, undefined],
    ['200（201 ではない）', 200, ''],
    ['204', 204, ''],
  ]
  assert.equal(bad.length, 10)
  for (const [name, status, code] of bad) {
    const r = signupVerdict(status, code, 2)
    assert.equal(r.ok, false, `${name}：ok:false`)
    assert.equal(r.stop, true, `${name}：stop:true`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
    assert.ok(r.reason.includes(String(status)), `${name}：状態番号が reason に入る：${r.reason}`)
  }
})

// ---------------------------------------------------------------------------
// R2：テスト用の人の名前
// ---------------------------------------------------------------------------
test('R2 人の名前：pr ＋ 英小文字と数字 4 字 ＋ 2 桁の番号（ある）', () => {
  const good = [
    ['ab12', 1, 'prab1201'],
    ['ab12', 9, 'prab1209'],
    ['ab12', 10, 'prab1210'],
    ['ab12', 15, 'prab1215'],
    ['ab12', 99, 'prab1299'],
    ['0000', 1, 'pr000001'],
    ['zzzz', 50, 'przzzz50'],
  ]
  assert.equal(good.length, 7)
  for (const [runId, i, want] of good) {
    assert.equal(remoteUserName(runId, i), want, `${runId}・${i}`)
  }
  // 15 人ぶん、全部ちがう名前になる
  const names = new Set(Array.from({ length: 15 }, (_, k) => remoteUserName('ab12', k + 1)))
  assert.equal(names.size, 15)
  // 実行ごと（runId がちがう）に名前もちがう
  assert.notEqual(remoteUserName('ab12', 1), remoteUserName('ab13', 1))
})

test('R2 人の名前：悪い例の表（runId の形・番号がちがうと throw）', () => {
  const bad = [
    ['runId が 3 字', 'ab1', 1],
    ['runId が 5 字', 'ab123', 1],
    ['runId が空', '', 1],
    ['runId に大文字', 'AB12', 1],
    ['runId に記号', 'ab-1', 1],
    ['runId に空白', 'ab 1', 1],
    ['runId が数（1234）', 1234, 1],
    ['runId が null', null, 1],
    ['runId が undefined', undefined, 1],
    ['番号が 0', 'ab12', 0],
    ['番号が 100', 'ab12', 100],
    ['番号が負', 'ab12', -1],
    ['番号が小数', 'ab12', 1.5],
    ['番号が文字', 'ab12', '1'],
    ['番号が NaN', 'ab12', NaN],
    ['番号が null', 'ab12', null],
    ['番号が undefined', 'ab12', undefined],
  ]
  assert.equal(bad.length, 17)
  for (const [name, runId, i] of bad) {
    assert.throws(() => remoteUserName(runId, i), `${name}は throw`)
  }
})

// ---------------------------------------------------------------------------
// R5・KP-45・KP-48：突き合わせの合否
// ---------------------------------------------------------------------------
const counts = (recipes, cooks, comments) => ({ ok: true, counts: { recipes, cooks, comments } })
const unreadable = { ok: false, reason: '行の数が読めません' }
const PASSED = { pass: true, failures: [], watches: [], notMeasured: false, notMeasuredReason: '', c429: {}, c429Total: 0 }
const created = (recipes, cooks, comments) => ({ recipes, cooks, comments })

test('R5 突き合わせ：増えた数が 201 の数とちょうど同じなら合格（ある）', () => {
  const r = remoteVerdict({ judged: PASSED, before: counts(30, 20, 10), after: counts(33, 24, 11), created201: created(3, 4, 1) })
  assert.deepEqual(r, { ok: true, failures: [] })
})

test('R5 突き合わせ：1 つの道が 0＝0 でも、ほかの道が 1 以上なら通る（全部 0 のときだけ失敗の対）', () => {
  const r = remoteVerdict({ judged: PASSED, before: counts(30, 20, 10), after: counts(30, 22, 11), created201: created(0, 2, 1) })
  assert.deepEqual(r, { ok: true, failures: [] })
})

test('KP-45 突き合わせ：数えられなかった（before か after が ok:false）は失敗（合格にしない）', () => {
  const rows = [
    ['before が読めない', unreadable, counts(33, 24, 11)],
    ['after が読めない', counts(30, 20, 10), unreadable],
    ['どちらも読めない', unreadable, unreadable],
  ]
  assert.equal(rows.length, 3)
  for (const [name, before, after] of rows) {
    const r = remoteVerdict({ judged: PASSED, before, after, created201: created(3, 4, 1) })
    assert.equal(r.ok, false, `${name}は失敗`)
    assert.ok(Array.isArray(r.failures) && r.failures.length >= 1, `${name}：失敗の理由が付く`)
    assert.ok(r.failures.every(nonEmpty), `${name}：理由は空でない字`)
    assert.ok(r.failures.some((f) => f.includes('数えられなかった')), `${name}：「数えられなかった」が入る：${r.failures.join(' / ')}`)
  }
})

test('R5 突き合わせ：ずれる表（多い＝二重・少ない＝消えた が分かる字を入れる）', () => {
  const rows = [
    ['投稿が 1 多い（二重）', counts(30, 20, 10), counts(34, 24, 11), created(3, 4, 1), '二重'],
    ['作ってみたが 1 多い（二重）', counts(30, 20, 10), counts(33, 25, 11), created(3, 4, 1), '二重'],
    ['コメントが 1 多い（二重）', counts(30, 20, 10), counts(33, 24, 12), created(3, 4, 1), '二重'],
    ['投稿が 1 少ない（消えた）', counts(30, 20, 10), counts(32, 24, 11), created(3, 4, 1), '消えた'],
    ['作ってみたが 1 少ない（消えた）', counts(30, 20, 10), counts(33, 23, 11), created(3, 4, 1), '消えた'],
    ['コメントが 1 少ない（消えた・0 に）', counts(30, 20, 10), counts(33, 24, 10), created(3, 4, 1), '消えた'],
    ['行が減った（before より after が少ない）', counts(30, 20, 10), counts(29, 24, 11), created(3, 4, 1), '消えた'],
  ]
  assert.equal(rows.length, 7)
  for (const [name, before, after, c201, word] of rows) {
    const r = remoteVerdict({ judged: PASSED, before, after, created201: c201 })
    assert.equal(r.ok, false, `${name}は失敗`)
    assert.ok(r.failures.length >= 1 && r.failures.every(nonEmpty), `${name}：理由が付く`)
    assert.ok(r.failures.some((f) => f.includes(word)), `${name}：「${word}」が入る：${r.failures.join(' / ')}`)
    const other = word === '二重' ? '消えた' : '二重'
    assert.ok(!r.failures.some((f) => f.includes(other)), `${name}：「${other}」とは言わない：${r.failures.join(' / ')}`)
  }
})

test('R5 突き合わせ：二重と消えたが別の道で同時に起きたら、両方の失敗を出す', () => {
  const r = remoteVerdict({ judged: PASSED, before: counts(30, 20, 10), after: counts(34, 23, 11), created201: created(3, 4, 1) })
  assert.equal(r.ok, false)
  assert.ok(r.failures.some((f) => f.includes('二重')))
  assert.ok(r.failures.some((f) => f.includes('消えた')))
})

test('KP-48 突き合わせ：全部 0＝0（1 件も送らずに終わった）は失敗（測れていない）', () => {
  const r = remoteVerdict({ judged: PASSED, before: counts(30, 20, 10), after: counts(30, 20, 10), created201: created(0, 0, 0) })
  assert.equal(r.ok, false)
  assert.ok(r.failures.length >= 1 && r.failures.every(nonEmpty), `理由が付く：${r.failures.join(' / ')}`)
})

test('R5 突き合わせ：既存の合否（judged）が失敗なら、突き合わせが合っていても失敗で、その理由を引き継ぐ', () => {
  const failedJudged = { ...PASSED, pass: false, failures: ['5xx の返事が 2 件（0 件でなければ失敗）'] }
  const r = remoteVerdict({ judged: failedJudged, before: counts(30, 20, 10), after: counts(33, 24, 11), created201: created(3, 4, 1) })
  assert.equal(r.ok, false)
  assert.ok(r.failures.includes('5xx の返事が 2 件（0 件でなければ失敗）'), `既存の理由が残る：${r.failures.join(' / ')}`)
  // 対：突き合わせも合わないときは、両方の理由が並ぶ
  const both = remoteVerdict({ judged: failedJudged, before: counts(30, 20, 10), after: counts(34, 24, 11), created201: created(3, 4, 1) })
  assert.equal(both.ok, false)
  assert.ok(both.failures.includes('5xx の返事が 2 件（0 件でなければ失敗）'))
  assert.ok(both.failures.some((f) => f.includes('二重')))
})
