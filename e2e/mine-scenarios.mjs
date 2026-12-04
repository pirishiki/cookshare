// 通しの確認（4-2）：マイ記録（3-3）の見た目と、第 3 段階の画面の 1 周。scenarios.mjs の runScenarios が呼ぶ。
// 場面の本体は docs/screen-design-stage3.md の 6 節の SC105（作りたい・定番・マイ記録の 2 タブ・戻すの一言）と
// SC113（リベンジ待ち・物語・リベンジ版の入口）。サーバーの動きは Go のテスト、画面の動きは vitest で確かめ済みなので、
// ここは本物の Chrome でしか測れないもの（暗い色・360px・文字 100%／150%／200%・44px・コントラスト・色以外の印）を測る。
// 測りの道具（lowContrast など）は、scenarios.mjs から h で受け取る（こちらから import すると、2 つのファイルが輪になる）。

/**
 * h は runScenarios の中の道具と登場人物（api・createRecipe・newCtx・loginUi・shot・log・owner・maker など）。
 * 新しい人は登録しない（登録は全体で 1 時間 20 人まで。api-design-limits.md の L4）。
 * レシピを作る数も少なくする（1 人が 1 時間に作れる数の上限＝L3 は 30 件。この通しの 1 回で、owner は 26 件・maker は 25 件）。
 */
export async function runMineScenarios(h) {
  const { WEB, SCHEME, T, rand, log, shot, api, createRecipe, newCtx, loginUi, owner, maker, lowContrast, noHScroll, boxes, contrastFn } = h

  // 1 つの画面の、共通の測りもの（横スクロール・コントラスト・ボタンの高さ・行の中の素のリンクの高さ・入力欄の文字）
  // minLinks：その画面に出ているはずの、行の中の素のリンクの最低の数（0 個で空振りして通るのを防ぐ。行のない画面は 0）
  const measure = async (page, label, minLinks = 0) => {
    log(`${T} ${label}：360px で横スクロールなし`, await noHScroll(page))
    { const lc = await lowContrast(page); log(`${T} ${label}：文字のコントラスト 4.5 未満なし`, lc.length === 0, lc.join(' / ')) }
    const bs = await boxes(page)
    const smallBtn = bs.filter((b) => (b.tag === 'BUTTON' || b.tag === 'A' || b.tag === 'SUMMARY') && b.h < 44)
    log(`${T} ${label}：ボタン・全部のリンクの高さ 44px 以上`, smallBtn.length === 0, smallBtn.map((b) => `${b.text}:${b.h}`).join(', '))
    // boxes は全部のリンクを数える（2026-12-05 から）が、0 個のまま通らないよう、マイ記録の行の中の素のリンク（題・「差分を見る」）と、上の「お気に入りしたレシピ」は、数の下限（minLinks）つきで別にも測る
    const links = await page.evaluate(() => [...document.querySelectorAll('.mine-row a:not(.btn), .mine-favorites-link a')].filter((e) => e.offsetParent !== null).map((e) => ({ t: (e.innerText || '').trim().slice(0, 16), h: Math.round(e.getBoundingClientRect().height) })))
    const smallLink = links.filter((l) => l.h < 44)
    log(`${T} ${label}：行の中の素のリンク（題・差分を見る など ${links.length} 個。${minLinks} 個以上あるはず）の高さ 44px 以上`, links.length >= minLinks && smallLink.length === 0, smallLink.map((l) => `${l.t}:${l.h}`).join(', '))
    const smallFs = bs.filter((b) => (b.tag === 'INPUT' || b.tag === 'TEXTAREA') && b.fs < 16)
    log(`${T} ${label}：入力欄の文字 16px 以上`, smallFs.length === 0, smallFs.map((b) => `${b.text}:${b.fs}`).join(', '))
  }
  // 文字の大きさを変えたあと、描き直しが 2 回終わるのを待つ（決まった時間は待たない）
  const settle = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null)))))
  // 押した「作りたい」「定番にする」が、緑の塗りと、色以外（✓ の字がちょうど 1 つ・太字）でも分かるか。name はボタンの名前（aria-label）の一部
  // （2.2 節の項目「押したときの見た目」。見える文字は「✓ 作りたい」「✓ 定番」で、📌・⭐ や CSS の ✓ を重ねない）
  const pressedMark = (page, name) => page.evaluate((n) => [...document.querySelectorAll('.mine-btn[aria-pressed="true"]')].filter((b) => (b.getAttribute('aria-label') ?? '').includes(n)).map((b) => {
    const cs = getComputedStyle(b)
    const marks = (b.textContent.match(/[✓📌⭐♡♥]/gu) ?? []).length + (getComputedStyle(b, '::before').content.includes('✓') ? 1 : 0)
    return b.textContent.includes('✓') && marks === 1 && Number(cs.fontWeight) >= 600 && cs.backgroundColor === 'rgb(47, 125, 79)' && cs.color === 'rgb(255, 255, 255)'
  }), name)
  // 選んでいるタブが、色以外（太字と太い枠）でも分かるか。選んでいるタブはちょうど 1 つ
  const tabMark = (page, tab) => page.evaluate((t) => {
    const b = document.getElementById(`mine-tab-${t}`)
    if (!b) return 'タブがない'
    if (b.getAttribute('aria-selected') !== 'true') return '選ばれていない'
    const selected = document.querySelectorAll('[role="tab"][aria-selected="true"]').length
    if (selected !== 1) return `選んでいるタブが ${selected} 個`
    const cs = getComputedStyle(b)
    return Number(cs.fontWeight) >= 600 && parseFloat(cs.borderTopWidth) >= 2 ? 'ok' : `太字 ${cs.fontWeight}・枠 ${cs.borderTopWidth}`
  }, tab)
  // 「戻す」の一言は 8 秒で消える（mineText.ts の MINE_NOTE_MS）。測っている間に消えていたら、その場面を NG にしたうえで、
  // API で元に戻す（戻さないと、次の文字の大きさの回の準備がこわれて、関係のない確かめまで続けて落ちる）
  const restore = async (page, note, row, label, undoByApi) => {
    const clicked = await note.getByRole('button', { name: '戻す' }).click({ timeout: 3000 }).then(() => true, () => false)
    log(`${T} ${label}：「戻す」の一言が消える前（8 秒）に測り終えて、押せた`, clicked)
    if (!clicked) {
      const r = await undoByApi()
      if (r.status !== 204) throw new Error(`${label}：API で元に戻せなかった ${r.status}`)
      await page.reload()
    }
    // 押せたのに行が戻らなかったとき（戻すの失敗）も、NG にしたうえで API で元に戻す
    let back = await row.waitFor({ timeout: 8000 }).then(() => true, () => false)
    log(`${T} ${label}：「戻す」で行が戻る`, clicked && back)
    if (!back) {
      const r = await undoByApi()
      if (r.status !== 204) throw new Error(`${label}：API で元に戻せなかった ${r.status}`)
      await page.reload()
      back = await row.waitFor({ timeout: 8000 }).then(() => true, () => false)
      if (!back) throw new Error(`${label}：API で戻しても、行が出ない`)
    }
  }

  try {
    // ---- 準備（API）。番号札は場面ごとに別（同じ札の送り直しにしない）
    const must = (r, want, what) => { if (r.status !== want) throw new Error(`マイ記録の準備（${what}）: ${r.status} ${JSON.stringify(r.json)}`) }
    const cook = async (recipeId, body, n) => {
      const r = await api('POST', `/api/recipes/${recipeId}/cooks`, body, maker.token, { 'Idempotency-Key': `e2e-mine-${rand}-${n}` })
      must(r, 201, `記録 ${n}`)
      return r.json.cook.id
    }
    // maker が、失敗の記録 failId のリベンジ版を投稿し、そのリベンジ版に「おいしかった」を付ける（＝物語が 1 件できる）
    const story = async (parentId, failId, title, n) => {
      const p = (await api('GET', `/api/recipes/${parentId}`, null, maker.token)).json.recipe
      const v = await createRecipe(maker.token, title, { parentRecipeId: p.id, parentVersion: p.version, parentCopy: { ingredients: p.ingredients, steps: p.steps }, revengeOf: failId })
      await cook(v.id, { result: 'good' }, `${n}-good`)
      return v
    }
    // 題の上限（100 字）ちょうどの、切れ目のない長い英数字（折り返しを見る）
    const longTitle = `W${rand}` + 'w'.repeat(100 - 1 - rand.length)
    const wantLong = await createRecipe(owner.token, longTitle)
    const both = await createRecipe(owner.token, `だし巻き卵${rand}`) // 作りたいと定番の両方を付ける
    const waiting = await createRecipe(owner.token, `茶碗蒸し${rand}`) // リベンジ待ちの行（作りたいは付けない＝押していないボタン）
    const gone = await createRecipe(owner.token, `消える煮物${rand}`) // 失敗を記録したあとで、作者が消す
    const storyOf = await createRecipe(owner.token, `ぶり大根${rand}`) // ふつうの物語のもと
    must(await api('PUT', `/api/recipes/${wantLong.id}/want`, null, maker.token), 204, '作りたい（長い題）')
    must(await api('PUT', `/api/recipes/${both.id}/want`, null, maker.token), 204, '作りたい')
    must(await api('PUT', `/api/recipes/${both.id}/staple`, null, maker.token), 204, '定番')
    must(await api('PUT', `/api/recipes/${both.id}/favorite`, null, maker.token), 204, 'お気に入り')
    must(await api('PUT', `/api/users/${owner.id}/follow`, null, maker.token), 204, 'フォロー')
    const waitingCook = await cook(waiting.id, { result: 'fail', reasons: ['moisture', 'heat'], note: '水が多かった。' + 'longlonglonglonglonglonglonglonglonglonglong' }, 'waiting')
    // 物語は 3 件（SC110）：①ふつう ②元のレシピ R が消えた ③リベンジ版が消えた
    const revenge = await story(storyOf.id, await cook(storyOf.id, { result: 'fail', reasons: ['heat'], note: '火が強かった' }, 'story'), `ぶり大根リベンジ${rand}`, 'story')
    await story(gone.id, await cook(gone.id, { result: 'fail', reasons: ['taste'] }, 'gone-1'), `消える煮物リベンジ${rand}`, 'gone')
    // 物語になった失敗はリベンジ待ちに出ないので、消えるレシピに新しい失敗をもう 1 つ（リベンジ待ちの「削除されたレシピ」の行になる）
    await cook(gone.id, { result: 'fail', reasons: ['taste'] }, 'gone-2')
    must(await api('DELETE', `/api/recipes/${gone.id}`, null, owner.token), 204, '元のレシピを消す')
    const lostV = await story(both.id, await cook(both.id, { result: 'fail', reasons: ['other'] }, 'lost'), `だし巻き卵リベンジ${rand}`, 'lost')
    must(await api('DELETE', `/api/recipes/${lostV.id}`, null, maker.token), 204, 'リベンジ版を消す')

    for (const scale of ['100%', '150%', '200%']) {
      const tag = scale.replace('%', '')
      const big = async (page) => { if (scale !== '100%') await page.addStyleTag({ content: `html{font-size:${scale} !important}` }); await settle(page) }

      // ---- SC105：詳細の「📌 作りたい」・成功の画面の「⭐ 定番にする」・マイ記録の「作りたい」「自分の定番」・戻すの一言
      {
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await loginUi(page, maker.email)
          // 押していない「作りたい」
          await page.goto(`${WEB}/recipes/${waiting.id}`)
          await page.locator('.mine-btn[aria-pressed="false"]', { hasText: '作りたい' }).waitFor({ timeout: 8000 })
          await big(page)
          await measure(page, `SC105 文字 ${scale} 詳細（押していない「作りたい」）`)
          { const m = await pressedMark(page, '作りたい'); log(`${T} SC105 文字 ${scale}：押していない「作りたい」に ✓ は付かない（対）`, m.length === 0, JSON.stringify(m)) }
          // 押した「作りたい」（♡ も同じ部品なので、文字で「作りたい」のボタンを待つ）
          await page.goto(`${WEB}/recipes/${both.id}`)
          await page.locator('.mine-btn[aria-pressed="true"]', { hasText: '作りたい' }).waitFor({ timeout: 8000 })
          await big(page)
          await measure(page, `SC105 文字 ${scale} 詳細（押した「作りたい」）`)
          { const m = await pressedMark(page, '作りたい'); log(`${T} SC105 文字 ${scale}：押した「作りたい」は ✓ の字と太字でも分かる（色だけに頼らない）`, m.length === 1 && m.every(Boolean), JSON.stringify(m)) }
          await shot(page, `s15-sc105-want-${tag}`)
          // 「定番にする」は、成功の画面にだけ出る（SC95）。定番は準備で付けてあるので、押した状態で出る
          await page.getByRole('button', { name: 'おいしかった' }).click()
          await page.locator('.mine-staple .mine-btn[aria-pressed="true"]').waitFor({ timeout: 8000 })
          await measure(page, `SC105 文字 ${scale} 成功の画面（押した「定番にする」）`)
          { const m = await pressedMark(page, '定番にする'); log(`${T} SC105 文字 ${scale}：押した「定番にする」は ✓ の字と太字でも分かる（色だけに頼らない）`, m.length === 1 && m.every(Boolean), JSON.stringify(m)) }
          await shot(page, `s15-sc105-staple-${tag}`)

          // マイ記録の「作りたい」：長い題の折り返し・選んだタブの印
          await page.goto(`${WEB}/me?tab=wants`)
          const row = page.locator('[data-testid^="mine-row-wants-"]', { hasText: `だし巻き卵${rand}` })
          await row.waitFor({ timeout: 8000 })
          await big(page)
          await measure(page, `SC105 文字 ${scale} マイ記録「作りたい」（題の上限 100 字の長い英数字つき）`, 3)
          { const m = await tabMark(page, 'wants'); log(`${T} SC105 文字 ${scale}：選んだタブ「作りたい」は太字と太い枠でも分かる（色だけに頼らない）`, m === 'ok', m) }
          log(`${T} SC105 文字 ${scale}：「作りたい」の行は、準備した 2 件ちょうど`, (await page.locator('[data-testid^="mine-row-wants-"]').count()) === 2)
          const wrapped = await page.evaluate(() => {
            const el = [...document.querySelectorAll('[data-testid^="mine-title-wants-"]')].find((e) => e.textContent.includes('wwww'))
            if (!el) return '長い題の行がない'
            const r = el.getBoundingClientRect()
            const vw = document.documentElement.clientWidth
            // 画面の右端を越えず、2 行以上に折り返している（1 行の高さより高い）
            const line = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.5
            return r.right <= vw + 0.5 && r.height > line * 1.5 ? 'ok' : `right=${Math.round(r.right)} vw=${vw} h=${Math.round(r.height)} line=${Math.round(line)}`
          })
          log(`${T} SC105 文字 ${scale}：長い英数字の題が、画面の中で折り返される`, wrapped === 'ok', wrapped)
          await shot(page, `s15-sc105-wants-${tag}`)
          // 「外す」→「戻す」の一言 →「戻す」で行が戻る（次の文字の大きさでも同じ準備で測れるように戻す）
          await row.getByRole('button', { name: '外す' }).click()
          const note = page.locator('[data-testid^="mine-note-wants-"]').first()
          await note.waitFor({ timeout: 8000 })
          await measure(page, `SC105 文字 ${scale} 外したあとの「戻す」の一言`, 2)
          await restore(page, note, row, `SC105 文字 ${scale} 作りたい`, () => api('PUT', `/api/recipes/${both.id}/want`, null, maker.token))

          // マイ記録の「自分の定番」
          await page.goto(`${WEB}/me?tab=staples`)
          await page.locator('[data-testid^="mine-row-staples-"]').first().waitFor({ timeout: 8000 })
          await big(page)
          await measure(page, `SC105 文字 ${scale} マイ記録「自分の定番」`, 2)
          { const m = await tabMark(page, 'staples'); log(`${T} SC105 文字 ${scale}：選んだタブ「自分の定番」は太字と太い枠でも分かる（色だけに頼らない）`, m === 'ok', m) }
          log(`${T} SC105 文字 ${scale}：「自分の定番」の行は、準備した 1 件ちょうど`, (await page.locator('[data-testid^="mine-row-staples-"]').count()) === 1)
          await shot(page, `s15-sc105-staples-${tag}`)
        } catch (e) { log(`${T} SC105 文字 ${scale} 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }

      // ---- SC105 の続き：一覧の、ふだん出ない状態の見た目（0 件・読めない・続きの失敗・外すの結果が分からない）。
      //      サーバーの動きは Go のテストで確かめ済みなので、返事を差しかえて（page.route）見た目だけを測る（SC127 と同じやり方）
      {
        // 0 件：owner は「作りたい」を 1 つも付けていない
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await loginUi(page, owner.email)
          await page.goto(`${WEB}/me?tab=wants`)
          await page.getByText('まだ作りたいレシピはありません').waitFor({ timeout: 8000 })
          await big(page)
          await measure(page, `SC105 文字 ${scale} マイ記録「作りたい」が 0 件`, 1)
          await shot(page, `s15-sc105-empty-${tag}`)
        } catch (e) { log(`${T} SC105 文字 ${scale} 0 件 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }
      {
        const scenes = [
          { name: '読めないときの帯と「もう一度読む」', key: 'loadfail',
            route: (page) => page.route('**/api/me/wants*', (route) => route.abort()),
            act: async () => { /* 開くだけで出る */ },
            wait: (page) => page.getByRole('button', { name: 'もう一度読む' }) },
          { name: '続きの失敗の帯', key: 'morefail',
            // 1 ページ目は本物の 2 件に、続きがある印を足して返し、続きの読み込みを通信切れにする
            route: (page) => page.route('**/api/me/wants*', async (route) => {
              if (route.request().url().includes('before=')) return route.abort()
              const res = await route.fetch()
              const body = await res.json()
              return route.fulfill({ response: res, body: JSON.stringify({ ...body, nextBefore: '1764000000-1' }) })
            }),
            act: async (page) => { await page.locator('[data-testid="mine-more"]').locator('visible=true').click() },
            wait: (page) => page.getByText('つづきを読み込めませんでした') },
          { name: '「外す」の結果が分からないときの行の一言', key: 'unsure',
            route: (page) => page.route('**/api/recipes/*/want', (route) => (route.request().method() === 'DELETE' ? route.abort() : route.continue())),
            act: async (page) => { await page.locator('[data-testid^="mine-row-wants-"]', { hasText: `だし巻き卵${rand}` }).getByRole('button', { name: '外す' }).click() },
            wait: (page) => page.locator('.mine-row-msg', { hasText: '外せたか分かりません' }) },
        ]
        for (const sc of scenes) {
          const { ctx, page } = await newCtx(SCHEME)
          try {
            await loginUi(page, maker.email)
            await sc.route(page)
            await page.goto(`${WEB}/me?tab=wants`)
            if (sc.key !== 'loadfail') await page.locator('[data-testid^="mine-row-wants-"]').first().waitFor({ timeout: 8000 })
            await sc.act(page)
            await sc.wait(page).first().waitFor({ timeout: 8000 })
            await big(page)
            await measure(page, `SC105 文字 ${scale} ${sc.name}`, sc.key === 'loadfail' ? 1 : 3)
            await shot(page, `s15-sc105-${sc.key}-${tag}`)
          } catch (e) { log(`${T} SC105 文字 ${scale} ${sc.name} 実行`, false, String(e).slice(0, 300)) }
          await ctx.close()
        }
      }

      // ---- SC113：リベンジ待ち（普通の行・削除されたレシピの行）・「もう気にしない」の一言・物語の 3 つの行（SC110）・リベンジ版の入口
      {
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await loginUi(page, maker.email)
          // ?tab= なしで開くと「リベンジ待ち」（SC106）
          await page.goto(`${WEB}/me`)
          const row = page.locator('[data-testid^="mine-row-revenge-"]', { hasText: `茶碗蒸し${rand}` })
          await row.waitFor({ timeout: 8000 })
          await big(page)
          await measure(page, `SC113 文字 ${scale} マイ記録「リベンジ待ち」（長い英数字のメモ・削除されたレシピの行つき）`, 2)
          { const m = await tabMark(page, 'revenge'); log(`${T} SC113 文字 ${scale}：タブなしで開くと「リベンジ待ち」が選ばれ、太字と太い枠でも分かる`, m === 'ok', m) }
          // 押せない「🔁」は、理由が文字で見えていて、ボタンの説明（aria-describedby）がその文を指す
          const why = await page.evaluate(() => {
            const bs = document.querySelectorAll('.mine-row button[aria-disabled="true"][aria-describedby*="mine-why-"]')
            if (bs.length !== 1) return `押せない「🔁」が ${bs.length} 個（期待 1 個）`
            const pEl = document.getElementById(bs[0].getAttribute('aria-describedby').split(' ')[0])
            return pEl && pEl.offsetParent !== null ? pEl.textContent.trim() : '理由が見えない'
          })
          log(`${T} SC113 文字 ${scale}：押せない「🔁」は、理由が文字で分かる`, why === '元のレシピが削除されたため、リベンジ版は作れません', why)
          { const n = await page.locator('[data-testid^="mine-row-revenge-"]', { hasText: '削除されたレシピ' }).count(); log(`${T} SC113 文字 ${scale}：削除されたレシピの行は、ちょうど 1 件「削除されたレシピ」と出る`, n === 1, 'count=' + n) }
          await shot(page, `s16-sc113-revenge-${tag}`)
          // 「もう気にしない」→「戻す」の一言 →「戻す」で行が戻る
          await row.getByRole('button', { name: 'もう気にしない' }).click()
          const note = page.locator('[data-testid^="mine-note-revenge-"]').first()
          await note.waitFor({ timeout: 8000 })
          await measure(page, `SC113 文字 ${scale} 「もう気にしない」のあとの「戻す」の一言`, 1)
          await restore(page, note, row, `SC113 文字 ${scale} リベンジ待ち`, () => api('DELETE', `/api/cooks/${waitingCook}/dismiss`, null, maker.token))

          // 物語（SC110）：ふつうの行・元のレシピが消えた行・リベンジ版が消えた行
          await page.goto(`${WEB}/me?tab=stories`)
          await page.locator('[data-testid^="mine-row-stories-"]').first().waitFor({ timeout: 8000 })
          await big(page)
          await measure(page, `SC113 文字 ${scale} マイ記録「物語」（元のレシピが消えた行・リベンジ版が消えた行つき）`, 5)
          {
            const rows = await page.locator('[data-testid^="mine-row-stories-"]').count()
            const diff = await page.locator('[data-testid^="mine-row-stories-"]').getByRole('link', { name: '差分を見る' }).count()
            const lost = await page.locator('[data-testid^="mine-row-stories-"]', { hasText: 'リベンジ版は削除されました' }).count()
            const goneR = await page.locator('[data-testid^="mine-row-stories-"]', { hasText: '削除されたレシピ' }).count()
            log(`${T} SC113 文字 ${scale}：物語は 3 件（差分のリンク 2 つ・「リベンジ版は削除されました」1 つ・「削除されたレシピ」1 つ）`, rows === 3 && diff === 2 && lost === 1 && goneR === 1, `rows=${rows} diff=${diff} lost=${lost} goneR=${goneR}`)
          }
          await shot(page, `s16-sc113-stories-${tag}`)

          // リベンジ版の入口：行の「🔁 リベンジ版を作る」→ 投稿の画面に青紫の「🔁 リベンジ版」の印
          await page.goto(`${WEB}/me`)
          await row.waitFor({ timeout: 8000 })
          await row.locator('a.btn', { hasText: 'リベンジ版を作る' }).click()
          await page.waitForURL(/\/recipes\/new\?.*revenge=/, { timeout: 8000 })
          await page.locator('.kind-revenge').waitFor({ timeout: 8000 })
          await big(page)
          await measure(page, `SC113 文字 ${scale} リベンジ版の投稿の画面`)
          const cr = await page.evaluate(`(${contrastFn})('.kind-revenge')`)
          log(`${T} SC113 文字 ${scale}：青紫の「🔁 リベンジ版」の印のコントラスト 4.5 以上`, cr !== null && cr >= 4.5, 'ratio=' + cr)
          log(`${T} SC113 文字 ${scale}：リベンジ版の画面に、橙の「アレンジして作ります」の帯は出ない`, (await page.locator('.arrange-band').count()) === 0)
          await shot(page, `s16-sc113-new-${tag}`)
        } catch (e) { log(`${T} SC113 文字 ${scale} 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }

      // ---- S17：第 3 段階の画面の 1 周（S7・S8 は第 2 段階までの画面だけなので、ここで足す）。
      //      中身が出てから測る（読み込み中の空の画面を測って通ってしまうのを防ぐ）。編集の画面は、題が入るまで待つ
      {
        const seen = (sel) => (page) => page.locator(sel).first().waitFor({ timeout: 8000 }).then(() => true, () => false)
        const pages = [
          ['me-revenge', '/me?tab=revenge', seen('[data-testid^="mine-row-revenge-"]'), 2],
          ['me-staples', '/me?tab=staples', seen('[data-testid^="mine-row-staples-"]'), 2],
          ['me-wants', '/me?tab=wants', seen('[data-testid^="mine-row-wants-"]'), 3],
          ['me-stories', '/me?tab=stories', seen('[data-testid^="mine-row-stories-"]'), 5],
          ['me-favorites', '/me/favorites', seen('[data-testid^="mine-row-favorites-"]'), 1],
          ['user', `/users/${owner.id}`, seen('button[aria-label="フォロー"]')],
          ['followers', `/users/${owner.id}/followers`, seen('.people-list a')],
          ['following', `/users/${maker.id}/following`, seen('.people-list a')],
          ['edit', `/recipes/${revenge.id}/edit`, (page) => page.waitForFunction((t) => [...document.querySelectorAll('input')].some((i) => i.value === t), `ぶり大根リベンジ${rand}`, { timeout: 8000 }).then(() => true, () => false)],
        ]
        const { ctx, page } = await newCtx(SCHEME)
        try {
          await loginUi(page, maker.email)
          for (const [name, url, ready, minLinks = 0] of pages) {
            await page.goto(WEB + url)
            const shown = await ready(page)
            log(`${T} S17 文字 ${scale} ${name}: 中身が出た`, shown)
            if (!shown) continue
            await big(page)
            await shot(page, `s17-${tag}-${name}`)
            await measure(page, `S17 文字 ${scale} ${name}`, minLinks)
          }
        } catch (e) { log(`${T} S17 文字 ${scale} 実行`, false, String(e).slice(0, 300)) }
        await ctx.close()
      }
    }
  } catch (e) {
    log(`${T} マイ記録の準備`, false, String(e).slice(0, 300))
  }
}
