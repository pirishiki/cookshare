// 負荷テスト②「書きだけ集中」。割合は docs/performance-test.md の 6.2 節。
// 流すのは scripts/perf/run.mjs（準備・サーバーの起動と停止・突き合わせをするため。k6 を直接流さない）。
import { WRITES_MIX, pickByMix, validateMix, FULL_USERS } from './lib/pure.mjs'
import {
  buildOptions, makeSetup, summaryHandler, healthz, nextUser,
  opPost, opCook, opComment, opToggle, thinkWrites, TOTAL_USERS, guarded,
} from './lib/k6-common.js'

export const options = buildOptions('writes')
export const setup = makeSetup(FULL_USERS.writes) // K5：この台本は 600 人でログインする（1 人あたりの上限に当たりにくい人数。人数は pure.mjs の FULL_USERS）
export { healthz, summaryHandler as handleSummary }

// 台本を読み込んだとき 1 回、割合の表を確かめる（KP-20）
validateMix(WRITES_MIX)

const SMOKE = __ENV.PERF_SMOKE === '1'
const SMOKE_FIRST = ['post', 'cook', 'comment']

// guarded：反復の例外を数える（k6-common.js の注のとおり）
export const writes = guarded((data) => {
  const user = nextUser(data)
  // smoke のときだけ、仮想の利用者ごとの最初の 3 回を決め打ちする（mixed.js と同じ理由：
  // 30 秒の乱数だけに任せると、201 が 0 件の種類がごくまれに出て、道具は正しいのに失敗と出る）。本物の測定は表の割合のまま
  const op = SMOKE && __ITER < SMOKE_FIRST.length ? SMOKE_FIRST[__ITER] : pickByMix(WRITES_MIX, Math.random())
  switch (op) {
    case 'post': opPost(user); break
    case 'cook': opCook(user); break
    case 'comment': opComment(user); break
    case 'mark_follow': {
      // お気に入り・作りたい・フォローを同じ割合で
      const kinds = ['favorite', 'want', 'follow']
      opToggle(kinds[Math.floor(Math.random() * kinds.length)], user, TOTAL_USERS)
      break
    }
    default: throw new Error('台本のまちがい：知らない操作です')
  }
  thinkWrites()
})
