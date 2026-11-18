// アレンジして作る画面（PR⑬）：世代の上限の文言を、本物のサーバー・画面・テストで 3 点比べする
// （screen-design-arrange.md 8.2 節の決めたこと 1。画面は fields.parentRecipeId がこの文と同じかで、形のまちがいの 400 と見分ける。
// サーバーの文言を直したら、ここが落ちる）
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { GEN_LIMIT } from './arrangeForm'

describe('世代の上限の文言が、本物のサーバー（backend/arrange.go）と画面で同じ', () => {
  const goSrc = readFileSync(`${__dirname}/../../backend/arrange.go`, 'utf8')
  // 設計書（api-design-arrange.md 3.2 節・screen-design-arrange.md 3 節）の文言
  const DOC = 'これ以上アレンジを重ねられません（10 世代までです）'

  it('設計書の文言が、backend/arrange.go にそのままある', () => {
    expect(goSrc.includes(`"${DOC}"`)).toBe(true)
  })

  it('画面の文言（GEN_LIMIT）は、設計書・サーバーと 1 字もちがわない', () => {
    expect(GEN_LIMIT).toBe(DOC)
  })
})
