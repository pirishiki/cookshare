// 写真だけの読み直しのやり直し（決まりの本体は docs/photo-design.md の 5.4）。
// 失敗したら 5 秒あと、そのまた 10 秒あとにやり直し、それも失敗したらやめる。
// 付けた・消した結果のあとの確かめの読み直しが失敗すると、消した写真が出たままになることがあるため。
// 同じレシピに新しい読み直しを始めたら、前の読み直しのやり直しはやめる（重ねない）。画面 1 つにつき 1 つ作る

export const PHOTO_RETRY_WAITS_MS = [5_000, 10_000]

export type PhotoRetry = {
  /** そのレシピの読み直しを始める */
  start(id: number): void
  /** 画面を離れた。残っているやり直しを全部やめる */
  dispose(): void
}

/** run は読み直し 1 回。もう一度やる意味があるときだけ 'failed' を返す（読めた・離れた・削除されていた は 'done'） */
export function createPhotoRetry(run: (id: number) => Promise<'done' | 'failed'>): PhotoRetry {
  const latest = new Map<number, number>() // レシピごとの、いちばん新しい読み直しの番号
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  let disposed = false
  const cancel = (id: number) => {
    clearTimeout(timers.get(id))
    timers.delete(id)
  }
  async function attempt(id: number, chain: number, failures: number) {
    const result = await run(id)
    if (disposed || result !== 'failed' || latest.get(id) !== chain || failures >= PHOTO_RETRY_WAITS_MS.length) return
    timers.set(id, setTimeout(() => void attempt(id, chain, failures + 1), PHOTO_RETRY_WAITS_MS[failures]))
  }
  return {
    start(id) {
      if (disposed) return
      cancel(id)
      const chain = (latest.get(id) ?? 0) + 1
      latest.set(id, chain)
      void attempt(id, chain, 0)
    },
    dispose() {
      disposed = true
      for (const id of [...timers.keys()]) cancel(id)
    },
  }
}
