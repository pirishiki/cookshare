// Node 専用の部品（node-parts.mjs）のテスト。本物の DB（メモリ上の node:sqlite）・本物のポート・本物のファイルに当てる。
// 実行：node --test scripts/perf/lib/
// 一時ファイルは OS の一時フォルダ（リポジトリの外）に作り、終わりに消す。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { inTransaction, snapshotFile, probePort } from './node-parts.mjs'

// ---------------------------------------------------------------------------
// S1：複数の UPDATE を 1 つのトランザクションに（途中で失敗したら全部戻す）
// ---------------------------------------------------------------------------
function twoTables() {
  const db = new DatabaseSync(':memory:')
  db.exec('CREATE TABLE a (v TEXT NOT NULL); CREATE TABLE b (v TEXT NOT NULL); INSERT INTO a VALUES (\'old\'); INSERT INTO b VALUES (\'old\')')
  return db
}
const vals = (db) => [db.prepare('SELECT v FROM a').get().v, db.prepare('SELECT v FROM b').get().v]

test('S1 inTransaction：最後まで通れば 2 つとも変わり、返した値が返る（ある）', () => {
  const db = twoTables()
  const out = inTransaction(db, () => {
    db.prepare('UPDATE a SET v = ?').run('new')
    db.prepare('UPDATE b SET v = ?').run('new')
    return 42
  })
  assert.equal(out, 42)
  assert.deepEqual(vals(db), ['new', 'new'])
})

test('S1 inTransaction：2 つ目で失敗したら、1 つ目も戻って（ROLLBACK）、失敗を投げる', () => {
  const db = twoTables()
  assert.throws(() => inTransaction(db, () => {
    db.prepare('UPDATE a SET v = ?').run('new')
    db.prepare('UPDATE b SET v = ?').run(null) // NOT NULL に違反して失敗
  }), /NOT NULL/)
  assert.deepEqual(vals(db), ['old', 'old'], '1 つ目だけ変わったまま残らない')
  // 戻したあと、トランザクションが開いたまま残らない（次の BEGIN が通る）
  assert.doesNotThrow(() => inTransaction(db, () => db.prepare('UPDATE a SET v = ?').run('again')))
  assert.deepEqual(vals(db), ['again', 'old'])
})

test('S1 inTransaction：ROLLBACK 自体が失敗しても、元の失敗を投げる（ROLLBACK の失敗で隠さない）', () => {
  const db = twoTables()
  // fn の中で先に ROLLBACK してしまうと、inTransaction の ROLLBACK は「トランザクションがない」で失敗する。
  // それでも、出てくるのは fn が投げた元の失敗であること
  assert.throws(() => inTransaction(db, () => {
    db.exec('ROLLBACK')
    throw new Error('元の失敗')
  }), /元の失敗/)
})

// ---------------------------------------------------------------------------
// S4：ファイルの控え（「ない」と「読めない」を分ける）
// ---------------------------------------------------------------------------
test('S4 snapshotFile：ある・ない・読めない を分ける', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perf-node-parts-'))
  try {
    const f = path.join(dir, 'x.db')
    fs.writeFileSync(f, 'abc')
    const s = snapshotFile('x.db', f)
    assert.equal(s.state, 'present')
    assert.equal(s.size, '3')
    assert.match(s.mtime, /^\d+$/) // 更新時刻はナノ秒の整数（文字）
    assert.deepEqual(snapshotFile('x.db', f), s, '同じファイルは同じ控え')
    // ない（ENOENT だけが「ない」）
    assert.deepEqual(snapshotFile('none', path.join(dir, 'none')), { name: 'none', state: 'absent' })
    // 読めない（ENOENT 以外のエラー。パスに NUL を入れると stat が ENOENT 以外で失敗する）
    const bad = snapshotFile('bad', path.join(dir, 'a\0b'))
    assert.equal(bad.state, 'unreadable')
    assert.ok(bad.error.length > 0)
    // 変えたら控えがちがう（大きさ）
    fs.writeFileSync(f, 'abcd')
    assert.notDeepEqual(snapshotFile('x.db', f), s)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

// ---------------------------------------------------------------------------
// M2：ポートが使われているか（bind でなく、つながるかで調べる）
// ---------------------------------------------------------------------------
const listen = (host) => new Promise((resolve, reject) => {
  const s = net.createServer((c) => c.end())
  s.once('error', reject)
  s.listen(0, host, () => resolve(s))
})
const closeServer = (s) => new Promise((r) => s.close(() => r()))

test('M2 probePort：誰も待っていないポートは「空き」（ある）', async () => {
  const s = await listen('127.0.0.1')
  const { port } = s.address()
  await closeServer(s)
  const r = await probePort(port)
  assert.equal(r.inUse, false, JSON.stringify(r))
})

test('M2 probePort：127.0.0.1・0.0.0.0（全部）・:: （全部の IPv6）で待っている相手は、どれも「使われている」', async () => {
  let checked = 0
  for (const host of ['127.0.0.1', '0.0.0.0', '::']) {
    let s
    // IPv6 のない機械（CI など）では :: で待てない。その宛先だけ飛ばす（127.0.0.1・0.0.0.0 は必ず確かめる）
    try { s = await listen(host) } catch (e) { if (host !== '::') throw e; continue }
    checked++
    try {
      const r = await probePort(s.address().port)
      assert.equal(r.inUse, true, `${host} で待っている相手を見つける：${JSON.stringify(r)}`)
      assert.ok(r.reason.length > 0)
    } finally { await closeServer(s) }
  }
  assert.ok(checked >= 2, '127.0.0.1 と 0.0.0.0 は、必ず確かめている（全部飛ばして通らない）')
})

test('M2 probePort：::1（IPv6 の自分）だけで待っている相手も見つける', async (t) => {
  let s
  try { s = await listen('::1') } catch { t.skip('この PC では ::1 で待てない'); return }
  try {
    const r = await probePort(s.address().port)
    assert.equal(r.inUse, true, JSON.stringify(r))
  } finally { await closeServer(s) }
})
