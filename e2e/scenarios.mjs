// 通しの確認（2-6）の中身。run.mjs が、サーバーを起動したあとに呼ぶ。
// 本物の Chrome で、画面を実際に操作して確かめる。1 つの色設定（暗い／明るい）ごとに 1 回通す。
import fs from 'node:fs'
import path from 'node:path'

const PASS = 'Passw0rd-e2e-123'

// 色のコントラスト比を測る関数（ブラウザの中で動かす文字列）。背景が透明なら親をたどる
const contrastFn = `(sel) => {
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
const lowContrast = (page) => page.evaluate(() => {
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
const noHScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)
const boxes = (page) => page.evaluate(() => [...document.querySelectorAll('button, a.btn, input, textarea, summary')].filter((e) => e.offsetParent !== null).map((e) => {
  const r = e.getBoundingClientRect(); const cs = getComputedStyle(e)
  return { tag: e.tagName, text: (e.innerText || e.getAttribute('aria-label') || e.id || '').slice(0, 24), h: Math.round(r.height), w: Math.round(r.width), fs: parseFloat(cs.fontSize) }
}))
const active = (page) => page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}#${a.id}|${(a.innerText || a.getAttribute('aria-label') || '').slice(0, 20)}` : 'none' })

export async function runScenarios({ browser, WEB, API, SCHEME, OUT, log, consoleErrors }) {
  fs.mkdirSync(OUT, { recursive: true })
  const rand = Math.random().toString(36).slice(2, 8)
  const key = () => 'k-' + Math.random().toString(36).slice(2) + Date.now()
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png'), fullPage: true })

  async function api(method, p, body, token, extra = {}) {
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
    return { email, token: l.json.accessToken }
  }
  async function createRecipe(token, title, extra = {}) {
    const r = await api('POST', '/api/recipes', {
      title, description: '', ingredients: [{ name: '鶏もも肉', amount: '300g' }, { name: '醤油', amount: '大さじ3' }],
      steps: ['切る', '煮る'], cookingMinutes: 30, servings: 2, ...extra,
    }, token, { 'idempotency-key': key() })
    if (r.status >= 300) throw new Error('create ' + r.status + ' ' + JSON.stringify(r.json))
    return r.json.recipe ?? r.json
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

    // ---- S7：ほかの画面も 1 周（横スクロールと文字のコントラスト）
    const fam = await api('GET', `/api/recipes/${parent.id}/family`, null, owner.token)
    const nodes = fam.json.nodes ?? fam.json.family?.nodes ?? []
    const child = nodes.find((n) => n.parentId !== null && !n.deleted)
    const pages = [
      ['list', '/'], ['detail-parent', `/recipes/${parent.id}`], ['family', `/recipes/${parent.id}/family`],
      ['login', '/login'], ['register', '/register'], ['new', '/recipes/new'],
    ]
    if (child) { pages.push(['detail-child', `/recipes/${child.id}`], ['diff', `/recipes/${child.id}/diff`]) }
    {
      const { ctx, page } = await newCtx(SCHEME)
      try {
        await loginUi(page, maker.email)
        for (const [name, url] of pages) {
          await page.goto(WEB + url)
          await page.waitForTimeout(700)
          await shot(page, `s7-${name}`)
          const lc = await lowContrast(page)
          log(`${T} S7 ${name}: 横スクロールなし・文字のコントラスト 4.5 以上`, (await noHScroll(page)) && lc.length === 0, lc.join(' / '))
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
          await page.addStyleTag({ content: `html{font-size:${scale} !important}` })
          await page.waitForTimeout(500)
          await shot(page, `s8-${scale.replace('%', '')}-${name}`)
          const lc = await lowContrast(page)
          log(`${T} S8 文字 ${scale} ${name}: 横スクロールなし・コントラスト 4.5 以上`, (await noHScroll(page)) && lc.length === 0, lc.join(' / '))
        }
      } catch (e) { log(`${T} S8 ${scale} 実行`, false, String(e).slice(0, 300)) }
      await ctx.close()
    }
  } catch (e) {
    log(`${T} 準備`, false, String(e).slice(0, 300))
  }
}
