// 押しボタンの「付いているとき」の見える文字（2026-12-04 にユーザーが A 案で決定：緑で塗る＋印は 1 つだけ）。
// きっかけ：本物の画面で「✓ ♡ お気に入り」「フォロー ✓ フォロー中」のように印が 2 つ重なって、くどかった。
// 決まりの本体は docs/screen-design-stage3.md の 2.2 節「付ける・外す」の「押したときの見た目」（♡ は screen-design-social.md の S14、フォローは G8）。
// ここは見える文字と名前だけ。色（緑の塗り・コントラスト）は本物の Chrome で測る（e2e の SC93・SC105・SC123・SC127・C）。
// フォローのボタンは src/user-view.test.ts（同じ形の 2 本）。
import { describe, it, expect } from 'vitest'
import { squash } from './testing/harness'
import { openMine, needMineBtn, isMinePressed, type MineKind } from './testing/mineScenes'
import { openFavorite, needFavBtn, isFavPressed } from './testing/favoriteScenes'
import { MINE_WANT, MINE_STAPLE, MINE_WANT_ON, MINE_STAPLE_ON, mineButtonName, minePressedText } from './mineText'
import { FAVORITE_BUTTON, FAVORITE_BUTTON_ON } from './socialText'

/** 字の中の印（絵文字・チェック）の数。A 案は「印は 1 つだけ」 */
const MARKS = ['✓', '📌', '⭐', '♡', '♥']
const markCount = (s: string) => MARKS.reduce((n, m) => n + s.split(m).length - 1, 0)

describe('押したときの見える文字（A 案：印は 1 つだけ。名前は変えない）', () => {
  it('文言：付いているときは「✓ 作りたい」「✓ 定番」「♥ お気に入り」。どれも印はちょうど 1 つで、付いていないときの文字とちがう', () => {
    expect(MINE_WANT_ON).toBe('✓ 作りたい')
    expect(MINE_STAPLE_ON).toBe('✓ 定番')
    expect(FAVORITE_BUTTON_ON).toBe('♥ お気に入り')
    expect(minePressedText('want')).toBe(MINE_WANT_ON)
    expect(minePressedText('staple')).toBe(MINE_STAPLE_ON)
    for (const s of [MINE_WANT_ON, MINE_STAPLE_ON, FAVORITE_BUTTON_ON, MINE_WANT, MINE_STAPLE, FAVORITE_BUTTON]) expect(markCount(s), s).toBe(1)
    expect(MINE_WANT_ON).not.toBe(MINE_WANT)
    expect(MINE_STAPLE_ON).not.toBe(MINE_STAPLE)
    expect(FAVORITE_BUTTON_ON).not.toBe(FAVORITE_BUTTON)
  })

  for (const kind of ['want', 'staple'] as MineKind[]) {
    const on = kind === 'want' ? '✓ 作りたい' : '✓ 定番'
    it(`${kind}・付いている：見える文字はちょうど「${on}」だけ。読み上げの名前（aria-label）は付いていないときと同じ`, async () => {
      const w = await openMine({ kind, init: 'on' })
      const btn = needMineBtn(w.ctx, kind)
      expect(isMinePressed(w.ctx, kind), '前提：押している').toBe(true)
      expect(squash(btn.textContent ?? '')).toBe(squash(on))
      expect(btn.getAttribute('aria-label')).toBe(mineButtonName(kind))
    })
    it(`${kind}・付いていない：見える文字はちょうど名前だけ（✓ を出さない）。aria-label も同じ名前`, async () => {
      const w = await openMine({ kind, init: 'off' })
      const btn = needMineBtn(w.ctx, kind)
      expect(isMinePressed(w.ctx, kind), '前提：押していない').toBe(false)
      expect(squash(btn.textContent ?? '')).toBe(squash(mineButtonName(kind)))
      expect(btn.getAttribute('aria-label')).toBe(mineButtonName(kind))
    })
  }

  it('♡・付いている：見える文字はちょうど「♥ お気に入り」だけ（「✓ ♡ お気に入り」にしない）。名前は「♡ お気に入り」のまま', async () => {
    const w = await openFavorite({ init: 'on', others: 1 })
    const btn = needFavBtn(w.ctx)
    expect(isFavPressed(w.ctx), '前提：押している').toBe(true)
    expect(squash(btn.textContent ?? '')).toBe(squash('♥ お気に入り'))
    expect(btn.getAttribute('aria-label')).toBe(FAVORITE_BUTTON)
  })
  it('♡・付いていない：見える文字はちょうど「♡ お気に入り」だけ', async () => {
    const w = await openFavorite({ init: 'off', others: 1 })
    const btn = needFavBtn(w.ctx)
    expect(isFavPressed(w.ctx), '前提：押していない').toBe(false)
    expect(squash(btn.textContent ?? '')).toBe(squash(FAVORITE_BUTTON))
    expect(btn.getAttribute('aria-label')).toBe(FAVORITE_BUTTON)
  })
})
