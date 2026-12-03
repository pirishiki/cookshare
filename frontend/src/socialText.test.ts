// 3-4 の画面の文言（src/socialText.ts）を、設計書の表と 1 文字ずつ突き合わせる。
// 表の本体は docs/screen-design-social.md の 2 節の「3-4 の画面の文言」。行が増える・減る・文字がちがうと落ちる。
// {題}・{n}・{date} は、決めた値を入れて比べる（入れる関数が値を加工しないことも、ここで確かめる）。
import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import * as T from './socialText'
import { MINE_RECIPE_GONE } from './mineText'

const doc = readFileSync(`${__dirname}/../../docs/screen-design-social.md`, 'utf8')

/** 「3-4 の画面の文言」の表を、場面 → 文言の組で返す（見出しの次の表だけ。区切りの行は除く） */
function docTable(): [string, string][] {
  const start = doc.indexOf('**3-4 の画面の文言**')
  if (start < 0) throw new Error('設計書に「3-4 の画面の文言」の表がない')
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

// 入れる値（題は「」・記号・前後の空白をふくむ、加工されやすい文にする。trim・エスケープすると落ちる）
const TITLE = ' 「肉じゃが」<b>& '
const fill = (s: string) => s.replaceAll('{題}', TITLE).replaceAll('{n}', '12')

/** 場面 → 画面の文言（関数は決めた値を入れて呼ぶ） */
const IMPL: Record<string, string> = {
  '♡ のボタンの名前': T.FAVORITE_BUTTON,
  '♡ が付いているときの見える文字': T.FAVORITE_BUTTON_ON,
  '♡ の数（詳細）': T.favoriteCountDetail(12),
  '♡ の数（一覧のカード）': T.favoriteCountCard(12),
  '♡ を付ける：結果が分からない': T.favoriteUnsure(true),
  '♡ を外す：結果が分からない': T.favoriteUnsure(false),
  '♡ の 404・数の読み直しの 404': T.FAVORITE_RECIPE_GONE,
  '♡ の数の読み直しが失敗': T.FAVORITE_COUNT_FAIL,
  '♡ を送っている間に離れた：結果が分からない': T.favoriteLeftMessage('unsure', TITLE),
  '♡ を送っている間に離れた：404': T.favoriteLeftMessage('gone', TITLE),
  'お気に入り一覧のリンク・見出し': T.FAVORITES_TITLE,
  'お気に入り一覧が 0 件': T.FAVORITES_EMPTY,
  'お気に入り一覧が読めない': T.FAVORITES_LOAD_FAIL,
  'お気に入り一覧で外したあと': T.favoriteRemoved(TITLE),
  'コメントの見出し': T.COMMENTS_HEADING,
  'コメントが 0 件': T.COMMENTS_EMPTY,
  'コメントが読めない': T.COMMENTS_LOAD_FAIL,
  'コメントの一覧の 404': T.COMMENTS_RECIPE_GONE,
  'コメントの字数': T.commentLength(12),
  'コメントを書くボタン': T.COMMENT_SUBMIT,
  'ログインなしのとき': T.COMMENT_LOGIN,
  'コメントの結果が分からない': T.COMMENT_UNSURE,
  'コメントを送り直すボタン': T.COMMENT_RESEND,
  'コメントの削除のボタン': T.COMMENT_DELETE,
  '削除の確認': T.COMMENT_DELETE_CONFIRM,
  '削除の確認のボタン': T.COMMENT_DELETE_YES,
  '削除の確認をやめるボタン': T.COMMENT_DELETE_NO,
  '削除の結果が分からない': T.COMMENT_DELETE_UNSURE,
  '書くのを送っている間に離れた：結果が分からない': T.commentLeftMessage('unsure', TITLE),
  '書くのを送っている間に離れた：確かな失敗': T.commentLeftMessage('failed', TITLE),
  '消すのを送っている間に離れた：結果が分からない': T.commentDeleteLeftMessage(TITLE),
  'コメントの送り直しで、前の文が届いていた': T.commentDifferent(TITLE),
}

describe('3-4 の画面の文言（設計書の表と 1 文字ずつ）', () => {
  const rows = docTable()

  it('表はちょうど 32 行で、場面の名前は重ならない（行が消える・増える・同じ名前を止める）', () => {
    expect(rows).toHaveLength(32)
    expect(new Set(rows.map(([k]) => k)).size).toBe(32)
  })

  it('設計書の場面と、ここの場面の一覧が 1 つずつ同じ（どちらかにしかないものを止める）', () => {
    expect(rows.map(([k]) => k).sort()).toEqual(Object.keys(IMPL).sort())
  })

  it.each(docTable())('%s', (scene, text) => {
    expect(IMPL[scene]).toBe(fill(text))
  })

  it('404 の文は、作りたい・定番の 404 と同じ文字（同じ文を 2 か所に書き写さない）', () => {
    expect(T.FAVORITE_RECIPE_GONE).toBe(MINE_RECIPE_GONE)
    expect(T.COMMENTS_RECIPE_GONE).toBe(MINE_RECIPE_GONE)
  })

  it('書く道の 404・409 の帯の文は、api-design-stage3.md の 6 節の文言の表の「書く道の 404」の行と 1 文字ずつ同じ（409 も同じ文を出す＝S15・S16）', () => {
    const api = readFileSync(`${__dirname}/../../docs/api-design-stage3.md`, 'utf8')
    const row = api.split(/\r?\n/).find((l) => l.startsWith('| 書く道の 404'))
    expect(row, 'api-design-stage3.md に「書く道の 404」の行がない').toBeDefined()
    expect(row!.split('|').slice(1, -1).map((c) => c.trim())[1]).toBe(T.COMMENT_WRITE_GONE)
  })

  it('消すの 403 の一言は、api-design-stage3.md の 6 節の文言の表の「他人のコメントを消そうとした（403）」の行と 1 文字ずつ同じ', () => {
    const api = readFileSync(`${__dirname}/../../docs/api-design-stage3.md`, 'utf8')
    const row = api.split(/\r?\n/).find((l) => l.startsWith('| 他人のコメントを消そうとした（403）'))
    expect(row, 'api-design-stage3.md に「他人のコメントを消そうとした（403）」の行がない').toBeDefined()
    expect(row!.split('|').slice(1, -1).map((c) => c.trim())[1]).toBe(T.COMMENT_DELETE_OTHER)
  })

  it('数を入れる関数は、0 と大きい数もそのまま入れる', () => {
    expect(T.favoriteCountDetail(0)).toBe('0 人がお気に入り')
    expect(T.favoriteCountCard(1000)).toBe('♡ 1000')
    expect(T.commentLength(500)).toBe('500/500')
  })
})
