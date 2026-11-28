// 3-6 の画面：その場でログアウトしたあとの、ユーザーの画面の札なしの読み直し（R3）の返事（2026-11-29、最初のレビューの R2・
// 再レビュー 1 回目の必須 2・3・分かれ道 G13・G15・G18）。
// 決まりの本体は docs/screen-design-social.md の 3 節「人が変わった直後」の箇条（G13：部品を作り直さず、数を送った順で台帳に入れる・
// G15：R3 が失敗したら画面は替えず「数を更新できませんでした」だけ・404 なら画面を「このユーザーは見つかりません」に替える・
// G18：相手がいない（404）と一度分かったら、あとで成功が届いても「見つかりません」のまま）。
// 数の読み直しの全マスの表（follow-count-matrix.test.ts）は、R3 の返事を止めたまま返さない。R3 の返事は、その表の範囲の外の出来事として、
// ここで小さな表にして流す（チェックリストの共通の手順 2「表の範囲の外にする出来事は、別の小さな表で確かめる」）。
// 送った順は 2 通り（どちらも、ログアウトはその場で画面を外さない）：
//   - 表 A「押した 204 のあとにログアウト」：押す → 204 → 数の読み直し R1 を送る → ログアウト → R3 を送る（R1 が先・R3 があと）
//   - 表 B「送っている途中にログアウト」：押す（PUT を止める）→ ログアウト → R3 を送る → PUT の 204 → R2 を送る（R3 が先・R2 があと）
// 軸：先に送った読み直しの結果 3 × あとに送った読み直しの結果 3 × 届く順 2（先に送ったほうが先に届く・あとに送ったほうが先に届く）＝ 18 マス × 2 表 ＝ 36 マス。除くマスはない。
// 答えの決まり（台帳の決まり＝toggleCount.ts の「送った順」。画面の替わり方は G18）：
//   - 画面が替わる：どちらかが 404（あとで成功が届いても戻さない）
//   - 数：あとに送ったほうが成功ならその数・でなければ先に送ったほうが成功ならその数・どちらでもなければ開いたときの数
//   - 「数を更新できませんでした」：あとに送ったほうが失敗したときだけ（先に送ったほうの失敗は、あとに送ったものがあるので一言にならない）
import { describe, it, expect, vi } from 'vitest'
import { settle, click } from './testing/harness'
import { MSG, isFollowChange, isUserGet } from './testing/fakeApi'
import { crossProduct } from './testing/matrixRows'
import { logoutInPlace } from './testing/mineScenes'
import { openFollow, needFollowBtn, followersText, followersOf, followBtn, showsGone, countNoteShown, tap, type TapEntry } from './testing/followScenes'

vi.setConfig({ testTimeout: 30000 })

const AXES = {
  table: ['afterPress', 'whileSending'],
  first: ['ok', 'fail', 'gone'],
  second: ['ok', 'fail', 'gone'],
  order: ['firstArrivesFirst', 'secondArrivesFirst'],
} as const
type Res = (typeof AXES.first)[number]
type Cell = { table: (typeof AXES.table)[number]; first: Res; second: Res; order: (typeof AXES.order)[number] }
const cells = crossProduct(AXES as unknown as Record<string, readonly string[]>) as Cell[]

const INITIAL = 3
const FIRST_N = 7
const SECOND_N = 11

function expected(c: Cell) {
  const gone = c.first === 'gone' || c.second === 'gone'
  const count = c.second === 'ok' ? SECOND_N : c.first === 'ok' ? FIRST_N : INITIAL
  return { gone, count, note: c.second === 'fail' }
}

describe('ログアウトのあとの読み直し（R3）：表の数がちょうど', () => {
  it('2 表 × 3 × 3 × 2 ＝ 36 マス', () => {
    expect(cells).toHaveLength(36)
  })
})

const reply = (x: TapEntry, kind: Res, n: number) => {
  if (kind === 'ok') x.release((b) => ({ ...b, followers: n }))
  else if (kind === 'fail') x.fail()
  else x.respond(404, { code: 'not_found', detail: MSG.notFound })
}

describe('ログアウトのあとの読み直し（R3）：マスを 1 つずつ画面で実行する', () => {
  it.each(cells.map((c) => [`${c.table}・${c.first}・${c.second}・${c.order}`, c] as const))('%s', async (_n, c) => {
    const e = expected(c)
    const w = await openFollow({ init: 'off', others: INITIAL })
    const { api, ctx, t } = w
    expect(followersText(ctx, t), '前提：開いたときの数').toBe(followersOf(INITIAL))
    const reads = tap(api, isUserGet(t.id))
    let first: TapEntry
    let second: TapEntry
    if (c.table === 'afterPress') {
      // 押す → 204 → R1 → ログアウト → R3
      click(needFollowBtn(ctx))
      await settle(8)
      expect(reads.pending(), '前提：204 のあとの読み直し R1 が止まっている').toHaveLength(1)
      await logoutInPlace(ctx)
      await settle(6)
      expect(reads.pending(), '前提：ログアウトのあとの読み直し R3 も止まっている（2 本）').toHaveLength(2)
      first = reads.all[0]
      second = reads.all[1]
      expect(second.req.headers['authorization'], 'R3 は札なし').toBeUndefined()
    } else {
      // 押す（PUT を止める）→ ログアウト → R3 → PUT の 204 → R2
      const put = api.hold(isFollowChange('PUT'))
      click(needFollowBtn(ctx))
      await settle(4)
      expect(put.pending, '前提：押した PUT が止まっている').toBe(1)
      await logoutInPlace(ctx)
      await settle(6)
      expect(reads.pending(), '前提：ログアウトのあとの読み直し R3 が止まっている').toHaveLength(1)
      // サーバーはログアウトの前に PUT を受け取って保存し、返事（204）だけが遅れて届く形（本物に流すと、ログアウトで札が失効していて 401 になる。
      // follow-count-matrix.test.ts の Q と同じ作り）
      api.seedFollow(w.me, t)
      put.respond(204)
      await settle(8)
      expect(reads.pending(), '前提：204 のあとの読み直し R2 も止まっている（2 本。ログアウトは画面を外さないので送る）').toHaveLength(2)
      first = reads.all[0]
      second = reads.all[1]
      expect(first.req.headers['authorization'], 'R3 は札なし').toBeUndefined()
      expect(second.req.headers['authorization'], 'R2 も札なし').toBeUndefined()
    }
    if (c.order === 'firstArrivesFirst') {
      reply(first, c.first, FIRST_N)
      await settle(6)
      reply(second, c.second, SECOND_N)
    } else {
      reply(second, c.second, SECOND_N)
      await settle(6)
      reply(first, c.first, FIRST_N)
    }
    await settle(8)
    if (e.gone) {
      expect(showsGone(ctx), '404 が 1 つでも届けば「このユーザーは見つかりません」（あとの成功で戻さない。G18）').toBe(true)
      expect(followBtn(ctx), 'ボタンは消す').toBeNull()
      expect(followersText(ctx, t), '数は消す').toBeNull()
      return
    }
    expect(showsGone(ctx)).toBe(false)
    expect(followBtn(ctx), '読み直しが失敗しても、画面は替えない（ボタンは残る＝G15）').not.toBeNull()
    expect(ctx.has('ユーザーを読み込めませんでした'), '読み込みの失敗の画面にしない（G15）').toBe(false)
    expect(followersText(ctx, t), '数は送った順がいちばんあとの成功').toBe(followersOf(e.count))
    expect(countNoteShown(ctx), '「数を更新できませんでした」').toBe(e.note)
  })
})
