// 手順書（docs/infrastructure.md）の「サーバーを止める・動かす段の表」（5.0）の検査。check-docs.sh の 9 が呼ぶ。
// 「手順書の順番が、自動で動くものと食いちがう」指摘が 5 回出たので機械にした（2026-11-27。最初の版は 1 行の字面だけを見て、
// 「stop のあと --now なしの disable」と「やめるときの戻し道がない」を通した。同じ日に作り直した）。
// unit は有効（enable）のままだと、止めても EC2 の再起動（AWS の保守でも起きる）で動き出し、古い DB で書き込みを受ける・
// 古い中身を S3 に上げる・写真を消す。そこで、命令を 1 つずつ当てはめて「稼働」と「自動起動」を計算し、次を確かめる。
//  (1) 手順の節の本文の命令と、5.0 の表の命令が、段ごとに同じ順で同じ（--now の有無も）
//  (2) 表の「あとの状態」が、計算した状態と同じ
//  (3) どの命令の直後でも「停止・自動あり」なら、表に「再起動で動いてよい：理由」がある（次の命令の前に再起動しうる）
//  (4) 段のあとに「稼働・自動」でない unit があれば、表に「戻す：命令」（実行すると両方が稼働・自動になる）か
//      「戻さない：理由」「先へ進む：理由」がある
//  (5) 手順の一覧にない節に命令を足していない・ほかの節の途中までを借りていない（借りた先の命令は、ここで計算できない）
//  (6) 表の「対象」は節ごとに決まった名前だけ（状態は対象の名前で引き継ぐので、字を変えると引き継ぎが切れる）。本文が太字で
//      EC2 を名指しした段は、表の対象と同じ。unit と動詞の組は許したものだけ（打ちまちがい・.timer の抜けは、黙って無視しない）
//  (8) 「時刻を控え」と書いた段には「1 秒以上あける」がある（checkStopClock。時刻は秒までなので。2026-12-06）
//  (7) 手順の途中の段へ、ほかの節から入らない（合流すると、表の「両方が稼働・自動から始める」が崩れる）。
//      例外は「古い EC2 をインスタンスごと止めてから 5.3 の 2 から」で、その行にそう書く
//  (8) 起動のたびの戻し（cookshare-restore）：5.3.2 の新しい EC2 は切る。5.3.1 の新しい EC2 を動かすときは有効に戻す
//  (9) ほかの手順の節の段（「X の N」「X の N・M」「X の N〜M」。範囲は 1 段ずつに広げる）を指していて、その段に systemctl の命令が
//      あれば、同じ行に「借りる：理由」（借りても状態が崩れない理由）か「参照だけ：理由」（命令を打たない説明）が要る。
//      「X の N の『…』」（段の中の名前のついた部分）と「5.3 の 2 から」の道は印なしでよい（2026-11-29、4-1 の見直しの R6）
//  (10) EC2 ごと動かす命令（aws ec2 start-instances・reboot-instances）は状態を計算できないので書かない。止める命令（stop-instances）は、
//      「インスタンスごと止めてから 5.3 の 2 から」の道の行だけ（R6）
//  (11) 「借りる：…書き写して…」と書いた段（借り先の命令を、状態を計算するためにこの段にも写した段。5.3.1 の 6）は、借り先の段の
//      状態を変える命令が全部、同じ順で写してある（借り先に命令を足したのに写した側が古いまま、を止める。2026-12-01、4-1 のインフラの小さい S5）
// 見られないもの（人が見る）：「書き写して」と書かずに写した段・理由が正しいか（「借りる：」の理由もふくむ。借りた先の状態を、借りた側へ計算で引き継ぐことはしない。
// 計算すると、使わない EC2 をわざと止めたままにする正しい借り方〔4.7.1 の 1〕も止めてしまうため）・「戻す」を使ってよい条件・太字で名指ししていない段をどの EC2 で打つか・
// systemctl を書かずに「止める」と書いた所・手順でない節の、番号のない行に足した手順
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

// 状態を計算する手順の節と、命令があっても手順でない節（確かめた記録・未確認の一覧）。どちらにもない節の命令は止める
const PROCEDURES = ['4.4', '4.6', '4.7', '4.7.1', '5.1', '5.2', '5.3', '5.3.1', '5.3.2', '5.4', '5.6']
const NOT_PROCEDURES = ['3', '3.1', '3.1.1', '3.2', '3.3', '5.0', '8']
const TRACKED = ['cookshare', 'cookshare-backup.timer']
const CHANGING = ['stop', 'start', 'restart', 'enable', 'disable']
// 状態を変えてよい unit と、その動詞。TRACKED の 2 つはどの動詞でもよい（状態を計算する）
const OTHER_UNITS = { 'cookshare-backup': ['start'], 'cookshare-restore': ['restart', 'enable', 'disable'] }
// 表の「対象」に書いてよい名前（節ごと）
const HOSTS = { '4.7': ['使わないほうの EC2'], '5.3': ['古い EC2'], '5.3.1': ['新しい EC2', '古い EC2'], '5.3.2': ['新しい EC2', '古い EC2'] }
const DEFAULT_HOSTS = ['その EC2']
const allowed = (verb, units) => units.length > 0 && units.every((u) => TRACKED.includes(u) || OTHER_UNITS[u]?.includes(verb))
const READING = ['show', 'is-active', 'is-enabled', 'status', 'daemon-reload', 'reset-failed', 'list-timers']

// 1 つの文字列の中の systemctl の命令を取り出す（命令は、英数字と記号が空白で続くところまで）
function commandsIn(text) {
  return [...text.matchAll(/systemctl((?:[ \t]+[A-Za-z0-9_.@=-]+)+)/g)].flatMap((m) => {
    const words = m[1].trim().split(/\s+/)
    const verbAt = words.findIndex((w) => !w.startsWith('-'))
    if (verbAt < 0) return []
    const verb = words[verbAt]
    if (READING.includes(verb)) return []
    const units = words.filter((w, i) => i !== verbAt && !w.startsWith('-')).map((u) => u.replace(/\.service$/, ''))
    const now = words.includes('--now')
    return [{ verb, now, units, text: [verb, ...(now ? ['--now'] : []), ...units].join(' ') }]
  })
}

const initial = () => Object.fromEntries(TRACKED.map((u) => [u, { active: true, enabled: true }]))
const copy = (state) => Object.fromEntries(TRACKED.map((u) => [u, { ...state[u] }]))
const allOn = (state) => TRACKED.every((u) => state[u].active && state[u].enabled)
const stateName = ({ active, enabled }) => (active ? (enabled ? '稼働・自動' : '稼働・自動なし') : enabled ? '停止・自動あり' : '停止・自動なし')

function apply(state, { verb, now, units }) {
  for (const u of units.filter((x) => TRACKED.includes(x))) {
    if (verb === 'start' || verb === 'restart') state[u].active = true
    if (verb === 'stop') state[u].active = false
    if (verb === 'enable' || verb === 'disable') {
      state[u].enabled = verb === 'enable'
      if (now) state[u].active = verb === 'enable'
    }
  }
}

// 「印：理由」の理由が空でないか
const reason = (note, mark) => new RegExp(`${mark}：\\s*[^\\s|）。—―ー‐-]`).test(note)

// 本文を読む：手順の節の命令を「節 段」ごとにまとめる。5.0 の表の行も取る
function parse(text) {
  const problems = []
  const steps = new Map()
  const rows = []
  const stepHosts = new Map() // 本文が太字で名指しした EC2（「節 の 段」ごと）
  const borrows = [] // ほかの手順の節の段を指す所（4-1 の見直しの R6。借りた段に命令があれば、ここで計算できない）
  let section = ''
  let step = '段落'
  let carried = ''
  text.split(/\r?\n/).forEach((raw, i) => {
    // 行の終わりの \ は、次の行に続ける
    if (/\\$/.test(raw)) {
      carried += raw.slice(0, -1)
      return
    }
    const line = carried + raw
    carried = ''
    const heading = /^#{2,4} (\d+(?:\.\d+)*)/.exec(line)
    if (heading) {
      section = heading[1]
      step = '段落'
      return
    }
    const numbered = /^(\d+b?)\. /.exec(line)
    if (numbered) step = numbered[1]
    else if (line.trim() === '' || /^\S/.test(line) && !line.startsWith('```') && !line.startsWith('systemctl')) step = '段落'
    if (section === '5.0') {
      const cells = line.split('|').slice(1, -1).map((c) => c.trim())
      if (cells.length === 7 && cells[0] !== '手順' && !/^-+$/.test(cells[0])) {
        const [sec, no, host, commands, server, timer, note] = cells
        rows.push({ sec, no, host, commands: commandsIn(commands), states: [server, timer], note, line: i + 1 })
      }
      return
    }
    if (PROCEDURES.includes(section)) {
      if ((section !== '5.2' && /5\.2 の 2/.test(line)) || /\d\.\d(\.\d)? の \d+b? の[^。、」]{0,12}まで/.test(line)) {
        problems.push(`${i + 1} 行目：ほかの節の途中までを借りないでください（その節の命令として書き、段の表で状態を計算できるようにする）`)
      }
      if (/(この段|\d\.\d(\.\d)? の \d+b?)(を|は)行(わず|わない)/.test(line)) {
        problems.push(`${i + 1} 行目：段を飛ばして入る書き方です（手順は最初の段から行う）`)
      }
      if (/5\.3 の 2 から/.test(line) && !line.includes('インスタンスごと止め')) {
        problems.push(`${i + 1} 行目：5.3 の 2 から始めてよいのは、古い EC2 をインスタンスごと止めたときだけです（同じ行にそう書く）`)
      }
      // 「X の N」「X の N・M」「X の N〜M」：ほかの手順の節の段を指す所を、1 段ずつに広げて控える（命令があるかは、全部読んだあとで見る）
      for (const m of line.matchAll(/(\d\.\d(?:\.\d)?) の (\d+b?(?:[・〜]\d+b?)*)/g)) {
        if (m[1] === section || !PROCEDURES.includes(m[1])) continue
        const nos = []
        for (const part of m[2].split('・')) {
          const range = /^(\d+)〜(\d+)$/.exec(part)
          if (range) for (let n = Number(range[1]); n <= Number(range[2]); n++) nos.push(String(n))
          else nos.push(part)
        }
        const after = line.slice(m.index + m[0].length)
        borrows.push({
          line: i + 1,
          from: `${section} の ${step}`,
          keys: nos.map((n) => `${m[1]} の ${n}`),
          text: m[0],
          // 借りてよい形：上の「5.3 の 2 から」の道・段の中の名前のついた部分を指す（「X の N の『…』」）・同じ行に理由つきの印がある
          exempt: /^ から/.test(after) && m[0] === '5.3 の 2' || /^ ?の「/.test(after) || reason(line, '借りる') || reason(line, '参照だけ'),
          // 借り先の命令を、この段にも書き写した（「借りる：…書き写して…」と書いた行。5.3.1 の 6）。同じ行に別の場合の命令があるだけの行
          // （5.4 の「SSM が読めないなら …」）は写しではないので比べない
          borrowed: reason(line, '借りる') && /借りる：[^）]*書き写し/.test(line),
          // この行に書いた、状態を変える命令（段の入れ物ではなく行で見る：番号のない段落は、節の段落を 1 つの入れ物にまとめるため）
          own: commandsIn(line).filter((c) => CHANGING.includes(c.verb)),
        })
      }
      // EC2 ごと止める・動かす命令（4-1 の見直しの R6）：動かすと、自動で動く設定の unit が全部動き出すので、状態を計算できない。
      // 許すのは「インスタンスごと止めてから 5.3 の 2 から」の 1 つの道（その EC2 は作り直しで消す）だけ
      if (/\baws ec2 (start|reboot)-instances\b/.test(line)) {
        problems.push(`${i + 1} 行目：EC2 ごと動かす命令は、unit の状態を計算できません（止めた unit も、自動で動く設定なら動き出す）。systemctl で書く`)
      }
      if (/\baws ec2 stop-instances\b/.test(line) && !(line.includes('インスタンスごと止め') && /2 へ|5\.3 の 2 から/.test(line))) {
        problems.push(`${i + 1} 行目：EC2 ごと止める命令を使ってよいのは、古い EC2 をインスタンスごと止めて 5.3 の 2 から作り直すときだけです（同じ行にそう書く）`)
      }
    }
    const found = commandsIn(line)
    if (NOT_PROCEDURES.includes(section)) {
      // 確かめた記録の表の行はよいが、番号つきの手順として命令を足すと、状態を計算できない
      if (numbered && found.some((c) => CHANGING.includes(c.verb))) {
        problems.push(`${i + 1} 行目：手順でない節「${section}」に、番号つきの手順で systemctl の命令があります`)
      }
      return
    }
    if (PROCEDURES.includes(section)) {
      if (/\bservice\s+cookshare\S*\s+(start|stop|restart)\b/.test(line)) {
        problems.push(`${i + 1} 行目：service の命令は状態を計算できません（systemctl で書く）`)
      }
      // 後ろに何も続かない systemctl（動詞が次の行）・引用符などで unit が読めない命令
      if (/systemctl[ \t]*$/.test(line) || /systemctl(?:[ \t]+[A-Za-z0-9_.@=-]+)+[ \t]+["'$*]/.test(line)) {
        problems.push(`${i + 1} 行目：読めない systemctl の書き方です（動詞と unit を同じ行に、引用符なしで書く）`)
      }
    }
    if (!found.length) return
    if (!PROCEDURES.includes(section)) {
      problems.push(`${i + 1} 行目：手順の一覧にない節「${section}」に systemctl の命令があります（check-runbook.mjs の PROCEDURES と 5.0 の表に足す）`)
      return
    }
    for (const c of found.filter((c) => !CHANGING.includes(c.verb))) {
      problems.push(`${i + 1} 行目：知らない動詞「${c.verb}」です（check-runbook.mjs に、状態がどう変わるかを足す）`)
    }
    const key = `${section} の ${step}`
    if (!steps.has(key)) steps.set(key, [])
    const changing = found.filter((c) => CHANGING.includes(c.verb))
    for (const c of changing.filter((c) => !allowed(c.verb, c.units))) {
      problems.push(`${i + 1} 行目：許していない命令「${c.text}」です（unit の名前を確かめる。許すなら check-runbook.mjs の OTHER_UNITS に足す）`)
    }
    steps.get(key).push(...changing)
    const named = /\*\*(新しい EC2|古い EC2)\*\* で/.exec(line)?.[1]
    if (named && changing.length) stepHosts.set(key, named)
  })
  // (11) 「借りる」と書いた段が、借り先の命令を自分の段にも書き写しているとき（5.3.1 の 6 が 4.4 の 4・5 を写す形）：
  // 借り先の段の状態を変える命令が全部、同じ順で、写した段にあるか（借り先に命令を足したのに、写した側が古いままを止める。
  // 2026-12-01、4-1 のインフラの小さい S5＝書き写しの A3。写すのは、写した段で状態を計算するため）
  for (const b of borrows) {
    const own = b.own
    if (!b.borrowed || own.length === 0) continue
    const theirs = b.keys.flatMap((k) => steps.get(k) ?? [])
    let at = 0
    const missing = []
    for (const c of theirs) {
      const i = own.findIndex((o, j) => j >= at && o.text === c.text)
      if (i < 0) missing.push(c.text)
      else at = i + 1
    }
    if (missing.length) {
      problems.push(`${b.line} 行目（${b.from}）：借りた段「${b.text}」の命令を書き写していますが、借り先と食いちがいます（写した段に、借り先の順で無い命令：${missing.join('・')}）`)
    }
  }
  // 借りた段に状態を変える命令があれば止める（命令のない段＝確かめ・読むだけの段は、借りてもここの状態は変わらない）
  for (const b of borrows) {
    if (b.exempt) continue
    const withCommands = b.keys.filter((k) => (steps.get(k) ?? []).length > 0)
    if (withCommands.length) {
      problems.push(`${b.line} 行目（${b.from}）：ほかの手順の段「${b.text}」を借りています。${withCommands.join('・')} には systemctl の命令があるので、ここでは状態を計算できません（その命令を、この節の段として書く。借りても状態が崩れないなら、同じ行に「借りる：理由」、説明で触れるだけなら「参照だけ：理由」を書く）`)
    }
  }
  return { problems, steps, rows, stepHosts }
}

export function checkRunbook(text) {
  const { problems, steps, rows, stepHosts } = parse(text)
  if (steps.size && !rows.length) problems.push('5.0 の段の表がありません')

  const seen = new Set()
  const rowKeys = new Set()
  const lastNo = new Map()
  const states = new Map()
  const restore = new Map() // 起動のたびの戻しの自動起動（節と EC2 ごと）
  for (const row of rows) {
    const key = `${row.sec} の ${row.no}`
    const at = `5.0 の表（${row.line} 行目・${key}）`
    seen.add(key)
    if (!(HOSTS[row.sec] ?? DEFAULT_HOSTS).includes(row.host)) {
      problems.push(`${at}：対象「${row.host}」は使えません（${(HOSTS[row.sec] ?? DEFAULT_HOSTS).join('・')} のどれか）`)
    }
    if (stepHosts.has(key) && stepHosts.get(key) !== row.host) {
      problems.push(`${at}：本文の対象とちがいます（本文：${stepHosts.get(key)}／表：${row.host}）`)
    }
    if (rowKeys.has(key)) problems.push(`${at}：同じ段の行が 2 つあります`)
    rowKeys.add(key)
    const no = Number.parseInt(row.no, 10)
    if (no < lastNo.get(row.sec)) problems.push(`${at}：段の順がちがいます（状態は表の上から順に引き継ぐ）`)
    if (!Number.isNaN(no)) lastNo.set(row.sec, no)
    const body = (steps.get(key) ?? []).map((c) => c.text)
    const listed = row.commands.map((c) => c.text)
    if (!body.length) problems.push(`${at}：本文に命令がありません`)
    else if (body.join(' / ') !== listed.join(' / ')) {
      problems.push(`${at}：本文と命令がちがいます（本文：${body.join(' / ')}／表：${listed.join(' / ')}）`)
    }
    // 状態は、節と EC2 ごとに、表の上から順に引き継ぐ（どの手順も、両方が稼働・自動から始める）
    const owner = `${row.sec} ${row.host}`
    const state = states.get(owner) ?? initial()
    states.set(owner, state)
    for (const command of row.commands) {
      apply(state, command)
      if (command.units.includes('cookshare-restore') && (command.verb === 'enable' || command.verb === 'disable')) {
        restore.set(owner, command.verb === 'enable')
      }
      const revived = TRACKED.filter((u) => !state[u].active && state[u].enabled)
      if (revived.length && !reason(row.note, '再起動で動いてよい')) {
        problems.push(`${at}：「${command.text}」の直後は、${revived.join('・')} が止まっていても再起動で動き出します（disable --now にするか「再起動で動いてよい：理由」を書く）`)
      }
    }
    TRACKED.forEach((u, i) => {
      if (row.states[i] !== stateName(state[u])) {
        problems.push(`${at}：${u} の状態がちがいます（表：${row.states[i]}／命令から計算：${stateName(state[u])}）`)
      }
    })
    for (const u of TRACKED.filter((u) => stateName(state[u]) === '稼働・自動なし')) {
      problems.push(`${at}：${u} が「稼働・自動なし」で段が終わっています（再起動で黙って止まる。この形で終わる手順はない）`)
    }
    if (row.host === '新しい EC2') {
      const enabled = restore.get(owner) ?? true
      if (row.sec === '5.3.2' && enabled) {
        problems.push(`${at}：使わなくなる新しい EC2 は cookshare-restore を切ってください（印がないと、再起動で戻しが走って札と鍵を取る）`)
      }
      // 引き継ぎで動かすとき、前に 5.3.2 で切っていることがあるので、同じ段で有効に戻す
      if (row.sec === '5.3.1' && allOn(state) && !row.commands.some((c) => c.verb === 'enable' && c.units.includes('cookshare-restore'))) {
        problems.push(`${at}：新しい EC2 を動かす段で cookshare-restore を有効に戻してください（5.3.2 で切ったあとのやり直しがある）`)
      }
    }
    if (allOn(state)) continue
    const back = /戻す：(.*)$/.exec(row.note)?.[1]
    if (back !== undefined) {
      const reverted = copy(state)
      commandsIn(back).forEach((c) => apply(reverted, c))
      if (!allOn(reverted)) problems.push(`${at}：「戻す」の命令では戻しきれません（両方が稼働・自動にならない）`)
    } else if (!reason(row.note, '戻さない') && !reason(row.note, '先へ進む')) {
      problems.push(`${at}：ここでやめるときの戻し方がありません（「戻す：命令」「戻さない：理由」「先へ進む：理由」のどれかを書く）`)
    }
  }
  for (const key of steps.keys()) {
    if (!seen.has(key)) problems.push(`${key}：5.0 の表に行がありません`)
  }
  return problems
}

/**
 * 「時刻を控えて、そのあとに取ったバックアップを時刻で確かめる」段は、必ず「1 秒以上あける」と書いてあるか。
 * 時刻（S3 の snapshot-at・backup.log）は秒までしか残らないので、あけないと、止めたあとの写しが止めた時刻と同じ秒になり、
 * 「より新しい」で確かめられない（3 回目のデプロイ〔2026-12-06〕で実際に起きた。決まりの本体は infrastructure.md の 5.1 の 2）。
 * 見るのは行ごと：「時刻を控え」と書いた行に「1 秒以上あけ」がなければ止める。1 行もなければ、それも止める
 * （言い方を変えて検査が空振りしたまま、合格にしないため）。
 */
export function checkStopClock(text) {
  const lines = text.split(/\r?\n/).map((line, i) => ({ line, no: i + 1 })).filter(({ line }) => line.includes('時刻を控え'))
  if (!lines.length) return ['「時刻を控え」と書いた段が 1 つも見つかりません（言い方を変えたなら、checkStopClock も直す）']
  return lines
    .filter(({ line }) => !line.includes('1 秒以上あけ'))
    .map(({ line }) => `「時刻を控え」の段に「1 秒以上あける」がありません（時刻は秒までなので、同じ秒になると確かめられない）：${line.trim().slice(0, 40)}…`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2] ?? 'docs/infrastructure.md'
  const text = readFileSync(file, 'utf8')
  const problems = [...checkRunbook(text), ...checkStopClock(text)]
  for (const p of problems) console.log(`NG: ${file} の ${p}`)
  process.exit(problems.length ? 1 : 0)
}
