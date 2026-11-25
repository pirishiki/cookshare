// 標準の場面（src/testing/standardScenes.ts）を、マイ記録（`/me`）の 4 つの「押す操作」に当てる（第 3 段階 3-3 の ②-1。SC101〜SC103 の標準の場面）。
// 2 回押し・離れて戻る（A→B→A）・別の人・通信切れ・時間切れ・読めない返事・人が変わった直後の窓を、操作ごとに手で書き漏らさない仕組み。
// 待たせた要求が本当に止まっているかは、標準の場面の中で gate.pending で確かめる。雛形：mine-toggle-standard-scenes.test.ts・tips-standard-scenes.test.ts。
// 4 つの操作：定番を外す（DELETE /staple）・作りたいを外す（DELETE /want）・戻す（定番。PUT /staple）・戻す（作りたい。PUT /want）。
// 確かめる部品は、マイ記録の一覧の行の「外す」と、外したあとの一言の「戻す」（名前と探し方は src/testing/mineScenes.ts の「`/me` 側」の節）。
//
// 「確かな失敗（code のある 4xx）」の場面は、4 つとも当てはまらない（理由は notApplicable に書いた）：設計書（2.2 節「外す」「戻す」「外すの失敗」）は、外す・戻すの失敗を
// 結果が分からない・404・429（戻すだけ）・401 で扱い、ほかの code 付きの 4xx（400 など）を、この道は返さない。意味のある 404・429・401 は全マスの表
// （mine-remove-matrix.test.ts）と mine-remove.test.ts が確かめる。
// 「時間切れ」の場面は、戻す（2 つ）では当てはまらない（理由を書いた）：戻すの一言は「分からない」のあと 8 秒数え直して消えるので、「時間切れのあと 20 秒たっても帯が変わらない」を
// 確かめるこの場面と合わない。時間切れと 8 秒の境目は mine-remove.test.ts に手で書いた（偽の時計）。
import { click, isDisabled, settle } from './testing/harness'
import { MSG } from './testing/fakeApi'
import {
  mineWorld, seedMineList, newestFirst, openMe, mePath, tabOfKind, meRows, meNotes, needRemoveBtn, removeBtn, restoreBtn, removeRow, meBanner, isMineChange, isHeadRead, switchUserTo,
  urlOf, alertText, type MineKind, type MineTab,
} from './testing/mineScenes'
import { describeStandardScenes, type StandardSpec, type World } from './testing/standardScenes'
import { MINE_RESTORE_UNSURE, mineUnsure } from './mineText'

type MW = ReturnType<typeof mineWorld>
type W = World & { m: MW; kind: MineKind; tab: MineTab; target: number; ownerIds: number[] }

const NOT_CERTAIN =
  '外す・戻すの失敗は、結果が分からないもの・404・429（戻すだけ）・401 で扱い、ほかの code 付きの 4xx を返さない（設計書 2.2 節の「外す」「戻す」「外すの失敗」・SC102）。意味のある 404・429・401 は全マスの表（mine-remove-matrix.test.ts）と mine-remove.test.ts が確かめる'
const NO_TIMEOUT_FOR_RESTORE =
  '戻すの一言は、結果が分からない失敗のあと 8 秒数え直して消える（設計書 2.2 節の「戻す」）。この場面の「時間切れのあと 20 秒たっても帯が変わらない」と合わない。時間切れと 8 秒の境目は mine-remove.test.ts に偽の時計で手で書いた'

/** 見ている人 me の一覧（3 件）と、別の人（作者）の一覧（2 件・別のレシピ）。me の先頭の行（target）を相手にする。restore のときは、外して一言を出した状態にする */
async function openFor(kind: MineKind, restoring: boolean): Promise<W> {
  const m = mineWorld()
  const rs = seedMineList(m, kind, 3)
  const target = newestFirst(rs)[0]
  const ownerRs = seedMineList(m, kind, 2, { user: m.owner, prefix: '作者の' })
  // 作者も、me と同じ target を付けている（外す：前の人の返事が、新しい人の行を消さないことの確認）。戻すのときは付けない（前の人の返事が、新しい人に付けないことの確認）
  if (!restoring) m.api.seedMine(kind, m.owner, rs[rs.length - 1])
  const tab = tabOfKind(kind)
  const ctx = await openMe(m, tab)
  if (restoring) {
    await removeRow(ctx, kind, target)
    if (meNotes(ctx, tab).join() !== String(target)) throw new Error('前提：外したあとの一言が出ていない')
  }
  return { api: m.api, ctx, m, kind, tab, target, ownerIds: newestFirst(ownerRs) }
}

/** 人が変わった直後の窓（2 つの操作で共通）：前の人（me）の行・一言（戻す）が、別の人（作者）に変わった直後、その人の一覧の読み込みの返事が届く前に、画面に見えない・押せない */
function switchWindowFor(kind: MineKind) {
  return {
    async open(): Promise<W> {
      // 前の人の痕跡が出る状態：行（外す）と、外したあとの一言（戻す）の両方
      return openFor(kind, true)
    },
    async switchHeld(w: W) {
      let gate!: ReturnType<typeof w.api.hold>
      await switchUserTo(w.ctx, w.m.owner, mePath(w.tab), () => {
        gate = w.api.hold(isHeadRead(kind)) // ログインのあとの、新しい人の一覧の最初の読み込みを止める
      })
      return async () => {
        gate.releaseAll()
      }
    },
    traces: (w: W) => [
      ...meRows(w.ctx, w.tab).map((id) => `前の人の行 ${id}`),
      ...meNotes(w.ctx, w.tab).map((id) => `前の人の「戻す」の一言 ${id}`),
      ...(removeBtn(w.ctx, w.tab, w.target) !== null ? ['前の人の行の「外す」'] : []),
    ],
    // 対：返事が届けば、別の人（作者）の一覧が出る（何も出ない画面で窓の確かめが通っただけ、を防ぐ）
    newUserShows: (w: W) => meRows(w.ctx, w.tab).join() === w.ownerIds.join(),
  }
}

/** 1 つの操作の spec を作る。removing＝外す（DELETE）・でなければ戻す（PUT） */
function specOf(name: string, kind: MineKind, removing: boolean): StandardSpec<W> {
  const method = removing ? 'DELETE' : 'PUT'
  const tolerantTrigger = (w: W) => {
    // 離れて戻った画面など、押す相手（行・一言）がもうないときは、押さない（押せるなら押す）
    const el = removing ? removeBtn(w.ctx, w.tab, w.target) : restoreBtn(w.ctx, w.tab, w.target)
    if (el) click(el)
  }
  return {
    name,
    isRequest: isMineChange(kind, method),
    open: () => openFor(kind, !removing),
    trigger: tolerantTrigger,
    // 外す：サーバーで外れていれば 1。戻す：サーバーで戻っていれば 1（2 回押しで 2 にならない・失敗で 1 にならない）
    records: (w) => {
      const r = w.m.api.recipes.find((x) => x.id === w.target)!
      return w.m.api.mineHas(kind, w.m.me, r) === !removing ? 1 : 0
    },
    unsure: removing ? mineUnsure(kind, false) : MINE_RESTORE_UNSURE,
    certain: 'できませんでした', // 結果が分からないときに、この言い切りを出してはいけない（確かな失敗の場面は notApplicable）
    armCertain: (api) => api.replyError(isMineChange(kind, method), 400, 'invalid', MSG.invalid),
    // 失敗のあとも、押す前の状態（行・一言が残り、押せる）
    inputKept: (w) =>
      removing
        ? meRows(w.ctx, w.tab).includes(w.target) && !isDisabled(needRemoveBtn(w.ctx, w.tab, w.target))
        : restoreBtn(w.ctx, w.tab, w.target) !== null && !isDisabled(restoreBtn(w.ctx, w.tab, w.target)),
    banner: (w) => `${meBanner(w.ctx, kind)}${alertText(w.ctx)}`,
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
      // 別の人（作者）に変わる。外す：作者も同じレシピを付けている。戻す：作者は付けていない
      switchTo: async (w) => switchUserTo(w.ctx, w.m.owner, mePath(w.tab)),
      expectClean: (w) => {
        const r = w.m.api.recipes.find((x) => x.id === w.target)!
        if (w.m.api.mineHas(kind, w.m.owner, r) !== removing) throw new Error('別の人の付けた状態が、前の人の操作で変わっている（別の人の名前・札で送った）')
        if (meNotes(w.ctx, w.tab).length > 0) throw new Error('別の人の画面に、前の人の「戻す」の一言が出ている')
        if (removing && !meRows(w.ctx, w.tab).includes(w.target)) throw new Error('別の人の一覧から、前の人の「外す」の返事で行が消えた')
        if (!removing && meRows(w.ctx, w.tab).includes(w.target)) throw new Error('別の人の一覧に、前の人の「戻す」の返事で行が出た')
      },
      // 対：別の人にならなければ、同じ返事で、外す＝行が外れて一言・戻す＝一言が消えて行が先頭
      sameUserShows: (w) => (removing ? !meRows(w.ctx, w.tab).includes(w.target) && meNotes(w.ctx, w.tab).includes(w.target) : meNotes(w.ctx, w.tab).length === 0 && meRows(w.ctx, w.tab)[0] === w.target),
    },
    switchWindow: switchWindowFor(kind),
    notApplicable: removing ? { certain: NOT_CERTAIN } : { certain: NOT_CERTAIN, timeout: NO_TIMEOUT_FOR_RESTORE },
  }
}

describeStandardScenes<W>(specOf('定番を外す', 'staple', true))
describeStandardScenes<W>(specOf('作りたいを外す', 'want', true))
describeStandardScenes<W>(specOf('戻す（定番）', 'staple', false))
describeStandardScenes<W>(specOf('戻す（作りたい）', 'want', false))
