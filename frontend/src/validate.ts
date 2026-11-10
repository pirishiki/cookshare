// 入力の確認を 1 か所にまとめた部品（画面設計書 5・6 節）。
// サーバー（backend/validate.go）と同じ規則を、送る前に画面でも確かめるために使う。
// 見えない字は \u の書き方だと保存のときに本物の字へ化けることがあるので、コードポイントの数字で書く。

const fromCodes = (codes: number[]) => codes.map((c) => String.fromCodePoint(c)).join('')

// 前後から取る「空と見なす字」（API 設計書 2 節）。\s は Unicode の空白（全角の空白もふくむ）
const EDGE_CHARS = fromCodes([
  0x0085, 0x00ad, 0x115f, 0x1160, 0x180e, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064,
  0x3164, 0xfeff, 0xffa0,
])
const EDGE_RE = new RegExp(`^[\\s${EDGE_CHARS}]+|[\\s${EDGE_CHARS}]+$`, 'g')
// 取ったあとに「見えない字」だけが残ったら、空と同じに扱う（書式の字・異体字の選択・点字の空白など）
const INVISIBLE_ONLY_RE = /^(?:[\s\p{Cf}\p{Default_Ignorable_Code_Point}\p{Variation_Selector}\u{2800}])*$/u
// 使えない字：制御文字と、向きを変える字。対になっていないサロゲート（\p{Cs}）も入れる
// （送ると JSON の段階で別の字 U+FFFD に化けて、入れた字とちがう字で保存されるため）。
// 改行・復帰・タブは、サーバーが説明や手順などの途中で許すので、表示名では許す（サーバーと同じ）
const FORBIDDEN_RE = /[\p{Cc}\p{Cs}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u
// メールの途中にあってはいけない字：空白・見えない字・制御文字（見た目が同じで中身がちがうメールを作らせない）
const HIDDEN_CHAR_RE = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Variation_Selector}\u{2800}]/u

/** 前後の「空と見なす字」を取る（途中は変えない） */
export function trimEdges(s: string): string {
  return s.replace(EDGE_RE, '')
}
/** 字数。UTF-16 の長さではなく、コードポイントで数える（絵文字 1 個は 1 字） */
export function cpLen(s: string): number {
  return Array.from(s).length
}
/** UTF-8 にしたときのバイト数（パスワードは 72 バイトまで） */
export function utf8Len(s: string): number {
  return new TextEncoder().encode(s).length
}
/** 前後を取ったあと、見える字が 1 つもないか */
export function isBlank(s: string): boolean {
  return INVISIBLE_ONLY_RE.test(trimEdges(s))
}

export const LIMITS = { email: 255, passwordMin: 8, passwordBytes: 72, usernameMin: 2, usernameMax: 30, displayNameMax: 30 }

export const MSG = {
  emailEmpty: 'メールアドレスを入力してください',
  emailBad: '正しいメールアドレスを入力してください',
  passwordEmpty: 'パスワードを入力してください',
  passwordShort: 'パスワードは8文字以上で入力してください',
  passwordKind: 'パスワードは英字と数字を含めて入力してください',
  passwordLong: 'パスワードは 72 バイト以内にしてください',
  usernameBad: 'ユーザー名は半角英数字と _ で 2〜30 文字にしてください',
  usernameReserved: 'このユーザー名は使えません',
  displayNameEmpty: '表示名を入れてください',
  displayNameLong: '表示名は30文字以内で入力してください',
  forbidden: '使えない文字がふくまれています',
}

export type Fields<K extends string> = Partial<Record<K, string>>

// メールの形：空白なし・@ が 1 つ・ドメインに . がある
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function checkEmail(raw: string): { value: string; error?: string } {
  const value = trimEdges(raw)
  if (isBlank(value)) return { value, error: MSG.emailEmpty }
  // メールは、途中に見えない字・空白・使えない字があってもだめ（見た目が同じで中身がちがうメールを作らせない）
  const hiddenInside = HIDDEN_CHAR_RE.test(value) || new RegExp(`[${EDGE_CHARS}]`, 'u').test(value)
  const domain = value.slice(value.indexOf('@') + 1)
  // ドメインは . で始まる・終わるものもだめ（サーバーと同じ）
  const badDomain = domain.startsWith('.') || domain.endsWith('.')
  if (hiddenInside || FORBIDDEN_RE.test(value) || !EMAIL_RE.test(value) || badDomain || cpLen(value) > LIMITS.email) {
    return { value, error: MSG.emailBad }
  }
  return { value }
}

export function checkPassword(pw: string): string | undefined {
  if (pw === '') return MSG.passwordEmpty
  // 対になっていないサロゲートは、送ると別の字に化けて、入れたものとちがうパスワードで登録されてしまう
  // パスワードはサーバーが制御文字を断らないので、画面も対になっていないサロゲートだけを断る
  if (/\p{Cs}/u.test(pw)) return MSG.forbidden
  if (cpLen(pw) < LIMITS.passwordMin) return MSG.passwordShort
  // 全角の英数字は数えない（半角の英字と数字を 1 字以上ずつ）
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return MSG.passwordKind
  if (utf8Len(pw) > LIMITS.passwordBytes) return MSG.passwordLong
  return undefined
}

export function checkUsername(raw: string): string | undefined {
  if (!/^[A-Za-z0-9_]+$/.test(raw)) return MSG.usernameBad
  const n = raw.length
  if (n < LIMITS.usernameMin || n > LIMITS.usernameMax) return MSG.usernameBad
  if (['me', 'search'].includes(raw.toLowerCase())) return MSG.usernameReserved
  return undefined
}

export function checkDisplayName(raw: string): { value: string; error?: string } {
  const value = trimEdges(raw)
  // 空かどうかを先に見る（サーバーと同じ順）。見えない字だけなら空と同じ
  if (isBlank(value)) return { value, error: MSG.displayNameEmpty }
  // 途中の改行・復帰・タブは、サーバーが許すので、ここでも許す
  if (FORBIDDEN_RE.test(value.replace(/[\t\n\r]/g, ''))) return { value, error: MSG.forbidden }
  if (cpLen(value) > LIMITS.displayNameMax) return { value, error: MSG.displayNameLong }
  return { value }
}

export type RegisterInput = { email: string; username: string; displayName: string; password: string }
/** 登録の入力をまとめて確かめる。送る値（前後を取ったもの）と、欄ごとの理由を返す */
export function checkRegister(input: RegisterInput): { value: RegisterInput; errors: Fields<keyof RegisterInput> } {
  const errors: Fields<keyof RegisterInput> = {}
  const email = checkEmail(input.email)
  if (email.error) errors.email = email.error
  const username = checkUsername(input.username)
  if (username) errors.username = username
  const dn = checkDisplayName(input.displayName)
  if (dn.error) errors.displayName = dn.error
  const pw = checkPassword(input.password)
  if (pw) errors.password = pw
  return { value: { email: email.value, username: input.username, displayName: dn.value, password: input.password }, errors }
}

/**
 * ログイン後の戻り先を確かめる（画面設計書 1 節）。使う直前に毎回呼ぶ。
 * 自分のアプリの中の道（`/` で始まる）だけを通し、ほかは `fallback`（一覧）にする。
 */
export function safeRedirect(raw: unknown, fallback = '/'): string {
  if (typeof raw !== 'string' || raw === '') return fallback
  if (!raw.startsWith('/') || raw.startsWith('//')) return fallback
  // ブラウザは `/\evil.com` を `//evil.com` と同じに読む。制御文字（改行・タブ・NUL）で `//` を隠す手も止める
  if (raw.includes('\\') || /[\u0000-\u001f\u007f]/.test(raw)) return fallback
  // ぐるぐる回らないよう、ログイン・登録そのものには戻さない（大文字まじり・末尾の / も同じ扱い）
  const path = raw.split(/[?#]/)[0].toLowerCase().replace(/\/+$/, '')
  if (path === '/login' || path === '/register') return fallback
  return raw
}
