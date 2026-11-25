// マイ記録（`/me`）の行のボタン・リンクの名前が、行ごとに同じ（「外す」「🔁 リベンジ版を作る」「もう気にしない」「差分を見る」「戻す」）なので、
// スクリーンリーダーでどのレシピのものか分からない（3-3 ②-2 のレビュー指摘 7）。各ボタン・リンクに、題を指す aria-describedby を付ける（題の要素に、画面の中で 1 つだけの id）。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節「一覧の 1 行」と 2.3 節「リベンジ待ちの 1 行」「物語の 1 行」の、行の中のボタン・リンクの説明。
// 実装（MineTabPanel.vue）は見ずに、設計書の決めだけから書いた。
import { describe, it, expect, vi } from 'vitest'
import { squash } from './testing/harness'
import {
  mineWorld, seedTabList, openMe, meRows, needRemoveBtn, needRevengeCtl, storyDiffLink, needRestoreBtn, describedTexts, describedBy, mePanel, dismissRow, removeRow, kindOfTab, pressUndoHeld,
} from './testing/mineScenes'
import { settle } from './testing/harness'
import { MINE_REVENGE_DISABLED_WHY, MINE_DELETED_RECIPE, MINE_RESTORE_UNSURE, mineDismissed, mineRemoved } from './mineText'

vi.setConfig({ testTimeout: 30000 })

/** 画面の中の id が、重ならないこと（行ごとに id が別でなければ、どの行の題を指すか分からない） */
function expectUniqueIds(root: HTMLElement) {
  const ids = Array.from(root.querySelectorAll('[id]')).map((e) => e.id)
  expect(ids.filter((id, i) => ids.indexOf(id) !== i), '重なっている id').toEqual([])
}

describe('行のボタン・リンクが、その行の題を指す aria-describedby を持つ', () => {
  it.each(['staples', 'wants'] as const)('%s：各行の「外す」の説明が、その行の題になる（行ごとに別の題・別の id）', async (tab) => {
    const w = mineWorld()
    const list = seedTabList(w, tab, 3)
    const ctx = await openMe(w, tab)
    expect(meRows(ctx, tab)).toEqual(list.ids)
    list.ids.forEach((id, i) => {
      expect(describedTexts(ctx, needRemoveBtn(ctx, tab, id)), `行 ${id} の「外す」`).toEqual([squash(list.recipes[i].title)])
    })
    expectUniqueIds(ctx.container)
  })

  it('リベンジ待ち：各行の「🔁 リベンジ版を作る」「もう気にしない」の説明が、その行の題になる。押せる行では押せない理由を指さない', async () => {
    const w = mineWorld()
    const list = seedTabList(w, 'revenge', 3)
    const ctx = await openMe(w, 'revenge')
    list.ids.forEach((id, i) => {
      const title = squash(list.recipes[i].title)
      expect(describedTexts(ctx, needRevengeCtl(ctx, id)), `行 ${id} の「🔁 リベンジ版を作る」（リンク）`).toEqual([title])
      expect(describedTexts(ctx, needRemoveBtn(ctx, 'revenge', id)), `行 ${id} の「もう気にしない」`).toEqual([title])
      expect(describedBy(ctx, needRevengeCtl(ctx, id)), '押せる行は、押せない理由を出さない').toBeNull()
    })
    expectUniqueIds(ctx.container)
  })

  it('リベンジ待ち（元のレシピが削除された行）：押せない「🔁」は、押せない理由と題の両方を指す（題は「削除されたレシピ」）。「もう気にしない」は題を指す', async () => {
    const w = mineWorld()
    const list = seedTabList(w, 'revenge', 2)
    w.api.removeBehindTheScenes(list.recipes[1].id)
    const ctx = await openMe(w, 'revenge')
    const gone = list.ids[1]
    const btn = needRevengeCtl(ctx, gone)
    expect(btn.tagName, '押せない行は button').toBe('BUTTON')
    const texts = describedTexts(ctx, btn)
    expect(texts, '押せない理由を指す').toContain(squash(MINE_REVENGE_DISABLED_WHY))
    expect(texts, '題も指す（削除されたレシピ）').toContain(squash(MINE_DELETED_RECIPE))
    expect(texts).toHaveLength(2)
    expect(describedBy(ctx, btn), '押せない理由は、いままでどおり取れる').toBe(squash(MINE_REVENGE_DISABLED_WHY))
    expect(describedTexts(ctx, needRemoveBtn(ctx, 'revenge', gone))).toEqual([squash(MINE_DELETED_RECIPE)])
    expectUniqueIds(ctx.container)
  })

  it('物語：各行の「差分を見る」の説明が、その行の題になる', async () => {
    const w = mineWorld()
    const list = seedTabList(w, 'stories', 3)
    const ctx = await openMe(w, 'stories')
    list.ids.forEach((id, i) => {
      const link = storyDiffLink(ctx, id)
      expect(link, `行 ${id} の「差分を見る」`).not.toBeNull()
      expect(describedTexts(ctx, link!)).toEqual([squash(list.recipes[i].title)])
    })
    expectUniqueIds(ctx.container)
  })

  it('外したあとの一言の「戻す」：一言（題を含む文）を指す。リベンジ待ち・定番どちらも。外した行が 2 つあるとき、一言ごとに別の id', async () => {
    const w = mineWorld()
    const list = seedTabList(w, 'revenge', 3)
    const ctx = await openMe(w, 'revenge')
    await dismissRow(ctx, list.ids[0])
    await dismissRow(ctx, list.ids[1])
    for (const [i, id] of [list.ids[0], list.ids[1]].entries()) {
      const texts = describedTexts(ctx, needRestoreBtn(ctx, 'revenge', id))
      expect(texts, `一言 ${id} の「戻す」`).toHaveLength(1)
      expect(texts[0]).toContain(squash(mineDismissed(list.recipes[i].title)))
    }
    expectUniqueIds(ctx.container)
    // 定番
    const w2 = mineWorld()
    const staples = seedTabList(w2, 'staples', 2)
    const ctx2 = await openMe(w2, 'staples')
    await removeRow(ctx2, kindOfTab('staples'), staples.ids[0])
    const t2 = describedTexts(ctx2, needRestoreBtn(ctx2, 'staples', staples.ids[0]))
    expect(t2).toHaveLength(1)
    expect(t2[0]).toContain(squash(mineRemoved('staple', staples.recipes[0].title)))
  })

  it('対：一覧の外のボタン（タブ・「先頭から読み直す」）には題を指す説明を付けない', async () => {
    const w = mineWorld()
    seedTabList(w, 'revenge', 2)
    const ctx = await openMe(w, 'revenge')
    const panel = mePanel(ctx)
    const outside = Array.from(panel.querySelectorAll<HTMLElement>('button')).filter((b) => !b.closest('[data-testid^="mine-row-"], [data-testid^="mine-note-"]'))
    expect(outside.length, '行の外にボタンがある（「先頭から読み直す」）').toBeGreaterThan(0)
    for (const b of outside) expect(b.getAttribute('aria-describedby'), `行の外のボタン「${b.textContent}」`).toBeNull()
  })
})

describe('外したあとの一言に、戻すの失敗の一言（extra）が付いたときも、「戻す」は一言の全体を指す（再レビュー 1 回目の任意 1）', () => {
  // 「戻せたか分かりません（もう一度押せます）」などが読み上げに入らないと、押したあとに何が起きたかが、スクリーンリーダーで分からない
  it('リベンジ待ち：戻すの結果が分からない → 一言の中に MINE_RESTORE_UNSURE が出て、「戻す」の説明にも入る', async () => {
    const w = mineWorld()
    const list = seedTabList(w, 'revenge', 3)
    const ctx = await openMe(w, 'revenge')
    await dismissRow(ctx, list.ids[0])
    const before = describedTexts(ctx, needRestoreBtn(ctx, 'revenge', list.ids[0]))
    expect(before, '失敗の前：題を含む一言だけ').toHaveLength(1)
    expect(before[0]).not.toContain(squash(MINE_RESTORE_UNSURE))
    const gate = await pressUndoHeld(ctx, w.api, list.ids[0])
    gate.fail()
    await settle(8)
    const after = describedTexts(ctx, needRestoreBtn(ctx, 'revenge', list.ids[0]))
    expect(after.join(' '), '一言の全体（外した文 + 失敗の一言）が説明に入る').toContain(squash(mineDismissed(list.recipes[0].title)))
    expect(after.join(' '), '失敗の一言も説明に入る').toContain(squash(MINE_RESTORE_UNSURE))
    expectUniqueIds(ctx.container)
  })
})
