// 負荷テストの remote の、実行役（run.mjs）と台本が使う「さらに純粋な部品」のテスト（docs/performance-test.md の 11 節・KP-41・KP-47・KP-49 ほか）。
// 実行：node --test scripts/perf/lib/
// pure.remote.test.mjs（設計書から別の担当が書いたテスト）には足さず、実装の側で足した部品はここに書く。
// 方針は pure.test.mjs と同じ（checklist-before-writing.md 共通の手順 3）：
//   - 悪い例は表にして 1 行ずつ流し、どの行で落ちたか分かる名前を付ける。理由（reason）が空でないことも見る
//   - 「ない」を確かめるテストには「ある」の対を付ける。表の行の数そのものを assert する（表が空で通る形を止める）
// 先に書いて、pure.mjs に部品がない間は import が失敗して落ちる（落ちるテストを先に）。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  hasTokenShape,
  parseArgs, parseEdgeUrl, parseInstanceId, checkRecipeData, checkRemotePeople,
  classifyInvocationStatus, ROW_COUNT_COMMAND, checkNoLeaks, withoutSetupData, k6TimeoutMs, REMOTE,
} from './pure.mjs'

const nonEmpty = (s) => typeof s === 'string' && s.length > 0
const GOOD_URL = 'https://d111abc222xyz.cloudfront.net'

// ---------------------------------------------------------------------------
// KP-47：引数の読み取り
// ---------------------------------------------------------------------------
test('KP-47 引数：今までの組み合わせの結果は変わらない（ある）', () => {
  const good = [
    ['なし：2 本とも', [], { ok: true, remote: false, smoke: false, scripts: ['mixed', 'writes'] }],
    ['mixed', ['mixed'], { ok: true, remote: false, smoke: false, scripts: ['mixed'] }],
    ['writes', ['writes'], { ok: true, remote: false, smoke: false, scripts: ['writes'] }],
    ['smoke：2 本とも', ['smoke'], { ok: true, remote: false, smoke: true, scripts: ['mixed', 'writes'] }],
    ['smoke mixed', ['smoke', 'mixed'], { ok: true, remote: false, smoke: true, scripts: ['mixed'] }],
    ['smoke writes', ['smoke', 'writes'], { ok: true, remote: false, smoke: true, scripts: ['writes'] }],
    ['remote だけ', ['remote'], { ok: true, remote: true, smoke: false, scripts: ['mixed'] }],
  ]
  assert.equal(good.length, 7)
  for (const [name, args, want] of good) {
    assert.deepEqual(parseArgs(args), want, name)
  }
})

test('KP-47 引数：悪い例の表（全部 ok:false。理由が付く。何も動かさず止まる）', () => {
  const bad = [
    ['remote smoke', ['remote', 'smoke']],
    ['remote mixed', ['remote', 'mixed']],
    ['remote writes', ['remote', 'writes']],
    ['remote remote', ['remote', 'remote']],
    ['remote と知らない語', ['remote', 'x']],
    ['remote と空の語', ['remote', '']],
    ['smoke remote（順番を変えても止まる）', ['smoke', 'remote']],
    ['mixed remote', ['mixed', 'remote']],
    ['writes remote', ['writes', 'remote']],
    ['知らない語', ['x']],
    ['空の語', ['']],
    ['大文字の Remote', ['Remote']],
    ['大文字の REMOTE', ['REMOTE']],
    ['mixed writes（今までも止まる）', ['mixed', 'writes']],
    ['smoke smoke', ['smoke', 'smoke']],
    ['smoke と知らない語', ['smoke', 'x']],
    ['3 つ', ['smoke', 'mixed', 'writes']],
    ['remote を 3 つの中に', ['smoke', 'mixed', 'remote']],
    ['配列でない（文字）', 'remote'],
    ['配列でない（undefined）', undefined],
    ['配列でない（null）', null],
  ]
  assert.equal(bad.length, 21)
  for (const [name, args] of bad) {
    const r = parseArgs(args)
    assert.equal(r.ok, false, `${name}は止まる`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
  }
})

// ---------------------------------------------------------------------------
// KP-41：SSM から読んだ URL
// ---------------------------------------------------------------------------
test('KP-41 SSM の URL：正しい形（末尾の改行 1 つだけは取る）は通る（ある）', () => {
  const good = [
    ['そのまま', GOOD_URL],
    ['末尾に改行 1 つ（aws の出力）', `${GOOD_URL}\n`],
    ['末尾に CRLF 1 つ（Windows の出力）', `${GOOD_URL}\r\n`],
  ]
  assert.equal(good.length, 3)
  for (const [name, raw] of good) {
    assert.deepEqual(parseEdgeUrl(raw), { ok: true, url: GOOD_URL, reason: '' }, name)
  }
})

test('KP-41 SSM の URL：悪い例の表（全部 ok:false。理由が付く。url を返さない）', () => {
  const bad = [
    ['読めない（null）', null],
    ['読めない（undefined）', undefined],
    ['読めない（数）', 123],
    ['読めない（配列）', [GOOD_URL]],
    ['空', ''],
    ['改行だけ', '\n'],
    ['CRLF だけ', '\r\n'],
    ['空白だけ', '   '],
    ['前に空白', ` ${GOOD_URL}\n`],
    ['後ろに空白', `${GOOD_URL} \n`],
    ['後ろに空白（改行なし）', `${GOOD_URL} `],
    ['後ろに改行 2 つ', `${GOOD_URL}\n\n`],
    ['後ろに改行と空白', `${GOOD_URL}\n `],
    ['前に改行', `\n${GOOD_URL}`],
    ['後ろにタブ', `${GOOD_URL}\t`],
    ['後ろに CR だけ', `${GOOD_URL}\r`],
    ['真ん中に改行', `x\n${GOOD_URL}`],
    ['http', 'http://d111abc222xyz.cloudfront.net\n'],
    ['後ろに /', `${GOOD_URL}/\n`],
    ['パスつき', `${GOOD_URL}/api\n`],
    ['大文字', 'https://D111ABC222XYZ.cloudfront.net\n'],
    ['別のドメイン', 'https://cookshare.example.com\n'],
    ['aws のエラー文', 'An error occurred (ParameterNotFound) when calling the GetParameter operation'],
    ['None（aws の text 出力で値がないとき）', 'None\n'],
  ]
  assert.equal(bad.length, 24)
  for (const [name, raw] of bad) {
    const r = parseEdgeUrl(raw)
    assert.equal(r.ok, false, `${name}は止まる`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
    assert.equal(r.url, undefined, `${name}：url を返さない`)
  }
})

// ---------------------------------------------------------------------------
// R5：SSM から読んだ EC2 の番号（命令に埋めるので、形を厳しく見る）
// ---------------------------------------------------------------------------
test('R5 EC2 の番号：i- ＋ 16 進（8 字か 17 字）は通る（ある）', () => {
  const good = [
    ['17 字', 'i-0123456789abcdef0', 'i-0123456789abcdef0'],
    ['8 字（古い形）', 'i-0123abcd', 'i-0123abcd'],
    ['末尾の改行', 'i-0123456789abcdef0\n', 'i-0123456789abcdef0'],
    ['末尾の CRLF', 'i-0123abcd\r\n', 'i-0123abcd'],
  ]
  assert.equal(good.length, 4)
  for (const [name, raw, id] of good) {
    assert.deepEqual(parseInstanceId(raw), { ok: true, id, reason: '' }, name)
  }
})

test('R5 EC2 の番号：悪い例の表（全部 ok:false。命令に混ぜられる字も止まる）', () => {
  const bad = [
    ['null', null],
    ['undefined', undefined],
    ['数', 1234],
    ['空', ''],
    ['改行だけ', '\n'],
    ['i- だけ', 'i-'],
    ['大文字の I', 'I-0123abcd'],
    ['16 進の大文字', 'i-0123ABCD'],
    ['16 進でない字', 'i-0123abcg'],
    ['7 字', 'i-0123abc'],
    ['9 字', 'i-0123abcde'],
    ['16 字', 'i-0123456789abcdef'],
    ['18 字', 'i-0123456789abcdef01'],
    ['前に空白', ' i-0123abcd'],
    ['後ろに空白', 'i-0123abcd '],
    ['改行 2 つ', 'i-0123abcd\n\n'],
    ['後ろに別の命令', 'i-0123abcd; rm -rf /'],
    ['後ろに別の引数', 'i-0123abcd --document-name x'],
    ['前に別の字', 'xi-0123abcd'],
    ['i- がない', '0123abcd'],
    ['None', 'None\n'],
  ]
  assert.equal(bad.length, 21)
  for (const [name, raw] of bad) {
    const r = parseInstanceId(raw)
    assert.equal(r.ok, false, `${name}は止まる`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
    assert.equal(r.id, undefined, `${name}：id を返さない`)
  }
})

// ---------------------------------------------------------------------------
// KP-49：台本に渡すレシピの番号
// ---------------------------------------------------------------------------
test('KP-49 レシピの番号：正しい形は通る（ある）', () => {
  const good = [
    ['普通', { recipeIds: [10, 11, 12, 13], arrangedIds: [12, 13] }],
    ['1 件ずつ（アレンジ版が親と同じ番号の 1 件）', { recipeIds: [5], arrangedIds: [5] }],
    ['並びは昇順でなくてよい', { recipeIds: [30, 7, 19], arrangedIds: [19] }],
    ['余計な欄は読まない', { recipeIds: [1, 2], arrangedIds: [2], note: 'x' }],
  ]
  assert.equal(good.length, 4)
  for (const [name, data] of good) {
    assert.deepEqual(checkRecipeData(data), { ok: true, reason: '' }, name)
  }
})

test('KP-49 レシピの番号：悪い例の表（全部止まる。理由が付く。1 件も送らない）', () => {
  const bad = [
    ['全体が null', null],
    ['全体が配列', [1, 2]],
    ['全体が文字', 'x'],
    ['全体が undefined', undefined],
    ['空のオブジェクト', {}],
    ['一覧が空', { recipeIds: [], arrangedIds: [] }],
    ['レシピの一覧だけ空', { recipeIds: [], arrangedIds: [1] }],
    ['アレンジ版が 0 件', { recipeIds: [1, 2, 3], arrangedIds: [] }],
    ['アレンジ版の欄がない', { recipeIds: [1, 2, 3] }],
    ['レシピの欄がない', { arrangedIds: [1] }],
    ['一覧が配列でない（レシピ）', { recipeIds: '1,2,3', arrangedIds: [1] }],
    ['一覧が配列でない（アレンジ）', { recipeIds: [1, 2, 3], arrangedIds: 1 }],
    ['数でない（文字の数）', { recipeIds: [1, '2', 3], arrangedIds: [1] }],
    ['数でない（null）', { recipeIds: [1, null, 3], arrangedIds: [1] }],
    ['数でない（NaN）', { recipeIds: [1, NaN, 3], arrangedIds: [1] }],
    ['数でない（Infinity）', { recipeIds: [1, Infinity], arrangedIds: [1] }],
    ['小数', { recipeIds: [1, 2.5], arrangedIds: [1] }],
    ['0', { recipeIds: [0, 1], arrangedIds: [1] }],
    ['負', { recipeIds: [-1, 1], arrangedIds: [1] }],
    ['アレンジの側が数でない', { recipeIds: [1, 2], arrangedIds: ['2'] }],
    ['レシピの番号が同じ番号 2 回', { recipeIds: [1, 2, 2], arrangedIds: [1] }],
    ['アレンジの番号が同じ番号 2 回', { recipeIds: [1, 2, 3], arrangedIds: [2, 2] }],
    ['アレンジ版がレシピの一覧にない番号', { recipeIds: [1, 2, 3], arrangedIds: [4] }],
  ]
  assert.equal(bad.length, 23)
  for (const [name, data] of bad) {
    const r = checkRecipeData(data)
    assert.equal(r.ok, false, `${name}は止まる`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
  }
})

// ---------------------------------------------------------------------------
// R2：台本に渡す人の一覧
// ---------------------------------------------------------------------------
test('R2 人の一覧：ちょうど n 人・名前が重ならない・欄が全部ある、は通る（ある）', () => {
  const people = [
    { username: 'prab1201', email: 'prab1201@example.com', password: 'x-1' },
    { username: 'prab1202', email: 'prab1202@example.com', password: 'x-2' },
  ]
  assert.deepEqual(checkRemotePeople(people, 2), { ok: true, reason: '' })
})

test('R2 人の一覧：悪い例の表（全部止まる。理由に、パスワードの中身を入れない）', () => {
  const p = (n) => ({ username: `prab12${n}`, email: `prab12${n}@example.com`, password: `secret-${n}` })
  const bad = [
    ['null', null, 2],
    ['配列でない', { 0: p(1) }, 1],
    ['1 人足りない', [p(1)], 2],
    ['1 人多い', [p(1), p(2), p(3)], 2],
    ['空', [], 2],
    ['名前が重なる', [p(1), p(1)], 2],
    ['名前がない', [p(1), { email: 'a@example.com', password: 'x' }], 2],
    ['メールがない', [p(1), { username: 'prab1202', password: 'x' }], 2],
    ['パスワードがない', [p(1), { username: 'prab1202', email: 'a@example.com' }], 2],
    ['パスワードが空', [p(1), { ...p(2), password: '' }], 2],
    ['パスワードが文字でない', [p(1), { ...p(2), password: 123 }], 2],
    ['人が null', [p(1), null], 2],
    ['n が 0', [], 0],
    ['n が小数', [p(1)], 1.5],
  ]
  assert.equal(bad.length, 14)
  for (const [name, list, n] of bad) {
    const r = checkRemotePeople(list, n)
    assert.equal(r.ok, false, `${name}は止まる`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
    assert.ok(!r.reason.includes('secret-'), `${name}：理由にパスワードを入れない：${r.reason}`)
  }
})

// ---------------------------------------------------------------------------
// KP-45：行を数える命令の待ち（状態の値で待つ）
// ---------------------------------------------------------------------------
test('KP-45 命令の状態：待つ・成功・失敗の分け方（ある）', () => {
  const rows = [
    ['Pending', 'wait'], ['InProgress', 'wait'], ['Delayed', 'wait'],
    ['Success', 'success'],
  ]
  assert.equal(rows.length, 4)
  for (const [status, want] of rows) assert.equal(classifyInvocationStatus(status), want, status)
})

test('KP-45 命令の状態：成功以外の終わり・知らない値は全部 failed（成功に倒さない）', () => {
  const bad = [
    'Failed', 'Cancelled', 'Cancelling', 'TimedOut', 'DeliveryTimedOut', 'ExecutionTimedOut', 'Undeliverable',
    'Terminated', 'AccessDenied', 'InvalidPlatform', 'NoInstancesInTag',
    'success', 'SUCCESS', 'Success ', ' Success', 'Succeeded', '', 'None', null, undefined, 1, {},
  ]
  assert.equal(bad.length, 22)
  for (const s of bad) assert.equal(classifyInvocationStatus(s), 'failed', String(s))
})

// ---------------------------------------------------------------------------
// R5：行を数える命令の中身
// ---------------------------------------------------------------------------
test('R5 行を数える命令：読むだけ・サーバーのユーザーで・決めた文のとおり', () => {
  assert.equal(
    ROW_COUNT_COMMAND,
    `sudo -u cookshare sqlite3 -readonly /var/lib/cookshare/cookshare.db "SELECT 'recipes='||(SELECT COUNT(*) FROM recipes)||' cooks='||(SELECT COUNT(*) FROM cooks)||' comments='||(SELECT COUNT(*) FROM comments)"`,
  )
  // 書き換える文（INSERT・UPDATE・DELETE・DROP）を含まない（読むだけ）
  assert.ok(ROW_COUNT_COMMAND.includes('-readonly'))
  for (const w of ['INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER']) {
    assert.ok(!ROW_COUNT_COMMAND.includes(w), `${w} を含まない`)
  }
})

// ---------------------------------------------------------------------------
// k6 の時間切れ（remote は段階を自分で決める。今までの呼び方の結果は変わらない）
// ---------------------------------------------------------------------------
test('k6 の時間切れ：remote の段階（260 秒）＋ 人 15 × 0.5 秒 ＋ 180 秒、と今までの呼び方が変わらないこと', () => {
  assert.equal(k6TimeoutMs({ smoke: false, users: 15, stages: REMOTE.stages }), (260 + 7.5 + 180) * 1000)
  // 今までの呼び方（stages なし）：本番 7 分 20 秒（440 秒）・smoke 30 秒
  assert.equal(k6TimeoutMs({ smoke: false, users: 200 }), (440 + 100 + 180) * 1000)
  assert.equal(k6TimeoutMs({ smoke: true, users: 12 }), (30 + 6 + 180) * 1000)
  // 段階が読めなければ止まる（黙って 0 秒にしない）
  assert.throws(() => k6TimeoutMs({ smoke: false, users: 15, stages: [] }))
  assert.throws(() => k6TimeoutMs({ smoke: false, users: 15, stages: [{ duration: 'x', target: 1 }] }))
})

// ---------------------------------------------------------------------------
// 結果の書き出し：パスワード・URL・番号が混ざっていないか
// ---------------------------------------------------------------------------
test('結果に秘密が混ざっていないか：混ざっていれば止まり、理由に秘密そのものを書かない', () => {
  const secrets = ['Pw1-secret-aaaa', GOOD_URL, 'i-0123456789abcdef0']
  const okText = '結果：合格\n向き先：自分のデプロイの CloudFront'
  assert.deepEqual(checkNoLeaks(okText, secrets), { ok: true, reason: '' }) // ある
  const bad = [
    ['パスワード', `x Pw1-secret-aaaa y`],
    ['URL', `向き先 ${GOOD_URL}`],
    ['EC2 の番号', 'EC2 i-0123456789abcdef0'],
    ['パスワードが JSON の中', JSON.stringify({ a: { b: ['Pw1-secret-aaaa'] } })],
  ]
  assert.equal(bad.length, 4)
  for (const [name, text] of bad) {
    const r = checkNoLeaks(text, secrets)
    assert.equal(r.ok, false, `${name}は止まる`)
    assert.ok(nonEmpty(r.reason), `${name}：理由が付く`)
    for (const s of secrets) assert.ok(!r.reason.includes(s), `${name}：理由に秘密を入れない`)
  }
})

// 2026-12-04（PR 前のレビューの必須 1）：k6 の集計の setup_data に、準備で作った人の札（JWT）が入り、そのまま結果のファイルに書いていた。
// 札は k6 の中で作られ、実行役は値を知らないので、「知っている秘密の一覧」では拾えない。札の形そのもので止める
const FAKE_JWT = ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9', 'eyJzdWIiOiIxMDAwMDAwMDAxIiwiZXhwIjoxfQ', 'c2lnbmF0dXJlLXNpZ25hdHVyZS1zaWc'].join('.')

test('結果に札（JWT の形）が混ざっていれば止まる：知っている秘密の一覧になくても。理由に札そのものを書かない', () => {
  const secrets = ['Pw1-secret-aaaa']
  const bad = [
    ['札がそのまま', `token ${FAKE_JWT}`],
    ['札が JSON の奥', JSON.stringify({ k6Summary: { setup_data: { users: [{ token: FAKE_JWT }] } } })],
    ['Bearer つき', `Authorization: Bearer ${FAKE_JWT}`],
  ]
  assert.equal(bad.length, 3)
  for (const [name, text] of bad) {
    const r = checkNoLeaks(text, secrets)
    assert.equal(r.ok, false, `${name}は止まる`)
    assert.ok(r.reason.includes('札'), `${name}：理由に「札」と書く`)
    assert.ok(!r.reason.includes(FAKE_JWT.slice(0, 20)), `${name}：理由に札を入れない`)
  }
  // 対：札の形でないものは通す（「eyJ」で始まるだけの短い字・点のない字・ふつうの結果）
  for (const ok of ['eyJ', 'eyJhbGciOiJIUzI1NiJ9', '結果：合格 5xx 0 healthz 227/0', 'a.b.c', 'eyJabc.def']) {
    assert.deepEqual(checkNoLeaks(ok, secrets), { ok: true, reason: '' }, ok)
  }
})

test('k6 の集計から、準備の中身（setup_data）を外す：ほかの欄はそのまま。もとの集計は変えない。集計でないものは止まる', () => {
  const data = { metrics: { a: { values: { count: 3 } } }, state: { testRunDurationMs: 1 }, setup_data: { users: [{ token: FAKE_JWT }] } }
  const out = withoutSetupData(data)
  assert.deepEqual(out, { metrics: { a: { values: { count: 3 } } }, state: { testRunDurationMs: 1 } })
  assert.ok('setup_data' in data, 'もとの集計は変えない')
  assert.ok(!JSON.stringify(out).includes(FAKE_JWT))
  // setup_data がない集計はそのまま
  assert.deepEqual(withoutSetupData({ metrics: {} }), { metrics: {} })
  // 集計でないもの（読めなかった・配列・文字）は、黙って通さない
  for (const x of [null, undefined, 'x', 1, []]) assert.throws(() => withoutSetupData(x))
})

test('札の形の確かめ（手元の測定の結果にも使う）：札の形は真・ほかは偽・文字でなければ throw', () => {
  assert.equal(hasTokenShape(`{"x":"${FAKE_JWT}"}`), true)
  for (const ok of ['', 'eyJ', 'a.b.c', 'eyJabc.def', '結果：合格']) assert.equal(hasTokenShape(ok), false, ok)
  for (const x of [null, undefined, 1, {}]) assert.throws(() => hasTokenShape(x))
})

// 部品を作っても、呼ぶ行が消えたら結果に札が残る・転送について行く。呼ぶ行そのものを、ソースを読んで数える
// （k6 の中と、本物の通信は、ここでは動かせないため。行を消すと、このテストが落ちる）
test('結果を書く所は全部、setup_data を外して札の形を確かめる。要求は全部、転送について行かない（ソースの行を数える）', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const run = fs.readFileSync(path.join(here, '..', 'run.mjs'), 'utf8')
  const k6 = fs.readFileSync(path.join(here, 'k6-common.js'), 'utf8')
  const count = (src, re) => (src.match(re) ?? []).length
  // 実行役：k6Summary を書く所は 2 つ（手元・本物）。どちらも withoutSetupData を通す
  assert.equal(count(run, /k6Summary:/g), 2, 'k6Summary を書く所の数（増やしたら、ここも直す）')
  assert.equal(count(run, /k6Summary: data === null \? null : withoutSetupData\(data\)/g), 2)
  // 実行役：結果を書く前の札の形の確かめ（手元は hasTokenShape・本物は checkNoLeaks）
  assert.equal(count(run, /hasTokenShape\(/g), 1)
  assert.equal(count(run, /checkNoLeaks\(/g), 1)
  // 実行役：fetch は全部 redirect: 'manual'
  assert.ok(count(run, /\bfetch\(/g) >= 1)
  assert.equal(count(run, /\bfetch\(/g), count(run, /redirect: 'manual'/g), 'fetch の数と redirect: manual の数')
  // 台本：集計を書く所は withoutSetupData を通す・options に maxRedirects: 0
  assert.equal(count(k6, /JSON\.stringify\(data\)/g), 0, '集計を丸ごと書く行がない')
  assert.equal(count(k6, /JSON\.stringify\(withoutSetupData\(data\)\)/g), 1)
  assert.equal(count(k6, /maxRedirects: 0/g), 1)
})

test('結果に秘密が混ざっていないか：秘密が空・文字でない・文字が文字でないときは throw（空の秘密は全部に当たるので、黙って通さない）', () => {
  assert.throws(() => checkNoLeaks('abc', ['']))
  assert.throws(() => checkNoLeaks('abc', [null]))
  assert.throws(() => checkNoLeaks('abc', 'abc'))
  assert.throws(() => checkNoLeaks(123, ['abc']))
  assert.throws(() => checkNoLeaks('abc', []))
})
