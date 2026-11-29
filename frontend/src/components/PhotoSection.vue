<script setup lang="ts">
// 作者の写真の欄（3-5）。状態と出来事の決まりの本体は docs/photo-design.md の 5.1（状態）・5.2（付ける・替える）・5.3（消す）。
// 状態はこの部品だけが持つ。親は「レシピと人」ごとにこの部品を作り直すので、別のレシピ・別の人の状態は混ざらない。
// 部品が外れたあとに届いた返事は、この部品の状態を使わず、移った先への一言と合図だけにする。
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useCookShare } from '../context'
import { ApiError, SessionExpiredError } from '../session'
import { isUncertain } from '../saveError'
import { judgeExpiry, loggedOutSince } from '../tipsLoadGuard'
import { emitChange, write } from '../changeLedger'
import { LIST_KEY, roadKeys } from '../changeKeys'
import { focusAfter, focusQuietly, takeFocusTicket, type FocusTicket } from '../focus'
import {
  PHOTO_ADDED, PHOTO_DELETE_QUESTION, PHOTO_DELETE_UNSURE, PHOTO_NOT_AUTHOR, PHOTO_PUT_LOGIN, PHOTO_PUT_UNSURE, PHOTO_RECIPE_GONE, PREPARE_FAILED,
  photoDeleteFailed, photoDeleteFailedLeft, photoDeleteGoneLeft, photoDeleteUnsureLeft, photoPutFailedLeft, photoPutGoneLeft, photoPutUnsureLeft, validPhoto,
  type Photo,
} from '../photo'
import type { PreparedPhoto } from '../photoPrepare'

const props = defineProps<{
  recipeId: number
  title: string
  hasPhoto: boolean
  /** この画面の写真を差しかえる（部品がある間だけ呼ぶ） */
  setPhoto: (photo: Photo | null) => void
  /** 「いまもこのレシピの画面か」を確かめる関数を、押した時点で受け取る（札切れで部品が先に外れるので、部品の有無では決められない） */
  takeScreen: () => () => boolean
  /** このレシピは削除された、と全画面に知らせる */
  announceGone: () => void
}>()

/** 写真の送信の時間切れ。サーバーの最初の書き出しの期限（90 秒）より長くする。順番が来て数え直した期限は、これより後になることがある（P25） */
const PUT_TIMEOUT_MS = 100_000

const cs = useCookShare()
const me = () => cs.session.state.user?.id ?? null

// 状態の名前と、設計書の番号（PS1〜PS9）の対応
type State =
  | 'idle' // PS1
  | 'preparing' // PS2
  | 'preview' // PS3
  | 'sending' // PS4
  | 'unsure' // PS5
  | 'refused' // PS6a（同じ写真で送り直せる）
  | 'refusedPick' // PS6b（選び直しだけ）
  | 'confirm' // PS7
  | 'deleting' // PS8
  | 'deleteUnsure' // PS9
const state = ref<State>('idle')
const band = ref('')
/** 選んで縮めた写真。番号札は 1 枚ごとに 1 つ（送り直しは同じ札） */
const picked = shallowRef<{ blob: Blob; url: string; key: string } | null>(null)

let alive = true
/** 準備の札。やめる・選び直し・外れるで入れかえ、古い準備の結果を捨てる */
let preparing: object | null = null

function release() {
  if (picked.value) URL.revokeObjectURL(picked.value.url)
  picked.value = null
}
onBeforeUnmount(() => {
  alive = false
  preparing = null
  release()
})

// ---- 印（フォーカス）の行き先 ----
const root = ref<HTMLElement | null>(null)
const fileInput = ref<HTMLInputElement | null>(null)
const sendButton = ref<HTMLButtonElement | null>(null)
const cancelButton = ref<HTMLButtonElement | null>(null)
const removeButton = ref<HTMLButtonElement | null>(null)
const confirmBox = ref<HTMLElement | null>(null)
const ticketHere = () => takeFocusTicket(root.value)
/** 押したボタンが消えたら、決めた場所へ印を移す（待つ間に別の所を押していたら、奪わない。focus.ts） */
async function moveFocus(ticket: FocusTicket, target: () => HTMLElement | null) {
  await nextTick()
  if (alive) focusAfter(ticket, target())
}

// 読み直しで写真がなくなると「写真を消す」が消える。印がそのボタンにあったら、写真を選ぶ欄へ移す（C3）。
// 'pre' は画面を書きかえる前に動くので、まだボタンがあるうちに、印がそこにあるかを見られる
watch(
  () => props.hasPhoto,
  (has) => {
    if (has || !removeButton.value || document.activeElement !== removeButton.value) return
    void nextTick(() => {
      if (alive) focusQuietly(fileInput.value)
    })
  },
  { flush: 'pre' },
)

// ---- 選ぶ → 縮める ----
async function pick(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // 同じファイルを続けて選んでも、もう一度 change が起きるように（PE2）
  if (!file) return // 何も選ばずに閉じた（PE1）
  let ticket = ticketHere()
  release()
  band.value = ''
  state.value = 'preparing'
  const mine = {}
  preparing = mine
  void moveFocus(ticket, () => cancelButton.value)
  let result: PreparedPhoto
  try {
    result = await cs.preparePhoto(file)
  } catch {
    result = { ok: false, reason: 'other' }
  }
  if (!alive || preparing !== mine) return // やめた・離れた・人が変わったあと（PP5）
  preparing = null
  // 「やめる」は準備のあとも消えないので、そのままだと印が残り、Enter で写真が捨てられる。いったん外して「この写真にする」へ移す
  const onCancel = document.activeElement === cancelButton.value
  ticket = ticketHere()
  if (result.ok && onCancel) cancelButton.value?.blur()
  if (result.ok) {
    picked.value = { blob: result.blob, url: URL.createObjectURL(result.blob), key: cs.randomId() }
    state.value = 'preview'
    void moveFocus(ticket, () => sendButton.value)
  } else {
    band.value = PREPARE_FAILED[result.reason]
    state.value = 'idle'
    void moveFocus(ticket, () => fileInput.value)
  }
}

function cancel() {
  const ticket = ticketHere()
  preparing = null
  release()
  band.value = ''
  state.value = 'idle'
  void moveFocus(ticket, () => fileInput.value)
}

// ---- 返事の共通の扱い ----
/** 「写真が変わったかもしれない」の合図（5.4）。e を渡すと結果が分からないとき（写真は 5 秒・15 秒にも確かめる。一覧は時間切れのときだけ） */
function signalChanged(id: number, e?: unknown) {
  // 台帳を通して出す（docs/change-ledger.md の 3 節 putPhoto・deletePhoto・7 節の写真）。中身は前と同じ：写真の合図（すぐ）と一覧の合図
  // （分からないときは rereadListAfter で、写真の合図を 5 秒・15 秒にも出し直す）。一覧の合図には番号を付けない：番号は「子の数が変わった」の意味で、
  // アレンジが多い順に「並びが変わりました」が出てしまう。出す返事の決まりは photo-design.md の 5.4 節の表（2xx なのに読めない・札切れの窓も出す）
  // なので、write の返事の分け方には任せない（write は manual。emitChange を呼んでよい所＝src/change-ledger-static.test.ts）
  emitChange(cs, roadKeys({ road: 'putPhoto', id }), e === undefined ? 'changed' : 'unsure', e)
}

/** 押した時点の控え。返事が届いたとき、いまの値と比べる */
function takeRequest() {
  const user = me()
  const logoutSeq = cs.session.state.logoutSeq
  return {
    id: props.recipeId,
    title: props.title,
    user,
    logoutSeq,
    sameScreen: props.takeScreen(),
    announceGone: props.announceGone,
    /** 人が変わった・ログアウトを押した。前の人の返事を、いまの画面に混ぜない */
    userChanged: () => me() !== user || loggedOutSince(logoutSeq, cs.session.state.logoutSeq),
  }
}
type Request = ReturnType<typeof takeRequest>

/** レシピが消えていた（404）。合図はだれの画面でも出し、一言は同じ人にだけ（PU8・PD3） */
function recipeGone(req: Request, leftText: string) {
  if (!req.userChanged()) cs.flash.show(alive ? PHOTO_RECIPE_GONE : leftText, 'notice')
  req.announceGone()
  emitChange(cs, [LIST_KEY], 'changed') // 一覧の合図だけ（前の notifyList と同じ。写真の合図は出さない）
}

// ---- 付ける・替える ----
async function send() {
  const photo = picked.value
  if (!photo || (state.value !== 'preview' && state.value !== 'unsure' && state.value !== 'refused')) return // 2 回押し
  const ticket = ticketHere()
  const req = takeRequest()
  state.value = 'sending'
  band.value = ''
  const form = new FormData()
  form.append('file', photo.blob, photo.blob.type === 'image/png' ? 'photo.png' : 'photo.jpg')
  try {
    // 台帳を通して送る（合図は signalChanged で出す＝manual）
    const res = await write<{ photo?: unknown }>(
      cs,
      { road: 'putPhoto', id: req.id },
      'PUT',
      `/api/recipes/${req.id}/photo`,
      { auth: true, body: form, headers: { 'Idempotency-Key': photo.key }, timeoutMs: PUT_TIMEOUT_MS },
      undefined,
      'manual',
    )
    const saved = validPhoto(res.data?.photo)
    if (!saved) {
      // 2xx なのに写真の形がおかしい（PU2）：付いたかもしれない
      if (req.userChanged()) signalChanged(req.id, null)
      else putUnsure(req, ticket, null)
      return
    }
    if (!req.userChanged() && alive) {
      props.setPhoto(saved)
      release()
      state.value = 'idle'
      cs.flash.show(PHOTO_ADDED, 'done')
      void moveFocus(ticket, () => fileInput.value)
    }
    signalChanged(req.id)
  } catch (e) {
    putFailed(req, ticket, e)
  }
}

function putUnsure(req: Request, ticket: FocusTicket, e: unknown) {
  if (alive) {
    band.value = PHOTO_PUT_UNSURE
    state.value = 'unsure'
    void moveFocus(ticket, () => sendButton.value)
  } else cs.flash.show(photoPutUnsureLeft(req.title), 'error')
  signalChanged(req.id, e)
}

function putFailed(req: Request, ticket: FocusTicket, e: unknown) {
  if (e instanceof SessionExpiredError) {
    const verdict = judgeExpiry(req, { user: me(), logoutSeq: cs.session.state.logoutSeq })
    if (verdict === 'ignore') signalChanged(req.id, e) // PU13
    else if (verdict === 'unsure') putUnsure(req, ticket, e) // PU12
    else if (req.sameScreen()) {
      // PU11：goLogin の短い一言を、写真の確かめ方まで書いた一言に置きかえる
      void cs.goLogin()
      cs.flash.hide('もう一度ログインしてください')
      cs.flash.show(PHOTO_PUT_LOGIN, 'notice', { navigating: true })
    }
    return
  }
  if (req.userChanged()) {
    // 一言は出さない。合図は、結果の表の行のとおり（消えていた・分からないときだけ）
    if (e instanceof ApiError && e.status === 404) recipeGone(req, '')
    else if (isUncertain(e)) signalChanged(req.id, e)
    return
  }
  if (isUncertain(e) || !(e instanceof ApiError)) return putUnsure(req, ticket, e) // PU10
  if (e.status === 404) return recipeGone(req, photoPutGoneLeft(req.title)) // PU8

  // サーバーが断った（保存していない）
  const reason =
    e.status === 403
      ? PHOTO_NOT_AUTHOR
      : (e.status === 400 && (e.fields.file || Object.values(e.fields)[0])) || e.detail || `サーバーでエラーが起きました（${e.status}）`
  if (!alive) {
    cs.flash.show(photoPutFailedLeft(req.title, reason), 'error')
    return
  }
  band.value = reason
  // 400・403・413・415 は、同じ写真を送り直しても通らないので、選び直しだけにする
  state.value = [400, 403, 413, 415].includes(e.status) ? 'refusedPick' : 'refused'
  // 409：この番号札は使えないので、新しくする（PU5）
  if (e.status === 409 && picked.value) picked.value = { ...picked.value, key: cs.randomId() }
  void moveFocus(ticket, () => sendButton.value ?? fileInput.value)
}

// ---- 消す ----
function openConfirm() {
  const ticket = ticketHere()
  band.value = ''
  state.value = 'confirm'
  void moveFocus(ticket, () => confirmBox.value?.querySelector('button') ?? null)
}
function closeConfirm() {
  if (state.value === 'deleting') return // 送っている間は閉じない
  const ticket = ticketHere()
  band.value = ''
  state.value = 'idle'
  // 写真がまだあれば「写真を消す」へ、なければ選ぶ欄へ
  void moveFocus(ticket, () => removeButton.value ?? fileInput.value)
}

async function remove() {
  if (state.value !== 'confirm' && state.value !== 'deleteUnsure') return // 2 回押し
  const ticket = ticketHere()
  const req = takeRequest()
  state.value = 'deleting'
  band.value = ''
  try {
    // 台帳を通して送る（合図は signalChanged で出す＝manual）
    const res = await write(cs, { road: 'deletePhoto', id: req.id }, 'DELETE', `/api/recipes/${req.id}/photo`, { auth: true }, undefined, 'manual')
    if (res.status !== 204) {
      // 204 でない 2xx は、このサーバーの返事ではないかもしれない（PD5）
      if (req.userChanged()) signalChanged(req.id, null)
      else deleteUnsure(req, ticket, null)
      return
    }
    if (!req.userChanged() && alive) {
      props.setPhoto(null)
      state.value = 'idle'
      void moveFocus(ticket, () => fileInput.value)
    }
    signalChanged(req.id)
  } catch (e) {
    deleteFailed(req, ticket, e)
  }
}

function deleteUnsure(req: Request, ticket: FocusTicket, e: unknown) {
  if (alive) {
    band.value = PHOTO_DELETE_UNSURE
    state.value = 'deleteUnsure'
    void moveFocus(ticket, () => confirmBox.value?.querySelector('button') ?? null)
  } else cs.flash.show(photoDeleteUnsureLeft(req.title), 'error')
  signalChanged(req.id, e)
}

function deleteFailed(req: Request, ticket: FocusTicket, e: unknown) {
  if (e instanceof SessionExpiredError) {
    const verdict = judgeExpiry(req, { user: me(), logoutSeq: cs.session.state.logoutSeq })
    if (verdict === 'ignore') signalChanged(req.id, e) // PD8
    else if (verdict === 'unsure') deleteUnsure(req, ticket, e) // PD7
    else if (req.sameScreen()) void cs.goLogin() // PD6
    return
  }
  if (req.userChanged()) {
    if (e instanceof ApiError && e.status === 404) recipeGone(req, '')
    else if (isUncertain(e)) signalChanged(req.id, e)
    return
  }
  if (isUncertain(e) || !(e instanceof ApiError)) return deleteUnsure(req, ticket, e) // PD5
  if (e.status === 404) return recipeGone(req, photoDeleteGoneLeft(req.title)) // PD3
  if (!alive) {
    cs.flash.show(photoDeleteFailedLeft(req.title), 'error')
    return
  }
  if (e.status === 403) {
    band.value = PHOTO_NOT_AUTHOR // PD2
    state.value = 'idle'
    void moveFocus(ticket, () => fileInput.value)
  } else {
    band.value = photoDeleteFailed(e.detail || `サーバーでエラーが起きました（${e.status}）`) // PD4：確認は開いたまま
    state.value = 'confirm'
  }
}

// ---- 見せ方 ----
const canPick = computed(() => ['idle', 'preview', 'unsure', 'refused', 'refusedPick'].includes(state.value))
const canCancel = computed(() => ['preparing', 'preview', 'unsure', 'refused', 'refusedPick'].includes(state.value))
const confirming = computed(() => state.value === 'confirm' || state.value === 'deleting' || state.value === 'deleteUnsure')
const pickLabel = computed(() => {
  if (state.value !== 'idle') return '選び直す'
  return props.hasPhoto ? '📸 写真を替える' : '📸 写真を足す'
})
const sendLabel = computed(() => {
  if (state.value === 'sending') return '送っています…'
  if (state.value === 'preview') return 'この写真にする'
  if (state.value === 'unsure' || state.value === 'refused') return 'もう一度送る'
  return null
})
</script>

<template>
  <div ref="root" class="photo-section" data-testid="photo-section">
    <p v-if="state === 'preparing'" class="muted" role="status">写真を準備しています…</p>
    <!-- 替えるときは今の写真と 2 枚並ぶので、どちらがまだ付いていないかを文字でも出す（読み上げは alt が同じことを言うので、1 回だけ） -->
    <p v-if="picked" class="muted photo-caption" aria-hidden="true">選んだ写真（まだ付けていません）</p>
    <img v-if="picked" :src="picked.url" alt="選んだ写真（まだ付けていません）" class="recipe-photo" data-testid="photo-preview" />
    <p v-if="band" class="banner banner-error" role="alert">{{ band }}</p>
    <!-- 送っている間のボタンは disabled にせず aria-disabled（disabled にすると印がページの先頭へ飛ぶ）。2 回押しは send() で止める -->
    <button v-if="sendLabel" ref="sendButton" type="button" class="btn btn-primary btn-block" :aria-disabled="state === 'sending' ? 'true' : undefined" @click="send">
      {{ sendLabel }}
    </button>
    <!-- 入力欄は見えなくして、ラベルをボタンの見た目にする（入力欄は消さないので、キーボードでも選べる） -->
    <label v-if="canPick" class="btn btn-block photo-pick">
      <span>{{ pickLabel }}</span>
      <input ref="fileInput" type="file" class="photo-file" data-testid="photo-file" accept="image/jpeg,image/png,image/webp" @change="pick" />
    </label>
    <button v-if="canCancel" ref="cancelButton" type="button" class="btn btn-block" @click="cancel">やめる</button>
    <button v-if="state === 'idle' && hasPhoto" ref="removeButton" type="button" class="btn btn-block" @click="openConfirm">写真を消す</button>
    <div v-if="confirming" ref="confirmBox" class="confirm" role="group" aria-label="写真を消す確認" @keydown.esc="closeConfirm">
      <p>{{ PHOTO_DELETE_QUESTION }}</p>
      <button type="button" class="btn btn-danger btn-block" :aria-disabled="state === 'deleting' ? 'true' : undefined" @click="remove">
        {{ state === 'deleting' ? '消しています…' : '消す' }}
      </button>
      <button type="button" class="btn btn-block" :aria-disabled="state === 'deleting' ? 'true' : undefined" @click="closeConfirm">やめる</button>
    </div>
  </div>
</template>
