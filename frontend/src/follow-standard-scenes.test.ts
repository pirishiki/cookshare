// 標準の場面（src/testing/standardScenes.ts）を、フォローの 2 つの「押す操作」に当てる（3-6 の画面。SC125。もとの SO9）。雛形は favorite-standard-scenes.test.ts。
// 2 回押し・離れて戻る（A→B→A）・別の人・通信切れ・時間切れ・読めない返事・人が変わった直後の窓を、手で書き漏らさない仕組み。
// 「確かな失敗（code のある 4xx）」は当てはまらない（理由は NOT_CERTAIN）：フォローの失敗で意味があるのは 400（自分自身）・429・404・401 で、
// 全マスの表（follow-toggle-matrix.test.ts）が確かめる。
// 落ちる理由（今）：src/followText.ts・views/UserView.vue・/users/:id の道がまだない。
import { click, isDisabled, settle } from './testing/harness'
import { isUserGet, isFollowChange } from './testing/fakeApi'
import { openFollow, needFollowBtn, followBtn, isFollowPressed, alertText, switchUser, userUrl, type OpenedFollow } from './testing/followScenes'
import { describeStandardScenes, type StandardSpec } from './testing/standardScenes'
import { followUnsure } from './followText'

const NOT_CERTAIN =
  'フォローの失敗は、結果が分からないもの・400（自分自身）・429・404・401 で扱い、ほかの code 付きの 4xx を返さない（api-design-stage3.md の 7 節）。意味のある 400・429・404・401 は全マスの表（follow-toggle-matrix.test.ts）が確かめる'

function specOf(name: string, putting: boolean): StandardSpec<OpenedFollow> {
  const method = putting ? 'PUT' : 'DELETE'
  return {
    name,
    isRequest: isFollowChange(method),
    open: () => openFollow({ init: putting ? 'off' : 'on', thirdHas: !putting }),
    trigger: (w) => click(needFollowBtn(w.ctx)),
    records: (w) => (w.api.isFollowing(w.me, w.t) === putting ? 1 : 0),
    unsure: followUnsure(putting),
    certain: 'できませんでした',
    armCertain: (api) => api.replyError(isFollowChange(method), 400, 'invalid', '入力内容を確認してください'),
    inputKept: (w) => !isDisabled(needFollowBtn(w.ctx)) && isFollowPressed(w.ctx) === !putting,
    banner: (w) => alertText(w.ctx),
    leave: {
      away: async (w) => {
        await w.ctx.router.push(userUrl(w.t2))
      },
      back: async (w) => {
        await w.ctx.router.push(userUrl(w.t))
        await settle(6)
      },
    },
    otherUser: {
      switchTo: async (w) => switchUser(w.ctx, w.third, userUrl(w.t)),
      expectClean: (w) => {
        if (w.api.isFollowing(w.third, w.t) !== !putting) throw new Error('別の人のフォローが、前の人の操作で変わっている')
        if (isFollowPressed(w.ctx) !== !putting) throw new Error('別の人の画面のフォローの状態が、前の人の返事で変わっている')
      },
      sameUserShows: (w) => isFollowPressed(w.ctx) === putting,
    },
    switchWindow: {
      open: () => openFollow({ init: 'on', thirdHas: false }),
      switchHeld: async (w) => {
        const gate = w.api.hold(isUserGet(w.t.id))
        await switchUser(w.ctx, w.third, userUrl(w.t))
        return async () => {
          gate.releaseAll()
        }
      },
      // 人が変わった直後（新しい人のユーザーの返事が届く前）、前の人の押した状態を出さない
      traces: (w) => {
        const btn = followBtn(w.ctx)
        return btn && btn.getAttribute('aria-pressed') === 'true' ? ['前の人が付けた「フォロー」'] : []
      },
      newUserShows: (w) => followBtn(w.ctx) !== null,
    },
    notApplicable: { certain: NOT_CERTAIN },
  }
}

describeStandardScenes<OpenedFollow>(specOf('フォローする', true))
describeStandardScenes<OpenedFollow>(specOf('フォローを外す', false))
