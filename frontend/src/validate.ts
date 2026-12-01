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
// 取ったあとに「見えない字」だけが残ったら、空と同じに扱う（書式の字・異体字の選択・点字の空白など）。
// サーバーの isInvisibleRune と同じ集まり：Go の unicode.IsSpace は U+0085（次の行）をふくむが、JS の \s はふくまないので足す。
// （2026-11-11 に全コードポイントで Go と突き合わせ、ちがいはこの 1 字だけだった。Go 1.27・Unicode 17・Node 24 で確認）。
// 今は手でなく、validate-codepoints.test.ts と backend/validate_codepoints_test.go が共通の正解表と突き合わせる（落ちたら docs/scenarios-validate-codepoints.md）
const INVISIBLE_ONLY_RE = /^(?:[\s\u{0085}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Variation_Selector}\u{2800}])*$/u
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

// ---------------------------------------------------------------- レシピ（画面設計書 5 節・API 設計書 2.2）
// サーバーの backend/recipes.go の cleanAndValidate と同じ規則・同じ順番。画面の判定はここ 1 か所だけ

export const RECIPE_LIMITS = {
  title: 100,
  description: 1000,
  ingredientName: 50,
  ingredientAmount: 30,
  step: 500,
  ingredients: 30,
  steps: 20,
  minutesMin: 1,
  minutesMax: 1440,
  servingsMin: 1,
  servingsMax: 100,
}

export const RECIPE_MSG = {
  // サーバー（backend/recipes.go の cleanAndValidate）と同じ文言。画面で先に止めても、サーバーが断っても、同じ欄には同じ文が出る
  titleEmpty: 'タイトルを入れてください',
  titleLong: 'タイトルは100文字以内で入力してください',
  descriptionLong: '説明は1000文字以内で入力してください',
  ingredientNameEmpty: '材料の名前を入れてください',
  ingredientNameLong: '材料の名前は50文字以内で入力してください',
  ingredientAmountLong: '材料の量は30文字以内で入力してください',
  ingredientsEmpty: '材料を1行以上入れてください',
  ingredientsTooMany: '材料は30行までです',
  stepLong: '手順は1つ500文字以内で入力してください',
  stepsEmpty: '手順を1つ以上入れてください',
  stepsTooMany: '手順は20個までです',
  minutesBad: '調理時間は1〜1440分の整数で入力してください',
  servingsBad: '何人分かは1〜100の整数で入力してください',
  forbidden: MSG.forbidden,
}

/** フォームに入っている値（入力欄の文字のまま） */
export type RecipeForm = {
  title: string
  description: string
  minutes: string
  servings: string
  ingredients: { name: string; amount: string }[]
  steps: string[]
}
/** API に送る形（投稿・編集で同じ。編集は version を足す） */
export type RecipeBody = {
  title: string
  description: string
  ingredients: { name: string; amount: string }[]
  steps: string[]
  cookingMinutes: number | null
  servings: number | null
}
export type RecipeErrors = {
  title?: string
  description?: string
  cookingMinutes?: string
  servings?: string
  /** 材料・手順の一覧全体への理由（一覧の下に出す） */
  ingredients?: string
  steps?: string
  /** 行ごとの理由。添え字はフォームの行の位置（空の行を取りのぞく前） */
  ingredientRows: Record<number, string>
  stepRows: Record<number, string>
}

/** 前後の「空と見なす字」を取り、残りが見えない字だけなら空にする（サーバーの cleanText と同じ） */
export function cleanText(s: string): string {
  return isBlank(s) ? '' : trimEdges(s)
}
/** 使えない字があるか。改行・復帰・タブは、どの欄でも途中なら許す（サーバーの hasBadText と同じ） */
export function hasBadText(s: string): boolean {
  return FORBIDDEN_RE.test(s.replace(/[\t\n\r]/g, ''))
}

/** 全角の数字（０〜９）を半角にする。全角で打った「３０」を、黙って捨てずに 30 として読むため */
export const toHalfDigits = (s: string) => s.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))

/** 数の欄：空なら null。整数で範囲内なら数。それ以外は「まちがい」（undefined） */
function parseIntField(raw: string, min: number, max: number): number | null | undefined {
  const v = toHalfDigits(trimEdges(raw))
  if (v === '') return null
  // 小数・符号・指数（1e3）は通さない。桁が多すぎるものは、数にする前に止める（範囲外なのは明らか）
  if (!/^\d+$/.test(v) || v.length > 6) return undefined
  const n = Number(v)
  return n >= min && n <= max ? n : undefined
}

/** 材料・手順の行で、何も入っていない（送る前に取りのぞかれる）行か */
export const isBlankIngredient = (r: { name: string; amount: string }) => cleanText(r.name) === '' && cleanText(r.amount) === ''
export const isBlankStep = (s: string) => cleanText(s) === ''

/**
 * レシピの入力をまとめて確かめる。送る形（前後を取り、空の行を取りのぞいたもの）と、欄ごとの理由を返す。
 * 理由が 1 つでもあれば送らない。
 */
export function checkRecipe(f: RecipeForm): { body: RecipeBody; errors: RecipeErrors; ok: boolean } {
  const L = RECIPE_LIMITS
  const M = RECIPE_MSG
  const errors: RecipeErrors = { ingredientRows: {}, stepRows: {} }

  const title = cleanText(f.title)
  if (title === '') errors.title = M.titleEmpty
  else if (hasBadText(title)) errors.title = M.forbidden
  else if (cpLen(title) > L.title) errors.title = M.titleLong

  const description = cleanText(f.description)
  if (hasBadText(description)) errors.description = M.forbidden
  else if (cpLen(description) > L.description) errors.description = M.descriptionLong

  // 材料：名前も量も空の行は取りのぞく。名前が空で量だけある行は、黙って取りのぞかず、その行に理由を出す
  const ingredients: RecipeBody['ingredients'] = []
  f.ingredients.forEach((row, i) => {
    const name = cleanText(row.name)
    const amount = cleanText(row.amount)
    if (name === '' && amount === '') return
    if (name === '') errors.ingredientRows[i] = M.ingredientNameEmpty
    else if (hasBadText(name) || hasBadText(amount)) errors.ingredientRows[i] = M.forbidden
    else if (cpLen(name) > L.ingredientName) errors.ingredientRows[i] = M.ingredientNameLong
    else if (cpLen(amount) > L.ingredientAmount) errors.ingredientRows[i] = M.ingredientAmountLong
    ingredients.push({ name, amount })
  })
  if (Object.keys(errors.ingredientRows).length === 0) {
    if (ingredients.length === 0) errors.ingredients = M.ingredientsEmpty
    else if (ingredients.length > L.ingredients) errors.ingredients = M.ingredientsTooMany
  }

  // 手順：空の文字は取りのぞく
  const steps: string[] = []
  f.steps.forEach((raw, i) => {
    const body = cleanText(raw)
    if (body === '') return
    if (hasBadText(body)) errors.stepRows[i] = M.forbidden
    else if (cpLen(body) > L.step) errors.stepRows[i] = M.stepLong
    steps.push(body)
  })
  if (Object.keys(errors.stepRows).length === 0) {
    if (steps.length === 0) errors.steps = M.stepsEmpty
    else if (steps.length > L.steps) errors.steps = M.stepsTooMany
  }

  const cookingMinutes = parseIntField(f.minutes, L.minutesMin, L.minutesMax)
  if (cookingMinutes === undefined) errors.cookingMinutes = M.minutesBad
  const servings = parseIntField(f.servings, L.servingsMin, L.servingsMax)
  if (servings === undefined) errors.servings = M.servingsBad

  const ok =
    !errors.title &&
    !errors.description &&
    !errors.cookingMinutes &&
    !errors.servings &&
    !errors.ingredients &&
    !errors.steps &&
    Object.keys(errors.ingredientRows).length === 0 &&
    Object.keys(errors.stepRows).length === 0
  return {
    body: { title, description, ingredients, steps, cookingMinutes: cookingMinutes ?? null, servings: servings ?? null },
    errors,
    ok,
  }
}

// ---------------------------------------------------------------- 作ってみた（第 3 段階 3-1。api-design-stage3.md の 3 節・4 節）
// サーバーの backend/cooks.go（readOptionalText・readTipBody）と同じ規則・同じ順番・同じ文言：使えない字 → 空 → 長さ（コードポイントで数える）
export const COOK_LIMITS = { note: 500, tip: 200 }
export const COOK_MSG = {
  noteLong: 'メモは500文字以内で入力してください',
  tipLong: 'コツは200文字以内で入力してください',
  tipEmpty: 'コツを入れてください',
  forbidden: MSG.forbidden,
}
/**
 * 作ってみたのメモ・コツを確かめる。value は送る形（前後を取り、見えない字だけなら空）。
 * required（コツ）なら空は理由つき、そうでなければ（メモ）空は「付けない」
 */
export function checkCookText(raw: string, kind: 'note' | 'tip'): { value: string; error?: string } {
  const value = cleanText(raw)
  if (hasBadText(raw)) return { value, error: COOK_MSG.forbidden }
  if (value === '') return kind === 'tip' ? { value, error: COOK_MSG.tipEmpty } : { value }
  if (cpLen(value) > COOK_LIMITS[kind]) return { value, error: kind === 'note' ? COOK_MSG.noteLong : COOK_MSG.tipLong }
  return { value }
}

// ---------------------------------------------------------------- コメント（3-4。api-design-stage3.md の 6 節「書く」・文言の表）
// サーバーの backend/social.go（readCommentBody）と同じ規則・同じ順番・同じ文言：使えない字 → 空 → 長さ（コードポイントで数える）
export const COMMENT_LIMIT = 500
export const COMMENT_MSG = {
  empty: 'コメントを入れてください',
  long: 'コメントは500文字以内で入力してください',
  forbidden: MSG.forbidden,
}
/** コメントの本文を確かめる。value は送る形（前後を取り、見えない字だけなら空） */
export function checkCommentText(raw: string): { value: string; error?: string } {
  const value = cleanText(raw)
  if (hasBadText(raw)) return { value, error: COMMENT_MSG.forbidden }
  if (value === '') return { value, error: COMMENT_MSG.empty }
  if (cpLen(value) > COMMENT_LIMIT) return { value, error: COMMENT_MSG.long }
  return { value }
}

/**
 * 「変えたか」を比べるための形（画面設計書 5 節）。前後の空白を取り、空の行を取りのぞく。
 * 空の行を足しただけは「変えた」と数えない。文字を入れる・消す・行を消す・並びを変えるのは「変えた」。
 * 数の欄は、送れない値（1.5 など）も「入力がある」として、打った字のまま比べる
 */
export function formFingerprint(f: RecipeForm): string {
  return JSON.stringify([
    cleanText(f.title),
    cleanText(f.description),
    toHalfDigits(trimEdges(f.minutes)),
    toHalfDigits(trimEdges(f.servings)),
    f.ingredients.filter((r) => !isBlankIngredient(r)).map((r) => [cleanText(r.name), cleanText(r.amount)]),
    f.steps.filter((s) => !isBlankStep(s)).map(cleanText),
  ])
}

/** 送った形と、サーバーが返したレシピが同じ中身か（投稿の送り直しで 200 が返ったとき。画面設計書 2.4 節） */
export function sameRecipe(a: RecipeBody, b: RecipeBody): boolean {
  const pick = (r: RecipeBody) =>
    JSON.stringify([
      r.title,
      r.description ?? '',
      (r.ingredients ?? []).map((i) => [i.name, i.amount ?? '']),
      r.steps ?? [],
      r.cookingMinutes ?? null,
      r.servings ?? null,
    ])
  return pick(a) === pick(b)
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
