// 3-6 の画面の文言（src/followText.ts。まだ無い）を、設計書の表と 1 文字ずつ突き合わせる（socialText.test.ts と同じ形）。
// 表の本体は docs/screen-design-social.md の 3 節の「3-6 の画面の文言」。行が増える・減る・文字がちがうと落ちる。
// {表示名}・{n} は、決めた値を入れて比べる（入れる関数が値を加工しないことも、ここで確かめる）。
// 落ちる理由：followText.ts がまだない（実装の手順で作る。名前はこのファイルの IMPL が決める）。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import * as T from './followText'
import { MINE_RETRY, MINE_MORE, MINE_MORE_FAIL } from './mineText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-social.md`, 'utf8')

/** 「3-6 の画面の文言」の表を、場面 → 文言の組で返す（見出しの次の表だけ。区切りの行は除く） */
function docTable(): [string, string][] {
  const start = doc.indexOf('**3-6 の画面の文言**')
  if (start < 0) throw new Error('設計書に「3-6 の画面の文言」の表がない')
  const lines = doc.slice(start).split(/\r?\n/)
  const rows: [string, string][] = []
  let inTable = false
  for (const l of lines.slice(1)) {
    if (l.startsWith('|')) {
      inTable = true
      const cells = l.split('|').slice(1, -1).map((c) => c.trim())
      if (cells[0] === '場面' || /^-+$/.test(cells[0])) continue
      rows.push([cells[0], cells[1]])
    } else if (inTable) break
  }
  return rows
}

// 入れる値（表示名は「」・記号・前後の空白をふくむ、加工されやすい文にする。trim・エスケープすると落ちる）
const NAME = ' 「みどり」<b>& '
const fill = (s: string) => s.replaceAll('{表示名}', NAME).replaceAll('{n}', '12')

/** 場面 → 画面の文言（関数は決めた値を入れて呼ぶ） */
const IMPL: Record<string, string> = {
  'ボタンの名前': T.FOLLOW_BUTTON,
  '付いているときの見た目の印': T.FOLLOW_PRESSED_MARK,
  '人が変わった直後のボタン': T.FOLLOW_CHECKING,
  'フォロワーの数': T.followersCount(12),
  'フォロー中の数': T.followingCount(12),
  '数の形が外れたときのリンク（フォロワー）': T.FOLLOWERS_LINK,
  '数の形が外れたときのリンク（フォロー中）': T.FOLLOWING_LINK,
  '結果が分からない（付ける）': T.followUnsure(true),
  '結果が分からない（外す）': T.followUnsure(false),
  '送っている間に離れた（結果が分からない）': T.followLeftMessage('unsure', NAME),
  '送っている間に離れた（相手がいない）': T.followLeftMessage('gone', NAME),
  '相手がいない（404）': T.USER_GONE,
  '開いたときの読み込みの失敗': T.USER_LOAD_FAIL,
  '札の取り直しが使えず札なしで読んだとき（G20）': T.FOLLOW_STATE_UNSURE,
  '人の一覧の見出し（フォロワー）': T.FOLLOWERS_TITLE,
  '人の一覧の見出し（フォロー中）': T.FOLLOWING_TITLE,
  '人の一覧からユーザーの画面へ戻るリンク': T.BACK_TO_USER,
  '人の一覧が 0 件': T.PEOPLE_EMPTY,
  '人の一覧の最初の読み込みの失敗': T.PEOPLE_LOAD_FAIL,
}

describe('3-6 の画面の文言（設計書の表と 1 文字ずつ）', () => {
  const rows = docTable()

  it('表はちょうど 19 行で、場面の名前は重ならない（行が消える・増える・同じ名前を止める。2026-11-29 に G20 の 1 行を足した）', () => {
    expect(rows).toHaveLength(19)
    expect(new Set(rows.map(([k]) => k)).size).toBe(19)
  })

  it('設計書の場面と、ここの場面の一覧が 1 つずつ同じ（どちらかにしかないものを止める）', () => {
    expect(rows.map(([k]) => k).sort()).toEqual(Object.keys(IMPL).sort())
  })

  it.each(docTable())('%s', (scene, text) => {
    expect(IMPL[scene]).toBe(fill(text))
  })

  it('数を入れる関数は、0 と大きい数もそのまま入れる（0 人も出す）', () => {
    expect(T.followersCount(0)).toBe('フォロワー 0 人')
    expect(T.followingCount(0)).toBe('フォロー中 0 人')
    expect(T.followersCount(1000)).toBe('フォロワー 1000 人')
    expect(T.followingCount(500)).toBe('フォロー中 500 人')
  })

  it('結果が分からない文は、付ける側と外す側でちがう文字（取りちがえない）', () => {
    expect(T.followUnsure(true)).not.toBe(T.followUnsure(false))
    expect(T.followLeftMessage('unsure', 'あ')).not.toBe(T.followLeftMessage('gone', 'あ'))
  })

  it('人の一覧の見出しと、ユーザーの画面の数のリンクの名前は、同じ字（「フォロワー」「フォロー中」。同じ文を 2 つに書き分けない）', () => {
    expect(T.FOLLOWERS_TITLE).toBe(T.FOLLOWERS_LINK)
    expect(T.FOLLOWING_TITLE).toBe(T.FOLLOWING_LINK)
  })

  it('共通の文言（もう一度読む・もっと見る・つづきを読み込めませんでした）は、mineText.ts の定数を使い、followText.ts に書き写さない', () => {
    const exported = (Object.values(T) as unknown[]).filter((v): v is string => typeof v === 'string')
    for (const common of [MINE_RETRY, MINE_MORE, MINE_MORE_FAIL]) expect(exported, `「${common}」を書き写している`).not.toContain(common)
  })
})
