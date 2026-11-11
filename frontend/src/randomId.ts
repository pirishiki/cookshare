// 投稿の番号札（Idempotency-Key）を作る（画面設計書 2.4 節）。
// crypto.randomUUID は「安全な場所」（HTTPS か localhost）でしか使えない。HTTP の IP アドレスで開くと関数がなく、
// 呼ぶと例外になって投稿画面が開かなくなる。そのときは、どこでも使える crypto.getRandomValues で同じ形（UUID 第 4 版）を作る

type CryptoLike = {
  randomUUID?: () => string
  /** 渡した入れ物を、その場で乱数で埋める */
  getRandomValues?: (array: Uint8Array<ArrayBuffer>) => unknown
}

/** 16 バイトの乱数を、UUID 第 4 版の形の文字列にする */
function toUuidV4(bytes: Uint8Array): string {
  // 7 バイト目の上 4 ビットを「第 4 版」（0100）、9 バイト目の上 2 ビットを「RFC の形」（10）にする
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** 番号札を作る関数を返す。使える中でいちばん良い方法を選ぶ（randomUUID → getRandomValues → Math.random） */
export function makeRandomId(c: CryptoLike | undefined): () => string {
  if (c && typeof c.randomUUID === 'function') {
    const uuid = c.randomUUID.bind(c)
    return () => uuid()
  }
  if (c && typeof c.getRandomValues === 'function') {
    const fill = c.getRandomValues.bind(c)
    return () => {
      const bytes = new Uint8Array(16)
      fill(bytes)
      return toUuidV4(bytes)
    }
  }
  // crypto がない古いブラウザ：画面が開かなくなるよりはよいので、Math.random で作る
  // （番号札は「同じ人の 2 回押し」を見分けるだけなので、推測されにくさまでは要らない）
  return () => {
    const bytes = new Uint8Array(16)
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
    return toUuidV4(bytes)
  }
}
