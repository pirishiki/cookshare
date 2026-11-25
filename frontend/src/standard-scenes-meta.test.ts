// 標準の場面の部品（src/testing/standardScenes.ts）自身の検査：全マスの表の突き合わせが、抜け・二重・理由なしを止める。
import { describe, it, expect } from 'vitest'
import { checkCoverage, type StandardSpec } from './testing/standardScenes'

const base = {
  name: 'テスト用',
  isRequest: () => true,
  open: async () => {
    throw new Error('呼ばない')
  },
  trigger: () => {},
  records: () => 0,
  unsure: 'a',
  certain: 'b',
  armCertain: () => {},
  inputKept: () => true,
  banner: () => '',
} as unknown as StandardSpec
const leave = { away: async () => {}, back: async () => {} }
const otherUser = { switchTo: async () => {}, expectClean: () => {}, sameUserShows: () => true }
const switchWindow = { open: async () => ({}), switchHeld: async () => async () => {}, traces: () => [], newUserShows: () => true } as unknown as StandardSpec['switchWindow']
const why = '理由'

describe('checkCoverage：場面ごとに「作る」か「理由つきで当てはまらない」のちょうど 1 つ', () => {
  it('手順も理由もない場面があると落ちる（黙って除かない）', () => {
    expect(() => checkCoverage({ ...base, leave, switchWindow })).toThrow(/otherUser.*手順も理由もない/)
    expect(() => checkCoverage({ ...base, otherUser, switchWindow })).toThrow(/leaveAndBack.*手順も理由もない/)
    expect(() => checkCoverage({ ...base, leave, otherUser })).toThrow(/switchWindow.*手順も理由もない/)
  })
  it('理由が空だと落ちる', () => {
    expect(() => checkCoverage({ ...base, leave, otherUser, switchWindow, notApplicable: { timeout: ' ' } })).toThrow(/理由が空/)
  })
  it('手順を渡したのに、当てはまらないにも書くと落ちる（二重）', () => {
    expect(() => checkCoverage({ ...base, leave, otherUser, switchWindow, notApplicable: { leaveAndBack: why } })).toThrow(/両方|にも書いてある/)
    expect(() => checkCoverage({ ...base, leave, otherUser, switchWindow, notApplicable: { switchWindow: why } })).toThrow(/両方|にも書いてある/)
  })
  it('知らない場面の名前だと落ちる', () => {
    expect(() => checkCoverage({ ...base, leave, otherUser, switchWindow, notApplicable: { nothing: why } as never })).toThrow(/知らない場面/)
  })
  it('対：全部そろっていれば通る／手順の代わりに理由でもよい', () => {
    expect(() => checkCoverage({ ...base, leave, otherUser, switchWindow })).not.toThrow()
    expect(() => checkCoverage({ ...base, notApplicable: { leaveAndBack: why, otherUser: why, switchWindow: why } })).not.toThrow()
  })
})
