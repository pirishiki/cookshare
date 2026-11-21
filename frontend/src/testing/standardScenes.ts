// 標準の場面を、1 つの「押す操作」ごとに自動で作るテスト部品（仕組み 1。2026-11-21 にユーザーが決定）。
// 目的：2 回押し・離れて戻る・別の人・通信切れ・時間切れ・読めない返事・確かな失敗を、画面ごとに手で書き漏らさない
// （3-1 の画面のレビューで、同じ形の指摘が 5 回以上続いたため）。使い方は standard-scenes-cook.test.ts と standard-scenes-edit.test.ts。
//
// 全マスの表（CLAUDE.md の 4 節の 8）：1 つの spec の「場面（SCENES の 6 つ）」の各マスは、次のどちらかにちょうど 1 回入る。
//   - 場面を自動で作る（spec が必要な手順を渡している）
//   - notApplicable に「理由つき」で書く（理由が空なら落ちる。黙って除かない）。理由が「後回し」で始まるものは it.todo で出力に残る
//   spec が手順を渡したのに notApplicable にも書いたとき、または、どちらもないときも落ちる。
// ※ 軸は「場面」だけ。「押す操作」の一覧（変更系のルート）と spec の突き合わせは未対応＝新しい操作の spec の書き忘れは、この部品では落ちない
//   （要件定義書の「機械で防ぐ仕組み」の行に後回しとして記録）。name の重複だけは落とす。
// ※ 待たせた要求が本当に止まっているかを、gate.pending で必ず確かめる（送られないと、空振りで通ってしまうため）。
import { describe, it, expect, vi, afterEach } from 'vitest'
import { settle, type Ctx } from './harness'
import type { FakeApi } from './fakeApi'
import { UNCERTAIN_KINDS, type Match } from './cooksScenes'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

export const SCENES = [
  'doublePress', // 送っている間に 2 回押す
  'uncertain', // 結果が分からない失敗（UNCERTAIN_KINDS の 6 通り）
  'certain', // 確かな失敗（code のある 4xx）
  'timeout', // 時間切れ（30 秒）と、そのあとの遅れ
  'leaveAndBack', // 送っている間に離れて戻る（A→B→A）。戻る前に返事が届く場合も
  'otherUser', // 送っている間に別の人になる（成功・失敗の返事）
] as const
export type SceneName = (typeof SCENES)[number]

export type World = { api: FakeApi; ctx: Ctx }

export type StandardSpec<W extends World = World> = {
  /** 押す操作の名前（テスト名に出る。重複は落ちる） */
  name: string
  /** この操作が送る要求 */
  isRequest: Match
  /** 画面を開き、押せる直前（入力ずみ）にする */
  open(): Promise<W>
  /** 押す（待たない） */
  trigger(w: W): void
  /** サーバーに残った記録の数（2 回押しで 2 にならない・失敗で 1 にならない、の確かめに使う） */
  records(w: W): number
  /** 画面の「分かりません」の帯の文字（この文字が帯に出る） */
  unsure: string
  /** 画面の「できませんでした」の帯の文字（結果が分からないときは出してはいけない） */
  certain: string
  /** 確かな失敗（code のある 4xx）をサーバーに仕込む */
  armCertain(api: FakeApi): void
  /** 失敗のあとも、入力（や押せる状態）が残っているか */
  inputKept(w: W): boolean
  /** 帯の文字（role="alert" をつないだもの）。何も出ていなければ空 */
  banner(w: W): string
  /** A→B→A：別の画面へ行って、同じ画面へ戻る */
  leave?: { away(w: W): Promise<void>; back(w: W): Promise<void> }
  /**
   * 送っている間に別の人になる。
   * expectClean＝別の人の画面に前の人の結果が混ざっていないこと。
   * sameUserShows＝対：別の人にならなければ、同じ返事で成功の結果が画面に出ること（expectClean が空振りでないことの確かめ）
   */
  otherUser?: { switchTo(w: W): Promise<void>; expectClean(w: W): void; sameUserShows(w: W): boolean }
  /** 当てはまらない場面と、その理由（理由は必須。「後回し」で始めると it.todo で残る） */
  notApplicable?: Partial<Record<SceneName, string>>
}

const hasHandsFor = (s: StandardSpec<any>, n: SceneName): boolean =>
  n === 'leaveAndBack' ? !!s.leave : n === 'otherUser' ? !!s.otherUser : true

const names = new Set<string>()

/** 全マスの表の突き合わせ：どの場面も「作る」か「理由つきで当てはまらない」のちょうど 1 つ */
export function checkCoverage(s: StandardSpec<any>): void {
  for (const n of SCENES) {
    const reason = s.notApplicable?.[n]
    const has = hasHandsFor(s, n)
    if (reason !== undefined && reason.trim() === '') throw new Error(`${s.name}：${n} の「当てはまらない」の理由が空`)
    if (reason !== undefined && has && (n === 'leaveAndBack' || n === 'otherUser'))
      throw new Error(`${s.name}：${n} は手順を渡したのに notApplicable にも書いてある`)
    if (reason === undefined && !has) throw new Error(`${s.name}：${n} は手順も理由もない（黙って除かない）`)
  }
  for (const k of Object.keys(s.notApplicable ?? {})) if (!(SCENES as readonly string[]).includes(k)) throw new Error(`${s.name}：知らない場面 ${k}`)
}

export function describeStandardScenes<W extends World>(s: StandardSpec<W>): void {
  checkCoverage(s)
  if (names.has(s.name)) throw new Error(`操作の名前が重複：${s.name}`)
  names.add(s.name)
  const run = (n: SceneName) => s.notApplicable?.[n] === undefined && hasHandsFor(s, n)

  describe(`標準の場面：${s.name}`, () => {
    // 理由が「後回し」で始まるものは、出力に残す（黙って緑のままにしない）
    for (const [n, reason] of Object.entries(s.notApplicable ?? {})) if (reason.startsWith('後回し')) it.todo(`${n}：${reason}`)

    if (run('doublePress'))
      it('送っている間の 2 回押しで、記録は 1 件だけ・エラーの帯は出ない', async () => {
        const w = await s.open()
        const gate = w.api.hold(s.isRequest)
        s.trigger(w)
        await settle(4)
        expect(gate.pending, '1 回目が本当に止まっている').toBe(1)
        try {
          s.trigger(w)
        } catch {
          // 送っている間はボタンが消える画面（編集の保存など）：2 回目を押せない＝二重を防げている。ほかのエラーはここで握りつぶさない
          expect(w.ctx.container.textContent ?? '', '押せないなら、送っている最中の表示が出ている').toContain('送っています')
        }
        await settle(4)
        gate.releaseAll()
        await settle(6)
        expect(s.records(w)).toBe(1)
        expect(s.banner(w), '2 回押しで、成功したのに帯が出る形がない').toBe('')
      })

    if (run('uncertain'))
      it.each(UNCERTAIN_KINDS)('結果が分からない失敗（$name）：「分かりません」。「できませんでした」と言わない・入力を残す・記録の数が合う', async ({ saved, arm }) => {
        const w = await s.open()
        arm(w.api, s.isRequest)
        s.trigger(w)
        await settle(6)
        expect(s.banner(w)).toContain(s.unsure)
        expect(s.banner(w)).not.toContain(s.certain)
        expect(s.inputKept(w)).toBe(true)
        expect(s.records(w)).toBe(saved ? 1 : 0)
      })

    if (run('certain'))
      it('確かな失敗（400）：「できませんでした」。「分かりません」と言わない・入力を残す・記録は 0 件', async () => {
        const w = await s.open()
        s.armCertain(w.api)
        s.trigger(w)
        await settle(6)
        expect(s.banner(w)).toContain(s.certain)
        expect(s.banner(w)).not.toContain(s.unsure)
        expect(s.inputKept(w)).toBe(true)
        expect(s.records(w)).toBe(0)
      })

    if (run('timeout'))
      it('時間切れ（30 秒）：「分かりません」。入力を残す。そのあと 20 秒たっても、帯・記録は変わらない', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const w = await s.open()
        w.api.hangUntilTimeout(s.isRequest)
        s.trigger(w)
        await vi.advanceTimersByTimeAsync(30_001)
        await settle(8)
        expect(s.banner(w)).toContain(s.unsure)
        expect(s.banner(w)).not.toContain(s.certain)
        expect(s.inputKept(w)).toBe(true)
        const before = { banner: s.banner(w), records: s.records(w) }
        await vi.advanceTimersByTimeAsync(20_000) // 遅れた読み直しで、赤い帯が勝手に出ない・記録が動かない
        await settle(8)
        expect(s.banner(w)).toBe(before.banner)
        expect(s.records(w)).toBe(before.records)
      })

    if (run('leaveAndBack') && s.leave) {
      const leave = s.leave
      it('送っている間に離れて戻り、もう一度押しても、記録は 1 件だけ・帯は出ない・入力は残る（A→B→A）', async () => {
        const w = await s.open()
        const gate = w.api.hold(s.isRequest)
        s.trigger(w)
        await settle(4)
        expect(gate.pending, '1 回目が本当に止まっている').toBe(1)
        await leave.away(w)
        await leave.back(w)
        await settle(6) // 戻った画面の読み込みを待つ
        // 戻った画面が、押しても送らないか、同じ札で送るかのどちらか。どちらでも記録は 1 件
        s.trigger(w)
        await settle(4)
        gate.releaseAll()
        await settle(6)
        expect(s.records(w)).toBe(1)
        expect(s.banner(w)).toBe('')
      })
      it('離れている間に返事が届いても（戻る前）、記録は 1 件・戻ったあとの画面に帯は出ない', async () => {
        const w = await s.open()
        const gate = w.api.hold(s.isRequest)
        s.trigger(w)
        await settle(4)
        expect(gate.pending, '1 回目が本当に止まっている').toBe(1)
        await leave.away(w)
        gate.releaseAll() // 離れている間に、最初の返事が届く
        await settle(6)
        await leave.back(w)
        await settle(6)
        expect(s.records(w)).toBe(1)
        expect(s.banner(w)).toBe('')
      })
    }

    if (run('otherUser') && s.otherUser) {
      const other = s.otherUser
      it('送っている間に別の人になっても、成功の返事が別の人の画面に混ざらない', async () => {
        const w = await s.open()
        const gate = w.api.hold(s.isRequest)
        s.trigger(w)
        await settle(4)
        expect(gate.pending, '1 回目が本当に止まっている').toBe(1)
        await other.switchTo(w)
        gate.releaseAll()
        await settle(6)
        other.expectClean(w)
      })
      it('送っている間に別の人になったあと、失敗の返事が届いても、前の人の帯が別の人の画面に出ない', async () => {
        const w = await s.open()
        const gate = w.api.hold(s.isRequest)
        s.trigger(w)
        await settle(4)
        expect(gate.pending, '1 回目が本当に止まっている').toBe(1)
        await other.switchTo(w)
        gate.fail() // 通信切れ（結果が分からない失敗）
        await settle(6)
        expect(s.banner(w)).not.toContain(s.unsure)
        expect(s.banner(w)).not.toContain(s.certain)
        other.expectClean(w)
      })
      it('対：別の人にならなければ、同じ返事で成功の結果が画面に出る（expectClean が空振りでないことの確かめ）', async () => {
        const w = await s.open()
        const gate = w.api.hold(s.isRequest)
        s.trigger(w)
        await settle(4)
        expect(gate.pending).toBe(1)
        gate.releaseAll()
        await settle(6)
        expect(other.sameUserShows(w)).toBe(true)
      })
    }
  })
}
