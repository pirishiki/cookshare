// 通しの確認（4-2）：画面だけでたどる通し 1 本。run.mjs が、暗い色のときに 1 回だけ呼ぶ。
// ほかの場面は、登録と下ごしらえを API で済ませて 1 つの機能の見た目を測る。ここは逆に、API を使わず、
// 2 人（作者 A・作る人 B）が、登録の画面から始めて、機能のつなぎ目を順にたどる：
//   A 登録 → 投稿 → ログアウト ／ B 登録 → 一覧から開く → アレンジ → 差分 → 😅 で記録 → マイ記録のリベンジ待ち →
//   リベンジ版を投稿 → 😋 → 物語 → ♡・コメント・フォロー ／ A ログイン → 届いたこと・コメント・フォロワーを見る → ログアウト
// 色に関係しない動きの確かめなので、明るい色ではくり返さない（見た目は、ほかの場面が 2 つの色で測る）。
// 登録は全体で 1 時間 20 人まで（api-design-limits.md の L4）。同じ回のほかの場面の登録と合わせて、上限の内に収める。
import fs from 'node:fs'
import path from 'node:path'

const PASS = 'Passw0rd-e2e-123'

export async function runFlowScenario({ browser, WEB, SCHEME, OUT, log, consoleErrors }) {
  fs.mkdirSync(OUT, { recursive: true })
  const T = `[${SCHEME}] 通し`
  const rand = Math.random().toString(36).slice(2, 8)
  const a = { email: `flowa-${rand}@example.com`, username: `flowa${rand}`, displayName: `作者${rand}` }
  const b = { email: `flowb-${rand}@example.com`, username: `flowb${rand}`, displayName: `作る人${rand}` }
  const parentTitle = `通しの肉じゃが${rand}`
  const arrangeTitle = `通しのアレンジ${rand}`
  const revengeTitle = `通しのリベンジ${rand}`
  const comment = `おいしそうです${rand}`

  const newPage = async () => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, colorScheme: SCHEME, deviceScaleFactor: 2, hasTouch: true, isMobile: true })
    const page = await ctx.newPage()
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`[${m.type()}] ${m.text()}`) })
    page.on('pageerror', (e) => consoleErrors.push('[pageerror] ' + e.message))
    return { ctx, page }
  }
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, `flow-${name}.png`), fullPage: true })
  // 1 歩ずつ名前を付けて動かす。失敗した歩で止め、そこから先は動かさない（前の歩が要るため）。止まった歩の名前と画面を残す
  let failed = false
  const step = async (name, page, fn) => {
    if (failed) return
    try {
      const detail = await fn()
      log(`${T} ${name}`, true, typeof detail === 'string' ? detail : undefined)
    } catch (e) {
      failed = true
      log(`${T} ${name}`, false, String(e).slice(0, 300))
      await shot(page, 'failed').catch(() => { /* 画面が閉じていたら撮れない */ })
    }
  }
  // スマホ幅のヘッダー：☰ を開いて、中のものを押す
  const menu = async (page, role, name) => {
    await page.getByRole('button', { name: 'メニュー', exact: true }).click()
    await page.locator('.menu').getByRole(role, { name }).click()
  }
  const registerUi = async (page, u) => {
    await page.goto(WEB + '/')
    await menu(page, 'link', '登録')
    await page.waitForURL(/\/register/, { timeout: 8000 })
    await page.getByLabel('メールアドレス').fill(u.email)
    await page.getByLabel('ユーザー名（半角英数字と _）').fill(u.username)
    await page.getByLabel('表示名').fill(u.displayName)
    await page.getByLabel('パスワード', { exact: true }).fill(PASS)
    await page.getByRole('button', { name: '登録する' }).click()
    // 登録できたら、そのままログインした状態で登録の画面を離れる（ヘッダーに「＋ 投稿」が出る）
    await page.waitForURL((u2) => !u2.pathname.startsWith('/register'), { timeout: 15000 })
    await page.getByRole('link', { name: '＋ 投稿' }).waitFor({ timeout: 8000 })
  }
  // ヘッダーの「ログイン」（ログインしていないときだけ出る）。詳細の「ログインするとコメントできます」と区別するため、ヘッダーの中だけで探す
  const loginLink = (page) => page.locator('.header-actions').getByRole('link', { name: 'ログイン', exact: true })
  const idOf = (page) => Number(new URL(page.url()).pathname.split('/')[2])

  const A = await newPage()
  const B = await newPage()
  let parentId = 0
  let revengeId = 0
  try {
    // ---- 作者 A：登録 → 投稿 → ログアウト
    await step('A：登録の画面から登録すると、ログインした状態になる', A.page, () => registerUi(A.page, a))
    await step('A：「＋ 投稿」から、材料と手順を書いて投稿すると、詳細が開く', A.page, async () => {
      await A.page.getByRole('link', { name: '＋ 投稿' }).click()
      await A.page.getByLabel('タイトル').fill(parentTitle)
      await A.page.getByLabel('材料 1 の名前').fill('じゃがいも')
      await A.page.getByLabel('材料 1 の量').fill('3 個')
      await A.page.getByLabel('手順 1', { exact: true }).fill('切って煮る')
      await A.page.getByRole('button', { name: '投稿する' }).click()
      await A.page.waitForURL(/\/recipes\/\d+$/, { timeout: 10000 })
      await A.page.getByRole('heading', { name: parentTitle }).waitFor({ timeout: 8000 })
      parentId = idOf(A.page)
      return A.page.url()
    })
    await step('A：ログアウトすると、ヘッダーが「ログイン」に変わる', A.page, async () => {
      await menu(A.page, 'button', 'ログアウト')
      await loginLink(A.page).waitFor({ timeout: 8000 })
    })

    // ---- 作る人 B：登録 → 一覧から開く → アレンジ → 差分
    await step('B：登録の画面から登録すると、ログインした状態になる', B.page, () => registerUi(B.page, b))
    await step('B：一覧に A のレシピが出ていて、押すと詳細が開く', B.page, async () => {
      await B.page.goto(WEB + '/')
      await B.page.locator('a.card', { hasText: parentTitle }).click()
      await B.page.waitForURL(new RegExp(`/recipes/${parentId}$`), { timeout: 8000 })
      await B.page.getByRole('heading', { name: parentTitle }).waitFor({ timeout: 8000 })
    })
    await step('B：「🌱 アレンジして作る」→ 投稿 → 詳細に「アレンジ元」が出る', B.page, async () => {
      await B.page.locator('a.btn-arrange').click()
      await B.page.getByText('アレンジして作ります').waitFor({ timeout: 8000 })
      await B.page.getByLabel('タイトル').fill(arrangeTitle)
      await B.page.getByLabel('材料 1 の量').fill('5 個')
      await B.page.getByRole('button', { name: '投稿する' }).click()
      await B.page.waitForURL(/\/recipes\/\d+$/, { timeout: 10000 })
      await B.page.getByText('アレンジ元').first().waitFor({ timeout: 8000 })
    })
    await step('B：「🔍 差分を見る」で、変えた量（5 個）が差分に出る', B.page, async () => {
      await B.page.locator('a.arrange-diff').click()
      await B.page.waitForURL(/\/recipes\/\d+\/diff$/, { timeout: 8000 })
      await B.page.getByText('5 個').first().waitFor({ timeout: 8000 })
      await shot(B.page, 'diff')
    })

    // ---- B：元のレシピを 😅 で記録 → マイ記録のリベンジ待ち → リベンジ版 → 😋 → 物語
    await step('B：元のレシピで「ちょっと失敗」→ 理由とメモ → 記録できる', B.page, async () => {
      await B.page.goto(`${WEB}/recipes/${parentId}`)
      await B.page.getByRole('button', { name: 'ちょっと失敗' }).click()
      await B.page.getByRole('button', { name: '水分' }).click()
      await B.page.getByLabel('自分だけのメモ').fill('水が多かった')
      await B.page.getByRole('button', { name: '記録する' }).click()
      await B.page.getByText('記録しました', { exact: true }).waitFor({ timeout: 8000 })
    })
    const waitingRow = B.page.locator('[data-testid^="mine-row-revenge-"]', { hasText: parentTitle })
    await step('B：メニューの「マイ記録」→ リベンジ待ちに、いまの失敗が出る', B.page, async () => {
      await menu(B.page, 'link', 'マイ記録')
      await B.page.waitForURL(/\/me(\?|$)/, { timeout: 8000 })
      await waitingRow.waitFor({ timeout: 8000 })
      await waitingRow.getByText('水が多かった').waitFor({ timeout: 8000 })
    })
    await step('B：「🔁 リベンジ版を作る」→ 投稿 → 詳細に「🔁 リベンジ版」の印', B.page, async () => {
      await waitingRow.locator('a.btn', { hasText: 'リベンジ版を作る' }).click()
      await B.page.locator('.kind-revenge').waitFor({ timeout: 8000 })
      await B.page.getByLabel('タイトル').fill(revengeTitle)
      await B.page.getByRole('button', { name: '投稿する' }).click()
      await B.page.waitForURL(/\/recipes\/\d+$/, { timeout: 10000 })
      await B.page.locator('[data-testid="kind-mark"]').waitFor({ timeout: 8000 })
      revengeId = idOf(B.page)
      return B.page.url()
    })
    await step('B：リベンジ版で「おいしかった」→ 成功の画面', B.page, async () => {
      await B.page.getByRole('button', { name: 'おいしかった' }).click()
      await B.page.locator('[data-testid="cook-result"][data-result="good"]').waitFor({ timeout: 8000 })
    })
    await step('B：マイ記録の「物語」に、失敗 → 成功 が 1 件出る', B.page, async () => {
      await menu(B.page, 'link', 'マイ記録')
      await B.page.getByRole('tab', { name: '物語' }).click()
      await B.page.locator('[data-testid^="mine-row-stories-"]').first().waitFor({ timeout: 8000 })
      const n = await B.page.locator('[data-testid^="mine-row-stories-"]').count()
      if (n !== 1) throw new Error(`物語の行が ${n} 件（期待 1 件）`)
      await shot(B.page, 'stories')
    })
    // 物語が成立した失敗は、リベンジ待ちに出ない（api-design-stage3.md の「リベンジ待ちの決まり」）
    await step('B：物語になったので、リベンジ待ちから、その失敗が消えている', B.page, async () => {
      // 開き直して、読み終わった印を待ってから数える：一覧の下の「先頭から読み直す」は、読めたときだけ出る（MineTabPanel.vue）。
      // B のリベンジ待ちはこの 1 件だけだったので、0 件の文も出る（読めずに 0 件に見える、を通さない）
      await B.page.goto(`${WEB}/me?tab=revenge`)
      await B.page.locator('[data-testid="mine-reload"]').locator('visible=true').first().waitFor({ timeout: 8000 })
      await B.page.getByText('リベンジ待ちはありません', { exact: true }).waitFor({ timeout: 8000 })
      const n = await waitingRow.count()
      if (n !== 0) throw new Error(`リベンジ待ちに ${n} 件残っている（期待 0 件）`)
    })

    // ---- B：元のレシピに ♡・コメント、作者をフォロー
    await step('B：元のレシピで ♡ を押すと、押した状態になる', B.page, async () => {
      await B.page.goto(`${WEB}/recipes/${parentId}`)
      const fav = B.page.locator('.mine-btn', { hasText: 'お気に入り' })
      await fav.click()
      await B.page.locator('.mine-btn[aria-pressed="true"]', { hasText: 'お気に入り' }).waitFor({ timeout: 8000 })
      await B.page.locator('.mine-btn[aria-pressed="true"]:not([aria-disabled="true"])', { hasText: 'お気に入り' }).waitFor({ timeout: 8000 })
    })
    await step('B：コメントを書くと、一覧に出る', B.page, async () => {
      await B.page.locator('[data-testid="comment-input"]').fill(comment)
      await B.page.locator('[data-testid="comment-submit"]').click()
      await B.page.locator('[data-testid^="comment-body-"]', { hasText: comment }).waitFor({ timeout: 8000 })
    })
    await step('B：作者の名前から、ユーザーの画面へ → フォローすると「✓ フォロー中」', B.page, async () => {
      await B.page.locator('a.author-link', { hasText: a.displayName }).first().click()
      await B.page.waitForURL(/\/users\/\d+$/, { timeout: 8000 })
      const follow = B.page.locator('button[aria-label="フォロー"]')
      await follow.click()
      await B.page.locator('button[aria-label="フォロー"][aria-pressed="true"]').waitFor({ timeout: 8000 })
      await B.page.getByText('✓ フォロー中').waitFor({ timeout: 8000 })
    })

    // ---- 作者 A：ログインし直して、届いたものを見る → ログアウト
    await step('A：ログインの画面からログインできる', A.page, async () => {
      await loginLink(A.page).click()
      await A.page.getByLabel('メールアドレス').fill(a.email)
      await A.page.getByLabel('パスワード', { exact: true }).fill(PASS)
      await A.page.getByRole('button', { name: 'ログイン' }).click()
      await A.page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 10000 })
      await A.page.getByRole('link', { name: '＋ 投稿' }).waitFor({ timeout: 8000 })
    })
    await step('A：自分のレシピに、B の失敗の理由・コメント・アレンジ（家系図）が届いている', A.page, async () => {
      await A.page.goto(`${WEB}/recipes/${parentId}`)
      await A.page.getByText('水分が気になった人 1 人').waitFor({ timeout: 8000 })
      await A.page.locator('[data-testid^="comment-body-"]', { hasText: comment }).waitFor({ timeout: 8000 })
      // 子は、B のアレンジとリベンジ版の 2 件。家系図は元をふくめて 3 件
      await A.page.getByRole('link', { name: '🌳 家系図（3 件）' }).waitFor({ timeout: 8000 })
      await shot(A.page, 'owner-detail')
    })
    await step('A：自分のユーザーの画面のフォロワーに、B が出る', A.page, async () => {
      await A.page.locator('a.author-link', { hasText: a.displayName }).first().click()
      await A.page.waitForURL(/\/users\/\d+$/, { timeout: 8000 })
      await A.page.locator(`a[href$="/followers"]`).click()
      await A.page.locator('.people-list a', { hasText: b.displayName }).waitFor({ timeout: 8000 })
    })
    await step('A：ログアウトすると、ヘッダーが「ログイン」に変わる（2 回目）', A.page, async () => {
      await menu(A.page, 'button', 'ログアウト')
      await loginLink(A.page).waitFor({ timeout: 8000 })
    })
    // ---- 2 件にならない：この通しで投稿した 3 つは、一覧にちょうど 1 件ずつ（ログインなしの A の画面で見る）
    await step('一覧に、投稿した 3 つ（元・アレンジ・リベンジ版）がちょうど 1 件ずつ', A.page, async () => {
      await A.page.goto(WEB + '/')
      await A.page.locator('a.card', { hasText: revengeTitle }).first().waitFor({ timeout: 8000 })
      const counts = []
      for (const t of [parentTitle, arrangeTitle, revengeTitle]) counts.push(await A.page.locator('a.card', { hasText: t }).count())
      if (counts.join(',') !== '1,1,1') throw new Error(`件数 ${counts.join(',')}（期待 1,1,1）`)
      return `リベンジ版 /recipes/${revengeId}`
    })
  } finally {
    await A.ctx.close()
    await B.ctx.close()
  }
}
