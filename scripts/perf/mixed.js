// 負荷テスト①「ふだんの使い方」（読む 8：書く 2）。割合・道は docs/performance-test.md の 6.1 節。
// 流すのは scripts/perf/run.mjs（準備・サーバーの起動と停止・突き合わせをするため。k6 を直接流さない）。
import { MIXED_MIX, pickByMix, validateMix, FULL_USERS } from './lib/pure.mjs'
import {
  buildOptions, makeSetup, summaryHandler, healthz, read, nextUser, pickRecipe, pickArranged,
  opPost, opCook, opComment, opToggle, thinkMixed, TOTAL_USERS, guarded,
} from './lib/k6-common.js'

export const options = buildOptions('mixed')
export const setup = makeSetup(FULL_USERS.mixed) // K5：この台本は 200 人でログインする（人数は pure.mjs の FULL_USERS）
export { healthz, summaryHandler as handleSummary }

// 台本を読み込んだとき 1 回、割合の表を確かめる（合計が 100 でなければ、流す前に止まる。KP-20）
validateMix(MIXED_MIX)

const SMOKE = __ENV.PERF_SMOKE === '1'
const SMOKE_FIRST = ['post', 'cook', 'comment']

// 一覧の「続き」の目印（仮想の利用者ごと）。3 回に 1 回は続きも見る
// guarded：反復の例外を数える（k6-common.js の注のとおり。数えないと、全部の反復が例外でも合格になる）
export const mixed = guarded((data) => {
  const user = nextUser(data)
  // smoke（30 秒）では、投稿は 3% なので、乱数だけだと「投稿の 201 が 0 件」がごくまれに起き、
  // 「201 が 0 件は失敗」の線（設計書 4 節）で、道具は正しいのに失敗と出てしまう。
  // そこで smoke のときだけ、仮想の利用者ごとの最初の 3 回（__ITER は k6 が持つ、その利用者の反復の番号）を
  // 投稿・作ってみた・コメントに決め打ちする。本物の測定（7 分 20 秒）は、表の割合のまま（乱数だけ）
  const op = SMOKE && __ITER < SMOKE_FIRST.length ? SMOKE_FIRST[__ITER] : pickByMix(MIXED_MIX, Math.random())
  switch (op) {
    case 'list': {
      const first = read('/api/recipes', 'GET /api/recipes', user)
      if (Math.random() < 1 / 3 && first.cls === 'ok') {
        let next = null
        try { next = first.res.json().nextBefore } catch (e) { next = null }
        if (next) read('/api/recipes?before=' + encodeURIComponent(next), 'GET /api/recipes?before', user)
      }
      break
    }
    case 'detail': {
      const id = pickRecipe()
      read(`/api/recipes/${id}`, 'GET /api/recipes/{id}', user)
      read(`/api/recipes/${id}/tips`, 'GET /api/recipes/{id}/tips', user)
      read(`/api/recipes/${id}/comments`, 'GET /api/recipes/{id}/comments', user)
      break
    }
    case 'family_diff': {
      // 家系図はどのレシピでも読める。差分は親のあるレシピ（アレンジ版）だけ（親のないレシピは 404）
      read(`/api/recipes/${pickRecipe()}/family`, 'GET /api/recipes/{id}/family', user)
      read(`/api/recipes/${pickArranged()}/diff`, 'GET /api/recipes/{id}/diff', user)
      break
    }
    case 'mine':
      for (const p of ['stories', 'revenge-waiting', 'staples', 'wants', 'favorites', 'received']) {
        read('/api/me/' + p, 'GET /api/me/' + p, user)
      }
      break
    case 'mark':
      opToggle(Math.random() < 0.5 ? 'favorite' : 'want', user, TOTAL_USERS)
      break
    case 'cook': opCook(user); break
    case 'comment': opComment(user); break
    case 'post': opPost(user); break
    case 'follow': opToggle('follow', user, TOTAL_USERS); break
    default: throw new Error('台本のまちがい：知らない操作です')
  }
  thinkMixed()
})
