// 3-5 写真（画面）：縮め方（docs/photo-design.md の 5.1「縮め方」と準備の結果 PP1〜PP4）。
// 本物の canvas は jsdom にないので、描き出し（codec）を差しかえて、決まり（大きさ・形式・白塗り・品質の順）だけを確かめる。
// 本物の Chrome で描き出した物がサーバーの検査を通るかは、2026-11-26 に手で確かめた（記録は PR の説明文）。
import { describe, it, expect } from 'vitest'
import { preparePhotoWith, type PhotoCodec } from './photoPrepare'

const MAX = 2 * 1024 * 1024
type Call = { w: number; h: number; type: string; quality: number | undefined; white: boolean }
function fakeCodec(width: number, height: number, sizeOf: (c: Call) => number | null = () => 1000) {
  const calls: Call[] = []
  const state = { closed: 0 }
  const codec: PhotoCodec = {
    decode: async () => ({ width, height, source: 'src', close: () => void state.closed++ }),
    encode: async (_source, w, h, type, quality, white) => {
      const c = { w, h, type, quality, white }
      calls.push(c)
      const size = sizeOf(c)
      return size === null ? null : new Blob([new Uint8Array(size)], { type })
    },
  }
  return { codec, calls, state }
}
const file = (type: string) => new File(['x'], 'a', { type })

describe('大きさ：長い辺は 1600 まで。大きくしない。短い辺は 1 以上', () => {
  it.each([
    [4000, 3000, 1600, 1200],
    [3000, 4000, 1200, 1600],
    [1600, 1600, 1600, 1600],
    [1601, 1000, 1600, 999],
    [800, 600, 800, 600],
    [10000, 2, 1600, 1],
    [2, 10000, 1, 1600],
    [1, 1, 1, 1],
  ])('%i×%i → %i×%i', async (w, h, outW, outH) => {
    const f = fakeCodec(w, h)
    const r = await preparePhotoWith(file('image/jpeg'), f.codec)
    expect(r.ok).toBe(true)
    expect([f.calls[0].w, f.calls[0].h]).toEqual([outW, outH])
  })
})

describe('形式・白塗り・品質', () => {
  it.each(['image/jpeg', 'image/webp', ''])('PNG でない元（%s）は、白で塗った JPEG（品質 0.85）', async (type) => {
    const f = fakeCodec(800, 600)
    const r = await preparePhotoWith(file(type), f.codec)
    expect(f.calls).toEqual([{ w: 800, h: 600, type: 'image/jpeg', quality: 0.85, white: true }])
    expect(r.ok && r.blob.type).toBe('image/jpeg')
  })
  it('PNG の元は、まず PNG（塗らない＝透明が残る）', async () => {
    const f = fakeCodec(800, 600)
    const r = await preparePhotoWith(file('image/png'), f.codec)
    expect(f.calls).toEqual([{ w: 800, h: 600, type: 'image/png', quality: undefined, white: false }])
    expect(r.ok && r.blob.type).toBe('image/png')
  })
  it('PNG が 2 MB ちょうどなら PNG のまま', async () => {
    const f = fakeCodec(800, 600, () => MAX)
    const r = await preparePhotoWith(file('image/png'), f.codec)
    expect(f.calls).toHaveLength(1)
    expect(r.ok && r.blob.size).toBe(MAX)
  })
  it('PNG が 2 MB を 1 バイトでも超えたら、白で塗った JPEG にする', async () => {
    const f = fakeCodec(800, 600, (c) => (c.type === 'image/png' ? MAX + 1 : 1000))
    const r = await preparePhotoWith(file('image/png'), f.codec)
    expect(f.calls.slice(1)).toEqual([{ w: 800, h: 600, type: 'image/jpeg', quality: 0.85, white: true }])
    expect(r.ok && r.blob.type).toBe('image/jpeg')
  })
  it.each([
    [0.7, [0.85, 0.7]],
    [0.5, [0.85, 0.7, 0.5]],
  ])('2 MB を超える間は品質を下げる（%f で収まる）', async (fits, qualities) => {
    const f = fakeCodec(800, 600, (c) => (c.quality! > fits ? MAX + 1 : MAX))
    const r = await preparePhotoWith(file('image/jpeg'), f.codec)
    expect(f.calls.map((c) => c.quality)).toEqual(qualities)
    expect(r.ok).toBe(true)
  })
})

describe('失敗は、例外でなく結果で返す', () => {
  it('品質を下げても超える → tooLarge', async () => {
    const f = fakeCodec(800, 600, () => MAX + 1)
    expect(await preparePhotoWith(file('image/jpeg'), f.codec)).toEqual({ ok: false, reason: 'tooLarge' })
    expect(f.calls).toHaveLength(3)
    expect(f.state.closed).toBe(1)
  })
  it('読めない → unreadable', async () => {
    const f = fakeCodec(1, 1)
    f.codec.decode = async () => Promise.reject(new Error('decode'))
    expect(await preparePhotoWith(file('image/heic'), f.codec)).toEqual({ ok: false, reason: 'unreadable' })
    expect(f.calls).toHaveLength(0)
  })
  it.each([
    [0, 10],
    [10, 0],
  ])('縦横が 0（%i×%i） → unreadable', async (w, h) => {
    const f = fakeCodec(w, h)
    expect(await preparePhotoWith(file('image/jpeg'), f.codec)).toEqual({ ok: false, reason: 'unreadable' })
  })
  it('描き出せない（null）・空・例外 → other。読んだ物は閉じる', async () => {
    for (const sizeOf of [() => null, () => 0, () => { throw new Error('memory') }]) {
      const f = fakeCodec(800, 600, sizeOf)
      expect(await preparePhotoWith(file('image/jpeg'), f.codec)).toEqual({ ok: false, reason: 'other' })
      expect(f.state.closed).toBe(1)
    }
  })
  it('成功しても、読んだ物は閉じる', async () => {
    const f = fakeCodec(800, 600)
    await preparePhotoWith(file('image/jpeg'), f.codec)
    expect(f.state.closed).toBe(1)
  })
  it('頼んだ形式でない物が返ったら（ブラウザが別の形式で書き出した）→ other', async () => {
    const f = fakeCodec(800, 600)
    f.codec.encode = async () => new Blob(['x'], { type: 'image/gif' })
    expect(await preparePhotoWith(file('image/jpeg'), f.codec)).toEqual({ ok: false, reason: 'other' })
  })
})
