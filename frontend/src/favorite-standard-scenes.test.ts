// 標準の場面（src/testing/standardScenes.ts）を、♡ お気に入りの 2 つの「押す操作」に当てる（3-4 の画面。SC114・SC116）。
// 2 回押し・離れて戻る（A→B→A）・別の人・通信切れ・時間切れ・読めない返事・人が変わった直後の窓を、手で書き漏らさない仕組み。雛形は mine-toggle-standard-scenes.test.ts。
// 「確かな失敗（code のある 4xx）」は当てはまらない（理由は NOT_CERTAIN）：付ける・外すの失敗で意味があるのは 429・404・401 で、全マスの表（favorite-toggle-matrix.test.ts）が確かめる。
import { click, isDisabled, settle } from './testing/harness'
import { MSG, isDetailGet, isFavoriteChange } from './testing/fakeApi'
import { alertText, switchUser, urlOf } from './testing/mineScenes'
import { openFavorite, needFavBtn, favBtn, isFavPressed, type OpenedFavorite } from './testing/favoriteScenes'
import { describeStandardScenes, type StandardSpec } from './testing/standardScenes'
import { favoriteUnsure } from './socialText'

const NOT_CERTAIN =
  '付ける・外すの失敗は、結果が分からないもの・429・404・401 で扱い、ほかの code 付きの 4xx を返さない（api-design-stage3.md の 5 節・6 節）。意味のある 429・404・401 は全マスの表（favorite-toggle-matrix.test.ts）が確かめる'

function specOf(name: string, putting: boolean): StandardSpec<OpenedFavorite> {
  const method = putting ? 'PUT' : 'DELETE'
  return {
    name,
    isRequest: isFavoriteChange(method),
    open: () => openFavorite({ init: putting ? 'off' : 'on', ownerHas: !putting }),
    trigger: (w) => click(needFavBtn(w.ctx)),
    records: (w) => (w.api.mineHas('favorite', w.me, w.r1) === putting ? 1 : 0),
    unsure: favoriteUnsure(putting),
    certain: 'できませんでした',
    armCertain: (api) => api.replyError(isFavoriteChange(method), 400, 'invalid', MSG.invalid),
    inputKept: (w) => !isDisabled(needFavBtn(w.ctx)) && isFavPressed(w.ctx) === !putting,
    banner: (w) => alertText(w.ctx),
    leave: {
      away: async (w) => {
        await w.ctx.router.push(urlOf(w.r2))
      },
      back: async (w) => {
        await w.ctx.router.push(urlOf(w.r1))
        await settle(6)
      },
    },
    otherUser: {
      switchTo: async (w) => switchUser(w.ctx, w.owner, urlOf(w.r1)),
      expectClean: (w) => {
        if (w.api.mineHas('favorite', w.owner, w.r1) !== !putting) throw new Error('別の人の ♡ が、前の人の操作で変わっている')
        if (isFavPressed(w.ctx) !== !putting) throw new Error('別の人の画面の ♡ の状態が、前の人の返事で変わっている')
      },
      sameUserShows: (w) => isFavPressed(w.ctx) === putting,
    },
    switchWindow: {
      open: () => openFavorite({ init: 'on', ownerHas: false }),
      switchHeld: async (w) => {
        const gate = w.api.hold(isDetailGet(w.r1.id))
        await switchUser(w.ctx, w.owner, urlOf(w.r1))
        return async () => {
          gate.releaseAll()
        }
      },
      // 人が変わった直後（新しい人の詳細が届く前）、前の人の押した状態を出さない
      traces: (w) => {
        const btn = favBtn(w.ctx)
        return btn && btn.getAttribute('aria-pressed') === 'true' ? ['前の人が付けた「♡ お気に入り」'] : []
      },
      newUserShows: (w) => favBtn(w.ctx) !== null,
    },
    notApplicable: { certain: NOT_CERTAIN },
  }
}

describeStandardScenes<OpenedFavorite>(specOf('♡ を付ける', true))
describeStandardScenes<OpenedFavorite>(specOf('♡ を外す', false))
