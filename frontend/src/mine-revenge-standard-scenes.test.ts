// 標準の場面（src/testing/standardScenes.ts）を、マイ記録（`/me`）の「リベンジ待ち」の 2 つの「押す操作」に当てる（第 3 段階 3-3 の ②-2。SC108・SC109 の標準の場面）。
// 2 回押し・離れて戻る（A→B→A）・別の人・通信切れ・時間切れ・読めない返事・人が変わった直後の窓を、操作ごとに手で書き漏らさない仕組み。待たせた要求が本当に止まっているかは、標準の場面の中で gate.pending で確かめる。
// 雛形：mine-page-standard-scenes.test.ts（②-1。同じ作り）。2 つの操作：もう気にしない（PUT /api/cooks/{id}/dismiss）・戻す（DELETE 同じ道）。
// 「確かな失敗（code のある 4xx）」の場面は、2 つとも当てはまらない（理由は notApplicable）：設計書 2.3 節は、もう気にしない・戻すの失敗を、2.2 節の外す・戻すと同じに、
// 結果が分からない・404・429（戻すだけ）・401 で扱う。意味のある 404・429・401 は全マスの表（mine-dismiss-matrix.test.ts）が確かめる。
// 「時間切れ」の場面は、戻すでは当てはまらない（2.2 節と同じ理由：戻すの一言は、分からないのあと 8 秒数え直して消える）。時間切れと 8 秒の境目は mine-remove.test.ts に手で書いてある（②-1。同じ部品）。
import { click, isDisabled, settle } from './testing/harness'
import { MSG, isDismissChange } from './testing/fakeApi'
import {
  mineWorld, seedTabList, openMe, mePath, meRows, meNotes, needRemoveBtn, removeBtn, restoreBtn, dismissRow, dismissBanner, isTabHeadRead, switchUserTo, urlOf, alertText, type MineTab,
} from './testing/mineScenes'
import { describeStandardScenes, type StandardSpec, type World } from './testing/standardScenes'
import { MINE_RESTORE_UNSURE, MINE_DISMISS_UNSURE } from './mineText'

type MW = ReturnType<typeof mineWorld>
type W = World & { m: MW; tab: MineTab; target: number; ownerIds: number[] }
const TAB: MineTab = 'revenge'

const NOT_CERTAIN =
  'もう気にしない・戻すの失敗は、結果が分からないもの・404・429（戻すだけ）・401 で扱い、ほかの code 付きの 4xx を返さない（設計書 2.3 節「もう気にしない・戻す」・2.2 節の「外すの失敗」・SC109）。意味のある 404・429・401 は全マスの表（mine-dismiss-matrix.test.ts）が確かめる'
const NO_TIMEOUT_FOR_RESTORE =
  '戻すの一言は、結果が分からない失敗のあと 8 秒数え直して消える（設計書 2.2 節の「戻す」。2.3 節は同じ動き）。この場面の「時間切れのあと 20 秒たっても帯が変わらない」と合わない。時間切れと 8 秒の境目は mine-remove.test.ts に偽の時計で手で書いてある'

/** 見ている人 me の一覧（3 件）と、別の人（作者）の一覧（2 件）。me の先頭の行（target）を相手にする。restore のときは、外して一言を出した状態にする */
async function openFor(restoring: boolean): Promise<W> {
  const m = mineWorld()
  const list = seedTabList(m, TAB, 3)
  const target = list.ids[0]
  const ownerList = seedTabList(m, TAB, 2, { user: m.owner })
  const ctx = await openMe(m, TAB)
  if (restoring) {
    await dismissRow(ctx, target)
    if (meNotes(ctx, TAB).join() !== String(target)) throw new Error('前提：外したあとの一言が出ていない')
  }
  return { api: m.api, ctx, m, tab: TAB, target, ownerIds: ownerList.ids }
}

/** 人が変わった直後の窓：前の人（me）の行・一言（戻す）が、別の人（作者）に変わった直後、その人の一覧の読み込みの返事が届く前に、画面に見えない・押せない */
function switchWindow() {
  return {
    async open(): Promise<W> {
      return openFor(true) // 前の人の痕跡が出る状態：行と、外したあとの一言の両方
    },
    async switchHeld(w: W) {
      let gate!: ReturnType<typeof w.api.hold>
      await switchUserTo(w.ctx, w.m.owner, mePath(w.tab), () => {
        gate = w.api.hold(isTabHeadRead(TAB)) // ログインのあとの、新しい人の一覧の最初の読み込みを止める
      })
      return async () => {
        gate.releaseAll()
      }
    },
    traces: (w: W) => [
      ...meRows(w.ctx, w.tab).map((id) => `前の人の行 ${id}`),
      ...meNotes(w.ctx, w.tab).map((id) => `前の人の「戻す」の一言 ${id}`),
      ...(removeBtn(w.ctx, w.tab, w.target) !== null ? ['前の人の行の「もう気にしない」'] : []),
    ],
    newUserShows: (w: W) => meRows(w.ctx, w.tab).join() === w.ownerIds.join(),
  }
}

function specOf(name: string, removing: boolean): StandardSpec<W> {
  const method = removing ? 'PUT' : 'DELETE'
  const tolerantTrigger = (w: W) => {
    // 離れて戻った画面など、押す相手（行・一言）がもうないときは、押さない（押せるなら押す）
    const el = removing ? removeBtn(w.ctx, w.tab, w.target) : restoreBtn(w.ctx, w.tab, w.target)
    if (el) click(el)
  }
  return {
    name,
    isRequest: isDismissChange(method),
    open: () => openFor(!removing),
    trigger: tolerantTrigger,
    // もう気にしない：サーバーで外れていれば 1。戻す：サーバーで戻っていれば 1（2 回押しで 2 にならない・失敗で 1 にならない）
    records: (w) => (w.m.api.isDismissed(w.target) === removing ? 1 : 0),
    unsure: removing ? MINE_DISMISS_UNSURE : MINE_RESTORE_UNSURE,
    certain: 'できませんでした', // 結果が分からないときに、この言い切りを出してはいけない（確かな失敗の場面は notApplicable）
    armCertain: (api) => api.replyError(isDismissChange(method), 400, 'invalid', MSG.invalid),
    // 失敗のあとも、押す前の状態（行・一言が残り、押せる）
    inputKept: (w) =>
      removing
        ? meRows(w.ctx, w.tab).includes(w.target) && !isDisabled(needRemoveBtn(w.ctx, w.tab, w.target))
        : restoreBtn(w.ctx, w.tab, w.target) !== null && !isDisabled(restoreBtn(w.ctx, w.tab, w.target)),
    banner: (w) => `${dismissBanner(w.ctx)}${alertText(w.ctx)}`,
    leave: {
      away: async (w) => {
        await w.ctx.router.push(urlOf(w.m.r2))
      },
      back: async (w) => {
        await w.ctx.router.push(mePath(w.tab))
        await settle(8) // 戻った画面の一覧の読み込みを待つ
      },
    },
    otherUser: {
      // 別の人（作者）に変わる。作者は自分の失敗の記録を持つ（前の人の返事が、その状態を変えない）
      switchTo: async (w) => switchUserTo(w.ctx, w.m.owner, mePath(w.tab)),
      expectClean: (w) => {
        if (w.m.api.revengeIds(w.m.owner).some((id) => w.m.api.isDismissed(id))) throw new Error('別の人の記録の外した印が、前の人の操作で変わっている（別の人の名前・札で送った）')
        if (meNotes(w.ctx, w.tab).length > 0) throw new Error('別の人の画面に、前の人の「戻す」の一言が出ている')
        if (meRows(w.ctx, w.tab).includes(w.target)) throw new Error('別の人の一覧に、前の人の行が出ている')
      },
      // 対：別の人にならなければ、同じ返事で、外す＝行が外れて一言・戻す＝一言が消えて行が戻る
      sameUserShows: (w) => (removing ? !meRows(w.ctx, w.tab).includes(w.target) && meNotes(w.ctx, w.tab).includes(w.target) : meNotes(w.ctx, w.tab).length === 0 && meRows(w.ctx, w.tab).includes(w.target)),
    },
    switchWindow: switchWindow(),
    notApplicable: removing ? { certain: NOT_CERTAIN } : { certain: NOT_CERTAIN, timeout: NO_TIMEOUT_FOR_RESTORE },
  }
}

describeStandardScenes<W>(specOf('もう気にしない', true))
describeStandardScenes<W>(specOf('戻す（リベンジ待ち）', false))
