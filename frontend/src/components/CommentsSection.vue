<script setup lang="ts">
// コメントの欄（3-4。docs/screen-design-social.md の 2 節「一覧」・SC122）。手順 9 は一覧の読み方と読み進めだけ（書く・消すは手順 10〜12）。
// 名前（data-testid）の一覧の本体は src/testing/commentsScenes.ts の先頭。文言は socialText.ts と mineText.ts の定数だけを使う。
// 読み方 × 結果 × 状況 × 順番の全マスは src/comment-list-matrix.test.ts（設計書の「コメントの一覧の全マスの表」と 1 マスずつ突き合わせてある）。
// 返事が来たときの確かめ（C2）は、みんなのコツと同じく src/tipsLoadGuard.ts の judgeReply だけが決める。ここは理由ごとの動きだけを書く。
// 部品は詳細の recipe.id ごとに作り直される（DetailView の :key）ので、別のレシピへ移る（A→B→A）と古い部品は外れ、alive が偽になる。
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useCookShare } from '../context'
import { ApiError, SessionExpiredError } from '../session'
import { focusAfter, takeFocusTicket, type FocusTicket } from '../focus'
import { judgeReply, takeLoadTicket, type LoadNow } from '../tipsLoadGuard'
import { localDateTime } from '../format'
import UserText from './UserText.vue'
import { COMMENTS_HEADING, COMMENTS_EMPTY, COMMENTS_LOAD_FAIL, COMMENTS_RECIPE_GONE } from '../socialText'
import { MINE_MORE, MINE_MORE_FAIL, MINE_RETRY, MINE_RELOAD } from '../mineText'

const props = defineProps<{ recipe: { id: number; title: string } }>()

const cs = useCookShare()
const rid = props.recipe.id
const me = () => cs.session.state.user?.id ?? null
let alive = true
onBeforeUnmount(() => {
  alive = false
})
const uid = Math.random().toString(36).slice(2, 8)
const headingId = `comments-heading-${uid}`

/** 1 行。mine は「削除」を出すかに使う（手順 12） */
type Row = { id: number; authorName: string; body: string; createdAt: string; mine: boolean }
type Page = { items: Row[]; nextBefore: number | null }

const phase = ref<'loading' | 'ready' | 'error' | 'recipeGone'>('loading')
const rows = ref<Row[]>([])
const nextBefore = ref<number | null>(null)
const moreLoading = ref(false)
const moreFailed = ref(false)

const sectionEl = ref<HTMLElement | null>(null)
const headingEl = ref<HTMLElement | null>(null)
const goneBox = ref<HTMLElement | null>(null)

// ---------------------------------------------------------------- 返事の形（読めない返事を「0 件」に見せない。api-design-stage3.md の 6 節「読む」）
const isPosInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 1
class Unreadable extends Error {}
function readRow(x: unknown): Row {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new Unreadable()
  const o = x as Record<string, unknown>
  const au = o.author as Record<string, unknown> | null
  if (!isPosInt(o.id) || !au || typeof au !== 'object' || typeof au.displayName !== 'string') throw new Unreadable()
  if (typeof o.body !== 'string' || typeof o.createdAt !== 'string' || typeof o.mine !== 'boolean') throw new Unreadable()
  return { id: o.id, authorName: au.displayName, body: o.body, createdAt: o.createdAt, mine: o.mine }
}
function readPage(data: unknown): Page {
  if (!data || typeof data !== 'object') throw new Unreadable()
  const d = data as Record<string, unknown>
  // 続きの目印は数（最後の件の番号）か null（コツの文字の目印とちがう）
  if (!Array.isArray(d.items) || !(d.nextBefore === null || isPosInt(d.nextBefore))) throw new Unreadable()
  // 同じページの中に同じ番号が 2 回あっても 1 つにまとめる
  const seen = new Set<number>()
  const items: Row[] = []
  for (const it of d.items.map(readRow)) {
    if (seen.has(it.id)) continue
    seen.add(it.id)
    items.push(it)
  }
  return { items, nextBefore: d.nextBefore }
}
/** 1 ページを読む。札があれば付ける（なければ付かない＝ログインなしでも読める）。401 は session が 1 回だけ取り直してやり直す */
async function fetchPage(before: number | null): Promise<Page> {
  const q = before === null ? '' : `?before=${before}`
  const { data } = await cs.session.call('GET', `/api/recipes/${rid}/comments${q}`, { auth: true })
  return readPage(data)
}

// ---------------------------------------------------------------- 先頭から読む
/** 先頭から読み直すたび・欄を置きかえるたびに増やす。古い一覧への返事（続き）を、いまの一覧に混ぜない */
let listGen = 0
/** いまの一覧（読んでいる途中のものも）を、だれとして読んだか。人が変わったら先頭から読み直す */
let listUser: number | null = me()
const headLoading = ref(false)
/**
 * 書く・消すの成功の通し番号（みんなのコツの successSeq と同じ決まり。screen-design-social.md の 2 節「書く・消すの成功と、一覧の読み直しが重なったとき」）。
 * 手順 11・12 で、書く・消すの成功を画面に当てるたびに進める。手順 9 ではまだ進む道がない（judgeReply の redo は起きない）
 */
const successSeq = 0
const loadNow = (): LoadNow => ({ alive, listGen, successSeq, user: me(), logoutSeq: cs.session.state.logoutSeq })
/** いちばん新しく始めた先頭からの読み込みの番号。headLoading を戻すのは、この読み込みの終わりだけ */
let latestHead = 0

/** 先頭から読む（開いたとき・「もう一度読む」・「先頭から読み直す」・人が変わった・読み直し直し）。ticket は押した時点の印の控え（C3） */
async function loadHead(opts: { ticket?: FocusTicket } = {}) {
  const gen = ++listGen
  const myHead = ++latestHead
  listUser = me()
  headLoading.value = true
  moreLoading.value = false
  moreFailed.value = false
  if (phase.value !== 'ready') phase.value = 'loading'
  const ticket = takeLoadTicket('head', loadNow())
  /** 返事のあとにすること：なし・札切れ（人をいまの人に合わせ、読み直しを繰り返さない）・読み直し直し（成功のあとの返事） */
  let after: 'none' | 'expired' | 'redo' = 'none'
  try {
    const page = await fetchPage(null)
    const v = judgeReply(ticket, loadNow())
    if (v === 'use') {
      rows.value = page.items
      nextBefore.value = page.nextBefore
      phase.value = 'ready'
    } else if (v === 'redo') after = 'redo'
    // userChanged：前の人の mine を出さない（下の finally が読み直す）。left・superseded：何もしない
  } catch (e) {
    // 札切れ＝取り直してもだめで、ログアウトの状態になった（いまの人が null）：読み直しを繰り返さない。
    // 取り直しの間に別の人がログインしたときは札切れにせず「人が変わった」として、その人で先頭から読み直す（みんなのコツと同じ）
    const expired = e instanceof SessionExpiredError && me() === null
    const v = judgeReply(ticket, loadNow(), { expired })
    if (v === 'use') {
      if (expired) after = 'expired'
      rows.value = []
      nextBefore.value = null
      // 一覧の 404 は、レシピが消えた（コメントの欄だけ置きかえる）。ほかは読めない・通信切れ・時間切れ
      phase.value = e instanceof ApiError && e.status === 404 ? 'recipeGone' : 'error'
    } else if (v === 'redo') after = 'redo'
  } finally {
    if (myHead === latestHead) headLoading.value = false
    if (alive && gen === listGen) {
      if (after === 'expired') listUser = me()
      else if (me() !== listUser) void loadHead(opts)
      else if (after === 'redo') void loadHead(opts)
    }
  }
  if (!alive || gen !== listGen) return
  await nextTick()
  if (opts.ticket) {
    const target = phase.value === 'error' ? retryBtn() : phase.value === 'recipeGone' ? goneBox.value : headingEl.value
    focusAfter(opts.ticket, target)
  }
}
void loadHead()

// 人が変わった（別の人でログイン・ログアウト）：先頭から読み直す。前の人の行（mine の「削除」）を、読み直しの返事が届くまで出さない
watch(me, (id) => {
  if (!alive || id === listUser) return
  rows.value = []
  nextBefore.value = null
  moreLoading.value = false
  moreFailed.value = false
  phase.value = 'loading'
  if (headLoading.value) return
  void loadHead()
})

const retryBtn = () => sectionEl.value?.querySelector<HTMLElement>('[data-retry]') ?? null
/** 「もう一度読む」（最初の読み込みの失敗のあと）と「先頭から読み直す」：読んでいる間は押せない（2 回押しは 1 回） */
function reloadHead() {
  if (headLoading.value) return
  void loadHead({ ticket: takeFocusTicket() })
}

// ---------------------------------------------------------------- 続き（もっと見る）
async function more() {
  // 先頭から読み直している間も押せない（読み直しの前の一覧の目印で続きを読むと、コメントが抜ける）
  if (headLoading.value || moreLoading.value || nextBefore.value === null || phase.value !== 'ready') return
  const before = nextBefore.value
  const focusTicket = takeFocusTicket()
  const firstNew = rows.value.length
  moreLoading.value = true
  moreFailed.value = false
  const ticket = takeLoadTicket('more', loadNow())
  /** 要求を出したあとに、書く・消すの成功が確定した：続きの返事は使わず、先頭から読み直す */
  let redo = false
  /** 続きの 404（読んでいる間にレシピが消えた）：欄を置きかえる */
  let gone = false
  try {
    const page = await fetchPage(before)
    const v = judgeReply(ticket, loadNow())
    if (v === 'use') {
      const seen = new Set(rows.value.map((r) => r.id))
      for (const it of page.items) {
        if (seen.has(it.id)) continue // 同じ番号が 2 回出たら 1 つ
        seen.add(it.id)
        rows.value.push(it)
      }
      nextBefore.value = page.nextBefore
    } else if (v === 'redo') redo = true
    // userChanged（watch(me) が読み直している）・left・superseded：混ぜない
  } catch (e) {
    // 札切れは、session がログアウトの状態にして、いまの人が null になる＝judgeReply が userChanged を返し、ここでは何も混ぜない
    // （先頭からの読み直しは watch(me) が行う。みんなのコツと同じ）
    const v = judgeReply(ticket, loadNow())
    if (v === 'use') {
      if (e instanceof ApiError && e.status === 404) gone = true
      else moreFailed.value = true // すでに出した行は消さない
    } else if (v === 'redo') redo = true
  } finally {
    if (alive && ticket.listGen === listGen) {
      moreLoading.value = false
      if (gone) {
        // 欄を置きかえる。古い一覧への返事も、もう混ぜない（世代を進める）
        listGen++
        rows.value = []
        nextBefore.value = null
        phase.value = 'recipeGone'
      } else if (redo) void loadHead({ ticket: focusTicket })
    }
  }
  await nextTick()
  if (!alive || (ticket.listGen !== listGen && !gone)) return
  if (gone) {
    focusAfter(focusTicket, goneBox.value)
    return
  }
  // 印：「もっと見る」が消えた（最後のページ）・「もう一度読む」が消えたときは、足した最初の行へ。また失敗なら出し直した「もう一度読む」へ
  const added = rows.value[firstNew]
  focusAfter(focusTicket, moreFailed.value ? retryBtn() : added ? rowEl(added.id) : headingEl.value)
}

const rowEl = (id: number) => sectionEl.value?.querySelector<HTMLElement>(`[data-testid="comment-${id}"]`) ?? null
</script>

<template>
  <section ref="sectionEl" class="comments-section" data-testid="comments-section" :aria-labelledby="headingId" :aria-busy="phase === 'loading' ? 'true' : undefined">
    <!-- 見出しは「コメント」だけ（数を出さない＝S3）。tabindex="-1"：押したボタンが消えたとき、印をここへ移せるように（C3） -->
    <h2 :id="headingId" ref="headingEl" tabindex="-1">{{ COMMENTS_HEADING }}</h2>

    <p v-if="phase === 'recipeGone'" ref="goneBox" class="banner banner-notice" data-testid="comments-gone" tabindex="-1">{{ COMMENTS_RECIPE_GONE }}</p>
    <template v-else-if="phase === 'error'">
      <p class="banner banner-notice">{{ COMMENTS_LOAD_FAIL }}</p>
      <button type="button" class="btn btn-block" data-retry :aria-disabled="headLoading ? 'true' : undefined" @click="reloadHead">{{ MINE_RETRY }}</button>
    </template>
    <template v-else-if="phase === 'ready'">
      <p v-if="rows.length === 0" class="muted">{{ COMMENTS_EMPTY }}</p>
      <ul v-else class="comments-list">
        <!-- tabindex="-1"：続きを読んだあと、足した最初の行へ印を移せるように -->
        <li v-for="r in rows" :key="r.id" :data-testid="`comment-${r.id}`" class="comment-row" tabindex="-1">
          <div class="comment-meta muted">
            <!-- 作者の表示名は 3-6 まで文字だけ（リンクにしない＝S19） -->
            <UserText :data-testid="`comment-author-${r.id}`" :text="r.authorName" />
            <span :data-testid="`comment-date-${r.id}`">{{ localDateTime(r.createdAt) }}</span>
          </div>
          <!-- ユーザーが書いた文：改行を残し、長い英数字を折り返す（共通の部品。C7） -->
          <UserText :data-testid="`comment-body-${r.id}`" :text="r.body" />
        </li>
      </ul>
      <template v-if="moreFailed">
        <p class="banner banner-notice">{{ MINE_MORE_FAIL }}</p>
        <button type="button" class="btn btn-block" data-retry @click="more">{{ MINE_RETRY }}</button>
      </template>
      <button v-else-if="nextBefore !== null" type="button" class="btn btn-block" data-testid="comments-more" :aria-disabled="moreLoading || headLoading ? 'true' : undefined" @click="more">
        {{ MINE_MORE }}
      </button>
      <!-- 一覧の下に、いつでも（0 件でも）：先頭から読み直す。読んでいる間は aria-disabled（disabled にすると印が先頭へ飛ぶ） -->
      <button type="button" class="btn btn-block" data-testid="comments-reload" :aria-disabled="headLoading ? 'true' : undefined" @click="reloadHead">
        {{ MINE_RELOAD }}
      </button>
    </template>
  </section>
</template>
