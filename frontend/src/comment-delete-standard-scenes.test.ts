// 標準の場面（src/testing/standardScenes.ts）を、コメントの確認の「消す」を押す操作に当てる（3-4 の手順 12・SC121）。
// records は「消せた件数」（自分のコメントがサーバーから消えていれば 1）。2 回押しで 2 にならない・確かな失敗で 1 にならない、を見る。
import { mountAt, click, squash, isDisabled, settle } from './testing/harness'
import { COMMENT_TEXT, isCommentDelete, isCommentsGet } from './testing/fakeApi'
import { switchUser, domHas } from './testing/cooksScenes'
import { describeStandardScenes, type World } from './testing/standardScenes'
import { commentsWorld, needSection, rowIds, urlOf, byTestId, deleteBtn, rowMsg } from './testing/commentsScenes'
import { COMMENT_DELETE_OTHER, COMMENT_DELETE_UNSURE, commentDeleteLeftMessage } from './socialText'

type W = World & { x: ReturnType<typeof commentsWorld>; mineId: number }

async function openWith(x: ReturnType<typeof commentsWorld>): Promise<W> {
  x.api.seedComment(x.r1, x.other, '他人のコメント')
  const mineId = x.api.seedComment(x.r1, x.me, '自分のコメント')
  const ctx = await mountAt(urlOf(x.r1), { api: x.api, user: x.me })
  needSection(ctx)
  return { api: x.api, ctx, x, mineId }
}
/** 確認が出ていれば「消す」、出ていなければ「削除」を押す（消している間は「削除」を押しても何もしない） */
function trigger(w: W) {
  const yes = byTestId(w.ctx, `comment-confirm-yes-${w.mineId}`)
  if (yes) click(yes)
  else {
    const del = deleteBtn(w.ctx, w.mineId)
    if (del) click(del)
  }
}

describeStandardScenes<W>({
  name: 'コメントの「消す」',
  isRequest: isCommentDelete,
  async open() {
    const w = await openWith(commentsWorld())
    click(deleteBtn(w.ctx, w.mineId)) // 確認を開いておく（trigger が「消す」を押す）
    await settle(2)
    return w
  },
  trigger,
  records: (w) => (w.api.commentIds(w.x.r1).includes(w.mineId) ? 0 : 1),
  unsure: squash(COMMENT_DELETE_UNSURE),
  certain: squash(COMMENT_DELETE_OTHER),
  armCertain: (api) => api.replyError(isCommentDelete, 403, 'forbidden', COMMENT_TEXT.other),
  // 失敗のあとも行が残り、もう一度押せる
  inputKept: (w) => rowIds(w.ctx).includes(w.mineId) && !isDisabled(deleteBtn(w.ctx, w.mineId)),
  banner: (w) => rowMsg(w.ctx, w.mineId),
  leave: {
    away: async (w) => {
      await w.ctx.router.push(urlOf(w.x.r2))
    },
    back: async (w) => {
      await w.ctx.router.push(urlOf(w.x.r1))
    },
  },
  otherUser: {
    switchTo: async (w) => switchUser(w.ctx, w.x.other, urlOf(w.x.r1)),
    expectClean: (w) => {
      if (deleteBtn(w.ctx, w.mineId) !== null) throw new Error('別の人の画面に、前の人のコメントの「削除」が出ている')
      if (rowMsg(w.ctx, w.mineId) !== '') throw new Error('別の人の画面に、前の人の消すの一言が出ている')
      if (domHas(w.ctx, commentDeleteLeftMessage(w.x.r1.title))) throw new Error('別の人の画面に、前の人の消すの一言が出ている')
    },
    // 対：同じ人のまま成功の返事が届けば、行が外れる
    sameUserShows: (w) => !rowIds(w.ctx).includes(w.mineId),
  },
  // 人が変わった直後の窓：前の人のコメントの「削除」が、別の人の一覧の返事が届く前に見えない・押せない
  switchWindow: {
    open: () => openWith(commentsWorld()),
    async switchHeld(w) {
      const gate = w.api.hold((r) => isCommentsGet(r) && r.headers['authorization'] !== undefined)
      await switchUser(w.ctx, w.x.other, urlOf(w.x.r1))
      return async () => {
        gate.releaseAll()
      }
    },
    traces: (w) => (deleteBtn(w.ctx, w.mineId) !== null ? ['前の人のコメントの「削除」'] : []),
    // 対：返事が届いたら、別の人の画面にも一覧（2 件）が出る（「削除」は出ない）
    newUserShows: (w) => rowIds(w.ctx).length === 2,
  },
})
