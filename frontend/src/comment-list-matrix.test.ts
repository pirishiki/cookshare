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
import { MSG, type FakeRequest } from './testing/fakeApi'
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
const OK_FAIL_GONE = ['ok', 'fail', 'gone']
const OTHERS = ['changed', 'left', 'aba']
const HEAD_KINDS = ['open', 'head', 'moreFailHead']
const ORDERED = ['before', 'after']
const ROWS: Row[] = [
  { name: 'そのまま×成功なし', m: { 状況: ['as_is'], 順番: ['none'] } },
  { name: 'そのまま×書くの成功との順番', m: { 状況: ['as_is'], 結果: OK_FAIL_GONE, 順番: ORDERED } },
  {
    name: 'ありえない：札切れ×成功との順番',
    m: { 状況: ['as_is'], 結果: ['expired'], 順番: ORDERED },
    impossible: '札切れでログアウトの状態になるので、同じ人の書く・消すも札切れで送れず、読み込みの前後に成功が確定しない（みんなのコツの表と同じ）',
  },
  { name: '人が変わった・離れた・A→B→A×成功なし', m: { 状況: OTHERS, 結果: OK_FAIL_GONE, 順番: ['none'] } },
  {
    name: 'ありえない：人が変わった・離れた・A→B→A×成功との順番',
    m: { 状況: OTHERS, 結果: OK_FAIL_GONE, 順番: ORDERED },
    impossible:
      'その返事をもとから捨て、人が変わったなら新しい人で先頭から読み直し、離れた・A→B→A なら新しい部品が読む。その読み直しと成功の順番は、「そのまま」のマスの先頭から×前・あとで確かめる（みんなのコツの表と同じ）',
  },
  {
    name: 'ありえない：札切れ×人が変わった・離れた・A→B→A',
    m: { 状況: OTHERS, 結果: ['expired'] },
    impossible: 'その返事をもとから捨てるので、札切れでも結果が同じ（返事を見る前に捨てる。みんなのコツの表と同じ）',
  },
  { name: '重なった×続き×成功なし', m: { 状況: ['overlap'], 読み方: ['more'], 結果: OK_FAIL_GONE, 順番: ['none'] } },
  {
    name: 'ありえない：重なった×続き×成功との順番',
    m: { 状況: ['overlap'], 読み方: ['more'], 結果: OK_FAIL_GONE, 順番: ORDERED },
    impossible: '続きの返事は、重なった先頭からの読み直しに追い越されて捨てる。その読み直しと成功の順番は「そのまま」の先頭から×前・あとで確かめる',
  },
  {
    name: 'ありえない：重なった×続き×札切れ',
    m: { 状況: ['overlap'], 読み方: ['more'], 結果: ['expired'] },
    impossible: '追い越された続きの返事は、見る前に捨てる（札切れでも結果が同じ）',
  },
  {
    name: 'ありえない：開く・先頭からの読み込み中に、別の先頭からを重ねる',
    m: { 状況: ['overlap'], 読み方: HEAD_KINDS },
    impossible:
      '先頭から読んでいる間は「もう一度読む」「先頭から読み直す」を押せない（2 回押しは 1 回）。ほかに先頭からを始める道は、人が変わった（状況の軸）と書く・消すの成功（順番の軸）だけ',
  },
  { name: '読み直し中の続き×成功なし', m: { 状況: ['during_head'], 読み方: ['more'], 結果: OK_FAIL_GONE, 順番: ['none'] } },
  {
    name: 'ありえない：読み直し中の続き×成功との順番',
    m: { 状況: ['during_head'], 読み方: ['more'], 結果: OK_FAIL_GONE, 順番: ORDERED },
    impossible: '読み直し中の続きは要求を送らない（押せない）ので、続きの返事と成功の順番がない。先頭からの読み直しと成功の順番は「そのまま」のマスで確かめる',
  },
  {
    name: 'ありえない：読み直し中の続き×札切れ',
    m: { 状況: ['during_head'], 読み方: ['more'], 結果: ['expired'] },
    impossible: '読み直し中の続きは要求を送らないので、続きの札切れがない（先頭からの札切れは「そのまま」で確かめる）',
  },
  {
    name: 'ありえない：開く・先頭からの読み込み中に、先頭からを重ねて押す',
    m: { 状況: ['during_head'], 読み方: HEAD_KINDS },
    impossible: '先頭から読んでいる間は「先頭から読み直す」も押せない。開いた直後の読み込み中は、「もっと見る」も「先頭から読み直す」もまだ出ていない',
  },
  {
    name: 'ありえない：同じ画面のまま別の人がログイン',
    m: { 状況: ['login'] },
    impossible:
      '同じ画面のままログインする道が製品にない（ログインはログイン画面＝別のルートへ移って行うので部品が外れる＝離れた。別のタブとの同期もない）。判定の関数の表（tipsLoadGuard.test.ts）で、念のための守りとして確かめる',
  },
]
const label = (c: Cell) => `${c.読み方}×${c.結果}×${c.状況}×${c.順番}`
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>)
const result = classify(cells, ROWS)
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
  it('4 × 4 × 7 × 3 ＝ 336 マス。どのマスもちょうど 1 行に当たる。確かめる 82・ありえない 254（ちょうど）', () => {
    expect(cells).toHaveLength(336)
    expect(result.unmatched.map(label)).toEqual([])
    expect(result.multi).toEqual([])
    expect(result.unusedRows).toEqual([])
    expect(real).toHaveLength(82)
    expect(impossible.size).toBe(254)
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

describe('コメントの一覧の全マスの表：確かめるマスを 1 つずつ画面で実行する', () => {
  it.each(real.map((c) => [label(c), c] as const))('%s', async (_name, c) => {
    await assertRead(c)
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
