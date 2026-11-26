// 3-5 写真の通しの確認（本物の Chrome）。run.mjs が、ほかの場面のあとに呼ぶ。
// 手元には写真を配る役（本番の CloudFront）がないので、/photos/ はこの確認の中で、置き場のフォルダから返す（アプリのコードは変えない）。
// 写真は、その場で canvas で描いた物だけを使う。
import fs from 'node:fs'
import path from 'node:path'
import { lowContrast, noHScroll, boxes } from './scenarios.mjs'

const PASS = 'Passw0rd-e2e-123'
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

async function register(API, name) {
  const rand = Math.random().toString(36).slice(2, 7)
  const email = `${name}-${rand}@example.com`
  const call = async (method, p, body, token) => {
    const r = await fetch(API + p, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(method === 'POST' && p === '/api/recipes' ? { 'Idempotency-Key': crypto.randomUUID() } : {}) }, body: JSON.stringify(body) })
    if (!r.ok) throw new Error(`${method} ${p} → ${r.status} ${await r.text()}`)
    return r.json().catch(() => null)
  }
  await call('POST', '/api/auth/register', { email, password: PASS, username: `${name}${rand}`, displayName: `${name}さん` })
  const login = await call('POST', '/api/auth/login', { email, password: PASS })
  const made = await call('POST', '/api/recipes', { title: '写真の確認用の肉じゃが', description: '', ingredients: [{ name: 'じゃがいも', amount: '3 個' }], steps: ['煮る'] }, login.accessToken)
  return { email, recipe: made.recipe ?? made }
}

/** ブラウザの中で絵を描いて、ファイルの中身にする */
async function picture(page, width, height, noise) {
  const b64 = await page.evaluate(async ([w, h, isNoise]) => {
    const c = document.createElement('canvas')
    c.width = w
    c.height = h
    const g = c.getContext('2d')
    if (isNoise) {
      const img = g.createImageData(w, h)
      let s = 99
      for (let i = 0; i < img.data.length; i++) {
        s = (Math.imul(s, 1103515245) + 12345) >>> 0
        img.data[i] = i % 4 === 3 ? 255 : s >>> 24
      }
      g.putImageData(img, 0, 0)
    } else {
      g.fillStyle = '#d8842f'
      g.fillRect(0, 0, w, h)
      g.fillStyle = '#7a3e12'
      g.beginPath()
      g.arc(w / 2, h / 2, Math.min(w, h) / 3, 0, Math.PI * 2)
      g.fill()
    }
    return c.toDataURL('image/jpeg', 0.9).split(',')[1]
  }, [width, height, noise])
  return Buffer.from(b64, 'base64')
}

export async function runPhotoScenarios({ browser, WEB, API, SCHEME, OUT, PHOTO_DIR, log, consoleErrors }) {
  const T = `[${SCHEME}] 写真`
  fs.mkdirSync(OUT, { recursive: true })
  try {
    const owner = await register(API, 'photo')
    const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, colorScheme: SCHEME })
    const page = await ctx.newPage()
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()) })
    page.on('pageerror', (e) => consoleErrors.push(String(e)))
    let blockPhotos = false
    await page.route('**/photos/**', async (route) => {
      const file = path.join(PHOTO_DIR, ...new URL(route.request().url()).pathname.split('/').filter(Boolean))
      if (blockPhotos || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' })
      return route.fulfill({ status: 200, contentType: TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream', body: fs.readFileSync(file) })
    })

    await page.goto(`${WEB}/login`)
    await page.getByLabel('メールアドレス').fill(owner.email)
    await page.getByLabel('パスワード', { exact: true }).fill(PASS)
    await page.getByRole('button', { name: 'ログイン' }).click()
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 8000 })
    const detail = `${WEB}/recipes/${owner.recipe.id}`
    await page.goto(detail)
    const input = page.locator('[data-testid="photo-file"]')
    await input.waitFor({ state: 'attached', timeout: 8000 })

    /** 360px で、文字 100%・150%・200% の 3 回：横スクロールなし・コントラスト 4.5 以上・ボタン 44px 以上 */
    const measure = async (label, shotName) => {
      for (const scale of [100, 150, 200]) {
        await page.evaluate((s) => { document.documentElement.style.fontSize = s === 100 ? '' : `${s}%` }, scale)
        const lc = await lowContrast(page)
        const small = (await boxes(page)).filter((b) => (b.tag === 'BUTTON' || b.tag === 'A') && b.h < 44)
        const inside = await page.evaluate(() => [...document.querySelectorAll('.photo-section *, .recipe-photo, .card-photo, .photo-broken')].filter((e) => e.offsetParent !== null && !e.classList.contains('photo-file')).every((e) => { const r = e.getBoundingClientRect(); return r.left >= -0.5 && r.right <= document.documentElement.clientWidth + 0.5 }))
        const picks = await page.evaluate(() => [...document.querySelectorAll('.photo-pick')].map((e) => Math.round(e.getBoundingClientRect().height)))
        const ok = lc.length === 0 && small.length === 0 && inside && (await noHScroll(page)) && picks.every((h) => h >= 44)
        log(`${T} ${label}（文字 ${scale}%）：読める色・横スクロールなし・はみ出しなし・44px 以上`, ok, ok ? '' : JSON.stringify({ lc, small, inside, picks }))
        if (shotName && scale !== 150) await page.screenshot({ path: path.join(OUT, `photo-${shotName}-${scale}.png`), fullPage: true })
      }
      await page.evaluate(() => { document.documentElement.style.fontSize = '' })
    }

    await measure('写真なし', 'none')
    // キーボードで選ぶ欄に移れる（見えなくした入力欄が、Tab で選べる）
    await input.focus()
    log(`${T} 選ぶ欄に印を置ける・ラベルに枠が出る`, await page.evaluate(() => { const l = document.querySelector('.photo-pick'); return document.activeElement?.getAttribute('data-testid') === 'photo-file' && getComputedStyle(l).outlineStyle !== 'none' }))

    await input.setInputFiles({ name: 'large.jpg', mimeType: 'image/jpeg', buffer: await picture(page, 4000, 3000, true) })
    await page.locator('[data-testid="photo-preview"]').waitFor({ timeout: 15000 })
    await measure('プレビュー', 'preview')
    await page.getByRole('button', { name: 'この写真にする' }).click()
    const shown = page.locator('[data-testid="recipe-photo"]')
    await shown.waitFor({ timeout: 15000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="recipe-photo"]')?.naturalWidth > 0, null, { timeout: 8000 })
    const size = await shown.evaluate((i) => `${i.naturalWidth}x${i.naturalHeight}`)
    log(`${T} 本物のサーバーに付いて、1600x1200 で表示される`, size === '1600x1200', size)
    await measure('写真あり', 'added')

    await page.getByRole('button', { name: '写真を消す' }).click()
    await page.getByRole('group', { name: '写真を消す確認' }).waitFor()
    await measure('消す確認', 'confirm')
    await page.getByRole('group', { name: '写真を消す確認' }).getByRole('button', { name: 'やめる' }).click()

    await page.goto(`${WEB}/`)
    await page.locator('.card-photo').first().waitFor({ timeout: 8000 })
    await measure('一覧のカード', 'list')

    blockPhotos = true
    await page.goto(detail)
    await page.locator('[data-testid="photo-broken"]').waitFor({ timeout: 8000 })
    await measure('写真が読めないとき', 'broken')
    blockPhotos = false

    await page.goto(detail)
    await input.waitFor({ state: 'attached', timeout: 8000 })
    await input.setInputFiles({ name: 'x.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not a picture') })
    await page.getByText('この形式の写真は使えません（JPEG・PNG・WebP）').waitFor({ timeout: 8000 })
    await measure('失敗の帯', 'error')

    // 本文を読み切る前に返す返事を、大きい写真を送っている画面が読める（photo-design.md の 5 節の「早い返事」）。
    // 途中の転送を通さず、サーバーに直接送る。札切れだけでなく、同じ形の道（作者でない・ない・保存済みの送り直し）を全部
    const other = await register(API, 'photoother')
    const direct = await ctx.newPage()
    await direct.goto(`${API}/api/healthz`)
    const real = (await picture(direct, 800, 800, true)).toString('base64')
    const early = await direct.evaluate(async ({ mine, others, email, password, real }) => {
      const login = await (await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })).json()
      const bytes = Uint8Array.from(atob(real), (c) => c.charCodeAt(0))
      const send = async (id, token, key, data) => {
        const form = new FormData()
        form.append('file', new Blob([data], { type: 'image/jpeg' }), 'photo.jpg')
        try {
          const r = await fetch(`/api/recipes/${id}/photo`, { method: 'PUT', body: form, headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': key } })
          const body = await r.json().catch(() => null)
          return `${r.status} ${body?.code ?? (body?.photo ? 'photo' : '')}`
        } catch (e) {
          return '通信切れ'
        }
      }
      const doneKey = crypto.randomUUID()
      const first = await send(mine, login.accessToken, doneKey, bytes)
      const big = new Uint8Array(2 * 1024 * 1024)
      const cases = [
        ['札が使えない', '401 unauthorized', mine, 'expired'],
        ['他人のレシピ', '403 forbidden', others, login.accessToken],
        ['ないレシピ', '404 not_found', 999999, login.accessToken],
        ['保存済みの番号札の送り直し', '200 photo', mine, login.accessToken, doneKey],
      ]
      const out = [['1 回目の保存', first.startsWith('20') ? first : '201 か 200', first]]
      for (const [name, want, id, token, key] of cases) {
        const got = []
        for (let i = 0; i < 10; i++) got.push(await send(id, token, key ?? crypto.randomUUID(), big))
        out.push([name, want, [...new Set(got)].join(' / ')])
      }
      return out
    }, { mine: owner.recipe.id, others: other.recipe.id, email: owner.email, password: PASS, real })
    for (const [name, want, got] of early) log(`${T} 早い返事を読める：${name}（10 回）→ ${want}`, got === want, got)
    await direct.close()
    await ctx.close()
  } catch (e) {
    log(`${T} 実行`, false, String(e).slice(0, 400))
  }
}
