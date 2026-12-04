// CI の機械（Linux）で、本物の Chrome の通しの確認（e2e/）を動かす前に、日本語と絵文字のフォントが入っているかを確かめる。
// 使い方：node scripts/check-ci-fonts.mjs（.github/workflows/ci.yml の chrome-all が、フォントを入れたすぐあとに呼ぶ）
// 終了コード：0＝そろっている／1＝足りない・確かめられない（理由を出す）
//
// なぜ要るか（2026-12-05、4-4）：CI の機械には日本語のフォントが入っていない。ないまま e2e を動かすと、日本語が □ になり、
// 幅のちがう字で「横スクロールなし」「はみ出さない」を測る（落ちるべき確かめが通る・通るべき確かめが落ちる）。
// 入れる手順（apt-get install）が、名前の変更などで何も入れなくなっても、e2e は □ のまま「全部 OK」と出うる。だから、入れた結果を確かめる。
//
// 確かめること（3 つ）：
//   1. 「あ」（U+3042）を持つフォントが 1 つ以上ある
//   2. 「😋」（U+1F60B）を持つフォントが 1 つ以上あり、その中に、絵文字用のフォント（名前に Emoji と付くもの）がある（画面のボタンに絵文字を使う）
//   3. 日本語の sans-serif で選ばれるフォントが、1 の一覧にある
//      （画面の指定は frontend/src/style.css の `font-family: sans-serif`、言語は frontend/index.html の `lang="ja"`。
//        fc-match は、合うものがなくても何か 1 つを返す。日本語のフォントが入っていても、選ばれるのが別のフォントなら □ になる）
// 手元の Windows では使わない（fontconfig がない。手元の Chrome は、Windows に入っている日本語のフォントで測る）。
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// fontconfig の出力（1 行に 1 つのフォント。名前はカンマ区切りで、別の言語の名前が並ぶことがある）から、名前の一覧を作る
export function familiesOf(out) {
  const names = String(out ?? '')
    .split(/[\r\n,]/)
    .map((s) => s.trim())
    .filter((s) => s !== '')
  return [...new Set(names)]
}

// 命令の結果（status＝終了コード、out＝出力）を受け取り、問題の一覧を返す（空なら合格）。
// 命令が動かなかった（status が 0 でない・見つからなくて null）ときは、出力が何であっても合格にしない
export function judgeFonts({ ja, emoji, sansJa } = {}) {
  const problems = []
  const ran = (r) => r != null && r.status === 0
  const jaNames = ran(ja) ? familiesOf(ja.out) : []
  if (!ran(ja)) problems.push('日本語の字（あ）を持つフォントを調べる命令（fc-list）が動きませんでした')
  else if (jaNames.length === 0) problems.push('日本語の字（あ）を持つフォントが 1 つもありません（fonts-noto-cjk が入っていない）')

  if (!ran(emoji)) problems.push('絵文字（😋）を持つフォントを調べる命令（fc-list）が動きませんでした')
  else if (familiesOf(emoji.out).length === 0) problems.push('絵文字（😋）を持つフォントが 1 つもありません（fonts-noto-color-emoji が入っていない）')
  // 字を持っているだけでは足りない：絵文字用でないフォント（DejaVu Sans など）が、白黒の記号として 😋 を持つことがある。
  // 名前に Emoji と付くフォントがあることまで見る（入れるのは Noto Color Emoji）
  else if (!familiesOf(emoji.out).some((n) => /emoji/i.test(n))) {
    problems.push(`絵文字（😋）を持つフォントはありますが、絵文字用のフォント（名前に Emoji と付くもの）がありません：「${familiesOf(emoji.out).join(',')}」`)
  }

  if (!ran(sansJa)) problems.push('日本語の sans-serif で選ばれるフォントを調べる命令（fc-match）が動きませんでした')
  else if (ran(ja)) {
    // 一覧を調べる命令が動かなかったときは、比べる相手がないので、ここでは言わない（上の 1 行で止まっている）
    const picked = familiesOf(sansJa.out)
    // 名前は、丸ごと同じときだけ合うとする（「Noto Sans」は「Noto Sans CJK JP」ではない）
    if (!picked.some((n) => jaNames.includes(n))) {
      problems.push(`日本語の sans-serif で選ばれるフォント「${picked.join(',') || '（なし）'}」は、日本語の字を持つフォントの一覧にありません（日本語が □ になる）`)
    }
  }
  return problems
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' })
  return { status: r.status, out: r.stdout ?? '' }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const input = {
    ja: run('fc-list', [':charset=3042', 'family']),
    emoji: run('fc-list', [':charset=1f60b', 'family']),
    sansJa: run('fc-match', ['-f', '%{family}', 'sans-serif:lang=ja']),
  }
  const problems = judgeFonts(input)
  if (problems.length > 0) {
    for (const p of problems) console.error(`NG: ${p}`)
    process.exit(1)
  }
  console.log(`OK: 日本語のフォント ${familiesOf(input.ja.out).length} 個・絵文字のフォント ${familiesOf(input.emoji.out).length} 個。日本語の sans-serif は「${familiesOf(input.sansJa.out).join(',')}」`)
}
