// 3-4 の画面の手順 9：コメントの一覧の全マスの表（読み方 × 結果 × 状況 × 順番）。表 5。
// 決まりの本体は docs/screen-design-social.md の 2 節「コメントの一覧の全マスの表」「一覧」と、みんなのコツの読み進めの決まり
// （screen-design-stage3.md の 2.1 節「読み進め」「人が変わったとき」。同じ判定 judgeReply を使う）。
// 作りは tips-matrix.test.ts の読み進めの表と同じ：
//  1. 軸の直積を作り、設計書の表の軸と 1 つずつ突き合わせる（設計書に値が増えたら落ちる）。
//  2. 各マスを、行の表のちょうど 1 行に当てる（matrixRows.ts）。
//  3. 「ありえない」の行は理由つき。実行しない。
//  4. 順番の軸の前・あと（書く・消すの成功との重なり）は、手順 11 で「書く」の成功で確かめる行に移した（手順 9 では成功の道がなく、後回しの行だった）。
//     「消す」の成功との重なりは、手順 12 で同じマスを消すの成功でも流す。
//  5. 確かめるマスを、1 つずつ画面で実行する（assertRead）。
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { mountAt, settle, click, isDisabled, controls, type Ctx } from './testing/harness'
import { MSG, isCommentPost, type FakeRequest } from './testing/fakeApi'
import { sectionOf, matrixAxesAfter } from './testing/tipsDoc'
import { crossProduct, classify, type Cell, type Row } from './testing/matrixRows'
import {
  commentsWorld, seedComments, needSection, rowIds, sectionText, byTestId, urlOf, needMore, needReload, isHead, isCont, headIdsNow, CM,
  typeComment, needSubmit,
} from './testing/commentsScenes'
import { COMMENTS_LOAD_FAIL, COMMENTS_RECIPE_GONE } from './socialText'
import { MINE_MORE_FAIL, MINE_RETRY } from './mineText'

vi.setConfig({ testTimeout: 30000 })

const AXES = {
  読み方: ['open', 'more', 'head', 'moreFailHead'],
  結果: ['ok', 'fail', 'expired', 'gone'],
  状況: ['as_is', 'changed', 'overlap', 'left', 'aba', 'during_head', 'login'],
  順番: ['none', 'before', 'after'],
} as const
/** 設計書の表の各値の頭の文字（並びも同じ） */
const HEADS: Record<keyof typeof AXES, readonly string[]> = {
  読み方: ['開く', '続き', '先頭から', '続きの失敗のあとの先頭から'],
  結果: ['成功', '失敗', '札切れ', '404'],
  状況: ['そのまま', '人が変わった', '別の読み直しが重なった', '離れた', 'A→B→A', '読み直し中の続き', '同じ画面のまま別の人がログイン'],
  順番: ['書く／消すの成功なし', '読み直しの返事が成功の前', 'あと'],
}
const OTHERS = ['changed', 'left', 'aba']
const HEAD_KINDS = ['open', 'head', 'moreFailHead']
const ORDERED = ['before', 'after']
// 2026-11-27：「結果が同じ」「順番は別のマスで確かめる」で除いていたマス（札切れ × 書くの成功との順番・人が変わった／離れた／A→B→A × 順番・札切れ、
// 重なった × 続き × 順番・札切れ、読み直し中の続き × 順番・札切れ）は、どれも起きるので確かめる行に移した（assertCombined が流す）。
const ROWS: Row[] = [
  { name: 'そのまま×成功なし', m: { 状況: ['as_is'], 順番: ['none'] } },
  { name: 'そのまま×書くの成功との順番', m: { 状況: ['as_is'], 順番: ORDERED } },
  { name: '人が変わった・離れた・A→B→A', m: { 状況: OTHERS } },
  { name: '重なった×続き', m: { 状況: ['overlap'], 読み方: ['more'] } },
  {
    name: 'ありえない：開く・先頭からの読み込み中に、別の先頭からを重ねる',
    m: { 状況: ['overlap'], 読み方: HEAD_KINDS },
    impossible:
      '押せない：先頭から読んでいる間は「もう一度読む」「先頭から読み直す」を押せない（2 回押しは 1 回）。ほかに先頭からを始める道は、人が変わった（状況の軸）と書く・消すの成功（順番の軸）だけ（時点：この先頭からの読み込みが返る前に、もう 1 本の先頭からを始める操作。返ったあとなら押せるが、それは別の読み込みのマス）（確かめ：「読んでいる間は押せない（aria-disabled）」）',
  },
  { name: '読み直し中の続き', m: { 状況: ['during_head'], 読み方: ['more'] } },
  {
    name: 'ありえない：開く・先頭からの読み込み中に、先頭からを重ねて押す',
    m: { 状況: ['during_head'], 読み方: HEAD_KINDS },
    impossible: '押せない：先頭から読んでいる間は「先頭から読み直す」も押せない。開いた直後の読み込み中は、「もっと見る」も「先頭から読み直す」もまだ出ていない（時点：先頭からの読み込みを待っている間に押す。待つ前・返ったあとに押すのは、ほかのマス）（確かめ：「読んでいる間は押せない（aria-disabled）」・「開いた直後の読み込み中は」）',
  },
  {
    name: 'ありえない：同じ画面のまま別の人がログイン',
    m: { 状況: ['login'] },
    impossible:
      '製品にない道：同じ画面のままログインする道がない（ログインはログイン画面＝別のルートへ移って行うので部品が外れる＝離れた。別のタブとの同期もない）。判定の関数の表（tipsLoadGuard.test.ts）で、念のための守りとして確かめる（時点：読み込みが返る前でもあとでも、同じ画面のままではログインできない）（確かめ：「ログインなしのとき：欄の代わりに」・「別の人なら、引き継がずログイン画面へ」）',
  },
]
const label = (c: Cell) => `${c.読み方}×${c.結果}×${c.状況}×${c.順番}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS, { timed: ['状況', '順番'], untimed: ['読み方', '結果'] }) // 状況＝この読み込みが返る前に起きたこと・順番＝書く・消すの成功との前後
const namesOf = (pred: (r: Row) => boolean) => new Set(ROWS.filter(pred).flatMap((r) => result.byRow.get(r.name)!.map(label)))
const impossible = namesOf((r) => !!r.impossible)
const real = cells.filter((c) => !impossible.has(label(c)))

const doc = readFileSync(`${__dirname}/../../docs/screen-design-social.md`, 'utf8')
const sec2 = sectionOf(doc, '## 2. ')

describe('コメントの一覧の全マスの表：軸と行', () => {
  it('設計書の「コメントの一覧の全マスの表」の軸と、ここの軸が 1 つずつ同じ（名前・並び・値の数・頭の文字）', () => {
    const docAxes = matrixAxesAfter(sec2, 'コメントの一覧の全マスの表')
    expect(Object.keys(docAxes)).toEqual(Object.keys(AXES))
    for (const axis of Object.keys(AXES) as (keyof typeof AXES)[]) {
      expect(docAxes[axis], `軸「${axis}」の値の数`).toHaveLength(AXES[axis].length)
      docAxes[axis].forEach((v, i) => expect(v.startsWith(HEADS[axis][i]), `設計書の「${axis}」の ${i + 1} つ目「${v}」は「${HEADS[axis][i]}」で始まる`).toBe(true))
    }
  })
  it('4 × 4 × 7 × 3 ＝ 336 マス。どのマスもちょうど 1 行に当たる。確かめる 216・ありえない 120（ちょうど）', () => {
    // 確かめる：そのまま 4×4×3＝48・人が変わった／離れた／A→B→A 3×4×4×3＝144・重なった×続き 4×3＝12・読み直し中の続き 4×3＝12 ＝ 216
    // ありえない：重なった・読み直し中 × 開く／先頭から 2×3×4×3＝72・同じ画面のまま別の人がログイン 4×4×3＝48 ＝ 120
    expect(cells).toHaveLength(336)
    expect(result.unmatched.map(label)).toEqual([])
    expect(result.multi).toEqual([])
    expect(result.unusedRows).toEqual([])
    expect(real).toHaveLength(216)
    expect(impossible.size).toBe(120)
  })
})

/** 1 マスを画面で実行する */
async function assertRead(c: Cell) {
  const w = commentsWorld()
  const ids = seedComments(w, 45)
  const r2ids = seedComments(w, 3, w.r2)
  const first20 = ids.slice(-20).reverse()
  const press = (el: HTMLElement | null) => click(el)
  let ctx: Ctx
  // 読み方ごとの前置き。止める要求は、その読み方の最初の 1 本だけ（あとの読み直しは通る）
  let gate: ReturnType<typeof w.api.hold>
  if (c.読み方 === 'open') {
    gate = w.api.hold(isHead)
    ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  } else {
    ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    expect(rowIds(ctx), '前提：最初の 20 件が出ている').toEqual(first20)
    if (c.読み方 === 'head') {
      // 先頭からの読み直しが「読み進めた分を閉じる」ことが見えるよう、先に 40 件まで読み進めておく
      press(needMore(ctx))
      await settle(6)
      expect(rowIds(ctx)).toHaveLength(40)
    } else if (c.読み方 === 'moreFailHead') {
      w.api.networkDown(isCont)
      press(needMore(ctx))
      await settle(6)
      expect(sectionText(ctx), '前提：続きが失敗した').toContain(MINE_MORE_FAIL)
    }
    if (c.状況 === 'during_head') {
      // 読み直し中の続き：先頭からと続きを別々に止め、「先頭から読み直す」を押してから「もっと見る」を押す
      const gHead = w.api.hold(isHead)
      const gMore = w.api.hold(isCont)
      press(needReload(ctx))
      await settle(4)
      expect(gHead.pending, '読み直しの要求が本当に止まっている').toBe(1)
      expect(isDisabled(byTestId(ctx, CM.MORE)), '読み直している間は「もっと見る」を押せない').toBe(true)
      press(byTestId(ctx, CM.MORE))
      await settle(4)
      expect(gMore.pending, '続きの要求は送らない').toBe(0)
      w.api.seedComment(w.r1, w.third, '読み直しの間に書かれた') // 目印がずれる場面
      if (c.結果 === 'ok') gHead.releaseAll()
      else if (c.結果 === 'fail') gHead.fail()
      else gHead.respond(404, { code: 'not_found', detail: MSG.notFound })
      await settle(8)
      gMore.remove()
      if (c.結果 === 'ok') {
        expect(rowIds(ctx), '先頭からの読み直しの結果だけ').toEqual(await headIdsNow(w))
        expect(isDisabled(byTestId(ctx, CM.MORE)), '読み終えたら、また押せる').toBe(false)
        press(needMore(ctx))
        await settle(6)
        const p1 = (await (await w.api.fetch(`/api/recipes/${w.r1.id}/comments`)).json()) as { items: { id: number }[]; nextBefore: number }
        const p2 = (await (await w.api.fetch(`/api/recipes/${w.r1.id}/comments?before=${p1.nextBefore}`)).json()) as { items: { id: number }[] }
        expect(rowIds(ctx), '先頭 40 件の全順番（20 番目の次も抜けない）').toEqual([...p1.items, ...p2.items].map((x) => x.id))
      } else if (c.結果 === 'fail') {
        expect(sectionText(ctx)).toContain(COMMENTS_LOAD_FAIL)
        expect(rowIds(ctx)).toEqual([])
      } else {
        expect(byTestId(ctx, CM.GONE)?.textContent?.trim()).toBe(COMMENTS_RECIPE_GONE)
        expect(rowIds(ctx)).toEqual([])
      }
      return
    }
    gate = w.api.hold(c.読み方 === 'more' ? isCont : isHead)
    press(c.読み方 === 'more' ? needMore(ctx) : needReload(ctx))
  }
  await settle(4)
  expect(gate.pending, '要求が本当に止まっている').toBe(1)
  const held = gate.requests[0]
  // 読み始めた時点の中身（ログインなしで読む）。成功の返事として、止めた要求に返す
  const staleBody = await (await w.api.fetch(`${held.path}${held.search}`)).json()

  if (c.結果 === 'expired') {
    // 札切れ：止めた読み込みに 401 を返し、取り直しもだめにする（ログアウトの状態になる）
    w.api.revokeAllSessions()
    gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
    await settle(10)
    const sec = sectionText(ctx)
    expect(ctx.pathname(), '同じ画面のまま（詳細はログインなしでも読める）').toBe(`/recipes/${w.r1.id}`)
    if (c.読み方 === 'more') {
      // 続きの札切れ：人が変わった（ログインなし）として、ログインなしで先頭から読み直す。続きの失敗の一言は出さない
      expect(sec).not.toContain(MINE_MORE_FAIL)
      expect(sec).not.toContain(COMMENTS_LOAD_FAIL)
      expect(rowIds(ctx)).toEqual(await headIdsNow(w))
    } else {
      // 先頭からの札切れ：ログアウトの状態になり、「読み込めませんでした」。読み直しを繰り返さない
      expect(sec).toContain(COMMENTS_LOAD_FAIL)
      expect(rowIds(ctx)).toEqual([])
      const anonHeads = w.api.commentGets().filter((r) => r.query.before === undefined && r.headers['authorization'] === undefined && r !== held)
      expect(anonHeads, 'ログインなしで読み直さない（テストが取った中身の 1 本だけ）').toHaveLength(1)
    }
    return
  }

  if (c.順番 !== 'none') {
    // 書くの成功（201）と、止めた読み込みの返事の順番（screen-design-social.md の 2 節「書く・消すの成功と、一覧の読み直しが重なったとき」）
    const answer = () => {
      if (c.結果 === 'ok') gate.respond(200, staleBody)
      else if (c.結果 === 'fail') gate.fail()
      else gate.respond(404, { code: 'not_found', detail: MSG.notFound })
    }
    const writeOk = async () => {
      await typeComment(ctx, '重なりのコメント')
      press(needSubmit(ctx))
      await settle(8)
      expect(w.api.commentCount(w.r1), '前提：書くが成功した').toBe(46)
    }
    if (c.順番 === 'before') {
      answer()
      await settle(8)
      await writeOk()
    } else {
      await writeOk()
      answer()
      await settle(10)
    }
    const newId = w.api.commentIds(w.r1)[0]
    const sec = sectionText(ctx)
    if (c.順番 === 'after') {
      // 成功より前に送った読み込みの返事（成功より古い中身）は、成否にかかわらず捨て、先頭から読み直し直す
      expect(sec).not.toContain(MINE_MORE_FAIL)
      expect(sec).not.toContain(COMMENTS_LOAD_FAIL)
      expect(byTestId(ctx, CM.GONE)).toBeNull()
      expect(rowIds(ctx), '読み直し直した先頭の 1 ページ目（書いたコメントが先頭）').toEqual(await headIdsNow(w))
      expect(rowIds(ctx)[0]).toBe(newId)
      return
    }
    // 読み込みの返事が先：その返事を当ててから、書くの成功を当てる
    if (c.結果 === 'gone') {
      expect(byTestId(ctx, CM.GONE)?.textContent?.trim(), '欄の置きかえはそのまま（書くの成功で一覧を作り直さない）').toBe(COMMENTS_RECIPE_GONE)
      expect(rowIds(ctx)).toEqual([])
      return
    }
    if (c.読み方 === 'more') {
      if (c.結果 === 'ok') expect(rowIds(ctx), '読み進めた 40 件の先頭に、書いたコメント').toEqual([newId, ...ids.slice(-40).reverse()])
      else {
        expect(rowIds(ctx), '出していた 20 件の先頭に、書いたコメント').toEqual([newId, ...first20])
        expect(sec, '続きの失敗の一言は残す').toContain(MINE_MORE_FAIL)
      }
      return
    }
    if (c.結果 === 'ok') expect(rowIds(ctx), '読んだ 20 件の先頭に、書いたコメント').toEqual([newId, ...first20])
    else {
      // 一覧が読めていない（「読み込めませんでした」）ときの 201 は、先頭から読み直す（S22）
      expect(sec).not.toContain(COMMENTS_LOAD_FAIL)
      expect(rowIds(ctx)).toEqual(await headIdsNow(w))
    }
    return
  }

  /**
   * 人が変わったための先頭からの読み直しを止めておく門（人が変わったマスだけ）。止めないと、前の人の返事を混ぜても、すぐあとの読み直しが
   * 上書きして最後の画面が同じになり、混ぜたことが見えない（変異「先頭からの返事で人を確かめない」がすり抜けた。2026-11-27）
   */
  let reread: ReturnType<typeof w.api.hold> | null = null
  if (c.状況 === 'changed') {
    reread = w.api.hold(isHead)
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
    expect(ctx.pathname()).toBe(`/recipes/${w.r1.id}`)
  } else if (c.状況 === 'overlap') {
    press(needReload(ctx)) // 続きを待っている間に、先頭からの読み直し
    await settle(8)
  } else if (c.状況 === 'left') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
  } else if (c.状況 === 'aba') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    await ctx.router.push(urlOf(w.r1))
    await settle(6)
  }
  if (c.結果 === 'ok') gate.respond(200, staleBody)
  else if (c.結果 === 'fail') gate.fail()
  else gate.respond(404, { code: 'not_found', detail: MSG.notFound })
  await settle(8)
  if (reread) {
    // 前の人の返事が届いた時点：読み直しの返事はまだ。前の人の返事を混ぜていないので、行も失敗・404 の一言も出ていない
    expect(reread.pending, '人が変わったための読み直しが本当に止まっている').toBe(1)
    expect(rowIds(ctx), '前の人の返事を、いまの画面に混ぜない（読み直しの返事が届くまで行を出さない）').toEqual([])
    expect(sectionText(ctx)).not.toContain(COMMENTS_LOAD_FAIL)
    expect(sectionText(ctx)).not.toContain(MINE_MORE_FAIL)
    expect(byTestId(ctx, CM.GONE)).toBeNull()
    reread.releaseAll()
    await settle(8)
  }

  const sec = sectionText(ctx)
  if (c.状況 === 'as_is') {
    const isHeadRead = c.読み方 !== 'more'
    if (c.結果 === 'gone') {
      expect(byTestId(ctx, CM.GONE)?.textContent?.trim(), '欄を「このレシピは削除されました」に置きかえる').toBe(COMMENTS_RECIPE_GONE)
      expect(rowIds(ctx), '行は出さない').toEqual([])
      expect(controls(needSection(ctx), MINE_RETRY)).toHaveLength(0)
      return
    }
    if (!isHeadRead && c.結果 === 'ok') expect(rowIds(ctx)).toEqual(ids.slice(-40).reverse())
    if (!isHeadRead && c.結果 === 'fail') {
      expect(rowIds(ctx), '行は残す').toEqual(first20)
      expect(sec).toContain(MINE_MORE_FAIL)
    }
    if (isHeadRead && c.結果 === 'ok') {
      expect(rowIds(ctx), '先頭の 20 件（読み進めた分は閉じる）').toEqual(first20)
      expect(sec).not.toContain(MINE_MORE_FAIL)
    }
    if (isHeadRead && c.結果 === 'fail') {
      expect(sec).toContain(COMMENTS_LOAD_FAIL)
      expect(controls(needSection(ctx), MINE_RETRY)).toHaveLength(1)
      expect(rowIds(ctx), '行は消す').toEqual([])
    }
    return
  }
  // ほかの状況：その返事を、いまの一覧に混ぜない（失敗・404 の一言も出さない）
  expect(sec, '古い返事の失敗の一言を出さない').not.toContain(MINE_MORE_FAIL)
  expect(sec).not.toContain(COMMENTS_LOAD_FAIL)
  expect(byTestId(ctx, CM.GONE), '古い返事の 404 で欄を置きかえない').toBeNull()
  if (c.状況 === 'left') {
    expect(ctx.pathname()).toBe(`/recipes/${w.r2.id}`)
    expect(rowIds(ctx), '離れた先の一覧は、そのレシピのコメントだけ').toEqual([...r2ids].reverse())
    return
  }
  if (c.状況 === 'aba') {
    expect(ctx.pathname()).toBe(`/recipes/${w.r1.id}`)
    expect(rowIds(ctx), '戻った画面は、新しく読んだ最初の 20 件だけ').toEqual(first20)
    return
  }
  // 人が変わった・重なった：あとから始まった先頭からの読み直しの結果（サーバーのいまの 1 ページ目）だけが出る
  expect(rowIds(ctx)).toEqual(await headIdsNow(w))
}

/** assertRead の道（札切れ・順番・状況を別々に流す）に乗らない組み合わせ：状況 × 順番・状況 × 札切れ・そのまま × 札切れ × 順番 */
const isCombined = (c: Cell) =>
  (c.状況 !== 'as_is' && (c.順番 !== 'none' || c.結果 === 'expired')) || (c.状況 === 'as_is' && c.結果 === 'expired' && c.順番 !== 'none')

/**
 * 書くの返事だけを止める（サーバーは届いた時点で保存する。止めている間に札を無効にしても、保存は済んでいる）。
 * 書くの成功を「状況を作ったあと」に届けるため。comments-matrix.test.ts の gateWrite と同じ考え方
 */
function holdWriteReply(w: ReturnType<typeof commentsWorld>) {
  let open!: () => void
  const opened = new Promise<void>((r) => (open = r))
  let hits = 0
  w.api.intercept(
    isCommentPost,
    async (_req, next) => {
      hits++
      const early = next()
      early.catch(() => {})
      await opened
      return early
    },
    { times: 1 },
  )
  return {
    release: () => open(),
    get hits() {
      return hits
    },
  }
}

/**
 * 組み合わせのマスを画面で流す。決まり（screen-design-social.md の 2 節「一覧」・screen-design-stage3.md の 2.1 節「読み進め」）：
 *  - 離れた・人が変わった・A→B→A・追い越された（重なった）読み込みの返事は、中身・札切れを見ずに捨てる（judgeReply）
 *  - 書くの成功より前に送った読み込みの返事は捨て、先頭から読み直す。読み込みの返事が先なら当ててから、書いたコメントを先頭に足す
 *  - 札を無効にしたあとに送る新しい要求は、札切れ（取り直しもだめ）として扱う
 */
async function assertCombined(c: Cell) {
  const w = commentsWorld()
  const ids = seedComments(w, 45)
  const r2ids = seedComments(w, 3, w.r2)
  const first20 = ids.slice(-20).reverse()
  const press = (el: HTMLElement | null) => click(el)
  let ctx: Ctx
  let gate: ReturnType<typeof w.api.hold>
  // ---- 読み方ごとの前置き（assertRead と同じ）。止めるのは、その読み方の最初の 1 本だけ
  if (c.読み方 === 'open') {
    gate = w.api.hold(isHead)
    ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
  } else {
    ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    if (c.読み方 === 'head') {
      press(needMore(ctx))
      await settle(6)
      expect(rowIds(ctx)).toHaveLength(40)
    } else if (c.読み方 === 'moreFailHead') {
      const down = w.api.networkDown(isCont)
      press(needMore(ctx))
      await settle(6)
      down.remove()
      expect(sectionText(ctx), '前提：続きが失敗した').toContain(MINE_MORE_FAIL)
    }
    if (c.状況 === 'during_head') {
      // 読み直し中の続き：先頭からを止めて「先頭から読み直す」→「もっと見る」（続きは送らない）
      gate = w.api.hold(isHead)
      const gMore = w.api.hold(isCont)
      press(needReload(ctx))
      await settle(4)
      press(byTestId(ctx, CM.MORE))
      await settle(4)
      expect(gMore.pending, '続きの要求は送らない').toBe(0)
      gMore.remove()
    } else {
      gate = w.api.hold(c.読み方 === 'more' ? isCont : isHead)
      press(c.読み方 === 'more' ? needMore(ctx) : needReload(ctx))
    }
  }
  await settle(4)
  expect(gate.pending, '読み込みの要求が本当に止まっている').toBe(1)
  const held = gate.requests[0]
  // 読み始めた時点の中身（書くより前に処理された返事）。成功の返事として、止めた要求に返す
  const staleBody = await (await w.api.fetch(`${held.path}${held.search}`)).json()

  // ---- 書く（返事だけを止める）。状況を作る前に送る
  const withWrite = c.順番 !== 'none'
  let wg: ReturnType<typeof holdWriteReply> | null = null
  if (withWrite) {
    await typeComment(ctx, '重なりのコメント')
    wg = holdWriteReply(w)
    press(needSubmit(ctx))
    await settle(4)
    expect(wg.hits, '書くの要求が本当に止まっている').toBe(1)
    expect(w.api.commentCount(w.r1), '前提：サーバーは書くを保存した').toBe(46)
  }

  // ---- 状況
  let reread: ReturnType<typeof w.api.hold> | null = null
  let overlapRows: number[] = []
  if (c.状況 === 'changed') {
    reread = w.api.hold(isHead) // 人が変わったための読み直しは最後に返す（前の人の返事を混ぜたら見えるように）
    await ctx.openMenu()
    await ctx.press('ログアウト')
    await settle(8)
  } else if (c.状況 === 'overlap') {
    press(needReload(ctx))
    await settle(8)
    // 重なった読み直しは、書くの保存のあとにサーバーへ届くので、書いたコメントも入る（あとの書くの成功は、同じ番号の行を足さない）
    overlapRows = rowIds(ctx)
    expect(overlapRows, '前提：重なった先頭からの読み直しの結果').toEqual(await headIdsNow(w))
    if (withWrite) expect(overlapRows[0]).toBe(w.api.commentIds(w.r1)[0])
  } else if (c.状況 === 'left' || c.状況 === 'aba') {
    await ctx.router.push(urlOf(w.r2))
    await settle(6)
    if (c.状況 === 'aba') {
      await ctx.router.push(urlOf(w.r1))
      await settle(8)
    }
  }

  // ---- 返事の順番
  const answer = async () => {
    if (c.結果 === 'ok') gate.respond(200, staleBody)
    else if (c.結果 === 'fail') gate.fail()
    else if (c.結果 === 'gone') gate.respond(404, { code: 'not_found', detail: MSG.notFound })
    else {
      w.api.revokeAllSessions() // 取り直しもだめ
      gate.respond(401, { code: 'unauthorized', detail: MSG.unauthorized })
    }
    await settle(10)
  }
  if (c.順番 === 'after') {
    wg!.release()
    await settle(10)
  }
  await answer()
  if (c.順番 === 'before') {
    wg!.release()
    await settle(10)
  }
  if (reread) {
    expect(rowIds(ctx), '前の人の返事を、いまの画面に混ぜない').toEqual([])
    reread.releaseAll()
    await settle(8)
  }

  // ---- 期待
  const sec = sectionText(ctx)
  const newId = withWrite ? w.api.commentIds(w.r1)[0] : null
  const noStale = (why: string) => {
    expect(sec, `${why}：続きの失敗の一言を出さない`).not.toContain(MINE_MORE_FAIL)
    expect(sec, `${why}：読み込みの失敗の一言を出さない`).not.toContain(COMMENTS_LOAD_FAIL)
    expect(byTestId(ctx, CM.GONE), `${why}：404 で欄を置きかえない`).toBeNull()
  }
  // 札切れ（401 で取り直しもだめ）は、捨てる返事（離れた・追い越された・成功より古い）でも、札そのものが使えないので、ログアウトの状態になる。
  // そのあとの一覧は「人が変わった」と同じに、ログインなしで読み直す（今の画面の先頭からの札切れだけは「読み込めませんでした」）。決まりの本体は screen-design-stage3.md の 2.1 節「読み進め」の S34
  const expired = c.結果 === 'expired'
  const loggedIn = (why: string) => {
    if (expired) expect(byTestId(ctx, CM.LOGIN), `${why}：札切れでログアウトの状態（ログインのリンク）`).not.toBeNull()
    else expect(byTestId(ctx, CM.INPUT), `${why}：ログインしたままの欄`).not.toBeNull()
  }
  if (c.状況 === 'left') {
    expect(ctx.pathname(), '離れたあとの返事（札切れも）で、ログイン画面へ動かさない').toBe(`/recipes/${w.r2.id}`)
    noStale('離れた')
    loggedIn('離れた先')
    expect(rowIds(ctx), '離れた先の一覧は、そのレシピのコメントだけ').toEqual([...r2ids].reverse())
    return
  }
  if (c.状況 === 'changed') {
    expect(ctx.pathname()).toBe(`/recipes/${w.r1.id}`)
    noStale('人が変わった')
    expect(byTestId(ctx, CM.LOGIN), 'ログインなしの欄').not.toBeNull()
    expect(rowIds(ctx), 'ログインなしで読み直した 1 ページ目').toEqual(await headIdsNow(w))
    return
  }
  if (c.状況 === 'aba') {
    expect(ctx.pathname()).toBe(`/recipes/${w.r1.id}`)
    noStale('A→B→A の古い返事')
    loggedIn('戻った画面')
    if (withWrite) {
      expect(rowIds(ctx), '戻った画面は、書くの成功（札切れならログインなし）で読み直す。書いたコメントが先頭').toEqual(await headIdsNow(w))
      expect(rowIds(ctx)[0]).toBe(newId)
    } else expect(rowIds(ctx), '戻った画面は、新しく読んだ最初の 20 件だけ').toEqual(first20)
    return
  }
  if (c.状況 === 'overlap') {
    noStale('追い越された続き')
    loggedIn('重なった')
    // 札切れでないとき：重なった読み直しの結果のまま（書くの成功で、同じコメントを 2 行にしない）。札切れ：ログインなしで読み直した 1 ページ目
    expect(rowIds(ctx)).toEqual(expired ? await headIdsNow(w) : overlapRows)
    return
  }
  // そのまま・読み直し中の続き（止めたのは先頭からの読み直し。読み直し中は続きを送っていない）
  if (expired) {
    // 読み込みの札切れ：書くの成功の前でもあとでも、先頭からはログアウトの状態で「読み込めませんでした」、続きはログインなしで読み直す。
    // 前の人の書くの成功（ログアウトのあとに届く）で、行を足さない
    if (c.読み方 === 'more' && c.状況 === 'as_is') {
      expect(sec).not.toContain(COMMENTS_LOAD_FAIL)
      expect(rowIds(ctx)).toEqual(await headIdsNow(w))
    } else {
      expect(sec).toContain(COMMENTS_LOAD_FAIL)
      expect(rowIds(ctx), '前の人の書くの成功で行を足さない').toEqual([])
    }
    expect(byTestId(ctx, CM.LOGIN)).not.toBeNull()
    return
  }
  // 読み直し中の続き × 成功・失敗・404 × 前・あと（先頭からの読み直しと書くの成功の重なり。そのまま×先頭からと同じ決まり）
  if (c.順番 === 'after') {
    noStale('成功より古い返事')
    expect(rowIds(ctx), '先頭から読み直し直した 1 ページ目').toEqual(await headIdsNow(w))
    expect(rowIds(ctx)[0]).toBe(newId)
    return
  }
  if (c.結果 === 'gone') {
    expect(byTestId(ctx, CM.GONE)?.textContent?.trim()).toBe(COMMENTS_RECIPE_GONE)
    expect(rowIds(ctx)).toEqual([])
    return
  }
  if (c.結果 === 'ok') expect(rowIds(ctx), '読んだ 20 件の先頭に、書いたコメント').toEqual([newId, ...first20])
  else {
    expect(sec).not.toContain(COMMENTS_LOAD_FAIL)
    expect(rowIds(ctx), '一覧が読めていないときの成功は、先頭から読み直す（S22）').toEqual(await headIdsNow(w))
  }
}
describe('コメントの一覧の全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(real.map((c) => [label(c), c] as const))('%s', async (_name, c) => {
    await (isCombined(c) ? assertCombined(c) : assertRead(c))
  })
})

// 対：表の最初の行（開く×成功×そのまま×成功なし）で、サーバーの中身と画面が合うことを、表の外の道具（headIdsNow）でも確かめる
describe('コメントの一覧の全マスの表：道具の対', () => {
  it('開いたときの 1 ページ目は、サーバーのいまの 1 ページ目と同じ', async () => {
    const w = commentsWorld()
    seedComments(w, 25)
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.me })
    expect(rowIds(ctx)).toEqual(await headIdsNow(w))
    expect(sectionText(ctx)).not.toContain(COMMENTS_LOAD_FAIL)
  })
})
