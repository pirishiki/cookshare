// 標準の場面（src/testing/standardScenes.ts）を、「リベンジ版として投稿する」（/recipes/new?parent=&revenge=）の「投稿する」を押す操作に当てる。
// 2 回押し・結果が分からない失敗・確かな失敗・時間切れを、手で書き漏らさないため（チェックリスト C2・共通の手順 2）。
// 実装がまだ無い間は、入力の残りの確かめに revenge の印（🔁）を含めているので落ちる。
import { mountAt, click } from './testing/harness'
import { isCreateCall, MSG } from './testing/fakeApi'
import { describeStandardScenes, type World as StdWorld } from './testing/standardScenes'
import { ARR, EDITED, world, urlFor, alertText, hasMark, type World as RevWorld } from './testing/revengeEntryScenes'

type W = StdWorld & { rw: RevWorld }

describeStandardScenes<W>({
  name: 'リベンジ版として投稿する',
  isRequest: isCreateCall,
  async open() {
    const rw = world()
    const ctx = await mountAt(urlFor('ok', rw.parent.id), { api: rw.api, user: rw.me })
    await ctx.fill(EDITED)
    return { api: rw.api, ctx, rw }
  },
  trigger: (w) => click(w.ctx.get('投稿する')),
  records: (w) => w.api.recipes.filter((r) => r.authorId === w.rw.me.id).length,
  unsure: ARR.UNSURE,
  certain: '保存できませんでした',
  // 欄の理由つきの確かな失敗（400）。revengeOf の 400 の帯は表 C が確かめる（ここは「できませんでした」と言い分けるだけ）
  armCertain: (api) => api.replyError(isCreateCall, 400, 'invalid', MSG.invalid, { title: MSG.titleLong }),
  inputKept: (w) => w.ctx.read().title === EDITED.title && hasMark(w.ctx),
  banner: (w) => alertText(w.ctx),
  notApplicable: {
    leaveAndBack:
      '当てはまらない：投稿画面は、画面を開くたびに番号札を作る。離れて戻った新しい画面は別の投稿なので、先の返事が届いたあとにもう一度押せば 2 件になるのが正しい。離れた間の結果（成功・失敗・結果が分からない）と、戻ったときの預かりは、全マスの表 C の「送っている間に離れた」が確かめる',
    otherUser:
      '後回し：送っている間に別の人になる場面は、書きかけの入力があるとログアウトの移動が確認の画面で止まり、標準の手順（switchUser）では進められない。預かりを残したまま人が変わる場面は、全マスの表 C の「人が変わった」が確かめる。送信中に変わる場面は要件定義書の後回しに記録する',
    switchWindow:
      '当てはまらない：この画面が読み込むのは公開の親のレシピだけで、前の人だけのものが出る・押せるものがない（前の人の入力・預かりの扱いは、全マスの表 C の「人が変わった」が確かめる）',
  },
})
