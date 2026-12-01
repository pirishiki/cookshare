// フォロー（3-6 の画面）のテストの部品。開き方・ボタンの探し方・数と一言の見方（♡ の favoriteScenes.ts と同じ考え方）。
// 決まりの本体は docs/screen-design-social.md の 3 節（「3-6 の画面の細部」）。画面の道は /users/:id（views/UserView.vue を想定）・
// /users/:id/followers・/users/:id/following（views/FollowListView.vue を想定）。
// 実装が守る名前（設計書にない探し方は、ここが決めた＝報告の「決めたこと」）：
//   ボタン：名前「フォロー」の <button>（aria-pressed を必ず置く。名前は付いていても変えない）。付いているときは、ボタンの中に見た目の印「✓ フォロー中」
//     （aria-hidden）。送っている間・人が変わった直後は aria-disabled="true"（disabled にしない）。人が変わった直後は、ボタンの中の見える文字に「確認中」
//   数：フォロワーの数＝<a href="/users/{id}/followers">「フォロワー {n} 人」</a>・フォロー中の数＝<a href="/users/{id}/following">「フォロー中 {n} 人」</a>
//   「数を更新できませんでした」：画面のどこかに出る文字（3-4 の ♡ と同じ文 FAVORITE_COUNT_FAIL。設計書の 3 節が「数を更新できませんでした」と書く）
//   失敗の帯：role="alert"（♡ と同じ）
import { mountAt, controls, squash, type Ctx } from './harness'
import { createFakeApi, FOLLOW_LIMIT_DETAIL, FOLLOW_SELF_DETAIL, type FakeApi, type FakeUser } from './fakeApi'
import { alertText, switchUser, urlOf } from './mineScenes'
import {
  FOLLOW_BUTTON, FOLLOW_PRESSED_MARK, FOLLOW_CHECKING, followersCount, followingCount, followUnsure, followLeftMessage, USER_GONE,
} from '../followText'
import { FAVORITE_COUNT_FAIL } from '../socialText'

export { alertText, switchUser, urlOf }

/** 見られる人 t・見る人 me・もう 1 人 t2（/users/:id が変わる先）・人が変わる先 third */
export function followWorld() {
  const api = createFakeApi()
  const me = api.seedUser({ displayName: 'わたし' })
  const t = api.seedUser({ displayName: 'さくら' })
  const t2 = api.seedUser({ displayName: 'ひなた' })
  const third = api.seedUser({ displayName: 'そうた' })
  return { api, me, t, t2, third }
}
export type FollowWorld = ReturnType<typeof followWorld>

export const userUrl = (u: { id: number }) => `/users/${u.id}`
export const peopleUrl = (u: { id: number }, kind: 'followers' | 'following') => `/users/${u.id}/${kind}`

/** ページにある「フォロー」のボタン。ちょうど 1 つあればそれ・なければ null。2 つ以上は例外 */
export function followBtn(ctx: Ctx): HTMLElement | null {
  const found = controls(ctx.container, FOLLOW_BUTTON).filter((e) => e.tagName === 'BUTTON')
  if (found.length > 1) throw new Error(`「${FOLLOW_BUTTON}」のボタンが ${found.length} 個ある`)
  return found[0] ?? null
}
export function needFollowBtn(ctx: Ctx): HTMLElement {
  const el = followBtn(ctx)
  if (!el) throw new Error(`「${FOLLOW_BUTTON}」のボタンが出ていない。画面の文字：${ctx.text().replace(/\s+/g, ' ').slice(0, 200)}`)
  return el
}
export function isFollowPressed(ctx: Ctx): boolean {
  const v = needFollowBtn(ctx).getAttribute('aria-pressed')
  if (v !== 'true' && v !== 'false') throw new Error(`aria-pressed が "true"／"false" でない：${String(v)}`)
  return v === 'true'
}
/** ボタンの中に、付いているときの見た目の印（✓ フォロー中）が見えているか（色だけで区別しない） */
export const hasPressedMark = (ctx: Ctx): boolean => squash(needFollowBtn(ctx).textContent ?? '').includes(squash(FOLLOW_PRESSED_MARK))
/** ボタンの中に「確認中」が見えているか（人が変わった直後） */
export const showsChecking = (ctx: Ctx): boolean => squash(needFollowBtn(ctx).textContent ?? '').includes(squash(FOLLOW_CHECKING))

const linkText = (ctx: Ctx, u: { id: number }, kind: 'followers' | 'following') =>
  ctx.container.querySelector(`a[href="/users/${u.id}/${kind}"]`)?.textContent?.replace(/\s+/g, ' ').trim() ?? null
/** いま出ているフォロワー・フォロー中のリンクの文字（出ていなければ null） */
export const followersText = (ctx: Ctx, u: { id: number }) => linkText(ctx, u, 'followers')
export const followingText = (ctx: Ctx, u: { id: number }) => linkText(ctx, u, 'following')
/** 数の期待の文字 */
export const followersOf = (n: number) => followersCount(n)
export const followingOf = (n: number) => followingCount(n)
/** 「数を更新できませんでした」が出ているか */
export const countNoteShown = (ctx: Ctx): boolean => ctx.has(FAVORITE_COUNT_FAIL)
/** 画面が「このユーザーは見つかりません」に替わっているか（数とボタンは消える。F9） */
export const showsGone = (ctx: Ctx): boolean => ctx.has(USER_GONE)

/** フォローの一言（どこかに出ているか見るもの）。向き・離れた先の一言（世界の 2 人の名前）・上限と自分自身の detail */
export function followMessages(w: Pick<FollowWorld, 't' | 't2'>): string[] {
  const out = [USER_GONE, FOLLOW_LIMIT_DETAIL, FOLLOW_SELF_DETAIL, followUnsure(true), followUnsure(false)]
  for (const u of [w.t, w.t2]) out.push(followLeftMessage('unsure', u.displayName), followLeftMessage('gone', u.displayName))
  return out
}
/** 画面に出ているフォローの一言の一覧（空白をつめて比べる）。USER_GONE は画面の置きかえの文なので、一言の一覧からは除く（showsGone で見る） */
export function shownFollowMessages(ctx: Ctx, w: Pick<FollowWorld, 't' | 't2'>): string[] {
  const text = ctx.text().replace(/\s+/g, '')
  return followMessages(w)
    .filter((m) => m !== USER_GONE)
    .filter((m) => text.includes(m.replace(/\s+/g, '')))
}
/** フォローの付け外しの要求の数 */
export const followRequests = (api: FakeApi) => api.followCalls().length

export type FollowInit = 'off' | 'on' | 'bad' | 'nokey'
/**
 * 見ている人 me でログインして、t の画面（/users/:id）を開く。init：押している状態（bad・nokey は返事の followedByMe を形の外れた値・キーなしにする）。
 * others：ほかの人のフォロワーの数（数が自分の分だけでないことを確かめる）。thirdHas：人が変わる先（third）も t をフォローしている状態にする
 * （前の人の返事が新しい人の状態を書きかえないことの確認）。as：'anon' ならログインしないで開く
 */
export async function openFollow(o: { init: FollowInit; bad?: unknown; others?: number; thirdHas?: boolean; as?: 'me' | 'anon'; url?: string }) {
  const w = followWorld()
  if (o.init === 'on') w.api.seedFollow(w.me, w.t)
  if (o.thirdHas) w.api.seedFollow(w.third, w.t)
  for (let i = 0; i < (o.others ?? 2); i++) w.api.seedFollow(w.api.seedUser(), w.t)
  if (o.init === 'bad') w.api.setUserRaw(w.t, { followedByMe: o.bad })
  if (o.init === 'nokey') w.api.setUserRaw(w.t, { followedByMe: undefined })
  const ctx = await mountAt(o.url ?? userUrl(w.t), o.as === 'anon' ? { api: w.api } : { api: w.api, user: w.me })
  return { ...w, ctx }
}
export type OpenedFollow = Awaited<ReturnType<typeof openFollow>>

/** 形が外れた followedByMe の値：null・文字・数・配列（ゆるい真偽で読むと「押している」になるもの。設計書は「ちょうど true のときだけ」） */
export const BAD_FOLLOWED: readonly unknown[] = [null, 'true', 1, [true]]
/** ほかのユーザー（人）の表示名の一覧。人の一覧の確かめ用 */
export const names = (people: readonly FakeUser[]) => people.map((p) => p.displayName)

// 要求を 1 つずつ止めて、好きな順で返す部品（tap.ts）
export { tap, type TapEntry } from './tap'
