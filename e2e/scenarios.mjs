// 通しの確認（2-6）の中身。run.mjs が、サーバーを起動したあとに呼ぶ。
// 本物の Chrome で、画面を実際に操作して確かめる。1 つの色設定（暗い／明るい）ごとに 1 回通す。
import fs from 'node:fs'
import path from 'node:path'
import { runMineScenarios } from './mine-scenarios.mjs'

const PASS = 'Passw0rd-e2e-123'

// 色のコントラスト比を測る関数（ブラウザの中で動かす文字列）。背景が透明なら親をたどる
export const contrastFn = `(sel) => {
  const el = document.querySelector(sel); if (!el) return null
  const parse = (c) => { const m = c.match(/[\\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 } }
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
  const fg = parse(getComputedStyle(el).color)
  let n = el, bg = null
  while (n) { const c = parse(getComputedStyle(n).backgroundColor); if (c.a > 0) { bg = c; break } n = n.parentElement }
  bg = bg ?? { r: 255, g: 255, b: 255, a: 1 }
  const a = lum(fg), b = lum(bg)
  return Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100
}`

// ページ内の文字を全部調べ、コントラスト 4.5 未満のものを（最大 6 件）返す
export const lowContrast = (page) => page.evaluate(() => {
  const parse = (c) => { const m = c.match(/[\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 } }
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
  const bgOf = (el) => { let n = el; while (n) { const c = parse(getComputedStyle(n).backgroundColor); if (c.a > 0.5) return c; n = n.parentElement } return { r: 255, g: 255, b: 255 } }
  const bad = []
  for (const el of document.querySelectorAll('body *')) {
    if (el.offsetParent === null && getComputedStyle(el).position !== 'fixed') continue
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
    if (!own) continue
    // 押せない状態のボタンは、読みにくくてよい（WCAG の例外）
    if (el.closest('[aria-disabled="true"], [disabled]')) continue
    const cs = getComputedStyle(el)
    if (cs.visibility === 'hidden') continue
    const fg = parse(cs.color), bg = bgOf(el)
    const a = lum(fg), b = lum(bg)
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
    if (ratio < 4.5) bad.push(`${el.tagName}.${el.className}|${(el.innerText || '').trim().slice(0, 16)}|${ratio.toFixed(2)}`)
  }
  return bad.slice(0, 6)
})
export const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
// リンクは、ボタンの形（a.btn）だけでなく全部を数える（2026-12-05。前は a.btn だけで、素のリンクの 44px 未満を見逃していた。
// 文の中のリンク〔「アレンジ元：○○」など〕も例外にしない＝決まりの本体は requirements.md の 5.1 節「押せるものの高さ」）
export const boxes = (page) => page.evaluate(() => [...document.querySelectorAll('button, a, input, textarea, summary')].filter((e) => e.offsetParent !== null).map((e) => {
  const r = e.getBoundingClientRect(); const cs = getComputedStyle(e)
  return { tag: e.tagName, text: (e.innerText || e.getAttribute('aria-label') || e.id || '').slice(0, 24), h: Math.round(r.height), w: Math.round(r.width), fs: parseFloat(cs.fontSize) }
}))
const active = (page) => page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}#${a.id}|${(a.innerText || a.getAttribute('aria-label') || '').slice(0, 20)}` : 'none' })

export async function runScenarios({ browser, WEB, API, SCHEME, OUT, log, consoleErrors }) {
  fs.mkdirSync(OUT, { recursive: true })
  const rand = Math.random().toString(36).slice(2, 8)
  const key = () => 'k-' + Math.random().toString(36).slice(2) + Date.now()
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png'), fullPage: true })

  // 登録した人の、いまの札（札 → 人）。サーバーはログインの札を 1 人 10 本までにし、消えたログインの札は 401 にする（4-1 の B-F5a・B-F5c。
  // 決まりの本体は api-design-limits.md）。この通しは画面でのログインを何度もするので、最初に API で取った札が途中で消える。
  // その札の 401 だけは、同じ人で API のログインをし直して、1 回だけ送り直す（2026-11-30。E5・SC93 の準備が 401 になっていた）。
  // 登録していない札・ログインし直しても 401 のときは、そのまま返す（札切れを確かめる場面を隠さない）
  const people = new Map()
  const createdBy = new Map() // 作者の番号 → API で作ったレシピの数（createRecipe が数える）
  async function api(method, p, body, token, extra = {}) {
    const r = await rawApi(method, p, body, token, extra)
    const u = token ? people.get(token) : undefined
    if (r.status !== 401 || !u) return r
    const l = await rawApi('POST', '/api/auth/login', { email: u.email, password: PASS })
    if (l.status >= 300 || typeof l.json?.accessToken !== 'string') return r
    people.delete(token)
    u.token = l.json.accessToken
    people.set(u.token, u)
    return rawApi(method, p, body, u.token, extra)
  }
  async function rawApi(method, p, body, token, extra = {}) {
    const res = await fetch(API + p, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}), ...extra },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try { json = await res.json() } catch { /* 返事が空でもよい */ }
    return { status: res.status, json }
  }
  async function register(name) {
    const email = `${name}-${rand}@example.com`
    const r = await api('POST', '/api/auth/register', { email, password: PASS, username: `${name}${rand}`, displayName: `${name}さん` })
    if (r.status >= 300) throw new Error('register ' + r.status + ' ' + JSON.stringify(r.json))
    const l = await api('POST', '/api/auth/login', { email, password: PASS })
    if (l.status >= 300) throw new Error('login ' + l.status + ' ' + JSON.stringify(l.json))
    const u = { email, token: l.json.accessToken, id: l.json.user?.id }
    people.set(u.token, u)
    return u
  }
  async function createRecipe(token, title, extra = {}) {
    const r = await api('POST', '/api/recipes', {
      title, description: '', ingredients: [{ name: '鶏もも肉', amount: '300g' }, { name: '醤油', amount: '大さじ3' }],
      steps: ['切る', '煮る'], cookingMinutes: 30, servings: 2, ...extra,
    }, token, { 'idempotency-key': key() })
    if (r.status >= 300) throw new Error('create ' + r.status + ' ' + JSON.stringify(r.json))
    // 作った数を、作者ごとに数える（終わりに、1 人 1 時間 30 件の上限に e2e 自体が近づいていないかを確かめる）
    const made = r.json.recipe ?? r.json
    const who = String(made.author?.id ?? made.authorId ?? '作者が読めない')
    createdBy.set(who, (createdBy.get(who) ?? 0) + 1)
    return made
  }
  async function newCtx(scheme, w = 360, h = 740) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, colorScheme: scheme, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
    const page = await ctx.newPage()
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`[${m.type()}] ${m.text()}`) })
    page.on('pageerror', (e) => consoleErrors.push('[pageerror] ' + e.message))
    return { ctx, page }
  }
  async function loginUi(page, email) {
    await page.goto(WEB + '/login')
    await page.getByLabel('メールアドレス').fill(email)
    await page.getByLabel('パスワード', { exact: true }).fill(PASS)
    await page.getByRole('button', { name: 'ログイン' }).click()
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 10000 })
  }

  const T = `[${SCHEME}]`
  try {
    const owner = await register('owner')
    const maker = await register('maker')
    // マイ記録の場面（mine-scenarios.mjs）に渡す道具。測りの道具もここから渡す（向こうから import すると、2 つのファイルが輪になる）
    const mineTools = { WEB, SCHEME, T, rand, log, shot, api, createRecipe, newCtx, loginUi, owner, maker, lowContrast, noHScroll, boxes, contrastFn }
    // E2E_ONLY=mine：マイ記録の場面だけを動かす（直している間の、速い確かめ用。準備は mine-scenarios.mjs の中で全部そろう）
    if (process.env.E2E_ONLY === 'mine') { await runMineScenarios(mineTools); return }
    const parent = await createRecipe(owner.token, `肉じゃが${rand}`)

    // ---- S1：アレンジの画面を開く（360px）
    {
      const { ctx, page } = await newCtx(SCHEME)
      try {
        await loginUi(page, maker.email)
        await page.goto(`${WEB}/recipes/new?parent=${parent.id}`)
        await page.getByRole('button', { name: '投稿する' }).waitFor({ timeout: 8000 })
        await page.getByLabel('タイトル').waitFor({ timeout: 8000 })
        await shot(page, 's1-open')
        { const lc = await lowContrast(page); log(`${T} S1 文字のコントラスト 4.5 未満なし`, lc.length === 0, lc.join(' / ')) }
        log(`${T} S1 360px で横スクロールなし`, await noHScroll(page))
        const bs = await boxes(page)
        const smallBtn = bs.filter((b) => (b.tag === 'BUTTON' || b.tag === 'A' || b.tag === 'SUMMARY') && b.h < 44)
        log(`${T} S1 ボタン・リンクの高さ 44px 以上`, smallBtn.length === 0, smallBtn.map((b) => `${b.text}:${b.h}`).join(', '))
        const smallFs = bs.filter((b) => (b.tag === 'INPUT' || b.tag === 'TEXTAREA') && b.fs < 16)
        log(`${T} S1 入力欄の文字 16px 以上`, smallFs.length === 0, smallFs.map((b) => `${b.text}:${b.fs}`).join(', '))
        const cr = await page.evaluate(`(${contrastFn})('.arrange-band, .banner-arrange, [role="status"]')`)
        log(`${T} S1 橙の帯のコントラスト 4.5 以上`, cr !== null && cr >= 4.5, 'ratio=' + cr)
        const title = await page.getByLabel('タイトル').inputValue()
        log(`${T} S1 親のタイトルが入っている`, title.includes('肉じゃが'), title)
        const bandText = await page.locator('[role="status"]').first().innerText().catch(() => '')
        log(`${T} S1 帯の文言`, bandText.includes('アレンジして作ります'), bandText.slice(0, 40))
      } catch (e) { log(`${T} S1 実行`, false, String(e).slice(0, 200)) }
      await ctx.close()
    }

    // ---- S0：ふつうに投稿できて、詳細に「アレンジ元」が出る
    {
      const { ctx, page } = await newCtx(SCHEME)
      try {
        await loginUi(page, maker.email)
        await page.goto(`${WEB}/recipes/new?parent=${parent.id}`)
        await page.getByLabel('タイトル').waitFor()
        await page.getByLabel('タイトル').fill(`鶏肉の肉じゃが${rand}`)
        await page.getByRole('button', { name: '投稿する' }).click()
        await page.waitForURL(/\/recipes\/\d+$/, { timeout: 10000 })
        await page.getByText('アレンジ元').first().waitFor({ timeout: 8000 })
        await shot(page, 's0-posted')
        log(`${T} S0 アレンジを投稿 → 詳細に「アレンジ元」`, true, page.url())
      } catch (e) { log(`${T} S0 実行`, false, String(e).slice(0, 200)) }
      await ctx.close()
    }

    // ---- S2：409（書いている間に親が更新された）→ 書き直す → 折りたたみ
    {
      const { ctx, page } = await newCtx(SCHEME)
      try {
        await loginUi(page, maker.email)
        await page.goto(`${WEB}/recipes/new?parent=${parent.id}`)
        await page.getByLabel('タイトル').waitFor()
        const cur = await api('GET', `/api/recipes/${parent.id}`, null, owner.token)
        const rec = cur.json.recipe ?? cur.json
        const upd = await api('PUT', `/api/recipes/${parent.id}`, {
          title: rec.title, description: '更新しました', ingredients: rec.ingredients, steps: rec.steps,
          cookingMinutes: rec.cookingMinutes, servings: rec.servings, version: rec.version,
        }, owner.token)
        log(`${T} S2 準備：親を更新（PUT）`, upd.status < 300, 'status=' + upd.status)
        await page.getByLabel('タイトル').fill(`長い入力${'x'.repeat(80)}`)
        await page.getByRole('button', { name: '投稿する' }).click()
        await page.getByText('元のレシピが先に更新されました').waitFor({ timeout: 8000 })
        await shot(page, 's2-conflict')
        { const lc = await lowContrast(page); log(`${T} S2 409 画面：文字のコントラスト 4.5 未満なし`, lc.length === 0, lc.join(' / ')) }
        log(`${T} S2 409 画面：横スクロールなし`, await noHScroll(page))
        const btns = await page.getByRole('alert').first().getByRole('button').evaluateAll((es) => es.map((e) => ({ t: e.innerText, h: Math.round(e.getBoundingClientRect().height) })))
        log(`${T} S2 赤い帯の中のボタン 44px 以上`, btns.length >= 2 && btns.every((b) => b.h >= 44), JSON.stringify(btns))
        await page.getByRole('button', { name: '最新の元に合わせて書き直す' }).focus()
        await page.keyboard.press('Enter')
        await page.waitForTimeout(600)
        const act = await active(page)
        log(`${T} S2 書き直す（キーボード）→ 印がタイトル欄`, act.startsWith('INPUT'), act)
        const newTitle = await page.getByLabel('タイトル').inputValue()
        log(`${T} S2 入力欄が親の最新に置きかわった`, !newTitle.includes('長い入力'), newTitle)
        const det = page.locator('details')
        const hasDet = (await det.count()) > 0
        log(`${T} S2 「直前の入力」の折りたたみが残る`, hasDet)
        if (hasDet) {
          await det.first().locator('summary').click()
          await page.waitForTimeout(200)
          await shot(page, 's2-previous-open')
          log(`${T} S2 折りたたみを開いて 横スクロールなし（長い英数字）`, await noHScroll(page))
          const txt = await det.first().innerText()
          log(`${T} S2 折りたたみの中に直前の入力が見える`, txt.includes('長い入力'), txt.slice(0, 40))
          const sum = await det.first().locator('summary').boundingBox()
          log(`${T} S2 summary の高さ 44px 以上`, !!sum && sum.height >= 44, 'h=' + (sum && Math.round(sum.height)))
        }
      } catch (e) { log(`${T} S2 実行`, false, String(e).slice(0, 300)) }
      await ctx.close()
    }

    // ---- S3：親が見つからない
    {
      const { ctx, page } = await newCtx(SCHEME)
      try {
        await loginUi(page, maker.email)
        await page.goto(`${WEB}/recipes/new?parent=99999999`)
        await page.getByText('元のレシピが見つかりませんでした').first().waitFor({ timeout: 8000 })
        await shot(page, 's3-notfound')
        { const lc = await lowContrast(page); log(`${T} S3 文字のコントラスト 4.5 未満なし`, lc.length === 0, lc.join(' / ')) }
        log(`${T} S3 横スクロールなし`, await noHScroll(page))
        log(`${T} S3 「新しいレシピを書く」リンク`, (await page.getByRole('link', { name: '新しいレシピを書く' }).count()) > 0)
      } catch (e) { log(`${T} S3 実行`, false, String(e).slice(0, 200)) }
      await ctx.close()
    }

    // ---- S4：通信切れ（Offline）→ 再読み込みで入力が戻る → 押し直しても 1 件
    {
      const { ctx, page } = await newCtx(SCHEME)
      try {
        await loginUi(page, maker.email)
        await page.goto(`${WEB}/recipes/new?parent=${parent.id}`)
        await page.getByLabel('タイトル').waitFor()
        const t = `通信切れの確認${rand}`
        await page.getByLabel('タイトル').fill(t)
        await ctx.setOffline(true)
        await page.getByRole('button', { name: '投稿する' }).click()
        await page.waitForTimeout(1500)
        await shot(page, 's4-offline')
        const body1 = await page.locator('body').innerText()
        log(`${T} S4 通信切れ：画面に何か知らせが出る`, /通信|確かめ|保存|預か/.test(body1), body1.replace(/\s+/g, ' ').slice(0, 80))
        await ctx.setOffline(false)
        await page.reload()
        await page.getByLabel('タイトル').waitFor({ timeout: 8000 })
        await page.waitForTimeout(500)
        const v = await page.getByLabel('タイトル').inputValue()
        await shot(page, 's4-after-reload')
        log(`${T} S4 再読み込みで入力が戻る`, v === t, v)
        { const lc = await lowContrast(page); log(`${T} S4 文字のコントラスト 4.5 未満なし`, lc.length === 0, lc.join(' / ')) }
        const band = await page.locator('[role="status"]').allInnerTexts()
        log(`${T} S4 戻ったあとも橙の帯が出る`, band.join('').includes('アレンジして作ります'), band.join(' | ').slice(0, 80))
        await page.getByRole('button', { name: '投稿する' }).click()
        await page.waitForURL(/\/recipes\/\d+$/, { timeout: 10000 })
        const list = await api('GET', '/api/recipes?limit=50', null, maker.token)
        const items = (list.json.items ?? list.json.recipes ?? []).filter((r) => (r.title || '').includes(t))
        log(`${T} S4 押し直しても 1 件だけ`, items.length === 1, 'count=' + items.length)
      } catch (e) { log(`${T} S4 実行`, false, String(e).slice(0, 300)) }
      await ctx.close()
    }

    // ---- S5：削除の確認（親の作者・文字 200%）。件数の行が変わってもボタンが動かない
    {
      const { ctx, page } = await newCtx(SCHEME)
      try {
        await loginUi(page, owner.email)
        await page.goto(`${WEB}/recipes/${parent.id}`)
        await page.addStyleTag({ content: 'html{font-size:200% !important}' })
        await page.getByRole('button', { name: '削除する' }).first().click()
        await page.waitForTimeout(500)
        const row = page.locator('.arrange-kept-top')
        const n = await row.count()
        await shot(page, 's5-delete-confirm-bigfont')
        log(`${T} S5 削除の確認：件数の行が出る`, n > 0)
        { const lc = await lowContrast(page); log(`${T} S5 文字のコントラスト 4.5 未満なし`, lc.length === 0, lc.join(' / ')) }
        if (n > 0) {
          log(`${T} S5 文字大・360px：横スクロールなし`, await noHScroll(page))
          const btn = page.getByRole('button', { name: '削除する' }).last()
          const b1 = await btn.boundingBox()
          await row.evaluate((e) => { const s = e.querySelector('span'); if (s) s.textContent = 'アレンジは残りません' })
          await page.waitForTimeout(200)
          const b2 = await btn.boundingBox()
          log(`${T} S5 文言が変わっても「削除する」ボタンが動かない`, !!b1 && !!b2 && Math.abs(b1.y - b2.y) < 1, `${b1 && b1.y} → ${b2 && b2.y}`)
        }
      } catch (e) { log(`${T} S5 実行`, false, String(e).slice(0, 300)) }
      await ctx.close()
    }

    // ---- S6：パソコン幅でも崩れない
    {
      const { ctx, page } = await newCtx(SCHEME, 1280, 800)
      try {
        await loginUi(page, maker.email)
        await page.goto(`${WEB}/recipes/new?parent=${parent.id}`)
        await page.getByLabel('タイトル').waitFor()
        await shot(page, 's6-desktop')
        log(`${T} S6 パソコン幅：横スクロールなし`, await noHScroll(page))
      } catch (e) { log(`${T} S6 実行`, false, String(e).slice(0, 200)) }
      await ctx.close()
    }

    // ---- R1：2 回目のデプロイの動画のあとに直した見た目 2 つ（2026-12-04 の直し）を、本物の Chrome で確かめて撮る。
    //      ここで撮る明るい色の 2 枚（r1-error-cleared・r1-favorite-pressed）は、前は README に「直したあと」の画像として写していた。
    //      いまは README に載せていない（2026-12-07 に動画を撮り直し、動画そのものが直したあとの形になったので、写した画像も消した）。
    //      ① 赤い理由は、直したその場で消える（docs/screen-design.md の 5 節の項目「理由は、直したら消す」）
    //      ② 押した ♡ の印は 1 つ（✓ と ♡ が重ならない。docs/screen-design-stage3.md の 2.2 節「押したときの見た目」）
    {
      const { ctx, page } = await newCtx(SCHEME, 800, 900)
      // 目印の要素のまわりを、決まった大きさで切り取って撮る（要素が画面の上のほうに来るように送ってから）
      const clipShot = async (loc, name, above, height) => {
        await loc.evaluate((e, a) => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - a), above)
        const box = await loc.boundingBox()
        await page.screenshot({ path: path.join(OUT, name + '.png'), clip: { x: 0, y: Math.max(0, box.y - above), width: 760, height } })
      }
      try {
        await loginUi(page, maker.email)
        await page.goto(`${WEB}/recipes/new`)
        await page.getByLabel('タイトル').fill(`のせるだけトースト${rand}`)
        await page.getByLabel('手順 1', { exact: true }).fill('のせて焼く')
        await page.getByRole('button', { name: '投稿する' }).click()
        const reason = page.getByText('材料を1行以上入れてください')
        const shown = await reason.first().waitFor({ timeout: 8000 }).then(() => true, () => false)
        log(`${T} R1 材料が空のまま「投稿する」を押すと、赤い理由が出る（消えるのを見る前の「ある」）`, shown && (await reason.count()) === 1)
        await page.getByLabel('材料 1 の名前').fill('食パン')
        await page.getByLabel('材料 1 の量').fill('1枚')
        const gone = await reason.first().waitFor({ state: 'detached', timeout: 8000 }).then(() => true, () => false)
        log(`${T} R1 材料を入れたその場で、赤い理由が消える（もう一度押さなくてよい）`, gone && (await reason.count()) === 0)
        await clipShot(page.getByRole('button', { name: '＋ 材料を足す' }), 'r1-error-cleared', 200, 330)

        // ♡ を押すレシピは、新しく作らず、前からある親を使う（1 人が 1 時間に作れる数の上限 30 件に、e2e 自体が近づかないように）
        await page.goto(`${WEB}/recipes/${parent.id}`)
        const fav = page.getByRole('button', { name: 'お気に入り' })
        await fav.click()
        const pressed = await page.locator('button.mine-btn[aria-pressed="true"]').filter({ hasText: 'お気に入り' }).first().waitFor({ timeout: 8000 }).then(() => true, () => false)
        const favText = pressed ? (await page.locator('button.mine-btn[aria-pressed="true"]').filter({ hasText: 'お気に入り' }).first().innerText()).trim() : ''
        const before = pressed ? await page.locator('button.mine-btn[aria-pressed="true"]').filter({ hasText: 'お気に入り' }).first().evaluate((b) => getComputedStyle(b, '::before').content) : ''
        // 押した ♡ の字は「♥ お気に入り」。✓ を、字にも CSS の ::before にも足さない（足すと「✓♡」と印が 2 つ重なる）
        log(`${T} R1 押した ♡ の印は 1 つ（✓ が重ならない）`, pressed && favText.includes('お気に入り') && (favText.match(/[♡♥✓]/g) ?? []).length === 1 && !before.includes('✓'), JSON.stringify({ favText, before }))
        if (pressed) await clipShot(page.locator('.detail-top-actions'), 'r1-favorite-pressed', 110, 200)
      } catch (e) { log(`${T} R1 実行`, false, String(e).slice(0, 300)) }
      await ctx.close()
    }

    // ---- R2：README の「スマホの幅で見たところ」の画像を撮る（360px・1 画面ぶん。docs/images/phone-*.png は、ここで撮ったものを写す）。
    //      ほかの場面の画像は、題に機械の印（rand）が付き、ページ全体で縦に長いので、README には向かない。
    //      撮る前に、その画面の目印（題・「差分」の見出し・家系図の枝）が出ていることを確かめる（空の画面を撮って通るのを防ぐ）
    {
      const { ctx, page } = await newCtx(SCHEME)
      const phoneShot = (name) => page.screenshot({ path: path.join(OUT, name + '.png') }) // fullPage にしない＝スマホの 1 画面ぶん
      try {
        const base = await createRecipe(owner.token, '肉じゃが', {
          description: '家の定番。じゃがいもは大きめに切ります',
          ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '牛肉', amount: '200g' }, { name: '玉ねぎ', amount: '1 個' }, { name: '醤油', amount: '大さじ3' }],
          steps: ['野菜と肉を切る', '炒めてから、だしで 15 分煮る'],
        })
        const arranged = await createRecipe(maker.token, '鶏肉の肉じゃが', {
          description: '牛肉を鶏もも肉に変えて、さっぱりと',
          ingredients: [{ name: 'じゃがいも', amount: '3 個' }, { name: '鶏もも肉', amount: '300g' }, { name: '玉ねぎ', amount: '1 個' }, { name: '醤油', amount: '大さじ2' }],
          steps: ['野菜と肉を切る', '炒めてから、だしで 20 分煮る'],
          parentRecipeId: base.id, parentVersion: base.version, parentCopy: { ingredients: base.ingredients, steps: base.steps },
        })
        await loginUi(page, maker.email)
        const scenes = [
          ['phone-detail', `/recipes/${arranged.id}`, page.getByRole('heading', { name: '鶏肉の肉じゃが' })],
          ['phone-diff', `/recipes/${arranged.id}/diff`, page.getByText('鶏もも肉').first()],
          ['phone-family', `/recipes/${base.id}/family`, page.locator('.fam-link').filter({ hasText: '鶏肉の肉じゃが' })],
        ]
        for (const [name, url, mark] of scenes) {
          await page.goto(WEB + url)
          const shown = await mark.first().waitFor({ timeout: 8000 }).then(() => true, () => false)
          log(`${T} R2 ${name}：撮る画面の中身が出た・360px で横スクロールなし`, shown && (await noHScroll(page)))
          if (shown) await phoneShot(`r2-${name}`)
        }
      } catch (e) { log(`${T} R2 実行`, false, String(e).slice(0, 300)) }
      await ctx.close()
    }

    // ---- R3：文の中のリンク（詳細の「アレンジ元：○○」・差分の「親：○○」）が、題の上限（100 字）の長い英数字でも、
    //      360px から横にはみ出さず、44px 以上のまま（2026-12-05。リンクを inline-flex の箱にしたので、箱が折り返せずに
    //      はみ出す形を見張る。文字 100% と 200% で）。リンクが出ていること（題の頭の字で探す）を先に確かめる
    {
      const longTitle = 'L' + 'o0'.repeat(49) + 'g' // 100 字・空白なしの英数字
      const { ctx, page } = await newCtx(SCHEME)
      try {
        const base = await createRecipe(owner.token, longTitle)
        const arranged = await createRecipe(maker.token, `長い題のアレンジ${rand}`, { parentRecipeId: base.id, parentVersion: base.version, parentCopy: { ingredients: base.ingredients, steps: base.steps } })
        await loginUi(page, maker.email)
        for (const scale of ['100%', '200%']) {
          for (const [name, url] of [['詳細の「アレンジ元」', `/recipes/${arranged.id}`], ['差分の「親」', `/recipes/${arranged.id}/diff`]]) {
            await page.goto(WEB + url)
            const link = page.locator('a', { hasText: longTitle })
            const shown = await link.first().waitFor({ timeout: 8000 }).then(() => true, () => false)
            await page.addStyleTag({ content: `html{font-size:${scale} !important}` })
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))) // 描き直しが 2 回終わるのを待つ
            const h = shown ? Math.round((await link.first().boundingBox()).height) : 0
            const inside = shown && await link.first().evaluate((e) => e.getBoundingClientRect().right <= document.documentElement.clientWidth + 1)
            log(`${T} R3 文字 ${scale} ${name}：100 字の英数字の題のリンクが出て、横スクロールなし・画面の幅の中・高さ 44px 以上`, shown && (await noHScroll(page)) && inside && h >= 44, JSON.stringify({ shown, h, inside }))
          }
        }
      } catch (e) { log(`${T} R3 実行`, false, String(e).slice(0, 300)) }
      await ctx.close()
    }

    // ---- E1：一覧の印（2-7）の仕込み。S7・S8 の「アレンジが多い順」の一覧にも印が出るよう、S7 より前に作る
    // （screen-design-arrange.md 9 節の E1）。作る数の上限に当たらないよう、2 人（owner・maker）に分ける
    const fx = { ok: false }
    try {
      const arr = (token, p, title) => createRecipe(token, title, { parentRecipeId: p.id, parentVersion: p.version, parentCopy: { ingredients: p.ingredients, steps: p.steps } })
      // 子 0 件の元を先に作る（あとから作る印つきのレシピのほうが新しいので、一覧の先頭 20 件に入る）
      for (let i = 0; i < 11; i++) { await createRecipe(owner.token, `EF${i}o${rand}`); await createRecipe(maker.token, `EF${i}m${rand}`) }
      fx.p1 = await createRecipe(owner.token, `EP1${rand}`)
      fx.p2 = await createRecipe(owner.token, `EP2${rand}`)
      fx.p3 = await createRecipe(owner.token, `EP3${rand}`)
      fx.p4Title = `EP4${rand}${'a'.repeat(60)}` // 英数字 60 字の切れ目なし
      fx.p4 = await createRecipe(owner.token, fx.p4Title)
      fx.c1a = await arr(maker.token, fx.p1, `EC1a${rand}`)
      await arr(maker.token, fx.p1, `EC1b${rand}`)
      await arr(maker.token, fx.p1, `EC1c${rand}`)
      fx.c2 = await arr(maker.token, fx.p2, `EC2${rand}`) // 境目の 1 件
      fx.c3 = await arr(maker.token, fx.p3, `EC3${rand}`)
      await arr(maker.token, fx.p4, `EC4a${rand}`)
      await arr(maker.token, fx.p4, `EC4b${rand}`)
      await arr(owner.token, fx.c1a, `EG1${rand}`) // C1a は「アレンジ版」と「アレンジ 1 件」の両方
      const del = await api('DELETE', `/api/recipes/${fx.p3.id}`, null, owner.token) // C3 は親が削除されたアレンジ版
      if (del.status !== 204) throw new Error('P3 の削除 ' + del.status)
      const lr = await api('GET', '/api/recipes?sort=arranged', null, owner.token)
      const its = lr.json?.items ?? []
      const mineIds = [fx.p1.id, fx.p4.id, fx.c1a.id, fx.p2.id]
      const order = its.filter((i) => mineIds.includes(i.id)).map((i) => i.id)
      const cnt = (id) => its.find((i) => i.id === id)?.childCount
      const orderOk = JSON.stringify(order) === JSON.stringify(mineIds) // P1(3)→P4(2)→C1a(1)→P2(1)（同数は新しいほうが先）
      const cntOk = cnt(fx.p1.id) === 3 && cnt(fx.p4.id) === 2 && cnt(fx.c1a.id) === 1 && cnt(fx.p2.id) === 1
      const verOk = its.find((i) => i.id === fx.c1a.id)?.isArrangement === true && its.find((i) => i.id === fx.p1.id)?.isArrangement === false
      log(`${T} E1 仕込み：アレンジが多い順で P1(3)→P4(2)→C1a(1)→P2(1) の並び・印の値`, orderOk && cntOk && verOk, `order=${order} want=${mineIds} cnt=${mineIds.map(cnt)}`)
      log(`${T} E1 仕込み：先頭 1 ページのあとに続きがある（「さらに読み込む」が出る）`, typeof lr.json?.nextBefore === 'string' && lr.json.nextBefore !== '', 'nextBefore=' + lr.json?.nextBefore)
      fx.ok = orderOk && cntOk && verOk
    } catch (e) { log(`${T} E1 仕込み 実行`, false, String(e).slice(0, 300)) }

    // ---- S7：ほかの画面も 1 周（横スクロールと文字のコントラスト）
    const fam = await api('GET', `/api/recipes/${parent.id}/family`, null, owner.token)
    const nodes = fam.json.nodes ?? fam.json.family?.nodes ?? []
    const child = nodes.find((n) => n.parentId !== null && !n.deleted)
    const pages = [
      ['list', '/'], ['list-arranged', '/?sort=arranged'], // E6：アレンジが多い順の一覧（印・チップ）も S7・S8 で測る
      ['detail-parent', `/recipes/${parent.id}`], ['family', `/recipes/${parent.id}/family`],
      ['login', '/login'], ['register', '/register'], ['new', '/recipes/new'],
    ]
    // list-arranged は、印が実際に出てから測る（印のない空の一覧を測って通ってしまうのを防ぐ）
    const waitMarks = async (page, name) => {
      if (name !== 'list-arranged') return true
      return page.locator('.card-mark').first().waitFor({ timeout: 8000 }).then(() => true, () => false)
    }
    if (child) { pages.push(['detail-child', `/recipes/${child.id}`], ['diff', `/recipes/${child.id}/diff`]) }
    // 1 周する画面でも、押せるもの（ボタン・全部のリンク・折りたたみ）の高さ 44px を測る（2026-12-05。前は、ログイン・登録・差分の
    // 画面の高さを、どの場面も測っていなかった）。どの画面にも左上の「CookShare」のリンクがあるので、リンクが 0 個なら
    // 画面が出ていない＝測れていないとして不合格にする（0 個のまま「44px 未満なし」で通る空振りを防ぐ）
    const tapHeights = async (page, label) => {
      const taps = (await boxes(page)).filter((b) => b.tag === 'BUTTON' || b.tag === 'A' || b.tag === 'SUMMARY')
      const links = taps.filter((b) => b.tag === 'A').length
      const small = taps.filter((b) => b.h < 44)
      log(`${T} ${label}: ボタン・リンク（リンク ${links} 個。1 個以上あるはず）の高さ 44px 以上`, links >= 1 && small.length === 0, small.map((b) => `${b.text}:${b.h}`).join(', '))
    }
    {
      const { ctx, page } = await newCtx(SCHEME)
      try {
        await loginUi(page, maker.email)
        for (const [name, url] of pages) {
          await page.goto(WEB + url)
          const marked = await waitMarks(page, name)
          await page.waitForTimeout(700)
          await shot(page, `s7-${name}`)
          const lc = await lowContrast(page)
          log(`${T} S7 ${name}: 横スクロールなし・文字のコントラスト 4.5 以上`, marked && (await noHScroll(page)) && lc.length === 0, (marked ? '' : '印が出ていない ') + lc.join(' / '))
          await tapHeights(page, `S7 ${name}`)
        }
      } catch (e) { log(`${T} S7 実行`, false, String(e).slice(0, 300)) }
      await ctx.close()
    }

    // ---- S8：文字の大きさ 150%・200%（ブラウザの文字サイズ設定を大きくした人）で、全画面が横にはみ出さない
    for (const scale of ['150%', '200%']) {
      const { ctx, page } = await newCtx(SCHEME)
      try {
        await loginUi(page, maker.email)
        for (const [name, url] of pages) {
          await page.goto(WEB + url)
          const marked = await waitMarks(page, name)
          await page.addStyleTag({ content: `html{font-size:${scale} !important}` })
          await page.waitForTimeout(500)
          await shot(page, `s8-${scale.replace('%', '')}-${name}`)
          const lc = await lowContrast(page)
          log(`${T} S8 文字 ${scale} ${name}: 横スクロールなし・コントラスト 4.5 以上`, marked && (await noHScroll(page)) && lc.length === 0, (marked ? '' : '印が出ていない ') + lc.join(' / '))
          await tapHeights(page, `S8 文字 ${scale} ${name}`)
        }
      } catch (e) { log(`${T} S8 ${scale} 実行`, false, String(e).slice(0, 300)) }
      await ctx.close()
    }

    // ---- S9（2-7。screen-design-arrange.md 9 節の E2〜E5）：一覧の「アレンジが多い順」・印・帯
    if (!fx.ok) {
      log(`${T} S9 E2〜E5`, false, 'E1 の仕込みができていないので測れません')
    } else {
      const cardOf = (page, title) => page.locator('ul.cards > li').filter({ hasText: title })
      const markTexts = (card) => card.locator('.card-mark').evaluateAll((es) => es.filter((e) => e.getBoundingClientRect().height > 0).map((e) => e.innerText.replace(/\s+/g, ' ').trim())) // 見えているものだけ
      const waitArranged = async (page) => { await page.locator('.chip[aria-pressed="true"]').waitFor({ timeout: 8000 }); await cardOf(page, `EP1${rand}`).first().waitFor({ timeout: 10000 }) }
      // 文字の大きさを、画面を読み込む前から大きくしておく（ブラウザの文字サイズ設定を大きくした人と同じ。S8 の addStyleTag は読み込んだあと）
      const bigFont = (page, pct) => page.addInitScript((p) => {
        const apply = () => { const s = document.createElement('style'); s.textContent = `html{font-size:${p} !important}`; (document.head || document.documentElement).appendChild(s) }
        if (document.documentElement) apply()
        else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); apply() } }).observe(document, { childList: true })
      }, pct)
      // 印の 1 つ 1 つを、既存の contrastFn（S1 の帯と同じ測り方）で測る。要素に目印を付けて、1 つずつ測る
      const contrastOfAll = async (page, sel) => {
        const n = await page.evaluate((s) => { const es = [...document.querySelectorAll(s)]; es.forEach((e, i) => e.setAttribute('data-e2e-m', String(i))); return es.length }, sel)
        const out = []
        for (let i = 0; i < n; i++) out.push(await page.evaluate(`(${contrastFn})('[data-e2e-m="${i}"]')`))
        return out
      }

      // ---- E2：360px・アレンジが多い順。印の中身・順番・コントラスト
      {
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await loginUi(page, maker.email)
          await page.goto(`${WEB}/?sort=arranged`)
          await waitArranged(page)
          await page.waitForTimeout(500)
          await shot(page, 's9-e2-arranged')
          const pressed = await page.getByRole('button', { name: 'アレンジが多い順' }).getAttribute('aria-pressed')
          log(`${T} E2 URL に sort=arranged が残り、チップが押した状態`, page.url().includes('sort=arranged') && pressed === 'true', `${page.url()} pressed=${pressed}`)
          const p1 = await markTexts(cardOf(page, `EP1${rand}`))
          const p2 = await markTexts(cardOf(page, `EP2${rand}`))
          const p4 = await markTexts(cardOf(page, `EP4${rand}`))
          const c1a = await markTexts(cardOf(page, `EC1a${rand}`))
          const c3 = await markTexts(cardOf(page, `EC3${rand}`))
          log(`${T} E2 P1「アレンジ 3 件」だけ・P2「アレンジ 1 件」だけ・P4「アレンジ 2 件」だけ（元のレシピに版の印はない）`,
            p1.length === 1 && /アレンジ 3 件/.test(p1[0]) && p2.length === 1 && /アレンジ 1 件/.test(p2[0]) && p4.length === 1 && /アレンジ 2 件/.test(p4[0]), JSON.stringify([p1, p2, p4]))
          log(`${T} E2 C1a は「アレンジ版」「アレンジ 1 件」の 2 つ（この順）`, c1a.length === 2 && c1a[0].includes('アレンジ版') && /アレンジ 1 件/.test(c1a[1]), JSON.stringify(c1a))
          log(`${T} E2 C3（親が削除された）は「アレンジ版」だけ`, c3.length === 1 && c3[0].includes('アレンジ版'), JSON.stringify(c3))
          // 版の印が件数の印より先（同じ行なら左、折り返したなら上）
          const mb = await cardOf(page, `EC1a${rand}`).locator('.card-mark').evaluateAll((es) => es.map((e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top } }))
          log(`${T} E2 C1a の 2 つの印：版が件数より左、または上`, mb.length === 2 && (mb[0].y < mb[1].y - 1 || (Math.abs(mb[0].y - mb[1].y) <= 1 && mb[0].x < mb[1].x)), JSON.stringify(mb))
          // 「ない」の対：印のないカード（子 0 件の元）が、同じ一覧にある
          const plain = await page.locator('ul.cards > li').evaluateAll((es) => es.filter((e) => !e.querySelector('.card-marks')).length)
          log(`${T} E2 子 0 件の元のカードには印がない（対）`, plain > 0, 'count=' + plain)
          const rs = await contrastOfAll(page, '.card-mark')
          log(`${T} E2 印の文字のコントラスト 4.5 以上（${rs.length} 個）`, rs.length >= 5 && rs.every((r) => r !== null && r >= 4.5), 'min=' + Math.min(...rs))
          { const lc = await lowContrast(page); log(`${T} E2 文字のコントラスト 4.5 未満なし`, lc.length === 0, lc.join(' / ')) }
          log(`${T} E2 360px で横スクロールなし`, await noHScroll(page))
        } catch (e) { log(`${T} E2 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }

      // ---- E3：チップの行（360px・文字 100%／200%）。行の中だけ横スクロールしてよい。選んだチップが見える範囲にある
      for (const scale of ['100%', '200%']) {
        const { ctx, page } = await newCtx(SCHEME)
        try {
          if (scale !== '100%') await bigFont(page, scale)
          await loginUi(page, maker.email)
          const chipState = () => page.evaluate(() => {
            const row = document.querySelector('.chips')
            const chip = [...row.querySelectorAll('button')].find((b) => b.textContent.trim() === 'アレンジが多い順')
            const rr = row.getBoundingClientRect(), cr = chip.getBoundingClientRect()
            return { rowL: rr.left, rowR: rr.right, cL: cr.left, cR: cr.right, cH: cr.height, sw: row.scrollWidth, cw: row.clientWidth, sl: row.scrollLeft, pressed: chip.getAttribute('aria-pressed'), fs: getComputedStyle(document.documentElement).fontSize }
          })
          const inView = (s) => s.cL >= s.rowL - 1 && s.cR <= s.rowR + 1
          // (a) アレンジが多い順の URL を直接開く
          await page.goto(`${WEB}/?sort=arranged`)
          await waitArranged(page)
          await page.waitForTimeout(600)
          await shot(page, `s9-e3-chips-${scale.replace('%', '')}`)
          const a = await chipState()
          if (scale === '200%') log(`${T} E3 文字 200% が効いている（html の文字が 32px）`, a.fs === '32px', a.fs)
          log(`${T} E3 文字 ${scale}：開いた直後、選んだチップの左右の端が行の見える範囲の中`, inView(a), JSON.stringify(a))
          log(`${T} E3 文字 ${scale}：選んだチップが押した状態・高さ 44px 以上`, a.pressed === 'true' && a.cH >= 44, `pressed=${a.pressed} h=${Math.round(a.cH)}`)
          if (scale === '200%') log(`${T} E3 文字 200%：行の中だけ横にスクロールしている（行が scrollLeft>0・ページは横スクロールなし）`, a.sw > a.cw && a.sl > 0 && (await noHScroll(page)), `sw=${a.sw} cw=${a.cw} sl=${Math.round(a.sl)}`)
          else log(`${T} E3 文字 ${scale}：ページ全体は横スクロールなし`, await noHScroll(page))
          // (b) 新しい順から、チップを押して切りかえる
          await page.goto(`${WEB}/`)
          await page.locator('ul.cards > li').first().waitFor({ timeout: 10000 })
          await page.getByRole('button', { name: 'アレンジが多い順' }).click()
          await page.waitForURL((u) => u.search.includes('sort=arranged'), { timeout: 5000 })
          await cardOf(page, `EP1${rand}`).first().waitFor({ timeout: 10000 })
          await page.waitForTimeout(500)
          const b = await chipState()
          log(`${T} E3 文字 ${scale}：チップを押して切りかえても、押した状態・見える範囲の中・ページは横スクロールなし`, b.pressed === 'true' && inView(b) && (await noHScroll(page)), JSON.stringify(b))
        } catch (e) { log(`${T} E3 ${scale} 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }

      // ---- E4：文字 150%・200%。印が折り返して読める（カードの右端を越えない）・長いタイトルも
      for (const scale of ['150%', '200%']) {
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await bigFont(page, scale)
          await loginUi(page, maker.email)
          await page.goto(`${WEB}/?sort=arranged`)
          await waitArranged(page)
          await page.waitForTimeout(500)
          await shot(page, `s9-e4-${scale.replace('%', '')}`)
          const fs = await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)
          log(`${T} E4 文字 ${scale} が効いている`, fs === (scale === '150%' ? '24px' : '32px'), fs)
          log(`${T} E4 文字 ${scale}：横スクロールなし`, await noHScroll(page))
          // どのカードでも、題名・印・下の行がカードの右端を越えない
          const over = await page.evaluate(() => [...document.querySelectorAll('ul.cards > li')].flatMap((li) => {
            const card = li.querySelector('.card').getBoundingClientRect()
            return [...li.querySelectorAll('.card-title, .card-mark, .card-meta')]
              .filter((e) => { const r = e.getBoundingClientRect(); return r.right > card.right + 0.5 || r.left < card.left - 0.5 })
              .map((e) => `${e.className}|${e.innerText.slice(0, 14)}`)
          }))
          log(`${T} E4 文字 ${scale}：題名・印がカードの左右の端を越えない`, over.length === 0, over.slice(0, 4).join(' / '))
          const c1a = await cardOf(page, `EC1a${rand}`).locator('.card-mark').evaluateAll((es) => es.map((e) => Math.round(e.getBoundingClientRect().height)))
          const lineH = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.card-mark')).lineHeight) || 0)
          log(`${T} E4 文字 ${scale}：C1a の 2 つの印が両方とも出ている（折り返しても全文が読める高さ）`, c1a.length === 2 && c1a.every((h) => h > 0), JSON.stringify(c1a) + ' lineH=' + lineH)
          const p4 = await cardOf(page, `EP4${rand}`).locator('.card-title').evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth, h: Math.round(e.getBoundingClientRect().height) }))
          log(`${T} E4 文字 ${scale}：P4 の長いタイトルが折り返して全部入る（はみ出さない）`, p4.sw <= p4.cw + 1, JSON.stringify(p4))
          { const lc = await lowContrast(page); log(`${T} E4 文字 ${scale}：コントラスト 4.5 未満なし`, lc.length === 0, lc.join(' / ')) }
          const rs = await contrastOfAll(page, '.card-mark')
          log(`${T} E4 文字 ${scale}：印の文字のコントラスト 4.5 以上`, rs.length >= 5 && rs.every((r) => r !== null && r >= 4.5), 'min=' + Math.min(...rs))
        } catch (e) { log(`${T} E4 ${scale} 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }

      // ---- E5：「さらに読み込む」で並びの帯が出ても、いま見ているカードの位置が動かない
      {
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await loginUi(page, maker.email)
          await page.goto(`${WEB}/?sort=arranged`)
          await waitArranged(page)
          await page.getByRole('button', { name: 'さらに読み込む' }).waitFor({ timeout: 8000 })
          const before = await page.locator('ul.cards > li').count()
          // 一覧を半分ほど下へスクロールし、いま画面の真ん中にあるカードを控える
          await page.evaluate(() => window.scrollTo(0, Math.floor((document.documentElement.scrollHeight - window.innerHeight) / 2)))
          await page.waitForTimeout(300)
          const anchor = await page.evaluate(() => {
            const mid = window.innerHeight / 2
            let best = null
            for (const a of document.querySelectorAll('ul.cards > li > a.card')) {
              const r = a.getBoundingClientRect()
              const d = Math.abs(r.top + r.height / 2 - mid)
              if (!best || d < best.d) best = { d, href: a.getAttribute('href'), top: r.top }
            }
            return best
          })
          const sy0 = await page.evaluate(() => window.scrollY)
          // 先頭の並びを変える：P2 にもう 1 件アレンジを足す（P2 の子が 1 → 2 件）
          const extra = await createRecipe(maker.token, `EX${rand}`, { parentRecipeId: fx.p2.id, parentVersion: fx.p2.version, parentCopy: { ingredients: fx.p2.ingredients, steps: fx.p2.steps } })
          log(`${T} E5 準備：P2 にアレンジを 1 件足した`, !!extra?.id && !!anchor, `anchor=${anchor && anchor.href} scrollY=${sy0}`)
          // 押した所の位置が動かないよう、ボタンは画面の外のまま click() で押す（スクロールさせない）
          await page.getByRole('button', { name: 'さらに読み込む' }).evaluate((b) => b.click())
          const band = page.getByRole('button', { name: '並びが変わりました。先頭から読み直す' })
          await band.waitFor({ timeout: 10000 })
          await page.waitForTimeout(500)
          // 位置は画像（fullPage の screenshot は画面の大きさ・スクロールを変える）より先に測る
          const top1 = await page.locator(`a.card[href="${anchor.href}"]`).evaluate((a) => a.getBoundingClientRect().top)
          const sy1 = await page.evaluate(() => window.scrollY)
          const after = await page.locator('ul.cards > li').count()
          const bb = await band.boundingBox()
          const cr = await page.evaluate(`(${contrastFn})('[role="status"] .banner-button')`)
          log(`${T} E5 「さらに読み込む」で続きが付き、並びの帯が出る`, after > before, `${before} → ${after}`)
          log(`${T} E5 帯が出ても、いま見ているカードの画面の上での位置が 2px より動かない`, Math.abs(top1 - anchor.top) <= 2, `${anchor.top.toFixed(1)} → ${top1.toFixed(1)}（scrollY ${Math.round(sy0)} → ${Math.round(sy1)}）`)
          log(`${T} E5 帯の高さ 44px 以上`, !!bb && bb.height >= 44, 'h=' + (bb && Math.round(bb.height)))
          log(`${T} E5 帯の文字のコントラスト 4.5 以上`, cr !== null && cr >= 4.5, 'ratio=' + cr)
          { const lc = await lowContrast(page); log(`${T} E5 帯が出ているとき、文字のコントラスト 4.5 未満なし・横スクロールなし`, lc.length === 0 && (await noHScroll(page)), lc.join(' / ')) }
          await shot(page, 's9-e5-band')
          await band.click()
          await page.waitForFunction(() => document.querySelectorAll('ul.cards > li').length === 20, null, { timeout: 10000 })
          await page.waitForTimeout(300)
          const gone = await page.locator('[role="status"] button').count()
          log(`${T} E5 帯を押すと先頭 20 件に戻り、帯が消える`, gone === 0 && (await page.locator('ul.cards > li').count()) === 20, `bands=${gone}`)
        } catch (e) { log(`${T} E5 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }

    // ---- L：上限（429）の帯の見た目（docs/scenarios-limits.md の 6 節）。サーバーの 429 の動きは Go のテストで確かめ済みなので、
    //      ここは返事を差しかえて、画面の見た目（暗い色・360px・文字 100%／200%・44px・入力が残る）だけを測る
    {
      const DETAIL_RECIPE = '1 人が持てるレシピは 200 件までです。いらないレシピを削除してから、もう一度投稿してください'
      const DETAIL_SIGNUP = 'いま、登録が混み合っています。しばらくしてから、もう一度登録してください'
      const reply429 = (page, urlPart, code, detail) => page.route(`**${urlPart}`, (route) => {
        if (route.request().method() !== 'POST') return route.continue()
        return route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ code, detail }) })
      })

      // L1：アレンジの投稿で 429（橙の帯と赤の帯が重なる形）
      for (const scale of ['100%', '200%']) {
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await loginUi(page, maker.email)
          await page.goto(`${WEB}/recipes/new?parent=${parent.id}`)
          await page.getByLabel('タイトル').waitFor({ timeout: 8000 })
          if (scale === '200%') await page.addStyleTag({ content: 'html{font-size:200% !important}' })
          await reply429(page, '/api/recipes', 'recipe_limit', DETAIL_RECIPE)
          const before = await page.getByLabel('タイトル').inputValue()
          await page.getByRole('button', { name: '投稿する' }).click()
          await page.getByText(DETAIL_RECIPE).first().waitFor({ timeout: 8000 })
          log(`${T} L1 文字 ${scale}：429 の理由（サーバーの文）が帯に出る・「保存できませんでした」と言い、「分かりません」とは言わない`,
            (await page.getByText('保存できませんでした').count()) > 0 && (await page.getByText('保存できたか分かりません').count()) === 0)
          log(`${T} L1 文字 ${scale}：入力が残る・「投稿する」がまた押せる`,
            (await page.getByLabel('タイトル').inputValue()) === before && (await page.getByRole('button', { name: '投稿する' }).getAttribute('aria-disabled')) !== 'true')
          log(`${T} L1 文字 ${scale}：360px で横スクロールなし`, await noHScroll(page))
          { const lc = await lowContrast(page); log(`${T} L1 文字 ${scale}：文字のコントラスト 4.5 未満なし（帯が出ているとき）`, lc.length === 0, lc.join(' / ')) }
          { const bs = (await boxes(page)).filter((b) => b.tag === 'BUTTON' && b.text.includes('投稿する')); log(`${T} L1 文字 ${scale}：「投稿する」の高さ 44px 以上`, bs.length > 0 && bs.every((b) => b.h >= 44), JSON.stringify(bs)) }
          await shot(page, `s10-l1-recipe-limit-${scale === '100%' ? '100' : '200'}`)
        } catch (e) { log(`${T} L1 文字 ${scale} 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }

      // L2：登録で 429（パスワードも残る・「ログインを試してください」は出ない）
      for (const scale of ['100%', '200%']) {
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await page.goto(`${WEB}/register`)
          await page.getByLabel('メールアドレス').waitFor({ timeout: 8000 })
          if (scale === '200%') await page.addStyleTag({ content: 'html{font-size:200% !important}' })
          await reply429(page, '/api/auth/register', 'signup_rate', DETAIL_SIGNUP)
          await page.getByLabel('メールアドレス').fill(`lim-${rand}@example.com`)
          await page.getByLabel('ユーザー名（半角英数字と _）').fill(`lim${rand}`)
          await page.getByLabel('表示名').fill('上限さん')
          await page.getByLabel('パスワード', { exact: true }).fill(PASS)
          await page.getByRole('button', { name: /登録/ }).last().click()
          await page.getByText(DETAIL_SIGNUP).first().waitFor({ timeout: 8000 })
          log(`${T} L2 文字 ${scale}：登録の 429 の理由が出る・「ログインを試してください」は出ない`, (await page.getByText('ログインを試してください').count()) === 0)
          log(`${T} L2 文字 ${scale}：入力（パスワードも）が残る`,
            (await page.getByLabel('メールアドレス').inputValue()) === `lim-${rand}@example.com` && (await page.getByLabel('パスワード', { exact: true }).inputValue()) === PASS)
          log(`${T} L2 文字 ${scale}：360px で横スクロールなし`, await noHScroll(page))
          { const lc = await lowContrast(page); log(`${T} L2 文字 ${scale}：文字のコントラスト 4.5 未満なし（帯が出ているとき）`, lc.length === 0, lc.join(' / ')) }
          await shot(page, `s10-l2-signup-rate-${scale === '100%' ? '100' : '200'}`)
        } catch (e) { log(`${T} L2 文字 ${scale} 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }
    }

    // ---- C：作ってみた（3-1。docs/screen-design-stage3.md 6 節の SC20 のうち、詳細の 4 つの箇所＝前回の一言・作ってみた・成功の画面・届いたこと）。
    //      暗い色・360px・文字 100%／150%／200%：横スクロールなし・コントラスト 4.5 以上・ボタン 44px 以上・入力欄の文字 16px 以上・
    //      押した理由が色以外（✓ の字）でも分かる・「記録する」が消えたら印が成功の画面へ移る（C3）
    //      （マイ記録の 4 タブは mine-scenarios.mjs の SC105・SC113、ユーザー画面は下の SC127）
    {
      const cookTarget = await createRecipe(owner.token, `親子丼${rand}`)
      const measure = async (page, label) => {
        log(`${T} ${label}：360px で横スクロールなし`, await noHScroll(page))
        { const lc = await lowContrast(page); log(`${T} ${label}：文字のコントラスト 4.5 未満なし`, lc.length === 0, lc.join(' / ')) }
        const bs = await boxes(page)
        const smallBtn = bs.filter((b) => (b.tag === 'BUTTON' || b.tag === 'A' || b.tag === 'SUMMARY') && b.h < 44)
        log(`${T} ${label}：ボタン・リンクの高さ 44px 以上`, smallBtn.length === 0, smallBtn.map((b) => `${b.text}:${b.h}`).join(', '))
        const smallFs = bs.filter((b) => (b.tag === 'INPUT' || b.tag === 'TEXTAREA') && b.fs < 16)
        log(`${T} ${label}：入力欄の文字 16px 以上`, smallFs.length === 0, smallFs.map((b) => `${b.text}:${b.fs}`).join(', '))
      }
      for (const scale of ['100%', '150%', '200%']) {
        const tag = scale.replace('%', '')
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await loginUi(page, maker.email)
          await page.goto(`${WEB}/recipes/${cookTarget.id}`)
          // 絵文字は aria-hidden なので、読み上げの名前は「おいしかった」「ちょっと失敗」
          await page.getByRole('button', { name: 'おいしかった' }).waitFor({ timeout: 8000 })
          if (scale !== '100%') await page.addStyleTag({ content: `html{font-size:${scale} !important}` })
          await measure(page, `C 文字 ${scale} 作ってみたの箇所`)
          await page.getByRole('button', { name: 'おいしかった' }).click()
          await page.getByLabel('うまくいったコツ').waitFor({ timeout: 8000 })
          await measure(page, `C 文字 ${scale} 成功の画面（コツ欄）`)
          await shot(page, `s11-c-good-${tag}`)
          await page.getByRole('button', { name: 'ちょっと失敗' }).click()
          await page.getByRole('button', { name: '水分' }).click()
          await page.getByRole('button', { name: '火加減' }).click()
          await page.getByLabel('自分だけのメモ').fill('水が多かった。' + 'longlonglonglonglonglonglonglonglonglonglong')
          const pressedMarks = await page.evaluate(() => [...document.querySelectorAll('.cook-reason[aria-pressed="true"]')].map((b) => (b.innerText.match(/✓/g) ?? []).length === 1 && getComputedStyle(b).backgroundColor === 'rgb(47, 125, 79)' && getComputedStyle(b).color === 'rgb(255, 255, 255)'))
          log(`${T} C 文字 ${scale}：押した理由は緑の塗りと、✓ の字（1 つ）でも分かる（色だけに頼らない）`, pressedMarks.length === 2 && pressedMarks.every(Boolean), JSON.stringify(pressedMarks))
          await measure(page, `C 文字 ${scale} 😅 のフォーム`)
          await shot(page, `s11-c-fail-form-${tag}`)
          await page.getByRole('button', { name: '記録する' }).click()
          await page.getByText('記録しました', { exact: true }).waitFor({ timeout: 8000 })
          const a = await active(page)
          log(`${T} C 文字 ${scale}：「記録する」が消えたら、印は成功の画面へ（C3）`, a.startsWith('DIV') && a.includes('記録しました'), a)
          // 開き直すと、前回の一言とメモ（閉じた折りたたみ）が出る。メモを開いても、長い英数字が横にはみ出さない（C7）
          await page.reload()
          await page.getByRole('button', { name: 'おいしかった' }).waitFor({ timeout: 8000 })
          if (scale !== '100%') await page.addStyleTag({ content: `html{font-size:${scale} !important}` })
          await page.getByText('前回は水分・火加減が気になりました').waitFor({ timeout: 8000 })
          await page.locator('[data-testid="cook-note"] summary').click()
          await measure(page, `C 文字 ${scale} 開き直した詳細（前回の一言・自分のメモを開いた）`)
          await shot(page, `s11-c-last-${tag}`)
        } catch (e) { log(`${T} C 文字 ${scale} 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }
      // 元の投稿者：届いたこと（失敗の理由のまとめ）
      {
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await loginUi(page, owner.email)
          await page.goto(`${WEB}/recipes/${cookTarget.id}`)
          await page.getByText('届いたこと').waitFor({ timeout: 8000 })
          log(`${T} C 作者：失敗の理由のまとめが出る（人の数）`, (await page.getByText('水分が気になった人').count()) > 0)
          await measure(page, `C 作者の詳細（届いたこと）`)
          await shot(page, 's11-c-owner')
        } catch (e) { log(`${T} C 作者 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }
      // ほかの記録のコツの一言（SC72・SC76。再レビュー指摘 2）：長い英数字 200 字のコツが一言に入っても、360px で横にはみ出さない
      {
        const tipTarget = await createRecipe(owner.token, `焼きそば${rand}`)
        const cookOf = async (n) => {
          const r = await api('POST', `/api/recipes/${tipTarget.id}/cooks`, { result: 'good' }, maker.token, { 'Idempotency-Key': `e2e-tip-${rand}-${n}` })
          return r.json?.cook?.id
        }
        const c1 = await cookOf(1)
        await cookOf(2) // いまの記録は 2。記録 1 のコツは「いまの記録ではない」
        const long = 'a'.repeat(200)
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await loginUi(page, maker.email)
          await page.evaluate(
            ([uid, rid, cid, body]) =>
              sessionStorage.setItem('cookshare.pendingCook', JSON.stringify({ [`${uid}:${rid}`]: { v: 2, userId: uid, recipeId: rid, savedAt: Date.now(), tips: { [cid]: body } } })),
            [maker.id, tipTarget.id, c1, long],
          )
          await page.goto(`${WEB}/recipes/${tipTarget.id}`)
          await page.getByText(`記録 ${c1} に書いていたコツ`).waitFor({ timeout: 8000 })
          await measure(page, 'C ほかの記録のコツの一言（長い英数字 200 字）')
          await shot(page, 's11-c-other-tip')
        } catch (e) { log(`${T} C ほかの記録のコツの一言 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }
      // ---- SC93（3-2。docs/screen-design-stage3.md 6 節の SC93）：みんなのコツ・届いたこと・リベンジの印を、暗い色・360px・文字 100%／150%／200% で。
      //      横スクロールなし・コントラスト 4.5 以上（青紫の印は個別にも測る）・ボタン 44px 以上・押した「なるほど」が色以外（✓ の字・太字）でも分かる・
      //      長い英数字 200 字のコツが折り返される（横にはみ出さない）
      {
        const tipsTarget = await createRecipe(owner.token, `筑前煮${rand}`)
        const tipper = await register('tipper')
        const cookOn = (token, body, n) => api('POST', `/api/recipes/${tipsTarget.id}/cooks`, body, token, { 'Idempotency-Key': `e2e-sc93-${rand}-${n}` })
        const longTip = 'b'.repeat(200) // コツの上限（200 字）ちょうどの長い英数字
        const mk = await cookOn(maker.token, { result: 'good', tip: longTip }, 'maker')
        const tp = await cookOn(tipper.token, { result: 'good', tip: '弱火でじっくり煮る' }, 'tipper')
        if (mk.status !== 201 || tp.status !== 201) throw new Error(`SC93 の準備（記録とコツ）: ${mk.status} ${tp.status}`)
        // maker が tipper のコツに「なるほど」を付けておく（押した状態の見た目を測るため）
        const tl = await api('GET', `/api/recipes/${tipsTarget.id}/tips`, null, maker.token)
        const theirs = (tl.json?.items ?? []).find((i) => !i.mine)
        if (!theirs) throw new Error('SC93 の準備：他人のコツが一覧にない ' + JSON.stringify(tl.json))
        await api('PUT', `/api/tips/${theirs.id}/thanks`, null, maker.token)
        // リベンジ版：maker の失敗の記録から、同じレシピのアレンジとして作る（印だけ。入口は 3-3）
        const failCook = await cookOn(maker.token, { result: 'fail', reasons: ['moisture'] }, 'fail')
        const p = (await api('GET', `/api/recipes/${tipsTarget.id}`, null, maker.token)).json.recipe
        const rev = await createRecipe(maker.token, `筑前煮リベンジ${rand}`, {
          parentRecipeId: p.id, parentVersion: p.version, parentCopy: { ingredients: p.ingredients, steps: p.steps }, revengeOf: failCook.json?.cook?.id,
        })
        for (const scale of ['100%', '150%', '200%']) {
          const tag = scale.replace('%', '')
          const big = async (page) => { if (scale !== '100%') await page.addStyleTag({ content: `html{font-size:${scale} !important}` }) }
          const purple = async (page, sel, label) => {
            const cr = await page.evaluate(`(${contrastFn})('${sel}')`)
            log(`${T} SC93 文字 ${scale} ${label}：青紫の印のコントラスト 4.5 以上`, cr !== null && cr >= 4.5, 'ratio=' + cr)
          }
          // みんなのコツ（maker から見る：自分のコツ＝「消す」・他人のコツ＝押した「なるほど」）
          {
            const { ctx, page } = await newCtx(SCHEME)
            try {
              await loginUi(page, maker.email)
              await page.goto(`${WEB}/recipes/${tipsTarget.id}`)
              await page.locator('[data-testid^="tip-thanks-"]').first().waitFor({ timeout: 8000 })
              await big(page)
              await measure(page, `SC93 文字 ${scale} みんなのコツ（長い英数字 200 字のコツつき）`)
              const pressed = await page.evaluate(() => [...document.querySelectorAll('.tip-thanks[aria-pressed="true"]')].map((b) => {
                const before = getComputedStyle(b, '::before').content
                const cs = getComputedStyle(b)
                return before.includes('✓') && !b.textContent.includes('✓') && Number(cs.fontWeight) >= 600 && cs.backgroundColor === 'rgb(47, 125, 79)' && cs.color === 'rgb(255, 255, 255)'
              }))
              log(`${T} SC93 文字 ${scale}：押した「なるほど」は緑の塗りと、✓ の字（1 つ）・太字でも分かる（色だけに頼らない）`, pressed.length === 1 && pressed.every(Boolean), JSON.stringify(pressed))
              const wrapped = await page.evaluate(() => {
                const el = [...document.querySelectorAll('[data-testid^="tip-body-"]')].find((e) => e.textContent.includes('bbbb'))
                return !!el && el.scrollWidth <= el.clientWidth + 1 && getComputedStyle(el).overflowWrap === 'anywhere'
              })
              log(`${T} SC93 文字 ${scale}：長い英数字 200 字のコツが、枠の中で折り返される`, wrapped)
              // 一覧の下の「先頭から読み直す」（2026-11-23 にユーザーが A で決定）：44px 以上・360px からはみ出さない・押すと読み直して残る
              const rl = page.locator('[data-testid="tips-reload"]')
              const rb = await rl.boundingBox()
              const vw = await page.evaluate(() => document.documentElement.clientWidth)
              log(`${T} SC93 文字 ${scale}：「先頭から読み直す」は高さ 44px 以上・横にはみ出さない`, !!rb && rb.height >= 44 && rb.x >= 0 && rb.x + rb.width <= vw + 0.5, rb ? `h=${Math.round(rb.height)} x=${Math.round(rb.x)} w=${Math.round(rb.width)} vw=${vw}` : 'なし')
              await rl.click()
              await page.waitForFunction(() => document.querySelector('[data-testid="tips-reload"]')?.getAttribute('aria-disabled') !== 'true', null, { timeout: 8000 })
              await measure(page, `SC93 文字 ${scale} 「先頭から読み直す」を押したあと`)
              await shot(page, `s12-sc93-tips-${tag}`)
            } catch (e) { log(`${T} SC93 文字 ${scale} みんなのコツ 実行`, false, String(e).slice(0, 300)) }
            await ctx.close()
          }
          // 届いたこと（作者から見る。見出し「作ってくれた人」）
          {
            const { ctx, page } = await newCtx(SCHEME)
            try {
              await loginUi(page, owner.email)
              await page.goto(`${WEB}/recipes/${tipsTarget.id}`)
              await page.locator('[data-testid="received-section"]').waitFor({ timeout: 8000 })
              await big(page)
              log(`${T} SC93 文字 ${scale}：届いたことの見出しは「作ってくれた人」`, (await page.getByRole('heading', { name: '作ってくれた人' }).count()) === 1)
              await measure(page, `SC93 文字 ${scale} 作者の詳細（みんなのコツ・届いたこと）`)
              await shot(page, `s12-sc93-received-${tag}`)
            } catch (e) { log(`${T} SC93 文字 ${scale} 届いたこと 実行`, false, String(e).slice(0, 300)) }
            await ctx.close()
          }
          // リベンジの印（詳細・一覧・家系図）
          {
            const { ctx, page } = await newCtx(SCHEME)
            try {
              await page.goto(`${WEB}/recipes/${rev.id}`)
              await page.locator('[data-testid="kind-mark"]').waitFor({ timeout: 8000 })
              await big(page)
              await measure(page, `SC93 文字 ${scale} リベンジ版の詳細`)
              await purple(page, '.kind-revenge', '詳細')
              await shot(page, `s12-sc93-revenge-detail-${tag}`)
              await page.goto(`${WEB}/`)
              await page.locator('.card-mark-revenge').first().waitFor({ timeout: 8000 })
              await big(page)
              await measure(page, `SC93 文字 ${scale} 一覧（リベンジ版の印）`)
              await purple(page, '.card-mark-revenge', '一覧')
              await shot(page, `s12-sc93-revenge-list-${tag}`)
              await page.goto(`${WEB}/recipes/${rev.id}/family`)
              await page.locator('.fam-revenge').first().waitFor({ timeout: 8000 })
              await big(page)
              await measure(page, `SC93 文字 ${scale} 家系図（リベンジ版の枝）`)
              await purple(page, '.fam-revenge', '家系図')
              await shot(page, `s12-sc93-revenge-family-${tag}`)
            } catch (e) { log(`${T} SC93 文字 ${scale} リベンジの印 実行`, false, String(e).slice(0, 300)) }
            await ctx.close()
          }
        }
      }
      // ---- SC123（3-4。docs/screen-design-stage3.md 6 節の SC123）：♡・お気に入り一覧・一覧のカードの数・コメントの欄を、暗い色・360px・文字 100%／150%／200% で。
      //      横スクロールなし・コントラスト 4.5 以上・ボタン 44px 以上・入力欄の文字 16px 以上・押した ♡ が色以外（✓ の字・太字）でも分かる・
      //      長い英数字 200 字のコメントが折り返される（横にはみ出さない）・削除の確認の箱も同じ
      {
        const socialTarget = await createRecipe(owner.token, `筑前煮コメント${rand}`)
        const commenter = await register('commenter')
        const post = (token, body, n) => api('POST', `/api/recipes/${socialTarget.id}/comments`, { body }, token, { 'Idempotency-Key': `e2e-sc123-${rand}-${n}` })
        const c1 = await post(commenter.token, 'c'.repeat(200), 'long') // コメントの上限は 500 字。200 字の長い英数字で折り返しを見る
        const c2 = await post(maker.token, '弱火で煮ると、味がしみました', 'mine')
        const fav = await api('PUT', `/api/recipes/${socialTarget.id}/favorite`, null, maker.token)
        if (c1.status !== 201 || c2.status !== 201 || fav.status !== 204) throw new Error(`SC123 の準備（コメント・お気に入り）: ${c1.status} ${c2.status} ${fav.status}`)
        for (const scale of ['100%', '150%', '200%']) {
          const tag = scale.replace('%', '')
          const big = async (page) => { if (scale !== '100%') await page.addStyleTag({ content: `html{font-size:${scale} !important}` }) }
          // 詳細（maker から見る：押した ♡・書く欄・自分のコメントの「削除」・長い英数字のコメント）
          {
            const { ctx, page } = await newCtx(SCHEME)
            try {
              await loginUi(page, maker.email)
              await page.goto(`${WEB}/recipes/${socialTarget.id}`)
              await page.locator('[data-testid^="comment-delete-"]').first().waitFor({ timeout: 8000 })
              await big(page)
              await measure(page, `SC123 文字 ${scale} 詳細の ♡ とコメントの欄（長い英数字 200 字のコメントつき）`)
              const favPressed = await page.evaluate(() => [...document.querySelectorAll('button[aria-pressed="true"]')].filter((b) => b.textContent.includes('お気に入り')).map((b) => {
                const cs = getComputedStyle(b)
                const marks = (b.textContent.match(/[✓♡♥]/gu) ?? []).length + (getComputedStyle(b, '::before').content.includes('✓') ? 1 : 0)
                return b.textContent.includes('♥') && marks === 1 && Number(cs.fontWeight) >= 600 && cs.backgroundColor === 'rgb(47, 125, 79)' && cs.color === 'rgb(255, 255, 255)'
              }))
              log(`${T} SC123 文字 ${scale}：押した ♡ は緑の塗りと、♥ の字（印は 1 つ）・太字でも分かる（色だけに頼らない）`, favPressed.length === 1 && favPressed.every(Boolean), JSON.stringify(favPressed))
              const wrapped = await page.evaluate(() => {
                const el = [...document.querySelectorAll('[data-testid^="comment-body-"]')].find((e) => e.textContent.includes('cccc'))
                return !!el && el.scrollWidth <= el.clientWidth + 1 && getComputedStyle(el).overflowWrap === 'anywhere'
              })
              log(`${T} SC123 文字 ${scale}：長い英数字 200 字のコメントが、枠の中で折り返される`, wrapped)
              await shot(page, `s13-sc123-comments-${tag}`)
              // 削除の確認の箱（行の中）も、はみ出さず・44px・読める
              await page.locator('[data-testid^="comment-delete-"]').first().click()
              await page.locator('[data-testid^="comment-confirm-yes-"]').first().waitFor({ timeout: 8000 })
              await measure(page, `SC123 文字 ${scale} コメントの削除の確認`)
              await shot(page, `s13-sc123-confirm-${tag}`)
              await page.locator('[data-testid^="comment-confirm-no-"]').first().click()
            } catch (e) { log(`${T} SC123 文字 ${scale} 詳細の ♡ とコメント 実行`, false, String(e).slice(0, 300)) }
            await ctx.close()
          }
          // お気に入りの一覧（/me/favorites）と、一覧のカードの「♡ {n}」
          {
            const { ctx, page } = await newCtx(SCHEME)
            try {
              await loginUi(page, maker.email)
              await page.goto(`${WEB}/me/favorites`)
              await page.locator('[data-testid^="mine-row-favorites-"]').first().waitFor({ timeout: 8000 })
              await big(page)
              await measure(page, `SC123 文字 ${scale} お気に入りの一覧`)
              await shot(page, `s13-sc123-favorites-${tag}`)
              // マイ記録の上のリンク「お気に入りしたレシピ」（2026-11-28 の R4：/me を測っていなかった）
              await page.goto(`${WEB}/me`)
              await page.locator('.mine-favorites-link a').first().waitFor({ timeout: 8000 })
              await big(page)
              await measure(page, `SC123 文字 ${scale} マイ記録の上のリンク「お気に入りしたレシピ」`)
              await shot(page, `s13-sc123-me-${tag}`)
              await page.goto(`${WEB}/`)
              await page.locator('.card-favorites').first().waitFor({ timeout: 8000 })
              await big(page)
              await measure(page, `SC123 文字 ${scale} 一覧のカードの ♡ の数`)
              await shot(page, `s13-sc123-cards-${tag}`)
            } catch (e) { log(`${T} SC123 文字 ${scale} お気に入りの一覧・カード 実行`, false, String(e).slice(0, 300)) }
            await ctx.close()
          }
          // ログインなしの詳細：書く欄の代わりのリンク「ログインするとコメントできます」
          {
            const { ctx, page } = await newCtx(SCHEME)
            try {
              await page.goto(`${WEB}/recipes/${socialTarget.id}`)
              await page.locator('[data-testid="comment-login"]').waitFor({ timeout: 8000 })
              await big(page)
              await measure(page, `SC123 文字 ${scale} ログインなしのコメントの欄`)
              await shot(page, `s13-sc123-anon-${tag}`)
            } catch (e) { log(`${T} SC123 文字 ${scale} ログインなしのコメント 実行`, false, String(e).slice(0, 300)) }
            await ctx.close()
          }
        }
      }
      // ---- SC127（3-6。docs/screen-design-stage3.md 6 節の SC127）：ユーザーの画面（押したフォロー・自分自身の画面・帯・確認中・数の一言・見つかりません）・
      //      人の一覧（続きの失敗をふくむ）を（作者の名前のリンクは、詳細・コメントの画面を測る SC123 などの中で測られる）、
      //      暗い色・360px・文字 100%／150%／200% で。横スクロールなし・コントラスト 4.5 以上・ボタンとリンク 44px 以上・
      //      押したフォローが色以外（「✓ フォロー中」の字・太字）でも分かり、✓ が 2 つにならない
      {
        const followed = await register('followed')
        const fans = [maker, owner]
        for (const f of fans) {
          const r = await api('PUT', `/api/users/${followed.id}/follow`, null, f.token)
          if (r.status !== 204) throw new Error(`SC127 の準備（フォロー）: ${r.status}`)
        }
        for (const scale of ['100%', '150%', '200%']) {
          const tag = scale.replace('%', '')
          const big = async (page) => { if (scale !== '100%') await page.addStyleTag({ content: `html{font-size:${scale} !important}` }) }
          const { ctx, page } = await newCtx(SCHEME)
          try {
            await loginUi(page, maker.email)
            // 他人の画面（押したフォロー）
            await page.goto(`${WEB}/users/${followed.id}`)
            await page.locator('button[aria-label="フォロー"]').waitFor({ timeout: 8000 })
            await big(page)
            await measure(page, `SC127 文字 ${scale} ユーザーの画面（押したフォロー）`)
            const mark = await page.evaluate(() => {
              const b = document.querySelector('button[aria-label="フォロー"]')
              if (!b || b.getAttribute('aria-pressed') !== 'true') return 'not-pressed'
              const before = getComputedStyle(b, '::before').content
              const checks = (b.textContent.match(/✓/g) ?? []).length + (before.includes('✓') ? 1 : 0)
              // 見える文字は、ちょうど「✓ フォロー中」だけ（「フォロー ✓ フォロー中」と重ねない）。緑の塗りに白い字
              const cs = getComputedStyle(b)
              const filled = cs.backgroundColor === 'rgb(47, 125, 79)' && cs.color === 'rgb(255, 255, 255)'
              return b.textContent.trim() === '✓ フォロー中' && checks === 1 && Number(cs.fontWeight) >= 600 && filled ? 'ok' : `checks=${checks} text=${b.textContent.trim()} bg=${cs.backgroundColor}`
            })
            log(`${T} SC127 文字 ${scale}：押したフォローは「✓ フォロー中」の字と太字でも分かる（✓ は 1 つ）`, mark === 'ok', mark)
            await shot(page, `s14-sc127-user-${tag}`)
            // 人の一覧（フォロワー）
            await page.goto(`${WEB}/users/${followed.id}/followers`)
            await page.locator('.people-list a').first().waitFor({ timeout: 8000 })
            await big(page)
            await measure(page, `SC127 文字 ${scale} フォロワーの一覧`)
            await shot(page, `s14-sc127-followers-${tag}`)
            // 自分自身の画面（フォローのボタンなし・お気に入りしたレシピのリンク）
            await page.goto(`${WEB}/users/${maker.id}`)
            await page.locator('.mine-favorites-link a').waitFor({ timeout: 8000 })
            await big(page)
            await measure(page, `SC127 文字 ${scale} 自分自身のユーザーの画面`)
            log(`${T} SC127 文字 ${scale}：自分自身の画面にフォローのボタンはない`, (await page.locator('button[aria-label="フォロー"]').count()) === 0)
            await shot(page, `s14-sc127-self-${tag}`)
          } catch (e) { log(`${T} SC127 文字 ${scale} ユーザーの画面・人の一覧 実行`, false, String(e).slice(0, 300)) }
          await ctx.close()
          // 一言・帯・画面の置きかえの場面（2026-11-29、最初のレビューの R5：暗い色の全場面）。サーバーの動きは Go のテストで確かめ済みなので、
          // 返事を差しかえて（page.route）見た目だけを測る。「確認中」は、同じ画面のまま別の人になる道（製品にない道）でしか出ないので測らない
          const scenes = [
            { name: '429 の帯', put: { status: 429, body: { code: 'collection_limit', detail: 'フォローできるのは 500 人までです。いらないフォローを外してから、もう一度フォローしてください' } }, wait: '[role="alert"]' },
            { name: '結果が分からない帯', put: 'abort', wait: '[role="alert"]' },
            { name: '数を更新できませんでした', reread: 'abort', wait: '.mine-count-note' },
            { name: 'このユーザーは見つかりません', put: { status: 404, body: { code: 'not_found', detail: '見つかりません' } }, wait: 'p[tabindex="-1"]' },
          ]
          for (const sc of scenes) {
            const { ctx: c2, page: p2 } = await newCtx(SCHEME)
            try {
              await loginUi(p2, owner.email)
              // 相手は、上で作った followed を使い回す（新しく登録すると、登録の速さの上限〔全体で 1 時間 20 人〕に当たる。2026-11-29 の e2e で 429 になった）。
              // 押すと PUT か DELETE になるが、返事は page.route で差しかえる（「数を更新できませんでした」の場面だけ本物の 204 のあと、読み直しを通信切れにする）
              const target = followed
              await p2.goto(`${WEB}/users/${target.id}`)
              await p2.locator('button[aria-label="フォロー"]').waitFor({ timeout: 8000 })
              if (sc.put) {
                await p2.route(`**/api/users/${target.id}/follow`, (route) =>
                  sc.put === 'abort' ? route.abort() : route.fulfill({ status: sc.put.status, contentType: 'application/json', body: JSON.stringify(sc.put.body) }))
              }
              if (sc.reread) await p2.route(`**/api/users/${target.id}`, (route) => (route.request().method() === 'GET' ? route.abort() : route.continue()))
              await p2.locator('button[aria-label="フォロー"]').click()
              await p2.locator(sc.wait).first().waitFor({ timeout: 8000 })
              await big(p2)
              await measure(p2, `SC127 文字 ${scale} ユーザーの画面の${sc.name}`)
              await shot(p2, `s14-sc127-scene${scenes.indexOf(sc)}-${tag}`)
            } catch (e) { log(`${T} SC127 文字 ${scale} ${sc.name} 実行`, false, String(e).slice(0, 300)) }
            await c2.close()
          }
          // 人の一覧の続きの失敗（1 ページ目は本物の 2 人に、続きがある印を足して返し、続きの読み込みを通信切れにする）
          {
            const { ctx: c3, page: p3 } = await newCtx(SCHEME)
            try {
              await p3.route(`**/api/users/${followed.id}/followers*`, async (route) => {
                if (route.request().url().includes('before=')) return route.abort()
                const res = await route.fetch()
                const body = await res.json()
                return route.fulfill({ response: res, body: JSON.stringify({ ...body, nextBefore: '1764000000-1' }) })
              })
              await p3.goto(`${WEB}/users/${followed.id}/followers`)
              await p3.getByRole('button', { name: 'もっと見る' }).click()
              await p3.getByText('つづきを読み込めませんでした').waitFor({ timeout: 8000 })
              await big(p3)
              await measure(p3, `SC127 文字 ${scale} 人の一覧の続きの失敗`)
              await shot(p3, `s14-sc127-more-fail-${tag}`)
            } catch (e) { log(`${T} SC127 文字 ${scale} 人の一覧の続きの失敗 実行`, false, String(e).slice(0, 300)) }
            await c3.close()
          }
        }
      }
    }
    }
    // ---- マイ記録（3-3）の見た目＝SC105・SC113 と、第 3 段階の画面の 1 周（4-2 で足した。中身は mine-scenarios.mjs）
    await runMineScenarios(mineTools)
    // ---- e2e 自体が、1 人 1 時間 30 件の投稿の上限（L3）に当たらないこと（決まりの本体は docs/scenarios-limits.md の
    //      「e2e 自体が上限に当たらないこと」）。API で作った数を作者ごとに数え、画面の「投稿する」の分（maker の 2 件）を
    //      引いた 28 件までに収まっているかを見る。場面を足して超えそうになったら、429 で見た目の確かめが落ちる前に、ここで分かる。
    //      0 件（数えられていない）・作者が読めないものがあるときは不合格（空振りで通さない）
    {
      const counts = [...createdBy.entries()]
      const most = Math.max(0, ...counts.map(([, n]) => n))
      log(`${T} e2e が API で作ったレシピの数：1 人あたり最大 ${most} 件（1 件以上・28 件以下のはず。上限は 1 時間 30 件）`, most >= 1 && most <= 28 && !createdBy.has('作者が読めない'), JSON.stringify(counts))
    }
  } catch (e) {
    log(`${T} 準備`, false, String(e).slice(0, 300))
  }
}
