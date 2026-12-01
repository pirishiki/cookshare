// 通信と札（トークン）の扱い（画面設計書 2.4 節）。
// - アクセストークンは、この画面のメモリだけに置く（再読み込みで消える）。
// - リフレッシュトークンは localStorage に置く。再読み込みのあとは、これで取り直してログインを続ける。
// - 画面の部品は fetch や localStorage を直接さわらず、すべてここを通る。
import { reactive } from 'vue'

export type User = { id: number; username: string; displayName: string; email: string; createdAt: string }

/** サーバーが返したエラー（{ code, detail, fields }）。status は HTTP の状態番号 */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    public detail: string,
    public fields: Record<string, string>,
    public body: any,
  ) {
    super(detail || `HTTP ${status}`)
  }
}
/** 通信が切れた・時間切れ・サーバーに届かなかった。札は捨てない */
export class NetworkError extends Error {
  constructor(
    message = 'サーバーに届きませんでした',
    /** 30 秒の時間切れで、こちらからあきらめたか（サーバーはまだ処理の途中のことがある） */
    public readonly timedOut = false,
  ) {
    super(message)
  }
}
/**
 * 札の取り直し（refresh）が、通信切れ・時間切れ・500 で確かめられなかった（札は捨てていない）。NetworkError の一種なので、
 * 保存の失敗の扱い（結果が分からない失敗）は今までと同じ。詳細の画面だけが、これを見て「札なしで読み直す」を選ぶ
 * （詳細の GET そのものの通信切れとは分けるため。3-1 の画面のレビュー指摘 10）
 */
export class RefreshUnavailableError extends NetworkError {}
/** 取り直しもだめだった（7 日たった・ログアウト済み・別のタブで別の人がログインした）。ログインし直しが要る */
export class SessionExpiredError extends Error {
  constructor() {
    super('もう一度ログインしてください')
  }
}

export const REFRESH_KEY = 'cookshare.refreshToken'
/** 返事が来ないまま待ち続けて、画面が止まったように見えないための時間切れ（ミリ秒） */
export const REQUEST_TIMEOUT_MS = 30_000

type Raw = { status: number; data: any }
/** body：FormData はそのまま送る（写真）。ほかは JSON にする。timeoutMs：30 秒より長く待つ要求だけ指定する */
export type CallOptions = { body?: unknown; headers?: Record<string, string>; auth?: boolean; timeoutMs?: number }

/**
 * onLogin：ログインして人が決まった直後に呼ぶ（login・loginIf の 2 か所。取り直し〔restore〕では呼ばない）。
 * createCookShare が、ここで預かりの片づけ（別の人の預かりを捨てる）をする（2026-12-02、再レビュー 7 回目の推奨 1・ユーザー決定「ログインの処理の中に移す」：
 * 前は画面が片づけを呼び、どの画面からでも好きな番号で呼べた）
 */
export type SessionDeps = { fetch: typeof fetch; localStorage: Storage; onLogin?: () => void }

export function createSession(deps: SessionDeps) {
  // restoreFailed … 開いたとき、通信切れ・500 でログインの状態を確かめられなかった（札は捨てていない）
  // logoutSeq … 明示のログアウト（logout()）のたびに増やす通し番号。札切れ（取り直しもだめ）・ログインでは増やさない。
  //   画面は、要求を出した時点の値を控え（tipsLoadGuard.ts の札）、返事が札切れの 401 だったとき、いまの値と同じときだけ「本物の札切れ」として扱う。
  //   ヘッダーのログアウトは、通信の前に人を空にし、ホームへ移るのは通信のあと。その窓に、すでに出ていた要求の 401 が届いても、ログイン画面へ飛ばさないため
  const state = reactive({ user: null as User | null, ready: false, restoreFailed: false, logoutSeq: 0 })
  let accessToken: string | null = null
  // この画面が「自分のもの」と知っているリフレッシュトークン。
  // 別のタブでログインし直されて localStorage の中身が変わったとき、気づかず別の人として動かないために覚えておく
  let ownRefresh: string | null = null
  // ownRefresh を localStorage に書けたか（容量いっぱいなど）。書けなかったときは、メモリの札で取り直す
  let persisted = true
  // ログイン・ログアウトのたびに増やす。遅れて届いた古い返事や、古い操作の取り直しで、
  // いまログインしている別の人の札を使ったり、ログアウトした状態を元に戻したりしないため
  let generation = 0
  let refreshing: Promise<string> | null = null

  const readRefresh = () => {
    try {
      return deps.localStorage.getItem(REFRESH_KEY)
    } catch {
      return null
    }
  }

  /** 1 回の通信。通信切れ・時間切れは NetworkError にする。返事の本文は JSON として読む（読めなければ null） */
  async function raw(method: string, path: string, body: unknown, headers: Record<string, string>, token: string | null, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Raw> {
    const h: Record<string, string> = { ...headers }
    // FormData の Content-Type はブラウザに任せる（区切りの文字列が要るため、こちらで書くとサーバーが読めない）
    const form = body instanceof FormData ? body : null
    if (body !== undefined && !form) h['Content-Type'] = 'application/json'
    if (token) h['Authorization'] = `Bearer ${token}`
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      let res: Response
      try {
        res = await deps.fetch(path, { method, headers: h, body: body === undefined ? undefined : (form ?? JSON.stringify(body)), signal: ctrl.signal })
      } catch {
        // 中止の合図が出ていれば、こちらの時間切れ（ほかは通信切れ）
        throw new NetworkError(undefined, ctrl.signal.aborted)
      }
      let data: any = null
      if (res.status !== 204) {
        try {
          data = await res.json()
        } catch {
          // 本文を読んでいる途中の時間切れは、成功（本文なし）ではなく通信切れ。
          // 成功に見せると、保存されたかどうか分からないまま画面が失敗して、二重に送ってしまう
          if (ctrl.signal.aborted) throw new NetworkError(undefined, true)
          data = null
        }
      }
      return { status: res.status, data }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 本物のサーバーの断りの形か。CookShare のサーバーは、4xx・5xx を必ず JSON のオブジェクトで返し、code を入れる
   * （backend/handler.go の writeError と、409 の conflictBody）。HTML や code のない返事は、途中の機械
   * （プロキシの 403・404、無料 Wi-Fi のログイン画面など）が返したもので、サーバーには届いていないことがある
   */
  function fromServer(r: Raw): boolean {
    return !!r.data && typeof r.data === 'object' && typeof r.data.code === 'string' && r.data.code !== ''
  }

  function toApiError(r: Raw): ApiError {
    const d = r.data && typeof r.data === 'object' ? r.data : {}
    return new ApiError(r.status, d.code ?? '', d.detail ?? '', d.fields ?? {}, r.data)
  }

  /** 画面の札を全部消して、ログアウトの状態にする（サーバーには何も送らない） */
  function expire() {
    accessToken = null
    state.user = null
    // localStorage の札は、自分のものと同じときだけ消す（別のタブのログインを消さない）
    if (ownRefresh !== null && persisted && readRefresh() === ownRefresh) {
      try {
        deps.localStorage.removeItem(REFRESH_KEY)
      } catch {
        // 消せなくても、メモリの札は消してある
      }
    }
    ownRefresh = null
    persisted = true
    refreshing = null
    generation++
  }

  /** アクセストークンの取り直し。同時に何本来ても、取り直しは 1 本にまとめる（同じ世代の中だけ） */
  function refreshAccess(): Promise<string> {
    if (refreshing) return refreshing
    const myGen = generation
    const p = (async () => {
      // 書けたときは localStorage の札、書けなかったときはメモリの札で取り直す
      const stored = persisted ? readRefresh() : ownRefresh
      if (!stored || ownRefresh === null) {
        expire()
        throw new SessionExpiredError()
      }
      // localStorage の札が自分の知っているものとちがう → 別のタブでログインし直された
      const foreign = stored !== ownRefresh
      const r = await raw('POST', '/api/auth/refresh', { refreshToken: stored }, {}, null)
      if (myGen !== generation) throw new SessionExpiredError() // 取り直しの間に、ログアウト・ログインし直した
      // 札を捨てるのは、本物のサーバーが断ったと分かるときだけ（途中の機械の HTML の 401 で、7 日使える札を捨てない）
      if ((r.status === 401 || r.status === 400) && fromServer(r)) {
        expire()
        throw new SessionExpiredError()
      }
      // 500 など：札は捨てない（次の操作・次の開き直しで使える）
      if (r.status < 200 || r.status >= 300 || typeof r.data?.accessToken !== 'string') throw new NetworkError('サーバーでエラーが起きました')
      const token: string = r.data.accessToken
      if (foreign) {
        // 同じ人が別のタブでログインし直しただけなら、その札を引き継ぐ。別の人なら引き継がず、ログインし直しにする
        // （別の人の札で、この画面の操作を送ってしまわないため。localStorage の札は別のタブのものなので消さない）
        const me = await raw('GET', '/api/auth/me', undefined, {}, token)
        if (myGen !== generation) throw new SessionExpiredError()
        if (me.status === 401 && fromServer(me)) {
          expire()
          throw new SessionExpiredError()
        }
        if (me.status !== 200) throw new NetworkError('サーバーでエラーが起きました')
        if (me.data?.user?.id !== state.user?.id) {
          expire()
          throw new SessionExpiredError()
        }
        ownRefresh = stored
        persisted = true
      }
      accessToken = token
      return token
    })()
    // 通信切れ・500（札を捨てない失敗）は、取り直しの失敗だと分かる形にして渡す（メッセージ・時間切れの印はそのまま）
    const tagged = p.catch((e) => {
      if (e instanceof NetworkError && !(e instanceof RefreshUnavailableError)) throw new RefreshUnavailableError(e.message, e.timedOut)
      throw e
    })
    refreshing = tagged
    const clear = () => {
      if (refreshing === tagged) refreshing = null
    }
    tagged.then(clear, clear)
    return tagged
  }

  /**
   * API を呼ぶ。auth: true なら、アクセストークンを付ける。
   * 401（unauthorized）が返ったら、画面が気づかないうちに取り直して、同じ内容（同じ headers・body）で 1 回だけやり直す。
   */
  async function call<T = any>(method: string, path: string, opts: CallOptions = {}): Promise<{ status: number; data: T }> {
    const headers = opts.headers ?? {}
    // この操作を始めたときの世代。待っている間にログアウト・別の人のログインがあったら、この操作は続けない
    // （別の人の札で取り直して、この人が書いた内容を別の人の名前で送ってしまわないため）
    const gen = generation
    const send = () => raw(method, path, opts.body, headers, opts.auth ? accessToken : null, opts.timeoutMs)
    let r = await send()
    if (opts.auth && r.status === 401 && r.data?.code === 'unauthorized') {
      if (gen !== generation) throw new SessionExpiredError()
      await refreshAccess()
      if (gen !== generation) throw new SessionExpiredError()
      r = await send()
      if (r.status === 401 && fromServer(r)) {
        // 取り直したのに、また 401：取り直しとやり直しを繰り返さず、ログインし直しにする
        if (gen === generation) expire()
        throw new SessionExpiredError()
      }
    }
    if (r.status < 200 || r.status >= 300) {
      // 4xx でも、本物のサーバーの形（JSON で code あり）でなければ、サーバーが断ったとは言えない。
      // 「すでに削除されています」「このレシピは削除されました」などにせず、結果が分からない失敗（通信切れと同じ）にする
      if (r.status >= 400 && r.status < 500 && !fromServer(r)) throw new NetworkError('サーバーの返事を読めませんでした')
      throw toApiError(r)
    }
    // 2xx なのに本文が JSON として読めない（204 以外）：途中の機械（無料 Wi-Fi のログイン画面・プロキシ）が HTML を返したことがある。
    // そのときは、サーバーに届いたかも分からないので「成功」にせず、結果が分からない失敗（通信切れと同じ）にする
    if (r.status !== 204 && (r.data === null || typeof r.data !== 'object')) throw new NetworkError('サーバーの返事を読めませんでした')
    return { status: r.status, data: r.data as T }
  }

  /**
   * ログインの受け口（onLogin）を呼ぶ。受け口が例外を投げても、ログインそのものは成功のまま返す（人はもう決まっている。
   * 失敗で返すと、画面が「ログインできませんでした」と出し、人と画面が食いちがう。2026-12-02、再レビュー 8 回目の推奨 1）。
   * 受け口の失敗を利用者に伝えるのは、受け口の側（createCookShare が片づけの結果を「読み取れなかった」にする）
   */
  function notifyLogin() {
    try {
      deps.onLogin?.()
    } catch {
      // 上の説明のとおり、ここでは止めない
    }
  }

  function setSession(tokens: { accessToken: string; refreshToken: string; user: User }) {
    // この画面が持っていた前の札（取り直しに失敗したまま残っていたものなど）は、サーバーでも使えなくする
    // （7 日間使える札を残さない）。localStorage にある札は、別のタブのものかもしれないので触らない
    const stale = ownRefresh
    generation++
    refreshing = null
    accessToken = tokens.accessToken
    ownRefresh = tokens.refreshToken
    try {
      deps.localStorage.setItem(REFRESH_KEY, tokens.refreshToken)
      persisted = true
    } catch {
      // 保存できない（容量いっぱいなど）：このタブの間は、メモリの札でログインを続ける。開き直すとログアウトになる
      persisted = false
    }
    state.user = tokens.user
    if (stale && stale !== tokens.refreshToken) {
      raw('POST', '/api/auth/logout', { refreshToken: stale }, {}, null).catch(() => {
        // 伝えられなくても、7 日で使えなくなる
      })
    }
  }

  async function login(email: string, password: string): Promise<User> {
    const { data } = await call<{ accessToken: string; refreshToken: string; user: User }>('POST', '/api/auth/login', { body: { email, password } })
    setSession(data)
    notifyLogin()
    return data.user
  }

  /**
   * 登録画面の自動のログイン用：返事が戻った時点で、だれもログインしていなければ設定する。
   * 待っている間（最大 30 秒）に別の人がログインしていたら、その人の札を上書きせず（黙って別の人に切りかえない）、
   * 受け取った札はサーバーでも使えなくして null を返す（7 日間使える札を残さない）。
   * ログインの送信そのものは login と同じなので、ログインのロックの回数の数え方は変わらない
   */
  async function loginIfNone(email: string, password: string): Promise<User | null> {
    return loginIf(email, password, () => !state.user)
  }

  /**
   * ログインを送り、返事が戻った時点で use() が真のときだけ、その札でログインする（ログイン画面：docs/screen-design.md の 6 節
   * 「ログインを送っている間に画面を離れたとき」）。偽なら、いまの人を切りかえず、受け取った札はサーバーでも使えなくして null を返す
   * （7 日間使える札を残さない）。use() は返事のあとに呼ぶ（待っている間に変わった画面・人を見るため）
   */
  async function loginIf(email: string, password: string, use: () => boolean): Promise<User | null> {
    const { data } = await call<{ accessToken: string; refreshToken: string; user: User }>('POST', '/api/auth/login', { body: { email, password } })
    if (!use()) {
      raw('POST', '/api/auth/logout', { refreshToken: data.refreshToken }, {}, data.accessToken).catch(() => {
        // 伝えられなくても、7 日で使えなくなる
      })
      return null
    }
    setSession(data)
    notifyLogin()
    return data.user
  }

  async function register(input: { email: string; password: string; username: string; displayName: string }) {
    await call('POST', '/api/auth/register', { body: input })
  }

  /** 開いたとき・再読み込みのあと：リフレッシュトークンで取り直して、ログインを続ける */
  async function restore() {
    const startGen = generation
    const rt = readRefresh()
    if (rt) {
      ownRefresh = rt
      persisted = true
      try {
        await refreshAccess()
        // 取り直しは accessToken しか返さないので、自分の情報は別に読む
        const { data } = await call<{ user: User }>('GET', '/api/auth/me', { auth: true })
        if (startGen === generation) state.user = data.user
      } catch (e) {
        // 通信切れ・500 は札を捨てず、ログアウトの見た目にする（次の開き直しで続けられる）。
        // 取り直しもだめだったときは、expire() が札を消してある
        if (startGen === generation) {
          accessToken = null
          state.user = null
          if (!(e instanceof SessionExpiredError)) state.restoreFailed = true
        }
      }
    }
    state.ready = true
  }

  /**
   * 札がまだ使えるか確かめる（ログインが要る画面を開く前に使う）。
   * 使えなければ false（札は消える）。通信切れ・500 のときは確かめられないので true（締め出さない）
   */
  async function verify(): Promise<boolean> {
    if (!state.user) return false
    try {
      await call('GET', '/api/auth/me', { auth: true })
      return true
    } catch (e) {
      return !(e instanceof SessionExpiredError)
    }
  }

  /**
   * ログアウト。画面の札は、通信が失敗しても必ず先に消す。
   * サーバーに伝えられたら true、伝えられなかったら false（7 日で自動的に使えなくなる）
   */
  async function logout(): Promise<boolean> {
    const rt = ownRefresh
    const at = accessToken
    state.logoutSeq++ // 明示のログアウト（人がいなくても進める）。expire() の中の世代とは別（札切れでは進まない）
    expire()
    if (!rt) return true
    try {
      const r = await raw('POST', '/api/auth/logout', { refreshToken: rt }, {}, at)
      return r.status >= 200 && r.status < 300
    } catch {
      return false
    }
  }

  // 取り直しは最初の 1 回だけ。ガードはその完了を待つ（再読み込みした投稿画面が、ログイン画面に弾かれないように）
  let started: Promise<void> | null = null
  const whenReady = () => (started ??= restore())

  return { state, call, login, loginIf, loginIfNone, register, whenReady, verify, logout }
}
