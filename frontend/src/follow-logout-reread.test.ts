// 3-6 の画面：その場でログアウトしたあとの、ユーザーの画面の札なしの読み直し（R3）の返事（2026-11-29、最初のレビューの R2・分かれ道 G13・G15）。
// 決まりの本体は docs/screen-design-social.md の 3 節「人が変わった直後」の箇条（G13：部品を作り直さず、数を送った順で台帳に入れる・
// G15：R3 が失敗したら画面は替えず「数を更新できませんでした」だけ・404 なら画面を「このユーザーは見つかりません」に替える）。
// 数の読み直しの全マスの表（follow-count-matrix.test.ts）は、R3 の返事を止めたまま返さない。R3 の返事は、その表の範囲の外の出来事として、
// ここで小さな表にして流す（チェックリストの共通の手順 2「表の範囲の外にする出来事は、別の小さな表で確かめる」）。
// 軸：R1（押した 204 のあとの読み直し）の結果 2 × R3 の結果 3 × 届く順 2（R1 が先・R3 が先）＝ 12 マス。除くマスはない。
// 答えの決まり（台帳の決まり＝toggleCount.ts。送った順は R1 が 1 番・R3 が 2 番）：
//   - 画面が替わる：R3 が 404
//   - 数：R3 が成功なら R3 の数・でなければ R1 が成功なら R1 の数・どちらでもなければ開いたときの数
//   - 「数を更新できませんでした」：R3 が失敗したときだけ（R1 の失敗は、あとに R3 を送ったので一言にならない）
import { describe, it, expect, vi } from 'vitest'
import { settle, click } from './testing/harness'
import { MSG, isUserGet } from './testing/fakeApi'
import { crossProduct } from './testing/matrixRows'
import { logoutInPlace } from './testing/mineScenes'
import { openFollow, needFollowBtn, followersText, followersOf, followBtn, showsGone, countNoteShown, tap } from './testing/followScenes'

vi.setConfig({ testTimeout: 30000 })

const AXES = { r1: ['ok', 'fail'], r3: ['ok', 'fail', 'gone'], order: ['r1First', 'r3First'] } as const
type Cell = { r1: (typeof AXES.r1)[number]; r3: (typeof AXES.r3)[number]; order: (typeof AXES.order)[number] }
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>) as Cell[]

const INITIAL = 3
const R1_N = 7
const R3_N = 11

function expected(c: Cell) {
  const gone = c.r3 === 'gone'
  const count = c.r3 === 'ok' ? R3_N : c.r1 === 'ok' ? R1_N : INITIAL
  return { gone, count, note: c.r3 === 'fail' }
}

describe('ログアウトのあとの読み直し（R3）：表の数がちょうど', () => {
  it('2 × 3 × 2 ＝ 12 マス', () => {
    expect(cells).toHaveLength(12)
  })
})

describe('ログアウトのあとの読み直し（R3）：マスを 1 つずつ画面で実行する', () => {
  it.each(cells.map((c) => [`${c.r1}・${c.r3}・${c.order}`, c] as const))('%s', async (_n, c) => {
    const e = expected(c)
    const w = await openFollow({ init: 'off', others: INITIAL })
    const { api, ctx, t } = w
    expect(followersText(ctx, t), '前提：開いたときの数').toBe(followersOf(INITIAL))
    const reads = tap(api, isUserGet(t.id))
    click(needFollowBtn(ctx))
    await settle(8)
    expect(reads.pending(), '前提：204 のあとの読み直し R1 が止まっている').toHaveLength(1)
    const r1 = reads.all[0]
    await logoutInPlace(ctx)
    await settle(6)
    expect(reads.pending(), '前提：ログアウトのあとの読み直し R3 も止まっている（R1 と R3 の 2 本）').toHaveLength(2)
    const r3 = reads.all[1]
    expect(r3.req.headers['authorization'], 'R3 は札なし').toBeUndefined()
    const reply = (x: typeof r1, kind: 'ok' | 'fail' | 'gone', n: number) => {
      if (kind === 'ok') x.release((b) => ({ ...b, followers: n }))
      else if (kind === 'fail') x.fail()
      else x.respond(404, { code: 'not_found', detail: MSG.notFound })
    }
    if (c.order === 'r1First') {
      reply(r1, c.r1, R1_N)
      await settle(6)
      reply(r3, c.r3, R3_N)
    } else {
      reply(r3, c.r3, R3_N)
      await settle(6)
      reply(r1, c.r1, R1_N)
    }
    await settle(8)
    if (e.gone) {
      expect(showsGone(ctx), 'R3 が 404：画面を「このユーザーは見つかりません」に替える').toBe(true)
      expect(followBtn(ctx), 'ボタンは消す').toBeNull()
      return
    }
    expect(showsGone(ctx)).toBe(false)
    expect(followBtn(ctx), 'R3 が失敗しても、画面は替えない（ボタンは残る＝G15）').not.toBeNull()
    expect(ctx.has('ユーザーを読み込めませんでした'), '読み込みの失敗の画面にしない（G15）').toBe(false)
    expect(followersText(ctx, t), '数は送った順がいちばんあとの成功').toBe(followersOf(e.count))
    expect(countNoteShown(ctx), '「数を更新できませんでした」').toBe(e.note)
  })
})
