// 画面のテストの道具（frontend-test-contract.md 2 節）。
// mountAt(url, options) が createCookShare を作り、router.push(url) して、document.body に取り付け、描画を待つ。
// 要素は「見える文言・ラベル・役割」で探す（文言は screen-design.md 10 節で決めてある）。
// 文字の有無（has / text など）は、目に見えているものだけで判断する（hidden・display:none・閉じた details の中は除く）。
import { nextTick } from 'vue'
import { createMemoryHistory } from 'vue-router'
import { afterEach } from 'vitest'
import { createCookShare } from '../createCookShare'
import type { Deps } from '../createCookShare'
import type { Stash } from '../stash'
import { createFakeApi } from './fakeApi'
import type { FakeApi, FakeUser } from './fakeApi'

/** 契約書 4 節：パソコン幅の判定に使う、ただ 1 つの問い合わせ */
export const DESKTOP_QUERY = '(min-width: 481px) and (pointer: fine)'
export type Viewport = 'desktop' | 'mobile'

// ---------------------------------------------------------------- 小さな部品
export class MemoryStorage implements Storage {
  [name: string]: any
  private m = new Map<string, string>()
  get length() {
    return this.m.size
  }
  clear() {
    this.m.clear()
  }
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null
  }
  key(i: number) {
    return Array.from(this.m.keys())[i] ?? null
  }
  removeItem(k: string) {
    this.m.delete(k)
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v))
  }
  /** 入っている値の一覧（キーの名前は設計書にないので、値で探す） */
  dumpValues(): string[] {
    return Array.from(this.m.values())
  }
  holds(text: string): boolean {
    return this.dumpValues().some((v) => v.includes(text))
  }
}

export const squash = (s: string) => s.replace(/\s+/g, '')
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim()

// テストの中で vi.useFakeTimers() を使っても待ちが止まらないよう、本物の setTimeout を先に預かっておく
const realSetTimeout = globalThis.setTimeout.bind(globalThis)

export async function settle(rounds = 4) {
  for (let i = 0; i < rounds; i++) {
    await nextTick()
    await new Promise((r) => realSetTimeout(r, 0))
  }
}

/** 目に見えない要素か：hidden 属性・display:none（v-show）・visibility:hidden・閉じた details の中（summary は除く） */
export function isHidden(el: Element | null): boolean {
  let prev: Element | null = null
  for (let n: Element | null = el; n; prev = n, n = n.parentElement) {
    if (n.hasAttribute('hidden')) return true
    const st = (n as HTMLElement).style
    if (st?.display === 'none' || st?.visibility === 'hidden') return true
    if (n.tagName === 'DETAILS' && !(n as HTMLDetailsElement).open && prev && !(prev.tagName === 'SUMMARY' && prev.parentElement === n)) {
      return true
    }
  }
  return false
}
/** 画面に見えている文字だけを集める（見えない要素の中の文字は入れない） */
export function visibleText(root: Element): string {
  const out: string[] = []
  const walk = (n: Node) => {
    if (n.nodeType === 3) {
      out.push(n.textContent ?? '')
      return
    }
    if (n.nodeType !== 1) return
    const e = n as Element
    if (['SCRIPT', 'STYLE'].includes(e.tagName) || isHidden(e)) return
    const closedDetails = e.tagName === 'DETAILS' && !(e as HTMLDetailsElement).open
    for (const c of Array.from(e.childNodes)) {
      // 閉じた details は、先頭の summary だけが見える
      if (closedDetails && !(c.nodeType === 1 && (c as Element).tagName === 'SUMMARY')) continue
      walk(c)
    }
  }
  walk(root)
  return out.join(' ')
}
export function isDisabled(el: Element | null | undefined): boolean {
  if (!el) throw new Error('押せない状態を確かめたい要素が見つからない')
  return (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true'
}

const CONTROL_SEL = 'button, a, summary,[role="button"], [role="tab"], [role="radio"], [role="link"], input[type="submit"], input[type="button"]'

function nameMatches(el: Element, name: string | RegExp): boolean {
  const cands = [el.getAttribute('aria-label'), el.textContent, el.getAttribute('title'), (el as HTMLInputElement).value]
    .filter((s): s is string => typeof s === 'string' && s.trim() !== '')
  return cands.some((c) => (typeof name === 'string' ? squash(c) === squash(name) : name.test(collapse(c))))
}
export function controls(root: ParentNode, name: string | RegExp): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(CONTROL_SEL)).filter((el) => !isHidden(el) && nameMatches(el, name))
}

function deepest(els: HTMLElement[]): HTMLElement[] {
  return els.filter((e) => !els.some((o) => o !== e && e.contains(o)))
}
const visibleElements = (root: ParentNode) =>
  Array.from(root.querySelectorAll<HTMLElement>('*')).filter((e) => !['SCRIPT', 'STYLE'].includes(e.tagName) && !isHidden(e))
/** 文字がちょうどそれ（空白は無視）になっている、一番内側の要素 */
export function exactText(root: ParentNode, text: string): HTMLElement[] {
  const want = squash(text)
  return deepest(visibleElements(root).filter((e) => squash(e.textContent ?? '') === want))
}
/** 文字をふくむ、一番内側の要素 */
export function containingText(root: ParentNode, text: string): HTMLElement[] {
  const want = squash(text)
  return deepest(visibleElements(root).filter((e) => squash(e.textContent ?? '').includes(want)))
}
/** 文字をふくむ要素から、ボタン／リンクをふくむところまで上がった「枠」 */
export function boxOf(root: ParentNode, text: string): HTMLElement | null {
  let n: HTMLElement | null = containingText(root, text)[0] ?? null
  while (n && !n.querySelector('button, a')) n = n.parentElement
  return n
}
const ownText = (e: Element) =>
  Array.from(e.childNodes)
    .filter((n) => n.nodeType === 3)
    .map((n) => n.textContent ?? '')
    .join('')
/** 画面に見えている文字の集まり（「何か新しい文言が出た」を調べるため） */
export function textSet(root: ParentNode): Set<string> {
  const out = new Set<string>()
  for (const e of visibleElements(root)) {
    if (e.children.length === 0 && squash(ownText(e)) !== '') out.add(squash(ownText(e)))
  }
  return out
}
export function newTexts(before: Set<string>, root: ParentNode): string[] {
  return Array.from(textSet(root)).filter((t) => !before.has(t))
}

/** ラベルで入力欄を探す。exact なら、ラベルの字がちょうど一致するものだけ（「手順 1」が「手順 10」に当たらないように） */
export function fieldByLabel(root: ParentNode, label: string, exact = false): HTMLInputElement | HTMLTextAreaElement | null {
  const want = squash(label)
  const ok = (s: string) => (exact ? squash(s) === want : squash(s).startsWith(want))
  for (const lab of Array.from(root.querySelectorAll('label'))) {
    if (!ok(lab.textContent ?? '')) continue
    const id = lab.getAttribute('for')
    const el = id ? document.getElementById(id) : lab.querySelector('input, textarea, select')
    if (el) return el as HTMLInputElement
  }
  for (const el of Array.from(root.querySelectorAll<HTMLInputElement>('input, textarea'))) {
    if (ok(el.getAttribute('aria-label') ?? '')) return el
    const by = el.getAttribute('aria-labelledby')
    if (by && ok(document.getElementById(by)?.textContent ?? '')) return el
  }
  return null
}

export function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string | number) {
  el.value = String(value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}
export function click(el: Element | null | undefined) {
  if (!el) throw new Error('押したい要素が見つからない')
  ;(el as HTMLElement).click()
}

/** メッセージが、入力欄の下（次の入力欄より前）に出ているか */
export function messageBelow(root: ParentNode, input: Element, text: string): boolean {
  const all = Array.from(root.querySelectorAll('input, textarea, select'))
  const next = all[all.indexOf(input) + 1]
  return containingText(root, text).some(
    (m) =>
      !!(input.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      (!next || !!(next.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_PRECEDING)),
  )
}

/** 新しく出た文字（before にないもの）が、その入力欄の下（次の入力欄より前。limit があればそこまで、null なら末尾まで）にあるか */
export function newTextBelow(root: ParentNode, before: Set<string>, input: Element, limit?: Element | null): boolean {
  const all = Array.from(root.querySelectorAll('input, textarea, select'))
  const next = limit === undefined ? all[all.indexOf(input) + 1] : limit
  return visibleElements(root).some((e) => {
    if (e.children.length !== 0) return false
    const t = squash(ownText(e))
    if (!t || before.has(t)) return false
    return (
      !!(input.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      (!next || !!(next.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_PRECEDING))
    )
  })
}

/** 2 つの要素が近くにあるか（両方をふくむ一番小さい枠の見える文字が、2 つの文字にあまり足されていない） */
export function nearEachOther(a: Element, b: Element, slack = 40): boolean {
  let n: Element | null = a
  while (n && !n.contains(b)) n = n.parentElement
  if (!n) return false
  return squash(visibleText(n)).length <= squash(a.textContent ?? '').length + squash(b.textContent ?? '').length + slack
}

/** 見た目の手がかり（クラス・style・role・aria-invalid）。赤字などの「見た目の切りかわり」を比べるのに使う */
export function appearance(el: Element): string {
  const own = (e: Element | null) =>
    e ? [e.getAttribute('class'), e.getAttribute('style'), e.getAttribute('role'), e.getAttribute('aria-invalid')].join('|') : ''
  return own(el) + '||' + own(el.parentElement)
}

/** タブを閉じる・再読み込みの確認（beforeunload）。BeforeUnloadEvent で作り、止められたか返事の文字があれば「確認を出した」と数える */
export function fireBeforeUnload(): boolean {
  const Ctor = (window as any).BeforeUnloadEvent
  if (!Ctor) throw new Error('この jsdom には BeforeUnloadEvent がない')
  // BeforeUnloadEvent は決まり（HTML の仕様）では new で作れない（jsdom 31 は「Illegal constructor」になる）。
  // 仕様どおり document.createEvent で作り、止められる（cancelable）イベントとして初期化する
  const ev = document.createEvent('BeforeUnloadEvent')
  ev.initEvent('beforeunload', false, true)
  window.dispatchEvent(ev)
  // jsdom の版によって returnValue は真偽値か文字。真偽値なら false（止めた）、文字なら空でないとき「止めた」
  const rv = (ev as any).returnValue
  return ev.defaultPrevented || (typeof rv === 'string' ? rv !== '' : rv === false)
}

// ---------------------------------------------------------------- 投稿・編集フォームの部品
export type FormRow = {
  fields: (HTMLInputElement | HTMLTextAreaElement)[]
  up: HTMLElement
  down: HTMLElement
  remove: HTMLElement
}
export type FormSection = { rows: FormRow[]; add: HTMLElement | null; grips: HTMLElement[]; heading: HTMLElement; elements: HTMLElement[] }

function findHeading(root: ParentNode, text: string): HTMLElement | null {
  return exactText(root, text).find((e) => !['BUTTON', 'INPUT', 'A'].includes(e.tagName)) ?? null
}
/** 「材料」「手順」の見出しを目印に、その区画にある行を集める。入力欄は 10 節のラベル（「材料 1 の名前」「材料 1 の量」「手順 1」）で探す */
export function formSection(root: ParentNode, name: '材料' | '手順'): FormSection {
  const heading = findHeading(root, name)
  if (!heading) throw new Error(`「${name}」の見出しが見つからない`)
  const nextHeading = name === '材料' ? findHeading(root, '手順') : null
  const elements = visibleElements(root).filter(
    (e) =>
      !!(heading.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING) &&
      (!nextHeading || (!e.contains(nextHeading) && !!(nextHeading.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_PRECEDING))),
  )
  const ctl = (t: string) => elements.filter((e) => e.matches(CONTROL_SEL) && nameMatches(e, t))
  const ups = ctl('↑')
  const downs = ctl('↓')
  const removes = ctl('✕')
  const labelsOf = (n: number) => (name === '材料' ? [`材料 ${n} の名前`, `材料 ${n} の量`] : [`手順 ${n}`])
  const rows: FormRow[] = ups.map((up, i) => ({
    fields: labelsOf(i + 1).map((label) => {
      const f = fieldByLabel(root, label, true)
      if (!f) throw new Error(`ラベル「${label}」の入力欄が見つからない`)
      return f
    }),
    up,
    down: downs[i],
    remove: removes[i],
  }))
  const addName = name === '材料' ? '＋ 材料を足す' : '＋ 手順を足す'
  const add = ctl(addName)[0] ?? null
  const grips = elements.filter((e) => squash(e.textContent ?? '') === '⋮⋮' && e.children.length === 0)
  return { rows, add, grips, heading, elements }
}
/** 行の値：材料は [名前, 量]、手順は [文] */
export const rowValues = (s: FormSection) => s.rows.map((r) => r.fields.map((f) => f.value))

export type RecipeInput = {
  title?: string
  description?: string
  minutes?: string | number
  servings?: string | number
  ingredients?: [string, string][]
  steps?: string[]
}

// ---------------------------------------------------------------- mountAt
export type MountOptions = {
  /** パソコン幅かスマホ幅か（既定はパソコン幅） */
  viewport?: Viewport
  /** 先にこの人でログインしておく（true なら偽のサーバーに 1 人作る）。実際にログイン画面を通る */
  user?: FakeUser | true
  api?: FakeApi
  /** 3-5：写真を縮める部品の差しかえ（jsdom には canvas の描き出しがない） */
  preparePhoto?: Deps['preparePhoto']
  localStorage?: MemoryStorage
  sessionStorage?: MemoryStorage
}

export type Ctx = ReturnType<typeof buildCtx>

// jsdom が最初から持っていた scrollIntoView（なければ undefined）。dispose で必ずここに戻す
const ORIGINAL_SCROLL = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')

const live: Ctx[] = []

// 番号札の数え方は、偽のサーバー（api）ごとに 1 つ。同じサーバーを 2 つの画面（別のタブ）で開いても、札が重ならない
// （本物の crypto.randomUUID は、別のタブでも重ならないため。重なると、偽のサーバーが 2 件目を「同じ札の再送」として 200 で返してしまう）
const keyCounts = new WeakMap<object, number>()

afterEach(() => {
  for (const c of live.splice(0).reverse()) c.dispose()
})

function buildCtx(opts: MountOptions) {
  const api = opts.api ?? createFakeApi()
  const localStorage = opts.localStorage ?? new MemoryStorage()
  const sessionStorage = opts.sessionStorage ?? new MemoryStorage()
  const media = {
    viewport: opts.viewport ?? ('desktop' as Viewport),
    queries: [] as string[],
    watchers: [] as { mql: any; cb: (e: { matches: boolean; media: string }) => void }[],
  }
  const randomIds: string[] = []

  const savedMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => {
      media.queries.push(query)
      const normalized = collapse(query).toLowerCase()
      const mql: any = {
        media: query,
        get matches() {
          return media.viewport === 'desktop' && normalized === DESKTOP_QUERY
        },
        onchange: null,
        addEventListener: (_t: string, cb: any) => media.watchers.push({ mql, cb }),
        removeEventListener: (_t: string, cb: any) => {
          const i = media.watchers.findIndex((w) => w.cb === cb)
          if (i >= 0) media.watchers.splice(i, 1)
        },
        addListener: (cb: any) => media.watchers.push({ mql, cb }),
        removeListener: () => {},
        dispatchEvent: () => true,
      }
      return mql
    },
  })

  // jsdom には scrollIntoView がない。何もしない関数を既定で入れ、dispose で元（なし）に戻す。
  // F25 のテストは、画面を開く前に spy を入れる：すでに入っているものは上書きしない（上書きすると spy が消えて、呼ばれたか確かめられない）
  if (!Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: function () {} })
  }

  const state = {
    app: null as any,
    router: null as any,
    container: null as unknown as HTMLElement,
    history: null as any,
    // 中の受付（書き手）。createCookShare の onStash で受け取る（テストの準備・確かめだけで使う）
    stash: null as Stash | null,
  }

  const makeDeps = (history: any): Deps => ({
    fetch: api.fetch,
    ...(opts.preparePhoto ? { preparePhoto: opts.preparePhoto } : {}),
    localStorage,
    sessionStorage,
    history,
    onStash: (s: Stash) => {
      state.stash = s
    },
    randomId: () => {
      const n = (keyCounts.get(api) ?? 0) + 1
      keyCounts.set(api, n)
      const id = `key-${n}`
      randomIds.push(id)
      return id
    },
  })

  async function boot(path: string) {
    const history = createMemoryHistory()
    const { app, router } = createCookShare(makeDeps(history))
    const container = document.createElement('div')
    document.body.appendChild(container)
    state.app = app
    state.router = router
    state.container = container
    state.history = history
    await router.push(path)
    app.mount(container)
    await router.isReady()
    await settle()
  }
  function teardown() {
    try {
      state.app?.unmount()
    } catch {
      /* 取り外しの失敗は無視 */
    }
    state.container?.remove()
    state.app = null
  }

  const ctx = {
    api,
    localStorage,
    sessionStorage,
    randomIds,
    media,
    user: null as FakeUser | null,
    get router() {
      return state.router
    },
    get container() {
      return state.container
    },
    boot,
    settle,
    /** いまの URL（パス＋?クエリ） */
    path(): string {
      return state.router.currentRoute.value.fullPath
    },
    /** いまのパスだけ */
    pathname(): string {
      return state.router.currentRoute.value.path
    },
    query(): Record<string, any> {
      return state.router.currentRoute.value.query
    },
    /** 中の受付（書き手を使う準備・確かめ用。stash().writer()） */
    stash(): Stash {
      if (!state.stash) throw new Error('受付がまだない（画面を開く前）')
      return state.stash
    },
    /** 画面に見えている文字（見えない要素の中は除く） */
    text(): string {
      return visibleText(state.container)
    },
    /** 空白を無視して、画面に（目に見える形で）その文字があるか */
    has(text: string): boolean {
      return squash(visibleText(state.container)).includes(squash(text))
    },
    /** その文字がちょうどになっている要素の数（カードのタイトルを数えるのに使う） */
    count(text: string): number {
      return exactText(state.container, text).length
    },
    exact: (text: string) => exactText(state.container, text),
    containing: (text: string) => containingText(state.container, text),
    box: (text: string) => boxOf(state.container, text),
    buttons: (name: string | RegExp) => controls(state.container, name),
    /** 名前でボタン／リンクを 1 つ探す（なければ、画面の文字つきで失敗する） */
    get(name: string | RegExp, index = 0): HTMLElement {
      const found = controls(state.container, name)
      if (!found[index]) {
        throw new Error(`「${String(name)}」のボタン／リンクが見つからない。画面の文字：${collapse(visibleText(state.container)).slice(0, 400)}`)
      }
      return found[index]
    },
    find(name: string | RegExp): HTMLElement | null {
      return controls(state.container, name)[0] ?? null
    },
    field(label: string): HTMLInputElement | HTMLTextAreaElement {
      const f = fieldByLabel(state.container, label)
      if (!f) throw new Error(`ラベル「${label}」の入力欄が見つからない。画面の文字：${collapse(visibleText(state.container)).slice(0, 400)}`)
      return f
    },
    /** 入力欄に打つ（ラベルで探す） */
    async type(label: string, value: string | number) {
      setValue(ctx.field(label), value)
      await nextTick()
    },
    /** 押して、描画を待つ */
    async press(target: string | RegExp | HTMLElement, index = 0) {
      const el = typeof target === 'string' || target instanceof RegExp ? ctx.get(target, index) : target
      click(el)
      await settle()
    },
    /** フォームの送信ボタン（投稿は「投稿する」、編集は「保存する」。名前を決めずに探したいときの、フォームの中の submit 型。補助のボタンは除く） */
    submitButton(): HTMLElement {
      const skip = /^(↑|↓|✕|＋|⋮|☰|やめる|パスワードを表示する)/
      const btn = Array.from(state.container.querySelectorAll<HTMLButtonElement>('form button')).find(
        (b) => b.type === 'submit' && !isHidden(b) && !skip.test(squash(b.getAttribute('aria-label') ?? b.textContent ?? '')),
      )
      if (!btn) throw new Error('フォームの送信ボタンが見つからない')
      return btn
    },
    async submit() {
      click(ctx.submitButton())
      await settle()
    },
    /** ヘッダーを除いた中から探す（「＋ 投稿」などとの取りちがい防止） */
    mainButtons(name: string | RegExp): HTMLElement[] {
      return controls(state.container, name).filter((e) => !e.closest('header'))
    },
    /** メニューを開く。スマホの ☰ は「メニュー」、パソコンの「名前 ▾」は「アカウントのメニュー」という名前（10 節） */
    async openMenu() {
      click(ctx.get(media.viewport === 'mobile' ? 'メニュー' : 'アカウントのメニュー'))
      await settle()
    },
    /** 「ログイン」画面で入力して送る */
    async logIn(user: { email: string; password: string }) {
      setValue(ctx.field('メールアドレス'), user.email)
      setValue(ctx.field('パスワード'), user.password)
      await nextTick()
      await ctx.submit()
      await settle(6)
    },
    /** 投稿・編集フォームに入れる */
    async fill(v: RecipeInput) {
      if (v.title !== undefined) setValue(ctx.field('タイトル'), v.title)
      if (v.description !== undefined) setValue(ctx.field('説明'), v.description)
      if (v.minutes !== undefined) setValue(ctx.field('調理時間'), v.minutes)
      if (v.servings !== undefined) setValue(ctx.field('人数分'), v.servings)
      if (v.ingredients) await ctx.setRows('材料', v.ingredients.map((r) => [...r]))
      if (v.steps) await ctx.setRows('手順', v.steps.map((s) => [s]))
      await nextTick()
    },
    /** 行の数を合わせてから値を入れる（足りなければ足し、多ければ消す） */
    async setRows(name: '材料' | '手順', values: string[][]) {
      let sec = formSection(state.container, name)
      while (sec.rows.length < values.length) {
        const had = sec.rows.length
        click(sec.add)
        await settle(2)
        sec = formSection(state.container, name)
        if (sec.rows.length === had) throw new Error(`「${name}」の行が増えない（${had} 行で止まった）`)
      }
      while (sec.rows.length > values.length && sec.rows.length > 1) {
        click(sec.rows[sec.rows.length - 1].remove)
        await settle(2)
        sec = formSection(state.container, name)
      }
      values.forEach((vals, i) => vals.forEach((v, j) => setValue(sec.rows[i].fields[j], v)))
      await nextTick()
    },
    section: (name: '材料' | '手順') => formSection(state.container, name),
    /** フォームに入っている値を読む */
    read() {
      return {
        title: ctx.field('タイトル').value,
        description: ctx.field('説明').value,
        minutes: ctx.field('調理時間').value,
        servings: ctx.field('人数分').value,
        ingredients: rowValues(formSection(state.container, '材料')),
        steps: rowValues(formSection(state.container, '手順')),
      }
    },
    /** パソコン幅／スマホ幅を、開いたまま切りかえる */
    async setViewport(v: Viewport) {
      media.viewport = v
      for (const w of [...media.watchers]) {
        const ev = { matches: w.mql.matches, media: w.mql.media }
        w.mql.onchange?.(ev)
        w.cb(ev)
      }
      await settle()
    },
    /** ページの再読み込み／ブラウザを閉じて開き直す：画面を作り直す（localStorage・sessionStorage は残る） */
    async reload(path?: string) {
      const target = path ?? state.router.currentRoute.value.fullPath
      teardown()
      await boot(target)
    },
    /** リンクのたどり先（href） */
    hrefOf(el: Element | null): string | null {
      return el?.closest('a')?.getAttribute('href') ?? null
    },
    dispose() {
      teardown()
      if (savedMatchMedia) Object.defineProperty(window, 'matchMedia', savedMatchMedia)
      else delete (window as any).matchMedia
      if (ORIGINAL_SCROLL) Object.defineProperty(Element.prototype, 'scrollIntoView', ORIGINAL_SCROLL)
      else delete (Element.prototype as any).scrollIntoView
    },
  }
  return ctx
}

export async function mountAt(url: string, options: MountOptions = {}): Promise<Ctx> {
  const ctx = buildCtx(options)
  live.push(ctx)
  if (options.user) {
    const user = options.user === true ? ctx.api.seedUser() : options.user
    ctx.user = user
    // 本物の画面でログインする（リフレッシュトークンの置き場所を、テストが知らなくて済むように）
    await ctx.boot('/login')
    await ctx.logIn(user)
    ctx.api.clearCalls()
    if (ctx.path() !== url) await ctx.router.push(url)
    await settle()
  } else {
    await ctx.boot(url)
  }
  return ctx
}

// ---------------------------------------------------------------- 一覧・日付の読み取り
/** 画面に出ている、文字がその形の葉っぱ要素の文字を、画面の上から順に集める（カードのタイトルの並び） */
export function leafTexts(ctx: Ctx, re: RegExp): string[] {
  return visibleElements(ctx.container)
    .filter((e) => e.children.length === 0 && re.test(squash(ownText(e))))
    .map((e) => squash(ownText(e)))
}
/** 端末のタイムゾーンで見た日付（YYYY-MM-DD）。API は UTC なので、日付が 1 日ずれて見えないかを比べるのに使う */
export function localDate(iso: string): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
