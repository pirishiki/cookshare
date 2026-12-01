// みんなのコツの「遅れた返事の札の確かめ」（src/tipsLoadGuard.ts。純粋な関数）の確かめ。2026-11-23 に、ユーザーが B（作りの見直し）で決定：
// 読み直しの重なり・遅れた返事の指摘が 3 回続いたので、一覧の世代（listGen）・成功の通し番号（successSeq）・人・画面にいるか（alive）の
// 確かめを、読み込みの種類ごとに別々に書かず、この 1 つの判定に集めた。画面（TipsSection.vue）は、判定の理由ごとの動きだけを書く。
// 決まりの本体は docs/screen-design-stage3.md の 2.1 節「読み直しの返事と、なるほど・消すの成功の順番」「読み進め」「人が変わったとき」。
// 画面なしで、悪い例（古い世代・成功のあと・人が変わった・離れた・札切れ・A→B→A）と良い例を表で確かめる。
import { describe, it, expect } from 'vitest'
import { takeLoadTicket, judgeReply, judgeExpiry, inLogoutWindow, LOAD_KINDS, VERDICTS, type LoadKind, type LoadNow, type Verdict } from './tipsLoadGuard'

const base: LoadNow = { alive: true, listGen: 3, successSeq: 5, user: 7, logoutSeq: 2 }
type Case = { name: string; kind: LoadKind; now: Partial<LoadNow>; expired?: boolean; want: Verdict }

// 表：読み込みの種類 4 つ × 札を取ったあとに起きたこと。期待は、種類ごとの意味（先頭・続きは一覧の世代と成功の順番を見る。
// 404 の判定・なるほどと消すの返事は、一覧の中身を使わないので、世代と成功の順番は見ない）
const CASES: Case[] = [
  // 良い例：何も変わっていない
  ...LOAD_KINDS.map((kind) => ({ name: `${kind}：何も変わっていない`, kind, now: {}, want: 'use' as Verdict })),
  // 人が変わった（ログアウト・別の人）：どの種類も混ぜない
  ...LOAD_KINDS.map((kind) => ({ name: `${kind}：人が変わった（ログアウト）`, kind, now: { user: null }, want: 'userChanged' as Verdict })),
  ...LOAD_KINDS.map((kind) => ({ name: `${kind}：人が変わった（別の人）`, kind, now: { user: 8 }, want: 'userChanged' as Verdict })),
  // 離れた（部品が外れた。A→B→A も、戻った画面は別の部品なので、古い部品から見れば離れた）
  ...LOAD_KINDS.map((kind) => ({ name: `${kind}：離れた（A→B→A の古い部品）`, kind, now: { alive: false }, want: 'left' as Verdict })),
  // 人が変わって、しかも離れた：人が変わったほうを先に言う（離れた画面の一言を、前の人の分として出さない）
  ...LOAD_KINDS.map((kind) => ({ name: `${kind}：人が変わって離れた`, kind, now: { alive: false, user: 8 }, want: 'userChanged' as Verdict })),
  // 古い世代（あとから先頭からの読み直しが始まった・レシピごと消えた）：一覧を読む 2 つだけ捨てる
  { name: 'head：古い世代', kind: 'head', now: { listGen: 4 }, want: 'superseded' },
  { name: 'more：古い世代', kind: 'more', now: { listGen: 4 }, want: 'superseded' },
  { name: 'judge：古い世代でも、判定には使える', kind: 'judge', now: { listGen: 4 }, want: 'use' },
  { name: 'action：古い世代でも、なるほど・消すの返事は使える', kind: 'action', now: { listGen: 4 }, want: 'use' },
  // 成功のあと（要求を出したあとに、なるほど・消すの成功が確定した）：一覧を読む 2 つは、捨てて読み直し直す
  { name: 'head：成功のあと', kind: 'head', now: { successSeq: 6 }, want: 'redo' },
  { name: 'more：成功のあと', kind: 'more', now: { successSeq: 6 }, want: 'redo' },
  { name: 'judge：成功のあとでも、判定には使える', kind: 'judge', now: { successSeq: 6 }, want: 'use' },
  { name: 'action：成功のあとでも使える', kind: 'action', now: { successSeq: 6 }, want: 'use' },
  // 古い世代と成功のあとが重なった：古い世代を先に言う（新しい読み直しが走っているので、読み直し直さない＝1 本に畳む）
  { name: 'head：古い世代で、成功のあと', kind: 'head', now: { listGen: 4, successSeq: 6 }, want: 'superseded' },
  { name: 'more：古い世代で、成功のあと', kind: 'more', now: { listGen: 4, successSeq: 6 }, want: 'superseded' },
  // 札切れ（取り直しもだめで、この返事のせいでログアウトの状態になった）：人が変わった・成功のあとは見ず、返事を使う（失敗として出し、読み直しを繰り返さない）
  { name: 'head：札切れ（人がいなくなったのはこの返事のせい）', kind: 'head', now: { user: null }, expired: true, want: 'use' },
  { name: 'head：札切れで、成功のあと', kind: 'head', now: { user: null, successSeq: 6 }, expired: true, want: 'use' },
  { name: 'head：札切れでも、古い世代なら捨てる', kind: 'head', now: { user: null, listGen: 4 }, expired: true, want: 'superseded' },
  { name: 'head：札切れでも、離れたら捨てる', kind: 'head', now: { user: null, alive: false }, expired: true, want: 'left' },
  // ログアウトの窓（2026-11-25 の最初のレビューの必須 1）：ログアウトを押したあと（明示のログアウトの通し番号が進んだ）に届いた札切れの 401 は、
  // 札切れとして扱わない（ログイン画面へ飛ばない）＝人が変わった・離れた扱い。本物の札切れ（通し番号が同じ）だけ、今までどおり
  ...(['head', 'more'] as const).flatMap((kind) => [
    { name: `${kind}：札切れでも、ログアウトを押したあと（通し番号が進んだ）は人が変わった扱い`, kind, now: { user: null, logoutSeq: 3 }, expired: true, want: 'userChanged' as Verdict },
    { name: `${kind}：札切れでも、ログアウトを押したあとに離れたら、人が変わったほうを先に言う`, kind, now: { user: null, logoutSeq: 3, alive: false }, expired: true, want: 'userChanged' as Verdict },
    { name: `${kind}：札切れでなくても、ログアウトを押したあと（人がいない）は人が変わった`, kind, now: { user: null, logoutSeq: 3 }, expired: false, want: 'userChanged' as Verdict },
    { name: `${kind}：対：通し番号が同じ札切れ（本物）は、成功のあとでも使う`, kind, now: { user: null, successSeq: 6 }, expired: true, want: 'use' as Verdict },
  ]),
]

describe('judgeReply：遅れた返事の札の判定（表）', () => {
  it.each(CASES)('$name → $want', ({ kind, now, expired, want }) => {
    const t = takeLoadTicket(kind, base)
    expect(judgeReply(t, { ...base, ...now }, { expired })).toBe(want)
  })

  it('表は、種類 4 つ × 理由 5 つの全部の理由を、どの種類でも 1 回以上確かめている（理由の空振りがない）', () => {
    for (const v of VERDICTS) expect(CASES.some((c) => c.want === v), `理由 ${v}`).toBe(true)
    for (const k of LOAD_KINDS) for (const v of ['use', 'userChanged', 'left'] as const) expect(CASES.some((c) => c.kind === k && c.want === v), `${k}×${v}`).toBe(true)
    expect(LOAD_KINDS).toEqual(['head', 'more', 'judge', 'action'])
    expect(VERDICTS).toEqual(['use', 'userChanged', 'left', 'superseded', 'redo'])
  })
})

// 2026-11-23（再レビュー 3 回目の推奨 1）：札を取った時点でログインなし、返事のときに別の人。どの種類でも「人が変わった」
describe('judgeReply：ログインなしで札を取り、返事のときに別の人がいる', () => {
  const anon: LoadNow = { ...base, user: null }
  it.each(LOAD_KINDS)('%s：ログインなし → 別の人は userChanged（null のときに人を比べない形を落とす）', (kind) => {
    expect(judgeReply(takeLoadTicket(kind, anon), { ...anon, user: 5 })).toBe('userChanged')
  })
  it.each(LOAD_KINDS)('%s：対：ログインなしのままなら use', (kind) => {
    expect(judgeReply(takeLoadTicket(kind, anon), anon)).toBe('use')
  })
})

// ログアウトの窓（ログアウトを押してから通信が終わるまで）と、同じ人が残る札切れの悪い例。judgeExpiry（札切れの行き先）・inLogoutWindow（窓の中か）
describe('judgeExpiry・inLogoutWindow：悪い例の表（ログアウトの窓・同じ人が残る）', () => {
  const t = { user: 7, logoutSeq: 2 }
  it.each([
    ['人がいない・通し番号が同じ（本物の札切れ）', { user: null, logoutSeq: 2 }, 'login', false],
    ['同じ人が残る・通し番号が同じ', { user: 7, logoutSeq: 2 }, 'unsure', false],
    ['別の人・通し番号が同じ', { user: 8, logoutSeq: 2 }, 'ignore', false],
    ['人がいない・通し番号が進んだ（ログアウトの窓）', { user: null, logoutSeq: 3 }, 'ignore', true],
    ['同じ人が入り直した・通し番号が進んだ', { user: 7, logoutSeq: 3 }, 'ignore', false],
    ['別の人・通し番号が進んだ', { user: 8, logoutSeq: 3 }, 'ignore', false],
  ] as const)('%s → %s（窓の中＝%s）', (_n, now, verdict, inWindow) => {
    expect(judgeExpiry(t, now)).toBe(verdict)
    expect(inLogoutWindow(t.logoutSeq, now)).toBe(inWindow)
  })
  it('judgeReply：札切れでも、ログアウトの窓（通し番号が進んだ）なら人が変わった扱い。同じ通し番号なら札切れ（本物）として使う', () => {
    const b: LoadNow = { alive: true, listGen: 1, successSeq: 1, user: 7, logoutSeq: 2 }
    for (const kind of ['head', 'more'] as const) {
      const ticket = takeLoadTicket(kind, b)
      expect(judgeReply(ticket, { ...b, user: null, logoutSeq: 3 }, { expired: true })).toBe('userChanged')
      expect(judgeReply(ticket, { ...b, user: null }, { expired: true })).toBe('use')
    }
  })
})

describe('takeLoadTicket：札は、取った時点の値を控える（あとで今の値が変わっても、札は変わらない）', () => {
  it('種類と、世代・成功の通し番号・人・明示のログアウトの通し番号を写す。画面にいるか（alive）は控えない（返事のときの今の値だけを見る）', () => {
    const now = { ...base }
    const t = takeLoadTicket('more', now)
    expect(t).toEqual({ kind: 'more', listGen: 3, successSeq: 5, user: 7, logoutSeq: 2 })
    now.listGen = 9
    now.successSeq = 9
    now.user = 9
    now.logoutSeq = 9
    expect(t).toEqual({ kind: 'more', listGen: 3, successSeq: 5, user: 7, logoutSeq: 2 })
  })
  it('対：札を取り直せば、今の値で「使ってよい」になる', () => {
    const later: LoadNow = { alive: true, listGen: 4, successSeq: 6, user: 8, logoutSeq: 3 }
    expect(judgeReply(takeLoadTicket('head', base), later)).toBe('userChanged')
    expect(judgeReply(takeLoadTicket('head', later), later)).toBe('use')
  })
})
