// 3-6 の画面：フォローの 204 のあとの「フォロワー」の数の読み直しを、画面に当てはめた全マスの表（SC125。もとの SO9。決まりの本体は docs/screen-design-social.md の 3 節
// 「数」と「フォローの全マスの表」の「出来事の並び」の行。届く順・離れたとき・人が変わっても入れる・一言の消え方は 1 節「数の合わせ方」と
// frontend/src/toggleCount.ts・mineToggle.ts の countStep と同じ。書き写さない）。雛形は favorite-count-matrix.test.ts と toggleCount.test.ts（出来事の並びの表）。
// 時点は「出来事の並び」1 つだけが持つ（testing/orderMatrix.ts）。出来事：A＝最初の 204 のあとの読み直し R1 が届く・P＝次に押す（外す）・
// Q＝その返事が届く・B＝R2（Q が 204 のときの読み直し）が届く・L＝離れる／人が変わる／ログアウトする。
// 軸：R1 の結果（成功・失敗・404）× 次の押下の結果（押さない・204・結果が分からない・404）× 離れ方（離れない・別のユーザーの画面へ離れる・人が変わる〔ログアウトして
// 別の人でログインし直し、同じ画面を開き直す〕・その場でログアウトする）× R2 の結果（送らない・成功・失敗・404）× 出来事の並び。
// ♡ との差（設計書の 3 節）：読み直しの 404 は、数を前のままにして帯を出すのではなく、画面を「このユーザーは見つかりません」に替える（F9）。
// 次の押下の結果のうち、400（自分自身）・429 は、外す道に返らない／自分自身でない相手に返らない（follow-toggle-matrix.test.ts の返らない行が偽のサーバーで確かめる）、
// 401 は札切れの行き先（judgeExpiry）が決める話でこの表の台帳は触らない（取り直せない 401 はログイン画面へ移る＝follow-toggle-matrix.test.ts の 401 の列）ので、この表の値にしない
// （設計書の 3 節の表の「出来事の並び」の行も、読み直しと離れる・人が変わる・ログアウトの並びだけを決めている。次の押下は ♡ の表から足した軸＝報告の「決めたこと」）。
// 落ちる理由（今）：src/followText.ts・views/UserView.vue・/users/:id の道がまだない。
import { afterEach, describe, it, expect, vi } from 'vitest'
import { settle, click } from './testing/harness'
import { MSG, isFollowChange, isUserGet } from './testing/fakeApi'
import { crossProduct } from './testing/matrixRows'
import { at, before, classifyOrders, permutations, type OrderRule } from './testing/orderMatrix'
import { logoutInPlace } from './testing/mineScenes'
import {
  openFollow, needFollowBtn, followersText, followersOf, followBtn, showsGone, countNoteShown, userUrl, switchUser, tap, type TapEntry,
} from './testing/followScenes'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})

const AXES = {
  r1: ['ok', 'fail', 'gone'],
  press: ['none', '204', 'unsure', '404'],
  // left＝別のユーザーの画面へ離れる（部品が外れる）・changed＝ログアウトして別の人でログインし直し、同じ画面を開き直す（古い部品は外れ、新しい部品が読み直す）・
  // logout＝その場でログアウトする（画面は外れない。数も一言も入れる。2026-11-28 にユーザーが決定した ♡ の決まりと同じ）
  leave: ['none', 'left', 'changed', 'logout'],
  r2: ['none', 'ok', 'fail', 'gone'],
} as const
type Base = { [K in keyof typeof AXES]: (typeof AXES)[K][number] }
type Ev = 'A' | 'P' | 'Q' | 'B' | 'L'
type Cell = Base & { order: Ev[] }

function eventsOf(b: Base): Ev[] {
  const e: Ev[] = ['A']
  if (b.press !== 'none') e.push('P', 'Q')
  if (b.r2 !== 'none') e.push('B')
  if (b.leave !== 'none') e.push('L')
  return e
}
/** 古い部品が外れるか（離れる・人が変わる＝開き直し）。その場でログアウトは外れない */
const detaches = (c: Pick<Cell, 'leave'>) => c.leave === 'left' || c.leave === 'changed'
/** 204 がいまの画面に届いたか（L が Q より前で、L が部品を外すなら届いていない） */
const reached204 = (c: Cell): boolean => c.press === '204' && !(detaches(c) && before(c.order, 'L', 'Q'))

const RULES: OrderRule<Cell>[] = [
  {
    name: '押すのは、離れる・ログアウトする前',
    impossible:
      '押せない：離れたら部品が外れてボタンがなく、ログアウトしたあとに押しても要求を送らずログイン画面へ移るので、押下（P）は L より前だけ（確かめ：「ログインなしで押すと、要求を送らずログイン画面へ移る」）',
    violates: (c) => c.press !== 'none' && c.leave !== 'none' && before(c.order, 'L', 'P'),
  },
  {
    name: '読み直しが 404 で画面が替わったあとは押せない',
    impossible:
      '押せない：最初の読み直し R1 が 404 で、画面が「このユーザーは見つかりません」に替わったあとは、ボタンがない（F9）ので、押下（P）は A より前だけ（確かめ：「読み直しが 404 で画面が替わったあとは、フォローのボタンがない」）',
    violates: (c) => c.press !== 'none' && c.r1 === 'gone' && before(c.order, 'A', 'P'),
  },
  {
    name: '押した返事は、押したあと',
    impossible: '定義上ない：押下の返事（Q）は、その押下（P）を送ったあとにしか届かない',
    violates: (c) => c.press !== 'none' && before(c.order, 'Q', 'P'),
  },
  {
    name: 'R2 の返事は、押した返事のあと',
    impossible: '定義上ない：R2 は押下の返事（Q）が届いてから送るので、R2 の返事（B）は Q より前に届かない',
    violates: (c) => c.r2 !== 'none' && c.press !== 'none' && before(c.order, 'B', 'Q'),
  },
  {
    name: 'R2 は、204 がいまの画面に届いたときだけ送る',
    impossible: '定義上ない：R2 は 204 がいまの画面に届いたときだけ送るので、それ以外のマスに R2 の返事（B）はない（実装がちがえば、R2 の要求の数がずれて落ちる）',
    violates: (c) => c.r2 !== 'none' && (c.press === 'none' || !reached204(c)),
  },
  {
    name: '204 がいまの画面に届けば、必ず R2 を送る',
    impossible: '定義上ない：204 がいまの画面に届けば必ず R2 を送るので、R2 の返事がないマスはない（人が変わっても〔その場でログアウトでも〕送る）',
    violates: (c) => c.r2 === 'none' && c.press !== 'none' && reached204(c),
  },
]

const INITIAL = 5
const R1_N = 7
const R2_N = 9

/** 答えの決まり（設計書の文を並びの位置で書いたもの。画面・台帳は見ない）。toggleCount.test.ts の expected と同じ決まりに、画面の替わり方（404）を足した */
function expected(c: Cell) {
  const cut = detaches(c) ? at(c.order, 'L') : Infinity
  const has = (e: Ev) => at(c.order, e) >= 0
  const applied = (e: Ev) => has(e) && at(c.order, e) < cut
  const r2Sent = reached204(c)
  const count = applied('B') && c.r2 === 'ok' ? R2_N : applied('A') && c.r1 === 'ok' ? R1_N : INITIAL
  // その場でログアウトすると、ユーザーの画面が札なしで読み直し、その数も送った順で台帳に入る（分かれ道 G13。docs/screen-design-social.md の 3 節）。
  // この表ではその読み直しの返事を返さない（止めたまま）が、送った時点で「いちばんあとに送った読み直し」になるので、
  // それより前に送った読み直し（R1・L より前に送った R2）の失敗は、一言にならない（台帳の決まり：最後に送った読み直しの失敗だけ）
  const loggedOutBefore = (e: Ev) => c.leave === 'logout' && before(c.order, 'L', e)
  const r1Fail = applied('A') && c.r1 === 'fail' && !(r2Sent && before(c.order, 'Q', 'A')) && !loggedOutBefore('A')
  const r1Cleared = (has('P') && before(c.order, 'A', 'P')) || (applied('B') && c.r2 === 'ok' && before(c.order, 'A', 'B'))
  const r2Fail = applied('B') && c.r2 === 'fail' && !(loggedOutBefore('B') && before(c.order, 'Q', 'L'))
  // 画面が「見つかりません」に替わる：読み直し（R1・R2）が 404（入った返事）か、押した返事が 404（この画面に届いたとき）。替わったあとは、数も一言も出ない
  // 押した返事の 404 は押した人のもの：ログアウトのあとに届いた分は、いまの画面に混ぜない（読み直しの 404 は、だれが見ても同じ値なので入れる）
  const pressGone = c.press === '404' && applied('Q') && !(c.leave === 'logout' && before(c.order, 'L', 'Q'))
  const gone = (applied('A') && c.r1 === 'gone') || (applied('B') && c.r2 === 'gone') || pressGone
  return { count, note: r2Fail || (r1Fail && !r1Cleared), sentR2: r2Sent, gone }
}

const name = (c: Cell) => `${c.r1}・${c.press}・${c.leave}・${c.r2}・${c.order.join('')}`

const bases = crossProduct(AXES) as Base[]
const cands: Cell[] = bases.flatMap((b) => permutations(eventsOf(b)).map((order) => ({ ...b, order })))
const { kept, byRule, problems } = classifyOrders(cands, RULES)

describe('フォローの数の読み直し：出来事の並びの全マスの表（数え方）', () => {
  it('どの順番の決まりも効いていて、理由の形が正しい。マスの数がちょうど（候補・除く・流す）', () => {
    expect(bases).toHaveLength(3 * 4 * 4 * 4)
    expect(problems).toEqual([])
    expect(kept.length + new Set([...byRule.values()].flat()).size, '流す＋除く＝候補').toBe(cands.length)
    expect({ cands: cands.length, kept: kept.length, byRule: Object.fromEntries([...byRule].map(([k, v]) => [k, v.length])) }).toEqual(COUNTS)
  })
})
// 数え方は、同じ決まりの toggleCount.test.ts と同じ（押すのは離れる前・R2 は 204 が届いたときだけ・204 が届けば必ず R2・返事は押したあと）。
// ここで足したのは、離れ方の「人が変わる」（外れる部品の扱いは離れると同じ）と、「R1 が 404 で画面が替わったあとは押せない」の決まり 1 つ
// 候補 11,271（192 の基本のマスごとの並べかえの合計）・流すのは 518・除くのは 10,753。決まりごとの数は、1 つの並びが複数の決まりに反してもよいので、合計は除く数より多い
const COUNTS = {
  cands: 11271,
  kept: 518,
  byRule: {
    '押すのは、離れる・ログアウトする前': 5184,
    '読み直しが 404 で画面が替わったあとは押せない': 1845,
    '押した返事は、押したあと': 5535,
    'R2 の返事は、押した返事のあと': 5184,
    'R2 は、204 がいまの画面に届いたときだけ送る': 8172,
    '204 がいまの画面に届けば、必ず R2 を送る': 162,
  } as Record<string, number>,
}

describe('フォローの数の読み直し：マスを 1 つずつ画面で実行する', () => {
  it.each(kept.map((c) => [name(c), c] as const))('%s', async (_n, c) => {
    const e = expected(c)
    const w = await openFollow({ init: 'off', others: INITIAL })
    const { api, ctx, me, t, t2, third } = w
    expect(followersText(ctx, t), '前提：開いたときの数').toBe(followersOf(INITIAL))
    const reads = tap(api, isUserGet(t.id)) // 開いたあとの、t を読む要求を 1 つずつ止める
    api.clearCalls()

    // 最初の押下（付ける）。204 は止めずに返し、そのあとの読み直し R1 だけを止める
    click(needFollowBtn(ctx))
    await settle(8)
    expect(api.isFollowing(me, t), '前提：最初の押下が 204 で通った').toBe(true)
    expect(reads.pending(), '前提：204 のあとの読み直し R1 が止まっている（札なし）').toHaveLength(1)
    const r1 = reads.all[0]
    expect(r1.req.headers['authorization'], 'R1 は札なし').toBeUndefined()

    let reopenedCount: number | null = null
    let press2: ReturnType<typeof api.hold> | null = null
    let r2: TapEntry | null = null
    const reply = (entry: TapEntry, kind: 'ok' | 'fail' | 'gone', n: number) => {
      if (kind === 'ok') entry.release((b) => ({ ...b, followers: n }))
      else if (kind === 'fail') entry.fail()
      else entry.respond(404, { code: 'not_found', detail: MSG.notFound })
    }
    for (const ev of c.order) {
      if (ev === 'A') reply(r1, c.r1, R1_N)
      else if (ev === 'P') {
        press2 = api.hold(isFollowChange('DELETE'))
        click(needFollowBtn(ctx))
        await settle(4)
        expect(press2.pending, '前提：次の押下（外す）が止まっている').toBe(1)
      } else if (ev === 'Q') {
        const n = reads.all.length
        if (c.press === '204') {
          api.removeFollowBehindTheScenes(me, t) // サーバーは外し終えている（ログアウトのあとでも、返事だけが遅れて届く形）
          press2!.respond(204)
        } else if (c.press === 'unsure') press2!.fail()
        else press2!.respond(404, { code: 'not_found', detail: MSG.notFound })
        await settle(8)
        r2 = reads.all.length > n ? reads.all[n] : null
        expect(reads.all.length - n, '204 がいまの画面に届いたときだけ、数を読み直す（ちょうど 1 回）').toBe(e.sentR2 ? 1 : 0)
        if (r2) expect(r2.req.headers['authorization'], 'R2 は札なし').toBeUndefined()
      } else if (ev === 'B') {
        if (!r2) throw new Error('R2 を送っていないのに、その返事が届く並びになっている')
        reply(r2, c.r2 as 'ok' | 'fail' | 'gone', R2_N)
      } else {
        const n = reads.all.length
        if (c.leave === 'left') await ctx.router.push(userUrl(t2))
        else if (c.leave === 'changed') await switchUser(ctx, third, userUrl(t))
        else await logoutInPlace(ctx)
        await settle(6)
        // 開き直した画面・ログアウトのあとの読み直しは、この表の数の話ではない（読み直しの結果で ♡ の数を決めない。人が変わった直後の読み直しは user-view.test.ts）。
        // 開き直した画面の読み込みだけは、ふつうに返す（返さないと、その画面が読み込み中のまま）
        if (c.leave === 'changed') {
          for (const x of reads.all.slice(n)) x.release()
          // 開き直した画面が読んだ時点のサーバーの数（このあとに前の人の外す〔Q〕がサーバーに届いても、開き直した画面は知りえない。
          // ほかの人の操作で数が変わるのと同じ。画面は読んだ時点の正しい数を出す）
          reopenedCount = api.followersOf(t)
        }
      }
      await settle(6)
    }
    await settle(8)

    if (c.leave === 'left') {
      // 離れた先（t2 の画面）：前のユーザーの返事・一言を入れない。t2 の数は t2 のまま
      expect(ctx.pathname()).toBe(userUrl(t2))
      expect(followersText(ctx, t2), '移った先の数は、移った先のユーザーの数のまま').toBe(followersOf(api.followersOf(t2)))
      expect(countNoteShown(ctx), '移った先に数の一言を出さない').toBe(false)
      return
    }
    if (c.leave === 'changed') {
      // 開き直した画面（新しい人）：新しい画面が自分で読んだ数（サーバーの数）で、前の画面の返事（R1・R2）は入らない
      expect(ctx.pathname()).toBe(userUrl(t))
      expect(followersText(ctx, t), '開き直した画面は、読んだ時点のサーバーの数').toBe(followersOf(reopenedCount!))
      expect(countNoteShown(ctx), '前の画面の数の一言を出さない').toBe(false)
      return
    }
    expect(ctx.pathname()).toBe(userUrl(t))
    if (e.gone) {
      expect(showsGone(ctx), '画面は「このユーザーは見つかりません」に替わる（F9）').toBe(true)
      expect(followBtn(ctx), 'ボタンは消す').toBeNull()
      expect(followersText(ctx, t), '数は消す').toBeNull()
      expect(countNoteShown(ctx), '数の一言も消す').toBe(false)
      return
    }
    expect(showsGone(ctx)).toBe(false)
    expect(followersText(ctx, t), `出す数（${e.count}）`).toBe(followersOf(e.count))
    expect(countNoteShown(ctx), '「数を更新できませんでした」').toBe(e.note)
  })
})

describe('フォローの数の読み直し：表の外の確かめ（除いたマスの対）', () => {
  it('読み直しが 404 で画面が替わったあとは、フォローのボタンがない（押せる並びを除いた理由）', async () => {
    const w = await openFollow({ init: 'off', others: 2 })
    const reads = tap(w.api, isUserGet(w.t.id))
    click(needFollowBtn(w.ctx))
    await settle(8)
    reads.all[0].respond(404, { code: 'not_found', detail: MSG.notFound })
    await settle(8)
    expect(showsGone(w.ctx)).toBe(true)
    expect(followBtn(w.ctx)).toBeNull()
  })

  it('対：読み直しが成功なら、ボタンは残り、もう一度押せる（R1 のあとの押下が起きる並びは流している）', async () => {
    const w = await openFollow({ init: 'off', others: 2 })
    const reads = tap(w.api, isUserGet(w.t.id))
    click(needFollowBtn(w.ctx))
    await settle(8)
    reads.all[0].release()
    await settle(8)
    expect(followBtn(w.ctx)).not.toBeNull()
    expect(followersText(w.ctx, w.t)).toBe(followersOf(w.api.followersOf(w.t)))
  })
})
