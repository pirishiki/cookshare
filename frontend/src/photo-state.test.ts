// 3-5 写真（画面）：状態と出来事（docs/photo-design.md の 5 節・5.1・5.4）。道具と「実装が守る名前の一覧」は src/testing/photoScenes.ts。
// 結果の全マス（5.2・5.3）は src/photo-matrix.test.ts。
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { raiseSignal } from './listSignal'
import { settle, click, controls, fireBeforeUnload } from './testing/harness'
import { MSG, isPhotoPut, isPhotoDelete, isDetailGet, json, type FakeRequest } from './testing/fakeApi'
import {
  T, TITLE, OLD_PHOTO, openPhoto, toPreview, toConfirm, press, button, preview, fileInput, confirmBox, photoImg, section, needSection, sectionAlert,
  sectionText, has, q, chooseFile, aFile, okBlob, objectUrls, assertNoPhotoMessage, urlOf, switchUser, type PhotoWorld,
} from './testing/photoScenes'

vi.setConfig({ testTimeout: 30000 })
afterEach(() => {
  vi.useRealTimers()
})
const doc = readFileSync(`${__dirname}/../../docs/photo-design.md`, 'utf8')
const flat = (s: string) => s.replace(/\s+/g, '')

// ---------------------------------------------------------------- 状態 × 押せる操作
const OPS = ['pick', 'send', 'cancel', 'remove', 'confirm', 'confirmCancel'] as const
type Op = (typeof OPS)[number]
const STATE_IDS = ['PS1', 'PS2', 'PS3', 'PS4', 'PS5', 'PS6a', 'PS6b', 'PS7', 'PS8', 'PS9'] as const
type StateId = (typeof STATE_IDS)[number]

/** 設計書の 5.1 の表：状態 → 押せる操作（欄が「—」で始まらないもの） */
function docOps(): Map<string, Set<Op>> {
  const out = new Map<string, Set<Op>>()
  for (const line of doc.split(/\r?\n/)) {
    if (!/^\| PS\d+[ab]? \|/.test(line)) continue
    const cells = line.slice(1, -1).split('|').map((c) => c.trim())
    if (cells.length !== 8) throw new Error(`欄が 8 つでない行：${line}`)
    out.set(cells[0], new Set(OPS.filter((_, i) => !cells[i + 2].startsWith('—'))))
  }
  return out
}

function screenOps(w: PhotoWorld): Set<Op> {
  const out = new Set<Op>()
  const s = section(w.ctx)
  if (!s) return out
  const box = confirmBox(w.ctx)
  if (fileInput(w.ctx)) out.add('pick')
  if ([T.use, T.resend, T.sending].some((n) => button(w.ctx, n))) out.add('send')
  if (button(w.ctx, T.remove)) out.add('remove')
  if (box && controls(box, new RegExp(`^(${T.confirm}|${T.deleting})$`)).length) out.add('confirm')
  for (const b of controls(s, T.cancel)) out.add(box?.contains(b) ? 'confirmCancel' : 'cancel')
  return out
}

const putFails = async (w: PhotoWorld, status: number, body: unknown) => {
  await toPreview(w)
  w.api.replyWith(isPhotoPut, status, body)
  press(w.ctx, T.use)
  await settle(10)
}
/** その状態まで進める。photo＝出ている写真があるか */
const REACH: Record<StateId, (w: PhotoWorld) => Promise<void>> = {
  PS1: async () => undefined,
  PS2: async (w) => {
    chooseFile(w.ctx)
    await settle(3)
  },
  PS3: toPreview,
  PS4: async (w) => {
    await toPreview(w)
    w.api.hold(isPhotoPut)
    press(w.ctx, T.use)
    await settle(4)
  },
  PS5: async (w) => {
    await toPreview(w)
    w.api.networkDown(isPhotoPut)
    press(w.ctx, T.use)
    await settle(10)
  },
  PS6a: (w) => putFails(w, 429, { code: 'rate_limited', detail: 'しばらくしてから' }),
  PS6b: (w) => putFails(w, 415, { code: 'unsupported_media_type', detail: 'JPEG・PNG・WebP の写真だけ付けられます' }),
  PS7: toConfirm,
  PS8: async (w) => {
    await toConfirm(w)
    w.api.hold(isPhotoDelete)
    press(w.ctx, T.confirm)
    await settle(4)
  },
  PS9: async (w) => {
    await toConfirm(w)
    w.api.networkDown(isPhotoDelete)
    press(w.ctx, T.confirm)
    await settle(10)
  },
}

describe('5.1 状態 × 押せる操作', () => {
  it('設計書の状態の行と、ここの状態が、同じ並び', () => {
    expect([...docOps().keys()]).toEqual([...STATE_IDS])
  })
  it.each(STATE_IDS)('%s：写真があるとき、押せる操作が表のとおり', async (id) => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    needSection(w.ctx)
    await REACH[id](w)
    expect([...screenOps(w)].sort()).toEqual([...docOps().get(id)!].sort())
  })
  it('PS1：写真がないときは「写真を消す」がない（表の「写真があるときだけ」）。選ぶ欄の名前は「足す」と「替える」', async () => {
    const none = await openPhoto()
    expect([...screenOps(none)]).toEqual(['pick'])
    expect(sectionText(none.ctx)).toContain(flat(T.add))
    expect(sectionText(none.ctx)).not.toContain(flat(T.replace))
    none.ctx.dispose()
    const some = await openPhoto({ photo: OLD_PHOTO })
    expect(sectionText(some.ctx)).toContain(flat(T.replace))
  })
  it('状態の文（準備中・送っている・消している）と、確認の文、選び直しの名前', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    await REACH.PS2(w)
    expect(sectionText(w.ctx)).toContain(flat(T.preparing))
    w.held.finish()
    await settle(4)
    expect(sectionText(w.ctx)).toContain(T.reselect)
    press(w.ctx, T.cancel)
    await settle(2)
    await toConfirm(w)
    expect(flat(confirmBox(w.ctx)!.parentElement!.textContent ?? '')).toContain(flat(T.deleteQuestion))
  })
  it('PS4・PS8 の 2 回目の押下は、何も送らない', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    await toPreview(w)
    const put = w.api.hold(isPhotoPut, { times: 2 })
    press(w.ctx, T.use)
    await settle(3)
    press(w.ctx, T.sending)
    await settle(3)
    expect(put.pending).toBe(1)
    expect(w.api.calls.filter(isPhotoPut)).toHaveLength(1)
    w.ctx.dispose()
    const d = await openPhoto({ photo: OLD_PHOTO })
    await toConfirm(d)
    const del = d.api.hold(isPhotoDelete, { times: 2 })
    press(d.ctx, T.confirm)
    await settle(3)
    press(d.ctx, T.deleting)
    click(controls(confirmBox(d.ctx)!, T.cancel)[0])
    await settle(3)
    expect(del.pending).toBe(1)
    expect(d.api.calls.filter(isPhotoDelete)).toHaveLength(1)
    expect(confirmBox(d.ctx), '消している間は閉じない').not.toBeNull()
  })
  it('PS3 の「やめる」・PS7 の「やめる」と Esc は、PS1 に戻る（何も送らない）', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    await toPreview(w)
    press(w.ctx, T.cancel)
    await settle(3)
    expect(preview(w.ctx)).toBeNull()
    await toConfirm(w)
    click(controls(confirmBox(w.ctx)!, T.cancel)[0])
    await settle(3)
    expect(confirmBox(w.ctx)).toBeNull()
    await toConfirm(w)
    confirmBox(w.ctx)!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await settle(3)
    expect(confirmBox(w.ctx)).toBeNull()
    expect(w.api.calls.filter((r) => isPhotoPut(r) || isPhotoDelete(r))).toHaveLength(0)
  })
  it('選び直すと、番号札が新しくなる（断られたあと・分からないあと）', async () => {
    const w = await openPhoto()
    await REACH.PS5(w)
    const first = w.api.calls.filter(isPhotoPut)[0].headers['idempotency-key']
    await toPreview(w)
    w.api.clearCalls()
    press(w.ctx, T.use)
    await settle(10)
    expect(w.api.calls.filter(isPhotoPut)[0].headers['idempotency-key']).not.toBe(first)
  })
})

describe('送る中身・通信の部品', () => {
  it('FormData の欄 file の 1 つだけ。Content-Type は付けない。送るのは縮めたあとの物', async () => {
    const w = await openPhoto()
    await toPreview(w)
    w.api.clearCalls()
    press(w.ctx, T.use)
    await settle(10)
    const sent = w.api.calls.filter(isPhotoPut)[0]
    expect(sent.path).toBe(`/api/recipes/${w.r1.id}/photo`)
    expect(sent.headers['content-type']).toBeUndefined()
    expect(sent.headers['authorization']).toMatch(/^Bearer /)
    expect([...sent.form!.keys()]).toEqual(['file'])
    expect(await (sent.form!.get('file') as File).text()).toBe('small')
    expect(w.held.files.map((f) => f.name), '準備には、選んだファイルを渡す').toEqual(['a.jpg'])
  })
  it('札が切れていたら、取り直して、同じ番号札・同じ写真で 1 回だけやり直す', async () => {
    const w = await openPhoto()
    await toPreview(w)
    w.api.expireAccessTokens()
    w.api.clearCalls()
    press(w.ctx, T.use)
    await settle(12)
    const puts = w.api.calls.filter(isPhotoPut)
    expect(puts).toHaveLength(2)
    expect(puts[1].headers['idempotency-key']).toBe(puts[0].headers['idempotency-key'])
    expect(await (puts[1].form!.get('file') as File).text()).toBe('small')
    expect(has(w.ctx, T.added)).toBe(true)
  })
  it('写真の PUT は、31 秒では時間切れにせず、100 秒で「分かりません」にする', async () => {
    const w = await openPhoto()
    await toPreview(w)
    w.api.hangUntilTimeout(isPhotoPut)
    vi.useFakeTimers()
    press(w.ctx, T.use)
    await vi.advanceTimersByTimeAsync(31_000)
    await settle(4)
    expect(button(w.ctx, T.sending), '31 秒では、まだ送っている').not.toBeNull()
    await vi.advanceTimersByTimeAsync(68_000)
    await settle(4)
    expect(button(w.ctx, T.sending), '99 秒でも、まだ送っている').not.toBeNull()
    await vi.advanceTimersByTimeAsync(2_000)
    await settle(6)
    expect(sectionAlert(w.ctx)).toContain(T.putUnsure)
  })
  it('消す（DELETE）の時間切れは、今までどおり 30 秒', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    await toConfirm(w)
    w.api.hangUntilTimeout(isPhotoDelete)
    vi.useFakeTimers()
    press(w.ctx, T.confirm)
    await vi.advanceTimersByTimeAsync(31_000)
    await settle(6)
    expect(sectionAlert(w.ctx)).toContain(T.delUnsure)
  })
})

// ---------------------------------------------------------------- どの状態にも当てはまる出来事
const PE_IDS = ['PE1', 'PE2', 'PE3', 'PE4', 'PE5', 'PE6', 'PE7', 'PE8', 'PE9']
const PP_IDS = ['PP1', 'PP2', 'PP3', 'PP4', 'PP5']
const PG_IDS = ['PG1', 'PG2', 'PG3', 'PG4', 'PG5', 'PG6']
const ids = (re: RegExp) => doc.split(/\r?\n/).flatMap((l) => re.exec(l)?.[1] ?? [])

describe('5.1・5.4 の出来事の番号', () => {
  it('設計書の PE・PP・PG の番号が、ここで確かめる番号と同じ（行が増えたら落ちる）', () => {
    expect(ids(/^\| (PE\d+) \|/)).toEqual(PE_IDS)
    expect(ids(/^\| (PP\d+) \|/)).toEqual(PP_IDS)
    expect(ids(/^\| (PG\d+) \|/)).toEqual(PG_IDS)
  })

  it('PE1：何も選ばずに閉じても、状態は変わらない（PS1・PS3）', async () => {
    const w = await openPhoto()
    chooseFile(w.ctx, null)
    await settle(3)
    expect(w.held.pending).toBe(0)
    await toPreview(w)
    chooseFile(w.ctx, null)
    await settle(3)
    expect(preview(w.ctx)).not.toBeNull()
    expect(w.held.pending).toBe(0)
  })
  it('PE2：選ぶたびに入力欄の値を空に戻す（同じファイルの 2 回目も反応する）', async () => {
    const w = await openPhoto()
    expect(chooseFile(w.ctx, aFile())).toContain('')
  })
  it('PE3：選んだ写真があって離れても、確認を出さずに移り、プレビューの URL を解放する', async () => {
    const w = await openPhoto()
    await toPreview(w)
    expect(objectUrls.made).toHaveLength(1)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    expect(w.ctx.pathname()).toBe(urlOf(w.r2))
    expect(preview(w.ctx)).toBeNull()
    expect(objectUrls.revoked).toEqual(objectUrls.made)
  })
  it('PE3：選び直し・やめる・成功でも、要らなくなった URL を解放する', async () => {
    const w = await openPhoto()
    await toPreview(w)
    await toPreview(w) // 選び直し
    expect(objectUrls.revoked).toEqual(objectUrls.made.slice(0, 1))
    press(w.ctx, T.cancel)
    await settle(3)
    await toPreview(w)
    press(w.ctx, T.use)
    await settle(10)
    expect(objectUrls.revoked.sort()).toEqual([...objectUrls.made].sort())
  })
  it('PE4：送っている間に離れて戻ると PS1。前の送信が成功すれば、写真が新しくなる', async () => {
    const w = await openPhoto()
    await toPreview(w)
    const gate = w.api.hold(isPhotoPut)
    press(w.ctx, T.use)
    await settle(3)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    await w.ctx.router.push(urlOf(w.r1))
    await settle(8)
    expect(preview(w.ctx)).toBeNull()
    expect(fileInput(w.ctx)).not.toBeNull()
    expect(photoImg(w.ctx)).toBeNull()
    gate.release()
    await settle(12)
    expect(photoImg(w.ctx)?.getAttribute('src')).toBe((w.r1.photo as { url: string }).url)
    assertNoPhotoMessage(w.ctx, '離れたあとの成功')
  })
  it('PE5：人が変わると、選んだ写真を捨てる。作者でない人には欄を出さない。作者が戻っても PS1', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    await toPreview(w)
    await switchUser(w.ctx, w.other, urlOf(w.r1))
    await settle(8)
    expect(section(w.ctx)).toBeNull()
    expect(preview(w.ctx)).toBeNull()
    expect(photoImg(w.ctx)?.getAttribute('src'), '写真は、だれにでも見える').toBe(OLD_PHOTO.url)
    await switchUser(w.ctx, w.owner, urlOf(w.r1))
    await settle(8)
    expect(preview(w.ctx)).toBeNull()
    expect(fileInput(w.ctx)).not.toBeNull()
  })
  it('PE6：削除の合図が来ると、詳細が読み直されて「見つかりませんでした」になる', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    await toPreview(w)
    w.api.recipes.splice(w.api.recipes.indexOf(w.r1), 1)
    w.cs.gone.ids.push(w.r1.id)
    w.cs.gone.n++
    await settle(10)
    expect(w.ctx.text()).toContain('このレシピは見つかりませんでした')
    expect(section(w.ctx)).toBeNull()
  })
  it('PE7：写真が読めないときは代わりの文字。URL が変わったら、元に戻す', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    photoImg(w.ctx)!.dispatchEvent(new Event('error'))
    await settle(3)
    expect(photoImg(w.ctx)).toBeNull()
    expect(q(w.ctx, 'photo-broken')?.textContent).toContain(T.broken)
    await toPreview(w)
    press(w.ctx, T.use)
    await settle(12)
    expect(q(w.ctx, 'photo-broken')).toBeNull()
    expect(photoImg(w.ctx)?.getAttribute('src')).toBe((w.r1.photo as { url: string }).url)
  })
  it('PE8：付けたあと・消したあと、印は「ファイルを選ぶ欄」へ移る', async () => {
    const w = await openPhoto()
    await toPreview(w)
    const use = button(w.ctx, T.use)!
    use.focus()
    use.click()
    await settle(12)
    expect(document.activeElement).toBe(fileInput(w.ctx))
    await toConfirm(w)
    const yes = controls(confirmBox(w.ctx)!, T.confirm)[0]
    yes.focus()
    yes.click()
    await settle(12)
    expect(document.activeElement).toBe(fileInput(w.ctx))
  })
  it('PE8：準備ができたら、印は「やめる」に残さず「この写真にする」へ（そのまま Enter で写真が捨てられない）。見える説明も出す', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    fileInput(w.ctx)!.focus()
    chooseFile(w.ctx)
    await settle(3)
    expect(document.activeElement, '前提：準備中は「やめる」にある').toBe(button(w.ctx, T.cancel))
    w.held.finish()
    await settle(5)
    expect(document.activeElement).toBe(button(w.ctx, T.use))
    expect(sectionText(w.ctx)).toContain(flat('選んだ写真（まだ付けていません）'))
  })
  it('PE8：待っている間に別の所へ印を移していたら、奪わない', async () => {
    const w = await openPhoto()
    await toPreview(w)
    const gate = w.api.hold(isPhotoPut)
    const use = button(w.ctx, T.use)!
    use.focus()
    use.click()
    await settle(3)
    const link = w.ctx.container.querySelector('a')!
    link.focus()
    link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    gate.release()
    await settle(12)
    expect(document.activeElement).toBe(link)
  })
  it.each(['PS4', 'PS8'] as const)('PE9：%s でタブを閉じる・再読み込みをしても、確認を出さない', async (id) => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    await REACH[id](w)
    expect(button(w.ctx, id === 'PS4' ? T.sending : T.deleting), '前提：送っている').not.toBeNull()
    expect(fireBeforeUnload()).toBe(false)
  })
})

describe('準備の結果（PP）', () => {
  it('PP1：できたら、プレビューを出す。番号札は送るときに付く', async () => {
    const w = await openPhoto()
    await toPreview(w)
    expect(preview(w.ctx)!.getAttribute('src')).toBe(objectUrls.made[0])
    expect(button(w.ctx, T.use)).not.toBeNull()
  })
  it.each([
    ['PP2', 'unreadable', T.unreadable],
    ['PP3', 'tooLarge', T.tooLarge],
    ['PP4', 'other', T.prepareFail],
  ] as const)('%s（%s）：PS1 に戻り、理由を出す。送らない', async (_id, reason, text) => {
    const w = await openPhoto()
    chooseFile(w.ctx)
    await settle(2)
    w.held.finish({ ok: false, reason })
    await settle(4)
    expect(sectionAlert(w.ctx)).toContain(flat(text))
    expect(preview(w.ctx)).toBeNull()
    expect(fileInput(w.ctx)).not.toBeNull()
    expect(w.api.calls.filter(isPhotoPut)).toHaveLength(0)
  })
  it('PP4：準備の部品が例外を投げても、押しても何も起きない形にしない', async () => {
    const w = await openPhoto()
    // 投げる部品を渡して開き直す
    w.ctx.dispose()
    const { mountAt } = await import('./testing/harness')
    const ctx = await mountAt(urlOf(w.r1), { api: w.api, user: w.owner, preparePhoto: () => Promise.reject(new Error('boom')) })
    await settle(6)
    chooseFile(ctx)
    await settle(6)
    expect(sectionAlert(ctx)).toContain(flat(T.prepareFail))
    expect(fileInput(ctx)).not.toBeNull()
  })
  it('準備に失敗したあと、もう一度選ぶと、前の理由は消える', async () => {
    const w = await openPhoto()
    chooseFile(w.ctx)
    await settle(2)
    w.held.finish({ ok: false, reason: 'unreadable' })
    await settle(4)
    await toPreview(w)
    expect(sectionAlert(w.ctx)).toBe('')
  })
  it.each(['やめる', '離れる', '人が変わる'])('PP5：%s のあとに届いた準備の結果は、成功も失敗も捨てる', async (how) => {
    for (const result of [okBlob(), { ok: false as const, reason: 'unreadable' as const }]) {
      const w = await openPhoto()
      chooseFile(w.ctx)
      await settle(3)
      if (how === 'やめる') press(w.ctx, T.cancel)
      else if (how === '離れる') await w.ctx.router.push(urlOf(w.r2))
      else await switchUser(w.ctx, w.other, urlOf(w.r1))
      await settle(8)
      w.held.finish(result)
      await settle(6)
      expect(preview(w.ctx), how).toBeNull()
      expect(has(w.ctx, T.unreadable), how).toBe(false)
      expect(objectUrls.made, `${how}：捨てる結果の URL を作らない`).toHaveLength(0)
      w.ctx.dispose()
    }
  })
})

describe('5.4 写真だけの読み直し（PG）', () => {
  const isReread = (id: number) => (r: FakeRequest) => isDetailGet(id)(r) && !r.headers['authorization']
  const succeed = async (w: PhotoWorld) => {
    await toPreview(w)
    press(w.ctx, T.use)
    await settle(12)
  }
  it('PG1：読めたら写真だけ入れ替える。選んでいる写真・欄の状態は変えない（分からないあと）', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    await toPreview(w)
    w.api.lostReply(isPhotoPut) // サーバーには保存された
    press(w.ctx, T.use)
    await settle(12)
    expect(photoImg(w.ctx)?.getAttribute('src'), '読み直しで、新しい写真になる').toBe((w.r1.photo as { url: string }).url)
    expect(photoImg(w.ctx)?.getAttribute('src')).not.toBe(OLD_PHOTO.url)
    expect(preview(w.ctx)).not.toBeNull()
    expect(button(w.ctx, T.resend)).not.toBeNull()
    expect(sectionAlert(w.ctx)).toContain(T.putUnsure)
  })
  it('PG2：あとの成功より前に出した読み直しは、遅れて届いても捨てる', async () => {
    const w = await openPhoto()
    const rereads = w.api.hold(isReread(w.r1.id), { times: 2 })
    await succeed(w)
    expect(rereads.pending, '前提：1 本目の読み直しが止まっている').toBe(1)
    await toConfirm(w)
    press(w.ctx, T.confirm)
    await settle(12)
    expect(rereads.pending, '前提：2 本目も止まっている').toBe(2)
    rereads.releaseLast() // 新しいほう（写真なし）が先に届く
    await settle(8)
    rereads.releaseMapped((body) => ({ ...body, recipe: { ...body.recipe, photo: OLD_PHOTO } })) // 古いほうが、古い写真つきで遅れて届く
    await settle(8)
    expect(photoImg(w.ctx)).toBeNull()
  })
  it('PG3：別のレシピへ移ったあとに届いた読み直しは、移った先に混ぜない', async () => {
    const w = await openPhoto()
    const reread = w.api.hold(isReread(w.r1.id))
    await succeed(w)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(6)
    reread.release()
    await settle(8)
    expect(photoImg(w.ctx)).toBeNull()
    expect(w.ctx.text()).toContain('卵焼き')
  })
  it('PG4：読み直しが 404 なら、削除の合図で「見つかりませんでした」になる', async () => {
    const w = await openPhoto()
    w.api.replyError(isReread(w.r1.id), 404, 'not_found', MSG.notFound)
    await toPreview(w)
    w.api.intercept(isPhotoPut, async (_r, next) => {
      const res = await next()
      w.api.recipes.splice(w.api.recipes.indexOf(w.r1), 1)
      return res
    })
    press(w.ctx, T.use)
    await settle(14)
    expect(w.ctx.text()).toContain('このレシピは見つかりませんでした')
  })
  it('PG5：読み直しのほかの失敗は、今の表示のまま（帯を出さない）', async () => {
    const w = await openPhoto()
    w.api.networkDown(isReread(w.r1.id))
    await succeed(w)
    expect(photoImg(w.ctx)?.getAttribute('src'), '成功の返事の写真は出ている').toBe((w.r1.photo as { url: string }).url)
    expect(sectionAlert(w.ctx)).toBe('')
    expect(w.ctx.text()).toContain(TITLE)
  })
})

describe('5.4 一覧のカードの写真（PG6）', () => {
  const NEW = { url: '/photos/later.jpg', width: 1600, height: 1200 }
  const isMore = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/recipes' && r.query.before !== undefined
  const cardOf = (w: PhotoWorld, id: number) => w.ctx.container.querySelector(`.cards a[href="/recipes/${id}"]`)
  /** 肉じゃがが 2 ページ目になるようにして、写真を送っている途中で一覧へ移る */
  async function sendThenList() {
    const w = await openPhoto({ photo: OLD_PHOTO })
    for (let i = 0; i < 25; i++) w.api.seedRecipe({ author: w.other, title: `新しい料理 ${i}` })
    await toPreview(w)
    const put = w.api.hold(isPhotoPut)
    press(w.ctx, T.use)
    await settle(3)
    await w.ctx.router.push('/')
    await settle(8)
    expect(cardOf(w, w.r1.id), '前提：肉じゃがは 1 ページ目にない').toBeNull()
    return { w, put }
  }
  const finishPut = (w: PhotoWorld, put: ReturnType<PhotoWorld['api']['hold']>) => {
    w.r1.photo = NEW
    put.respond(200, { photo: NEW })
  }
  const bandText = (w: PhotoWorld) => w.ctx.container.querySelector('.banner-button')?.textContent ?? ''

  it('読み進めて出ているカードは、そのレシピの写真だけを直す（帯は出さない・並びは変えない）', async () => {
    const { w, put } = await sendThenList()
    click(w.ctx.get('さらに読み込む'))
    await settle(8)
    expect(cardOf(w, w.r1.id)?.querySelector('img')?.getAttribute('src'), '前提：古い写真で出ている').toBe(OLD_PHOTO.url)
    const before = w.ctx.container.querySelectorAll('.cards li').length
    finishPut(w, put)
    await settle(14)
    expect(cardOf(w, w.r1.id)?.querySelector('img')?.getAttribute('src')).toBe(NEW.url)
    expect(w.ctx.container.querySelectorAll('.cards li')).toHaveLength(before)
    expect(bandText(w)).toBe('')
  })
  it('続きを待っている間に写真が変わり、続きに古い写真が入っていても、直す', async () => {
    const { w, put } = await sendThenList()
    const more = w.api.hold(isMore)
    click(w.ctx.get('さらに読み込む'))
    await settle(4)
    expect(more.pending, '前提：続きが止まっている').toBe(1)
    finishPut(w, put)
    await settle(10)
    more.releaseMapped((body) => ({ ...body, items: body.items.map((x: { id: number }) => (x.id === w.r1.id ? { ...x, photo: OLD_PHOTO } : x)) }))
    await settle(14)
    expect(cardOf(w, w.r1.id)?.querySelector('img')?.getAttribute('src')).toBe(NEW.url)
  })

  const srcOf = (w: PhotoWorld) => cardOf(w, w.r1.id)?.querySelector('img')?.getAttribute('src')

  /** 肉じゃがは 1 ページ目のまま（先頭の取り直しにも入る）で、写真を送っている途中で一覧へ移る */
  async function sendThenListFirstPage(query: string) {
    const w = await openPhoto({ photo: OLD_PHOTO, older: 25 })
    await toPreview(w)
    const put = w.api.hold(isPhotoPut)
    press(w.ctx, T.use)
    await settle(3)
    await w.ctx.router.push(`/${query}`)
    await settle(8)
    expect(srcOf(w), '前提：肉じゃがは 1 ページ目に、古い写真で出ている').toBe(OLD_PHOTO.url)
    return { w, put }
  }
  const heads = (w: PhotoWorld) => w.api.calls.filter((r) => r.method === 'GET' && r.path === '/api/recipes' && r.query.before === undefined).length
  const SORT_QUERIES =[['新しい順', ''], ['更新順', '?sort=updated'], ['アレンジが多い順', '?sort=arranged']] as const

  describe.each(SORT_QUERIES)('%s：対象が 1 ページ目にあっても、写真だけの変化では帯を出さない', (_name, query) => {
    it('続きを読んだあとに、成功が届く', async () => {
      const { w, put } = await sendThenListFirstPage(query)
      click(w.ctx.get('さらに読み込む'))
      await settle(8)
      finishPut(w, put)
      await settle(14)
      expect(srcOf(w)).toBe(NEW.url)
      expect(bandText(w)).toBe('')
    })
    it('続きを待っている間に、成功が届く', async () => {
      const { w, put } = await sendThenListFirstPage(query)
      const more = w.api.hold(isMore)
      click(w.ctx.get('さらに読み込む'))
      await settle(4)
      expect(more.pending, '前提：続きが止まっている').toBe(1)
      const before = heads(w)
      finishPut(w, put)
      await settle(10)
      // 「帯が出ない」の対：先頭の取り直し（帯を出すかを決める比べ）が、実際に走っている
      expect(heads(w), '前提：成功のあとに先頭を取り直した').toBeGreaterThan(before)
      more.release()
      await settle(14)
      expect(srcOf(w)).toBe(NEW.url)
      expect(bandText(w)).toBe('')
    })
  })

  it.each(SORT_QUERIES.slice(0, 2))('%s：写真のほかにタイトルも変わっていれば、帯を出す', async (_name, query) => {
    const { w, put } = await sendThenListFirstPage(query)
    click(w.ctx.get('さらに読み込む'))
    await settle(8)
    w.r1.title = '肉じゃが（直した）'
    finishPut(w, put)
    await settle(14)
    expect(bandText(w)).toContain('先頭から読み直す')
  })

  it.each(SORT_QUERIES.slice(0, 2))('%s：続きを待っている間でも、タイトルも変わっていれば帯を出す', async (_name, query) => {
    const { w, put } = await sendThenListFirstPage(query)
    const more = w.api.hold(isMore)
    click(w.ctx.get('さらに読み込む'))
    await settle(4)
    expect(more.pending, '前提：続きが止まっている').toBe(1)
    w.r1.title = '肉じゃが（直した）'
    finishPut(w, put)
    await settle(10)
    more.release()
    await settle(14)
    expect(bandText(w)).toContain('先頭から読み直す')
  })

  // ---- 時間切れのあとで、サーバーが済ませる（帯を出さない代わりに、少しあとにも写真を読み直す） ----
  const OPS_LATE = [
    ['付ける・替える', 100_001, NEW as unknown],
    ['消す', 30_001, null as unknown],
  ] as const
  /** 送って返事が来ないまま、place の画面で時間切れにする。サーバーはまだ何もしていない */
  async function timedOutPhoto(op: string, waitMs: number, place: 'list' | 'detail') {
    const w = await openPhoto({ photo: OLD_PHOTO, older: 25 })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    if (op === '消す') await toConfirm(w)
    else await toPreview(w)
    // 画面が時間切れであきらめるまで返事を返さない（hold は時間切れの中止を受けないので使わない）
    w.api.hangUntilTimeout(op === '消す' ? isPhotoDelete : isPhotoPut)
    press(w.ctx, op === '消す' ? T.confirm : T.use)
    await settle(3)
    if (place === 'list') {
      await w.ctx.router.push('/')
      await settle(8)
      click(w.ctx.get('さらに読み込む'))
      await settle(8)
    }
    await vi.advanceTimersByTimeAsync(waitMs)
    await settle(10)
    const unsure = op === '消す' ? [T.delUnsure, T.delUnsureLeft] : [T.putUnsure, T.putUnsureLeft]
    expect(has(w.ctx, unsure[place === 'list' ? 1 : 0]), '前提：時間切れが起きて「分かりません」が出た').toBe(true)
    const shown = () => (place === 'list' ? (srcOf(w) ?? null) : (photoImg(w.ctx)?.getAttribute('src') ?? null))
    expect(shown(), '前提：時間切れの時点では、まだ古い写真').toBe(OLD_PHOTO.url)
    return { w, shown }
  }

  describe.each(OPS_LATE)('%s が時間切れのあとで済む', (op, waitMs, after) => {
    it.each([
      ['一覧（読み進めた）', 'list', '5 秒の前', 0, 5_000],
      ['一覧（読み進めた）', 'list', '5 秒と 15 秒の間', 5_000, 10_000],
      ['詳細', 'detail', '5 秒の前', 0, 5_000],
      ['詳細', 'detail', '5 秒と 15 秒の間', 5_000, 10_000],
    ] as const)('%s の画面（%s）・サーバーが済むのが %s：写真が直る（帯は出さない）', async (_p, place, _t, before, rest) => {
      const { w, shown } = await timedOutPhoto(op, waitMs, place)
      await vi.advanceTimersByTimeAsync(before)
      await settle(10)
      w.r1.photo = after
      await vi.advanceTimersByTimeAsync(rest)
      await settle(10)
      expect(shown()).toBe(after === null ? null : NEW.url)
      if (place === 'list') {
        expect(cardOf(w, w.r1.id), '前提：カードは出たまま').not.toBeNull()
        expect(bandText(w)).toBe('')
      }
    })
  })

  // 「分かりません」は、時間切れでなくても、サーバーがあとで保存を終えることがある（途中の機械の 504・通信切れ）
  const photoRereads = (w: PhotoWorld) => w.api.calls.filter((r) => isDetailGet(w.r1.id)(r) && !r.headers['authorization']).length
  const UNSURE_KINDS = [
    ['通信切れ', (w: PhotoWorld) => w.api.networkDown(isPhotoPut)],
    ['CloudFront の 504（code のない返事）', (w: PhotoWorld) => w.api.replyHtml(isPhotoPut, 504)],
    ['2xx だが写真の形がおかしい', (w: PhotoWorld) => w.api.replyWith(isPhotoPut, 200, {})],
  ] as const
  it.each(UNSURE_KINDS)('%s：5 秒と 15 秒にも写真を読み直し、あとで済んだ保存が出る（それより後は読まない）', async (_n, make) => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await toPreview(w)
    make(w)
    const before = photoRereads(w)
    press(w.ctx, T.use)
    await settle(10)
    expect(sectionAlert(w.ctx), '前提：「分かりません」').toContain(T.putUnsure)
    expect(photoRereads(w), '前提：すぐの読み直しは 1 本').toBe(before + 1)
    w.r1.photo = NEW // サーバーは、あとで済ませた
    await vi.advanceTimersByTimeAsync(5_000)
    await settle(10)
    expect(photoImg(w.ctx)?.getAttribute('src')).toBe(NEW.url)
    await vi.advanceTimersByTimeAsync(10_000)
    await settle(10)
    await vi.advanceTimersByTimeAsync(60_000)
    await settle(10)
    expect(photoRereads(w)).toBe(before + 3)
  })
  it('はっきり断られた（400）ときは、少しあとの読み直しをしない', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await toPreview(w)
    w.api.replyError(isPhotoPut, 400, 'invalid', MSG.invalid, { file: 'だめな写真' })
    const before = photoRereads(w)
    press(w.ctx, T.use)
    await settle(10)
    await vi.advanceTimersByTimeAsync(20_000)
    await settle(10)
    expect(photoRereads(w)).toBe(before)
  })

  describe.each(OPS_LATE)('%s：送っている間にログアウトしてから時間切れ', (op, waitMs, after) => {
    it('一言は出さず、あとで済んだ結果は、開いている詳細に出る', async () => {
      const w = await openPhoto({ photo: OLD_PHOTO })
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      if (op === '消す') await toConfirm(w)
      else await toPreview(w)
      w.api.hangUntilTimeout(op === '消す' ? isPhotoDelete : isPhotoPut)
      press(w.ctx, op === '消す' ? T.confirm : T.use)
      await settle(3)
      await w.cs.session.logout()
      await settle(6)
      const before = photoRereads(w)
      await vi.advanceTimersByTimeAsync(waitMs)
      await settle(10)
      expect(photoRereads(w), '前提：時間切れが起きて、すぐの読み直しが走った').toBeGreaterThan(before)
      assertNoPhotoMessage(w.ctx, 'ログアウトしたあと')
      expect(photoImg(w.ctx)?.getAttribute('src'), '前提：まだ古い写真').toBe(OLD_PHOTO.url)
      w.r1.photo = after
      await vi.advanceTimersByTimeAsync(5_000)
      await settle(10)
      expect(photoImg(w.ctx)?.getAttribute('src') ?? null).toBe(after === null ? null : NEW.url)
    })
  })

  // ---- 一覧：読み直しと「さらに読み込む」の重なり・返事の順番 ----
  it('先頭だけの一覧で、確かめの返事を待っている間に「さらに読み込む」を押しても、写真は直る', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO, older: 25 })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await toPreview(w)
    w.api.hangUntilTimeout(isPhotoPut)
    press(w.ctx, T.use)
    await settle(3)
    await w.ctx.router.push('/?sort=updated')
    await settle(8)
    await vi.advanceTimersByTimeAsync(100_001)
    await settle(10)
    await vi.advanceTimersByTimeAsync(5_000)
    await settle(10)
    w.r1.photo = NEW // サーバーは、5 秒と 15 秒の間に済ませた
    const head = w.api.hold((r) => r.method === 'GET' && r.path === '/api/recipes' && r.query.before === undefined)
    await vi.advanceTimersByTimeAsync(10_000)
    await settle(6)
    expect(head.pending, '前提：15 秒の先頭の確かめが止まっている').toBe(1)
    click(w.ctx.get('さらに読み込む'))
    await settle(8)
    head.release()
    await settle(14)
    expect(srcOf(w)).toBe(NEW.url)
    expect(bandText(w)).toBe('')
  })
  // ---- 台帳の入口（ここの行を消すと落ちる。2026-11-27 のレビューで、消しても通る入口が 3 つあった） ----
  const OLDER = { url: '/photos/older.jpg', width: 800, height: 600 }
  const isHeadGet = (r: FakeRequest) => r.method === 'GET' && r.path === '/api/recipes' && r.query.before === undefined
  async function openList(query: string) {
    const w = await openPhoto({ photo: OLD_PHOTO, older: 25 })
    await w.ctx.router.push(`/${query}`)
    await settle(8)
    expect(srcOf(w), '前提：古い写真で出ている').toBe(OLD_PHOTO.url)
    return w
  }
  it('付けた結果より前に送った読み直しが、あとの読み直しの失敗のあとに届いても、付けた写真のまま（詳細）', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    const first = w.api.hold(isDetailGet(w.r1.id))
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(4)
    expect(first.pending, '前提：先の読み直しが止まっている').toBe(1)
    await toPreview(w)
    const failing = w.api.networkDown(isDetailGet(w.r1.id))
    press(w.ctx, T.use)
    await settle(14)
    expect(failing.hits, '前提：成功のあとの読み直しは失敗した').toBe(1)
    const saved = (w.r1.photo as { url: string }).url
    expect(photoImg(w.ctx)?.getAttribute('src'), '前提：付けた写真が出ている').toBe(saved)
    first.releaseMapped((body) => ({ ...body, recipe: { ...body.recipe, photo: OLDER } }))
    await settle(8)
    expect(photoImg(w.ctx)?.getAttribute('src')).toBe(saved)
  })
  it('読み進めた一覧：そっと取り直した先頭の返事の写真が、カードに出る', async () => {
    const w = await openList('')
    click(w.ctx.get('さらに読み込む'))
    await settle(8)
    w.r1.photo = NEW
    w.cs.notifyList()
    await settle(10)
    expect(srcOf(w)).toBe(NEW.url)
  })
  it('続きが失敗しても、同時に取り直した先頭の写真は使い、そのあと届く前の読み直しに負けない（更新順）', async () => {
    const w = await openList('?sort=updated')
    const first = w.api.hold(isDetailGet(w.r1.id))
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(4)
    expect(first.pending, '前提：先の読み直しが止まっている').toBe(1)
    w.r1.photo = NEW
    const more = w.api.networkDown(isMore)
    click(w.ctx.get('さらに読み込む'))
    await settle(12)
    expect(more.hits, '前提：続きは失敗した').toBe(1)
    expect(srcOf(w), '取り直しの写真が出る').toBe(NEW.url)
    first.releaseMapped((body) => ({ ...body, recipe: { ...body.recipe, photo: OLDER } }))
    await settle(8)
    expect(srcOf(w)).toBe(NEW.url)
  })
  it('置きかわった先頭の読み直しの返事も、写真は使う（あとの読み直しが失敗した場合）', async () => {
    const w = await openList('')
    const first = w.api.hold(isHeadGet)
    w.cs.notifyList()
    await settle(4)
    expect(first.pending, '前提：先の読み直しが止まっている').toBe(1)
    const failing = w.api.networkDown(isHeadGet)
    w.cs.notifyList()
    await settle(8)
    expect(failing.hits, '前提：あとの読み直しは失敗した').toBe(1)
    w.r1.photo = NEW
    first.release()
    await settle(10)
    expect(srcOf(w)).toBe(NEW.url)
  })

  it('詳細を離れて戻ったとき、読み込んだ返事の写真が、前に覚えた写真に勝つ', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    w.r1.photo = OLDER
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(8)
    expect(photoImg(w.ctx)?.getAttribute('src'), '前提：読み直しの写真を覚えた').toBe(OLDER.url)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(8)
    w.r1.photo = NEW // 離れている間に、ほかの所で替わった
    await w.ctx.router.push(urlOf(w.r1))
    await settle(8)
    expect(photoImg(w.ctx)?.getAttribute('src')).toBe(NEW.url)
  })
  it('詳細を離れて戻ったあと、離れる前に送った読み直しが遅れて届いても、読み込んだ写真のまま', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    const first = w.api.hold(isDetailGet(w.r1.id))
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(4)
    expect(first.pending, '前提：先の読み直しが止まっている').toBe(1)
    await w.ctx.router.push(urlOf(w.r2))
    await settle(8)
    w.r1.photo = NEW
    await w.ctx.router.push(urlOf(w.r1))
    await settle(8)
    expect(photoImg(w.ctx)?.getAttribute('src'), '前提：戻った読み込みで新しい写真が出た').toBe(NEW.url)
    first.releaseMapped((body) => ({ ...body, recipe: { ...body.recipe, photo: OLDER } }))
    await settle(8)
    expect(photoImg(w.ctx)?.getAttribute('src')).toBe(NEW.url)
  })

  // ---- 写真の読み直しが失敗したら、5 秒あと・そのまた 10 秒あとにやり直す ----
  const PLACES = ['詳細', '読み進めた一覧'] as const
  async function openAt(place: (typeof PLACES)[number]) {
    if (place === '詳細') {
      const w = await openPhoto({ photo: OLD_PHOTO })
      return { w, shown: () => photoImg(w.ctx)?.getAttribute('src') ?? null }
    }
    const w = await openList('')
    click(w.ctx.get('さらに読み込む'))
    await settle(8)
    return { w, shown: () => srcOf(w) ?? null }
  }
  describe.each(PLACES)('%s：写真の読み直しの失敗', (place) => {
    it.each([['1 回失敗', 1, 5_000], ['2 回失敗', 2, 15_000]] as const)('%s しても、やり直して新しい写真になる', async (_n, times, wait) => {
      const { w, shown } = await openAt(place)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const failing = w.api.networkDown(isDetailGet(w.r1.id), { times })
      w.r1.photo = NEW
      raiseSignal(w.cs.photoSignal, [w.r1.id])
      await settle(8)
      expect(shown(), '前提：失敗した直後は古いまま').toBe(OLD_PHOTO.url)
      await vi.advanceTimersByTimeAsync(wait)
      await settle(10)
      expect(failing.hits, '前提：決めた回数だけ失敗した').toBe(times)
      expect(shown()).toBe(NEW.url)
    })
    it('ずっと失敗するときは、最初の 1 回とやり直し 2 回の、3 回でやめる', async () => {
      const { w } = await openAt(place)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const failing = w.api.networkDown(isDetailGet(w.r1.id), { times: 99 })
      raiseSignal(w.cs.photoSignal, [w.r1.id])
      await settle(8)
      for (let i = 0; i < 6; i++) {
        await vi.advanceTimersByTimeAsync(10_000)
        await settle(6)
      }
      expect(failing.hits).toBe(3)
    })
    it('続けて合図が来ても、やり直しは重ならない', async () => {
      const { w } = await openAt(place)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const failing = w.api.networkDown(isDetailGet(w.r1.id), { times: 99 })
      for (let i = 0; i < 3; i++) {
        raiseSignal(w.cs.photoSignal, [w.r1.id])
        await settle(8)
      }
      for (let i = 0; i < 6; i++) {
        await vi.advanceTimersByTimeAsync(10_000)
        await settle(6)
      }
      expect(failing.hits, '合図の 3 回＋最後の合図のやり直し 2 回').toBe(5)
    })
    it('離れたあとは、やり直さない', async () => {
      const { w } = await openAt(place)
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const failing = w.api.networkDown(isDetailGet(w.r1.id), { times: 99 })
      raiseSignal(w.cs.photoSignal, [w.r1.id])
      await settle(8)
      await w.ctx.router.push(urlOf(w.r2))
      await settle(8)
      await vi.advanceTimersByTimeAsync(60_000)
      await settle(8)
      expect(failing.hits).toBe(1)
    })
  })
  it('一覧：404 の読み直しはやり直さない', async () => {
    const { w } = await openAt('読み進めた一覧')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const gone = w.api.replyError(isDetailGet(w.r1.id), 404, 'not_found', MSG.notFound, undefined, { times: 99 })
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(8)
    await vi.advanceTimersByTimeAsync(60_000)
    await settle(8)
    expect(gone.hits).toBe(1)
  })
  it('付けた結果が遅れて届き、そのあいだに別の所で消されていた：確かめの読み直しが失敗しても、やり直しで「写真なし」になる', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await toPreview(w)
    const put = w.api.hold(isPhotoPut)
    press(w.ctx, T.use)
    await settle(3)
    w.r1.photo = null // 別のタブで消した
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(8)
    expect(photoImg(w.ctx), '前提：写真なしになった').toBeNull()
    const failing = w.api.networkDown(isDetailGet(w.r1.id))
    put.respond(200, { photo: NEW })
    await settle(12)
    expect(failing.hits, '前提：確かめの読み直しは失敗した').toBe(1)
    await vi.advanceTimersByTimeAsync(5_000)
    await settle(10)
    expect(photoImg(w.ctx)).toBeNull()
  })
  it('あとの読み直しが失敗し、先の読み直しだけ読めたら、その写真を使う（一覧）', async () => {
    const { w, rereads } = await readDeepList()
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(4)
    expect(rereads.pending, '前提：1 本目が止まっている').toBe(1)
    rereads.remove() // 2 本目は止めない（止めたままの 1 本目は残る）
    const failing = w.api.networkDown(isDetailGet(w.r1.id))
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(6)
    expect(failing.hits, '前提：あとの 1 本は失敗した').toBe(1)
    rereads.releaseMapped(withPhoto(NEW))
    await settle(8)
    expect(srcOf(w)).toBe(NEW.url)
  })
  it('あとの読み直しが失敗し、先の読み直しだけ読めたら、その写真を使う（詳細）', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    const first = w.api.hold(isDetailGet(w.r1.id))
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(4)
    expect(first.pending, '前提：1 本目が止まっている').toBe(1)
    const failing = w.api.networkDown(isDetailGet(w.r1.id))
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(6)
    expect(failing.hits, '前提：あとの 1 本は失敗した').toBe(1)
    first.releaseMapped((body) => ({ ...body, recipe: { ...body.recipe, photo: NEW } }))
    await settle(8)
    expect(photoImg(w.ctx)?.getAttribute('src')).toBe(NEW.url)
  })
  it('遅れた読み直しで「写真を消す」が消えるとき、印は写真を選ぶ欄へ移る', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await toConfirm(w)
    w.api.hangUntilTimeout(isPhotoDelete)
    press(w.ctx, T.confirm)
    await settle(3)
    await vi.advanceTimersByTimeAsync(30_001)
    await settle(10)
    press(w.ctx, T.cancel)
    await settle(6)
    button(w.ctx, T.remove)?.focus()
    expect(document.activeElement, '前提：印は「写真を消す」にある').toBe(button(w.ctx, T.remove))
    w.r1.photo = null
    await vi.advanceTimersByTimeAsync(5_000)
    await settle(10)
    expect(button(w.ctx, T.remove), '前提：ボタンは消えた').toBeNull()
    expect(document.activeElement).toBe(fileInput(w.ctx))
  })

  /** 読み進めた一覧で、肉じゃがのカードの読み直しを 2 回起こせるようにする */
  async function readDeepList() {
    const w = await openPhoto({ photo: OLD_PHOTO, older: 25 })
    await w.ctx.router.push('/')
    await settle(8)
    click(w.ctx.get('さらに読み込む'))
    await settle(8)
    const isCardReread = (r: FakeRequest) => isDetailGet(w.r1.id)(r)
    return { w, rereads: w.api.hold(isCardReread, { times: 2 }) }
  }
  const withPhoto = (photo: unknown) => (body: any) => ({ ...body, recipe: { ...body.recipe, photo } })

  it('一覧の読み直しが 2 本重なって、古いほうが遅れて届いても、新しい写真のまま', async () => {
    const { w, rereads } = await readDeepList()
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(4)
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(4)
    expect(rereads.pending, '前提：2 本とも止まっている').toBe(2)
    w.r1.photo = NEW
    rereads.releaseLast() // 新しいほうが先に届く
    await settle(8)
    expect(srcOf(w), '前提：新しいほうの返事は入る（何も入れない実装では通らない）').toBe(NEW.url)
    rereads.releaseMapped(withPhoto(OLD_PHOTO)) // 古いほうが、古い写真つきで遅れて届く
    await settle(8)
    expect(srcOf(w)).toBe(NEW.url)
  })

  it('並びを切り替える前に出した読み直しは、切り替えたあとの一覧に入れない', async () => {
    const { w, rereads } = await readDeepList()
    raiseSignal(w.cs.photoSignal, [w.r1.id])
    await settle(4)
    expect(rereads.pending, '前提：読み直しが止まっている').toBe(1)
    w.r1.photo = NEW
    await w.ctx.router.push('/?sort=updated')
    await settle(10)
    expect(srcOf(w), '前提：切り替えたあとは新しい写真').toBe(NEW.url)
    rereads.releaseMapped(withPhoto(OLD_PHOTO))
    await settle(8)
    expect(srcOf(w)).toBe(NEW.url)
  })
})

describe('表示（だれにでも）', () => {
  it.each(['owner', 'other', 'nobody'] as const)('詳細の写真は %s にも出る。欄は作者にだけ', async (as) => {
    const w = await openPhoto({ photo: OLD_PHOTO, as })
    const img = photoImg(w.ctx)!
    expect(img, '写真').not.toBeNull()
    expect(img.getAttribute('src')).toBe(OLD_PHOTO.url)
    expect(img.getAttribute('alt')).toBe(`${TITLE} の写真`)
    expect(img.getAttribute('width')).toBe('800')
    expect(img.getAttribute('height')).toBe('600')
    expect(section(w.ctx) !== null).toBe(as === 'owner')
  })
  const BAD: unknown[] = [null, 'x', 5, [], {}, { url: 5, width: 1, height: 1 }, { url: '/photos/a.jpg', width: '1', height: 1 }, { url: 'https://evil.example/a.jpg', width: 1, height: 1 }, { url: '//evil.example/a.jpg', width: 1, height: 1 }, { url: '/photos/a.jpg', width: 0, height: 1 }]
  it.each(BAD.map((v) => [JSON.stringify(v), v] as const))('形がおかしい photo（%s）は、写真を出さず、画面を壊さない', async (_n, bad) => {
    const w = await openPhoto({ photo: bad })
    expect(photoImg(w.ctx)).toBeNull()
    expect(w.ctx.container.querySelector('h1')?.textContent).toBe(TITLE)
    expect(fileInput(w.ctx), '作者は写真を足せる').not.toBeNull()
  })
  it('一覧のカード：写真があるレシピだけに <img>（alt・width・height・遅延読み込み）', async () => {
    const w = await openPhoto({ photo: OLD_PHOTO })
    await w.ctx.router.push('/')
    await settle(8)
    const cards = Array.from(w.ctx.container.querySelectorAll('.cards li'))
    expect(cards).toHaveLength(2)
    const imgs = cards.flatMap((c) => Array.from(c.querySelectorAll('img')))
    expect(imgs).toHaveLength(1)
    expect(imgs[0].getAttribute('src')).toBe(OLD_PHOTO.url)
    expect(imgs[0].getAttribute('alt')).toBe(`${TITLE} の写真`)
    expect(imgs[0].getAttribute('width')).toBe('800')
    expect(imgs[0].getAttribute('height')).toBe('600')
    expect(imgs[0].getAttribute('loading')).toBe('lazy')
  })
  it('編集の保存の返事など、詳細の返事に photo がなくても動く', async () => {
    const w = await openPhoto()
    w.api.intercept(isDetailGet(w.r2.id), async (_r, next) => {
      const body = await (await next()).clone().json()
      delete body.recipe.photo
      return json(200, body)
    })
    await w.ctx.router.push(urlOf(w.r2))
    await settle(8)
    expect(photoImg(w.ctx)).toBeNull()
    expect(fileInput(w.ctx)).not.toBeNull()
  })
})
