// 3-5 写真（画面）：結果の全マス（docs/photo-design.md の 5.2・5.3）。道具と「実装が守る名前の一覧」は src/testing/photoScenes.ts。
// CLAUDE.md の 4 節の 8（状態を持つ作りは、最初に全マスの表を作り、設計書と 1 マスずつ突き合わせ、表にないマスが落ちるテストにする）。
//  1. 設計書の表の行の番号（PU・PD）と、ここの期待の行が、同じ集まり。期待の文と合図は、設計書のその行に書いてある。
//  2. 軸（結果 × 状況）の直積の各マスを、設計書の行のちょうど 1 つに当てる（rowIdOf。当たらないマスは例外）。ありえないマスは理由つき。
//  3. ありえなくないマスを、1 つずつ画面で実行する。
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { settle, click } from './testing/harness'
import { MSG, isPhotoPut, isPhotoDelete, isDetailGet, type FakeRequest } from './testing/fakeApi'
import { crossProduct, classify, type Row } from './testing/matrixRows'
import {
  T, TITLE, OLD_PHOTO, openPhoto, toPreview, toConfirm, press, button, preview, fileInput, confirmBox, photoImg, sectionAlert, sectionText, has,
  assertNoPhotoMessage, urlOf, switchUser, type PhotoWorld,
} from './testing/photoScenes'

vi.setConfig({ testTimeout: 30000 })
const doc = readFileSync(`${__dirname}/../../docs/photo-design.md`, 'utf8')

/** 設計書の「| PUn | 結果 | この画面 | 離れたあと | 人が変わった | 合図 |」の行：番号 → 5 つの欄 */
function resultRows(prefix: 'PU' | 'PD'): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const line of doc.split(/\r?\n/)) {
    if (!new RegExp(`^\\| ${prefix}\\d+ \\|`).test(line)) continue
    const cells = line.slice(1, -1).split('|').map((c) => c.trim())
    if (cells.length !== 6) throw new Error(`欄が 6 つでない行：${line}`)
    if (out.has(cells[0])) throw new Error(`行 ${cells[0]} が 2 回ある`)
    out.set(cells[0], cells.slice(1))
  }
  if (out.size === 0) throw new Error(`${prefix} の行が設計書にない`)
  return out
}

type Signal = '出す' | '出さない' | '削除の合図'
type Next = 'PS1' | 'PS5' | 'PS6a' | 'PS6b' | 'PS7' | 'PS9' | 'gone' | 'login' | 'none'
type Expect = {
  /** この画面で出る文（null＝何も出さない）と、出る場所（band＝欄の中の帯・flash＝知らせ） */
  here: { text: string; at: 'band' | 'flash' } | null
  next: Next
  /** 離れたあと（同じ人）の知らせ。null＝何も出さない */
  left: string | null
  signal: Signal
  /** 設計書のこの行に、そのまま書いてあるはずの言葉（{題} は肉じゃがに置きかえて比べる） */
  inDoc: string[]
  /** もう一度送るときの番号札：same＝同じ・new＝新しい */
  key?: 'same' | 'new'
}

const REASON = 'この写真には、回転して表示する情報が付いています。向きを直して保存した写真を選んでください'
const D413 = '写真は 2 MB までです。小さくしてから、もう一度選んでください'
const D415 = 'JPEG・PNG・WebP の写真だけ付けられます'
const D409 = 'この番号札は、別のレシピの操作ですでに使われています。もう一度、やり直してください'
const D429 = '短い間に、たくさんの写真が付けられました。しばらくしてから、もう一度付けてください'
const D405 = 'この方法は使えません'

const band = (text: string) => ({ text, at: 'band' as const })
const flash = (text: string) => ({ text, at: 'flash' as const })
const refused = (text: string, next: Next, inDoc: string[], key?: 'same' | 'new'): Expect => ({
  here: band(text), next, left: T.putFailLeft(text), signal: '出さない', inDoc, ...(key ? { key } : {}),
})
const PUT_UNSURE: Expect = { here: band(T.putUnsure), next: 'PS5', left: T.putUnsureLeft, signal: '出す', inDoc: [], key: 'same' }

const PUT_ROWS: Record<string, Expect> = {
  PU1: { here: flash(T.added), next: 'PS1', left: null, signal: '出す', inDoc: [T.added] },
  PU2: { ...PUT_UNSURE, inDoc: ['PU10 と同じ'] },
  PU3: refused(REASON, 'PS6b', ['fields.file', T.putFailLeft('{この画面と同じ理由}')]),
  PU4: refused(D413, 'PS6b', ['413・415', 'detail']),
  PU5: refused(D409, 'PS6a', ['番号札を新しくして', 'detail'], 'new'),
  PU6: refused(D429, 'PS6a', ['429', 'detail'], 'same'),
  PU7: refused(T.notAuthor, 'PS6b', [T.notAuthor]),
  PU8: { here: flash(T.gone), next: 'gone', left: T.putGoneLeft, signal: '削除の合図', inDoc: [T.gone, T.putGoneLeft] },
  PU9: refused(D405, 'PS6a', ['ほかの code つきの 4xx', 'detail']),
  PU10: { ...PUT_UNSURE, inDoc: [T.putUnsure, T.putUnsureLeft] },
  PU11: { here: flash(T.putLogin), next: 'login', left: null, signal: '出さない', inDoc: [T.putLogin] },
  PU12: { ...PUT_UNSURE, inDoc: ['PU10 と同じ'] },
  PU13: { here: null, next: 'none', left: null, signal: '出す', inDoc: ['ignore', '何もしない'] },
}
const DEL_UNSURE: Expect = { here: band(T.delUnsure), next: 'PS9', left: T.delUnsureLeft, signal: '出す', inDoc: [] }
const DEL_ROWS: Record<string, Expect> = {
  PD1: { here: null, next: 'PS1', left: null, signal: '出す', inDoc: ['204', '写真を外し'] },
  PD2: { here: band(T.notAuthor), next: 'PS1', left: T.delFailLeft, signal: '出さない', inDoc: [T.notAuthor, '『{題}』の写真は消せませんでした'] },
  PD3: { here: flash(T.gone), next: 'gone', left: T.delGoneLeft, signal: '削除の合図', inDoc: [T.gone, T.delGoneLeft] },
  PD4: { here: band(T.delFail(D405)), next: 'PS7', left: T.delFailLeft, signal: '出さない', inDoc: [T.delFail('{`detail`}'), 'PD2 と同じ'] },
  PD5: { ...DEL_UNSURE, inDoc: [T.delUnsure, T.delUnsureLeft] },
  PD6: { here: flash(T.loginAgain), next: 'login', left: null, signal: '出さない', inDoc: ['ログイン画面へ'] },
  PD7: { ...DEL_UNSURE, inDoc: ['PD5 と同じ'] },
  PD8: { here: null, next: 'none', left: null, signal: '出す', inDoc: ['何もしない'] },
}

// ---------------------------------------------------------------- 軸
const SITUATIONS = ['here', 'left', 'changed', 'logout'] as const
type Situation = (typeof SITUATIONS)[number]
const PUT_RESULTS = ['201', '200', 'badShape', '400', '413', '415', '409', '429', '403', '404', '405', 'network', '502', '401none', '401relogin'] as const
const DEL_RESULTS = ['204', '403', '404', '405', 'network', '500', '401none', '401relogin'] as const

const PUT_ID: Record<string, string> = {
  '201': 'PU1', '200': 'PU1', badShape: 'PU2', '400': 'PU3', '413': 'PU4', '415': 'PU4', '409': 'PU5', '429': 'PU6',
  '403': 'PU7', '404': 'PU8', '405': 'PU9', network: 'PU10', '502': 'PU10',
}
const DEL_ID: Record<string, string> = { '204': 'PD1', '403': 'PD2', '404': 'PD3', '405': 'PD4', network: 'PD5', '500': 'PD5' }
/** 札切れは、状況で行が決まる（judgeExpiry） */
function rowIdOf(op: 'put' | 'delete', result: string, s: Situation): string {
  const away = s === 'changed' || s === 'logout'
  if (result === '401none') return away ? (op === 'put' ? 'PU13' : 'PD8') : op === 'put' ? 'PU11' : 'PD6'
  if (result === '401relogin') return op === 'put' ? 'PU12' : 'PD7'
  const id = (op === 'put' ? PUT_ID : DEL_ID)[result]
  if (!id) throw new Error(`表にないマス：${op} ${result}`)
  return id
}
// 行の表（classify。除く理由は Row の impossible にだけ書く＝理由の種類と言い回しの検査を通る。2026-11-28、最初のレビュー M3：
// 前は関数 `impossible(c)` で除いていて、「impossible」の欄を字で拾う検査の網から漏れていた）
const rowsOf = (results: readonly string[]): Row[] => [
  {
    name: '入り直した札切れ × 別の人・ログアウト',
    m: { 結果: ['401relogin'], 状況: ['changed', 'logout'] },
    impossible: '定義上ない：「入り直した」は、返事が届く前に同じ人がもう一度ログインした状況なので、別の人に変わった・ログアウトしたままの状況とは両立しない（時点：状況は、返事が届いた時点の人。入り直したは、その時点に同じ人がログインしていること）',
  },
  { name: '流す：入り直した札切れ（この画面・離れたあと）', m: { 結果: ['401relogin'], 状況: ['here', 'left'] } },
  { name: '流す：ほかの結果（どの状況でも）', m: { 結果: results.filter((r) => r !== '401relogin') } },
]
const cellsOf = (results: readonly string[]) =>
  crossProduct({ 結果: results, 状況: SITUATIONS }).map((c) => c as { 結果: string; 状況: Situation })
const runCells = (results: readonly string[]) => {
  const rows = rowsOf(results)
  const r = classify(cellsOf(results), rows, { timed: ['状況'], untimed: ['結果'] }) // 状況＝返事が届く時点の状況
  if (r.unmatched.length || r.multi.length || r.unusedRows.length) throw new Error(`写真の表の行がマスをちょうど 1 回ずつ覆っていない：${JSON.stringify(r)}`)
  return rows.filter((x) => !x.impossible).flatMap((x) => r.byRow.get(x.name)!) as { 結果: string; 状況: Situation }[]
}
const putCells = runCells(PUT_RESULTS)
const delCells = runCells(DEL_RESULTS)

describe('写真の結果の表と、設計書の突き合わせ', () => {
  it.each([
    ['PU' as const, PUT_ROWS],
    ['PD' as const, DEL_ROWS],
  ])('%s の行の番号が設計書と同じで、期待の文と合図が、設計書のその行に書いてある', (prefix, rows) => {
    const table = resultRows(prefix)
    expect([...table.keys()]).toEqual(Object.keys(rows))
    for (const [id, e] of Object.entries(rows)) {
      const cells = table.get(id)!
      const line = cells.join(' | ').replaceAll('{題}', TITLE)
      for (const phrase of e.inDoc) expect(line, `${id} に「${phrase}」`).toContain(phrase.replaceAll('{題}', TITLE))
      expect(cells[4], `${id} の合図`).toBe(e.signal)
    }
  })

  it('軸の直積の全マスが行に当たり、どの行にもマスがある。マスの数はちょうど', () => {
    expect(cellsOf(PUT_RESULTS)).toHaveLength(15 * 4)
    expect(cellsOf(DEL_RESULTS)).toHaveLength(8 * 4)
    expect(putCells).toHaveLength(60 - 2)
    expect(delCells).toHaveLength(32 - 2)
    expect(new Set(putCells.map((c) => rowIdOf('put', c.結果, c.状況)))).toEqual(new Set(Object.keys(PUT_ROWS)))
    expect(new Set(delCells.map((c) => rowIdOf('delete', c.結果, c.状況)))).toEqual(new Set(Object.keys(DEL_ROWS)))
    expect(() => rowIdOf('put', 'teapot', 'here')).toThrow('表にないマス')
  })
})

// ---------------------------------------------------------------- 実行
const NEW_PHOTO = { url: '/photos/new.jpg', width: 1600, height: 1200 }
type Gate = ReturnType<PhotoWorld['api']['hold']>

/** 要求が止まっている間に状況を作り、そのあとで返事を届ける */
async function applySituation(w: PhotoWorld, s: Situation, result: string) {
  if (s === 'left') {
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
  } else if (s === 'changed') {
    await switchUser(w.ctx, w.other, urlOf(w.r1))
    await settle(6)
  } else if (s === 'logout') {
    await w.ctx.openMenu()
    click(w.ctx.get('ログアウト'))
    await settle(10)
  }
  if (result === '401relogin') {
    await w.cs.session.login(w.owner.email, w.owner.password)
    await settle(6)
  }
}
function reply(w: PhotoWorld, gate: Gate, result: string) {
  const err = (status: number, code: string, detail: string, fields?: Record<string, string>) =>
    gate.respond(status, { code, detail, ...(fields ? { fields } : {}) })
  switch (result) {
    case '201':
    case '200':
      w.r1.photo = NEW_PHOTO // サーバーの状態も進める（合図のあとの読み直しが、同じ写真を返す）
      return gate.respond(Number(result), { photo: NEW_PHOTO })
    case 'badShape':
      return gate.respond(201, { photo: { url: 5 } })
    case '204':
      w.r1.photo = null
      return gate.respond(204)
    case '400':
      return err(400, 'invalid', '入力内容に誤りがあります', { file: REASON })
    case '413':
      return err(413, 'payload_too_large', D413)
    case '415':
      return err(415, 'unsupported_media_type', D415)
    case '409':
      return err(409, 'conflict', D409, { idempotencyKey: '番号札が別のレシピで使われています' })
    case '429':
      return err(429, 'rate_limited', D429)
    case '403':
      return err(403, 'forbidden', '自分のレシピだけ変更できます')
    case '404':
      w.api.recipes.splice(w.api.recipes.indexOf(w.r1), 1)
      return err(404, 'not_found', MSG.notFound)
    case '405':
      return err(405, 'method_not_allowed', D405)
    case 'network':
      return gate.fail()
    case '500':
      return err(500, 'internal', MSG.server)
    case '502':
      return err(502, 'bad_gateway', '写真を保存できませんでした')
    case '401none':
      w.api.revokeAllSessions()
      return err(401, 'unauthorized', MSG.unauthorized)
    case '401relogin':
      return err(401, 'unauthorized', MSG.unauthorized)
  }
  throw new Error(`返事の作り方がない：${result}`)
}

/** 合図のあとの「写真だけの読み直し」＝札なしの詳細の GET */
const isReread = (id: number) => (r: FakeRequest) => isDetailGet(id)(r) && !r.headers['authorization']

/** そのマスの期待。PU4 は「返事の detail を出す」行なので、文は返事（413・415）ごとにちがう */
function expectOf(op: 'put' | 'delete', result: string, s: Situation): Expect {
  const e = (op === 'put' ? PUT_ROWS : DEL_ROWS)[rowIdOf(op, result, s)]
  return result === '415' ? refused(D415, 'PS6b', e.inDoc) : e
}

async function assertCell(w: PhotoWorld, op: 'put' | 'delete', gate: Gate, result: string, s: Situation) {
  const id = rowIdOf(op, result, s)
  const e = expectOf(op, result, s)
  await applySituation(w, s, result)
  const listBefore = w.cs.listVersion.n
  const goneBefore = w.cs.gone.n
  const pathBefore = w.ctx.path()
  w.api.clearCalls()
  reply(w, gate, result)
  await settle(12)

  // 合図（どの状況でも、行の合図の欄のとおり。ログアウトの窓の 404 も合図は出す）
  if (e.signal === '出さない') {
    expect(w.cs.listVersion.n, `${id}：一覧の合図は出さない`).toBe(listBefore)
    expect(w.cs.gone.n, `${id}：削除の合図は出さない`).toBe(goneBefore)
  } else if (e.signal === '出す') {
    expect(w.cs.listVersion.n, `${id}：一覧の読み直しの合図`).toBeGreaterThan(listBefore)
    expect(w.cs.gone.n, `${id}：削除の合図は出さない`).toBe(goneBefore)
  } else {
    expect(w.cs.gone.n, `${id}：削除の合図`).toBeGreaterThan(goneBefore)
  }

  if (s === 'changed' || s === 'logout') {
    assertNoPhotoMessage(w.ctx, `${id}（${s}）`)
    expect(preview(w.ctx), `${id}：前の人の選んだ写真が残らない`).toBeNull()
    expect(confirmBox(w.ctx), `${id}：前の人の確認が残らない`).toBeNull()
    return
  }
  if (s === 'left') {
    expect(w.ctx.path(), `${id}：移った先を動かさない`).toBe(pathBefore)
    if (e.left === null) assertNoPhotoMessage(w.ctx, `${id}（離れた）`)
    else expect(has(w.ctx, e.left), `${id}：移った先の一言「${e.left}」`).toBe(true)
    expect(preview(w.ctx), `${id}：移った先に、選んだ写真を混ぜない`).toBeNull()
    expect(sectionAlert(w.ctx), `${id}：移った先の欄に帯を出さない`).toBe('')
    return
  }

  // この画面
  if (e.here === null) assertNoPhotoMessage(w.ctx, id)
  else if (e.here.at === 'band') expect(sectionAlert(w.ctx), `${id}：欄の帯`).toContain(e.here.text.replace(/\s+/g, ''))
  else expect(has(w.ctx, e.here.text), `${id}：知らせ「${e.here.text}」`).toBe(true)

  if (e.signal === '出す') expect(w.api.calls.filter(isReread(w.r1.id)).length, `${id}：写真だけの読み直し`).toBeGreaterThanOrEqual(1)

  if (e.next === 'login') {
    expect(w.ctx.pathname(), `${id}：ログイン画面へ`).toBe('/login')
  } else if (e.next === 'gone') {
    expect(w.ctx.text(), `${id}：見つかりませんでした`).toContain('このレシピは見つかりませんでした')
  } else if (e.next === 'PS1') {
    expect(preview(w.ctx), `${id}：PS1`).toBeNull()
    expect(confirmBox(w.ctx), `${id}：PS1`).toBeNull()
    expect(fileInput(w.ctx), `${id}：PS1 は選べる`).not.toBeNull()
    const url = photoImg(w.ctx)?.getAttribute('src') ?? null
    const want = result === '204' ? null : op === 'put' ? NEW_PHOTO.url : OLD_PHOTO.url
    expect(url, `${id}：出ている写真`).toBe(want)
  } else if (e.next === 'PS5' || e.next === 'PS6a' || e.next === 'PS6b') {
    expect(preview(w.ctx), `${id}：選んだ写真は残る`).not.toBeNull()
    expect(fileInput(w.ctx), `${id}：選び直せる`).not.toBeNull()
    expect(button(w.ctx, T.cancel), `${id}：やめられる`).not.toBeNull()
    expect(button(w.ctx, T.use), `${id}：「この写真にする」ではない`).toBeNull()
    expect(button(w.ctx, T.resend) !== null, `${id}：「もう一度送る」`).toBe(e.next !== 'PS6b')
  } else if (e.next === 'PS7' || e.next === 'PS9') {
    expect(confirmBox(w.ctx), `${id}：確認は開いたまま`).not.toBeNull()
    expect(photoImg(w.ctx)?.getAttribute('src'), `${id}：写真は残る`).toBe(OLD_PHOTO.url)
  }
}

describe('写真を付ける・替える（PUT）の全マス', () => {
  it.each(putCells)('$結果 × $状況', async ({ 結果, 状況 }) => {
    const w = await openPhoto(結果 === '201' ? {} : { photo: OLD_PHOTO })
    await toPreview(w)
    const gate = w.api.hold(isPhotoPut)
    w.api.clearCalls()
    press(w.ctx, T.use)
    await settle(4)
    expect(gate.pending, '要求が本当に止まっている').toBe(1)
    const sent = gate.requests[0]
    const key = sent.headers['idempotency-key']
    expect(key, '番号札つき').toBeTruthy()
    expect(button(w.ctx, T.sending)?.getAttribute('aria-disabled'), '送っている間は押せない').toBe('true')
    await assertCell(w, 'put', gate, 結果, 状況)

    const e = PUT_ROWS[rowIdOf('put', 結果, 状況)]
    if (状況 === 'here' && e.key) {
      if (結果 === '401relogin') await settle(4)
      w.api.clearCalls()
      press(w.ctx, T.resend)
      await settle(10)
      const again = w.api.calls.filter(isPhotoPut)
      expect(again, '送り直しは 1 回').toHaveLength(1)
      if (e.key === 'same') expect(again[0].headers['idempotency-key'], '同じ番号札').toBe(key)
      else expect(again[0].headers['idempotency-key'], '新しい番号札').not.toBe(key)
    }
  })
})

describe('写真を消す（DELETE）の全マス', () => {
  it.each(delCells)('$結果 × $状況', async ({ 結果, 状況 }) => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    await toConfirm(w)
    expect(sectionText(w.ctx)).toContain(T.deleteQuestion.replace(/\s+/g, ''))
    const gate = w.api.hold(isPhotoDelete)
    w.api.clearCalls()
    press(w.ctx, T.confirm)
    await settle(4)
    expect(gate.pending, '要求が本当に止まっている').toBe(1)
    expect(button(w.ctx, T.deleting)?.getAttribute('aria-disabled'), '送っている間は押せない').toBe('true')
    await assertCell(w, 'delete', gate, 結果, 状況)
  })
})
