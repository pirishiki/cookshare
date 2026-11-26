// 写真を送る前に、ブラウザで縮める部品。決まりの本体は docs/photo-design.md の 5.1（「縮め方」と PP1〜PP4）。
// 「何をどの順で試すか」（preparePhotoWith）と「実際に描く」（canvasCodec）を分けている。
// テストの jsdom には canvas がないので、テストは描く方だけを差しかえる。

export type PreparedPhoto = { ok: true; blob: Blob } | { ok: false; reason: 'unreadable' | 'tooLarge' | 'other' }
export type PreparePhoto = (file: File) => Promise<PreparedPhoto>
export type PhotoCodec = {
  /** 写真を読む。読めなければ例外 */
  decode(file: Blob): Promise<{ width: number; height: number; source: unknown; close?: () => void }>
  /** 指定の大きさと形式で描き出す。描き出せなければ null か例外 */
  encode(
    source: unknown,
    width: number,
    height: number,
    type: 'image/jpeg' | 'image/png',
    quality: number | undefined,
    whiteBackground: boolean,
  ): Promise<Blob | null>
}

const MAX_SIDE = 1600
const MAX_BYTES = 2 * 1024 * 1024
const JPEG_QUALITIES = [0.85, 0.7, 0.5]

export async function preparePhotoWith(file: File, codec: PhotoCodec): Promise<PreparedPhoto> {
  let image: Awaited<ReturnType<PhotoCodec['decode']>>
  try {
    image = await codec.decode(file)
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
  try {
    if (!(image.width > 0 && image.height > 0)) return { ok: false, reason: 'unreadable' }
    // 長い辺を 1600 まで縮める（小さい写真は大きくしない）。細長い写真でも、短い辺は 0 にしない
    const scale = Math.min(1, MAX_SIDE / Math.max(image.width, image.height))
    const width = Math.max(1, Math.round(image.width * scale))
    const height = Math.max(1, Math.round(image.height * scale))

    // 空のもの・頼んだ形式でないもの（ブラウザが黙って別の形式で書き出す）は、失敗にする
    const encode = async (type: 'image/jpeg' | 'image/png', quality: number | undefined, white: boolean) => {
      const blob = await codec.encode(image.source, width, height, type, quality, white)
      if (!blob || blob.size === 0 || blob.type !== type) throw new Error('encode')
      return blob
    }

    // 元が PNG なら、まず PNG のまま（透明が残る）。大きすぎたら、下の JPEG へ進む
    if (file.type === 'image/png') {
      const png = await encode('image/png', undefined, false)
      if (png.size <= MAX_BYTES) return { ok: true, blob: png }
    }
    // JPEG は透明を持てないので、白で塗ってから描く（塗らないと、透明な所が黒くなる）
    for (const quality of JPEG_QUALITIES) {
      const jpeg = await encode('image/jpeg', quality, true)
      if (jpeg.size <= MAX_BYTES) return { ok: true, blob: jpeg }
    }
    return { ok: false, reason: 'tooLarge' }
  } catch {
    return { ok: false, reason: 'other' }
  } finally {
    // 読んだ写真は大きいので、成功でも失敗でも手放す
    image.close?.()
  }
}

/** 本物のブラウザの canvas で読んで描き出す */
export const canvasCodec: PhotoCodec = {
  async decode(file) {
    // 描き直すと向きの情報（EXIF）が消えるので、読むときに向きを反映させる
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() }
  },
  async encode(source, width, height, type, quality, whiteBackground) {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return null
    if (whiteBackground) {
      context.fillStyle = '#fff'
      context.fillRect(0, 0, width, height)
    }
    context.imageSmoothingQuality = 'high'
    context.drawImage(source as ImageBitmap, 0, 0, width, height)
    return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality))
  },
}
