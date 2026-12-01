// 標準の場面（src/testing/standardScenes.ts）を、作りたい・定番の 4 つの「押す操作」に当てる（第 3 段階 3-3 の ②-1。SC94・SC95・SC97 の標準の場面）。
// 2 回押し・離れて戻る（A→B→A）・別の人・通信切れ・時間切れ・読めない返事・人が変わった直後の窓を、操作ごとに手で書き漏らさない仕組み。
// 待たせた要求が本当に止まっているかは、標準の場面の中で gate.pending で確かめる。雛形：tips-standard-scenes.test.ts。
// 4 つの操作：作りたいを付ける（PUT /want）・作りたいを外す（DELETE /want）・定番にする（PUT /staple）・定番を外す（DELETE /staple）。
// 確かめる部品は、作りたい＝DetailView の上の段・定番＝成功（good）の画面（名前と探し方は src/testing/mineScenes.ts の先頭のコメント）。
//
// 「確かな失敗（code のある 4xx）」の場面は、4 つとも当てはまらない（理由は notApplicable に書いた）：設計書（2.2 節「失敗の扱い」・SC96）は、付ける・外すの失敗を
// 結果が分からない・429・404・401 で扱い、コード付きの 4xx で意味があるのはこの 3 つ（429・404・401）だけ。それぞれ全マスの表（mine-toggle-matrix.test.ts）と
// mine-toggle.test.ts が確かめる。ほかの code 付きの 4xx（400 など）を、この道は返さない。
import { click, isDisabled, settle } from './testing/harness'
import { MSG, isDetailGet, isMineChange } from './testing/fakeApi'
import {
  openMine, needMineBtn, mineBtn, isMinePressed, goodScreen, alertText, switchUser, urlOf, type MineKind, type OpenedMine,
} from './testing/mineScenes'
import { describeStandardScenes, type StandardSpec } from './testing/standardScenes'
import { mineUnsure } from './mineText'

const NOT_CERTAIN =
  '付ける・外すの失敗は、結果が分からないもの・429・404・401 で扱い、ほかの code 付きの 4xx を返さない（設計書 2.2 節の「失敗の扱い」・SC96）。意味のある 429・404・401 は全マスの表（mine-toggle-matrix.test.ts）と mine-toggle.test.ts が確かめる'

/** 1 つの操作（種類 × 付ける／外す）の spec を作る。外す（putting が偽）は、押している状態から始める */
function specOf(name: string, kind: MineKind, putting: boolean): StandardSpec<OpenedMine> {
  const method = putting ? 'PUT' : 'DELETE'
  const open = () => openMine({ kind, init: putting ? 'off' : 'on', ownerHas: !putting })
  // 人が変わった直後の窓：前の人（me）が付けている状態（押した状態・⭐ が見える）で開き、別の人（作者）に変わった直後、その人の詳細の返事が届く前に、前の人の痕跡が見えない
  const traces = (w: OpenedMine): string[] => {
    const btn = mineBtn(w.ctx, kind)
    if (!btn) return []
    return kind === 'want' ? (btn.getAttribute('aria-pressed') === 'true' ? ['前の人が付けた「作りたい」'] : []) : ['前の人の成功の画面の「⭐ 定番にする」']
  }
  return {
    name,
    isRequest: isMineChange(kind, method),
    open,
    trigger: (w) => click(needMineBtn(w.ctx, kind)),
    // 付ける：サーバーに付いていれば 1。外す：外れていれば 1（外す操作の「記録」は、外れたこと）
    records: (w) => (w.api.mineHas(kind, w.me, w.r1) === putting ? 1 : 0),
    unsure: mineUnsure(kind, putting),
    certain: 'できませんでした', // 結果が分からないときに、この言い切りを出してはいけない（確かな失敗の場面は notApplicable）
    armCertain: (api) => api.replyError(isMineChange(kind, method), 400, 'invalid', MSG.invalid),
    // 失敗のあとも、押す前の状態で、また押せる
    inputKept: (w) => !isDisabled(needMineBtn(w.ctx, kind)) && isMinePressed(w.ctx, kind) === !putting,
    banner: (w) => alertText(w.ctx),
    leave: {
      away: async (w) => {
        await w.ctx.router.push(urlOf(w.r2))
      },
      back: async (w) => {
        await w.ctx.router.push(urlOf(w.r1))
        await settle(6) // 戻った詳細の読み込みを待つ
        // 定番は成功（good）の画面の中にあるので、戻った画面で 😋 を押して成功の画面を開き直す（作りたいは上の段にそのまま出る）
        if (kind === 'staple') await goodScreen(w.ctx)
      },
    },
    otherUser: {
      // もともと付けていない（付ける）／もともと付けている（外す）別の人（作者）に変わる
      switchTo: async (w) => switchUser(w.ctx, w.owner, urlOf(w.r1)),
      expectClean: (w) => {
        if (w.api.mineHas(kind, w.owner, w.r1) !== !putting) throw new Error('別の人の付け外しが、前の人の操作で変わっている（別の人の名前・札で送った）')
        if (kind === 'staple') {
          if (mineBtn(w.ctx, 'staple')) throw new Error('別の人の画面に、前の人の成功の画面の「⭐ 定番にする」が出ている')
        } else if (isMinePressed(w.ctx, 'want') !== !putting) {
          throw new Error('別の人の画面の「作りたい」の状態が、前の人の返事で変わっている（別の人は付けている状態のまま）')
        }
      },
      // 対：別の人にならなければ、同じ返事で、押した結果の状態になる
      sameUserShows: (w) => isMinePressed(w.ctx, kind) === putting,
    },
    switchWindow: {
      open: () => openMine({ kind, init: 'on', ownerHas: false }),
      switchHeld: async (w) => {
        const gate = w.api.hold(isDetailGet(w.r1.id))
        await switchUser(w.ctx, w.owner, urlOf(w.r1))
        return async () => {
          gate.releaseAll()
        }
      },
      traces,
      // 対：返事が届けば、別の人の詳細（上の段の「作りたい」）が出る（何も出ない画面で窓の確かめが通っただけ、を防ぐ。定番の ⭐ は成功の画面にだけあり、別の人の画面には最初から無い）
      newUserShows: (w) => mineBtn(w.ctx, 'want') !== null,
    },
    notApplicable: { certain: NOT_CERTAIN },
  }
}

describeStandardScenes<OpenedMine>(specOf('作りたいを付ける', 'want', true))
describeStandardScenes<OpenedMine>(specOf('作りたいを外す', 'want', false))
describeStandardScenes<OpenedMine>(specOf('定番にする', 'staple', true))
describeStandardScenes<OpenedMine>(specOf('定番を外す', 'staple', false))
