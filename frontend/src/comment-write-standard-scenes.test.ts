// 標準の場面（src/testing/standardScenes.ts）を、コメントの「コメントする」を押す操作に当てる（3-4 の手順 11・SC119）。
import { mountAt, click, squash } from './testing/harness'
import { COMMENT_TEXT, MSG, isCommentPost, isCommentsGet } from './testing/fakeApi'
import { switchUser, domHas } from './testing/cooksScenes'
import { describeStandardScenes, type World } from './testing/standardScenes'
import {
  commentsWorld, needSection, rowIds, urlOf, needSubmit, typeComment, inputValue, bandText, errorText, pendingOf, byTestId, CM,
} from './testing/commentsScenes'
import { COMMENT_UNSURE, commentLeftMessage } from './socialText'

type W = World & { x: ReturnType<typeof commentsWorld> }
const TEXT = 'ほくほくでした'

async function openWith(x: ReturnType<typeof commentsWorld>): Promise<W> {
  const ctx = await mountAt(urlOf(x.r1), { api: x.api, user: x.me })
  needSection(ctx)
  await typeComment(ctx, TEXT)
  return { api: x.api, ctx, x }
}

describeStandardScenes<W>({
  name: 'コメントする',
  isRequest: isCommentPost,
  open: () => openWith(commentsWorld()),
  trigger: (w) => click(needSubmit(w.ctx)),
  records: (w) => w.api.commentCount(w.x.r1),
  unsure: squash(COMMENT_UNSURE),
  // 確かな失敗（400 fields.body）は欄の下に出す（帯ではない）ので、banner は帯と欄の下の理由をつないで見る
  certain: squash(COMMENT_TEXT.long),
  armCertain: (api) => api.replyError(isCommentPost, 400, 'invalid', MSG.invalid, { body: COMMENT_TEXT.long }),
  inputKept: (w) => inputValue(w.ctx) === TEXT,
  banner: (w) => bandText(w.ctx) + errorText(w.ctx),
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
      if (bandText(w.ctx) !== '' || errorText(w.ctx) !== '') throw new Error('別の人の画面に、前の人の書くの帯・理由が出ている')
      if (inputValue(w.ctx) !== '') throw new Error('別の人の欄に、前の人の文が入っている')
      if (pendingOf(w.ctx, w.x.other, w.x.r1) !== null) throw new Error('別の人の預かりに、前の人の文が入った')
      for (const m of [commentLeftMessage('unsure', w.x.r1.title), commentLeftMessage('failed', w.x.r1.title)])
        if (domHas(w.ctx, m)) throw new Error(`別の人の画面に、前の人の一言「${m}」が出ている`)
    },
    // 対：同じ人のまま成功の返事が届けば、書いたコメントが一覧の先頭に出て、欄が空になる
    sameUserShows: (w) => rowIds(w.ctx)[0] === w.api.commentIds(w.x.r1)[0] && inputValue(w.ctx) === '',
  },
  // 人が変わった直後の窓：前の人が書いていた文（預かりから戻した欄）が、別の人の一覧の返事が届く前に見えない
  switchWindow: {
    async open() {
      const x = commentsWorld()
      x.api.seedComment(x.r1, x.third, 'みんなに見えるコメント')
      return openWith(x)
    },
    async switchHeld(w) {
      // 前の人の文は、離れるときに預かりへ入る（ログアウト・ログイン画面への移動）
      const gate = w.api.hold((r) => isCommentsGet(r) && r.headers['authorization'] !== undefined)
      await switchUser(w.ctx, w.x.other, urlOf(w.x.r1))
      return async () => {
        gate.releaseAll()
      }
    },
    traces: (w) => [
      ...(inputValue(w.ctx)?.includes(TEXT) ? ['前の人の書きかけの文'] : []),
      ...(squash(byTestId(w.ctx, CM.FORM)?.textContent ?? '').includes(squash(TEXT)) ? ['前の人の文が欄の外に出ている'] : []),
    ],
    // 対：返事が届いたら、別の人の画面に一覧が出る
    newUserShows: (w) => rowIds(w.ctx).length === 1,
  },
})
