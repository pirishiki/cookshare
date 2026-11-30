// 預かりを書く・外す呼び出しは、決めた所だけ（決まりの本体は docs/checklist-before-writing.md の C5「預かりを書く所は 1 か所にまとめる」。
// 2026-11-30、4-1 の C-F6：投稿・編集の預かりを書く所が、画面の中の 30 か所あまりに散らばっていた）。
// どうするか（預ける・外す・何もしない）は計画の関数（cookPlan.ts・postPlan.ts・editPlan.ts）が決め、画面はその計画を当てはめるだけにする。
// この見張りは testing/sourceAst.ts の構文解析で、本体の .ts・.vue の `cs.<置き場>.<書く名前>(…)` を全部拾い、ファイル × 囲む関数ごとの件数が
// 下の一覧とちょうど同じかを見る（増えても減っても落ちる。足すときは、その関数が計画を当てはめる所か＝自分で決めていないかを見て、一覧と理由を直す）。
// 限界（見ない）：置き場を別名に入れて呼ぶ形（const s = cs.draft）・置き場を引数で渡す形（cookExec.ts の applyCookPlan は、置き場を受け取って計画を当てはめる部品）
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { parse, walk } from './testing/sourceAst'

/** 置き場 → 書く・外す名前（読むだけの名前＝get・peek・find・has・newestFor・takeBroken・persisted などは見ない） */
const WRITERS: Record<string, readonly string[]> = {
  draft: ['save', 'clear'],
  pendingPost: ['upsert', 'remove', 'discardIfOtherUser'],
  pendingEdit: ['save', 'remove', 'discardIfOtherUser'],
  cooks: ['put', 'adoptKey', 'dropKey', 'dropPendingCook', 'markPendingSent', 'dropPendingTip', 'discardIfOtherUser'],
}

/** 囲む関数の名前（関数の宣言・変数に入れた関数・メソッド。どれでもなければ「（上の段）」） */
function enclosingName(n: ts.Node): string {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isFunctionDeclaration(p) && p.name) return p.name.text
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text
    if (ts.isMethodDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isCallExpression(p.parent)) {
      // watch(…, () => …)・onBeforeUnmount(() => …) のような、呼び出しに渡した関数：呼んだ名前で数える
      const callee = p.parent.expression
      if (ts.isIdentifier(callee)) return `${callee.text}(…)`
    }
  }
  return '（上の段）'
}

/** 1 つのファイルの `cs.<置き場>.<書く名前>(…)` を、囲む関数ごとに数える。純粋な関数（下の悪い例で確かめる） */
export function stashWriters(src: string, file: string): Record<string, number> {
  const out: Record<string, number> = {}
  walk(parse(src, file), (n) => {
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return
    const method = n.expression.name.text
    const store = n.expression.expression
    if (!ts.isPropertyAccessExpression(store) || !ts.isIdentifier(store.expression) || store.expression.text !== 'cs') return
    if (!WRITERS[store.name.text]?.includes(method)) return
    const k = `${enclosingName(n)}：${store.name.text}.${method}`
    out[k] = (out[k] ?? 0) + 1
  })
  return out
}

describe('stashWriters（拾う・拾わない）', () => {
  it('書く名前を、囲む関数ごとに数える', () => {
    const src = [
      'function a() { cs.draft.clear(); cs.draft.clear() }',
      'const b = () => cs.pendingPost.upsert(x)',
      "watch(form, () => { cs.pendingEdit.remove(1) })",
      'cs.cooks.put(1, 2, {}, 3)',
    ].join('\n')
    expect(stashWriters(src, 'x.ts')).toEqual({ 'a：draft.clear': 2, 'b：pendingPost.upsert': 1, 'watch(…)：pendingEdit.remove': 1, '（上の段）：cooks.put': 1 })
  })
  it('読むだけの名前・cs でない入れ物は拾わない', () => {
    expect(stashWriters('cs.draft.peek(); cs.pendingPost.find(k); other.draft.clear(); cs.flash.clear()', 'x.ts')).toEqual({})
  })
  it('.vue の script の中も拾う', () => {
    expect(stashWriters('<template><p /></template>\n<script setup lang="ts">\ncs.draft.save(d)\n</script>\n', 'x.vue')).toEqual({ '（上の段）：draft.save': 1 })
  })
})

/** src の下の本体の .ts・.vue（テスト・テストの部品・置き場そのものを除く） */
function sourceFiles(): string[] {
  const out: string[] = []
  const visit = (rel: string) => {
    for (const d of readdirSync(rel === '' ? __dirname : `${__dirname}/${rel}`, { withFileTypes: true })) {
      const p = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isDirectory()) {
        if (d.name !== 'testing') visit(p)
      } else if (/\.(ts|vue)$/.test(d.name) && !/\.(test|spec)\.ts$/.test(d.name) && !d.name.endsWith('.d.ts')) out.push(p)
    }
  }
  visit('')
  return out.sort()
}

/**
 * ファイル → 囲む関数：置き場.名前 → 件数（ちょうど）。どの関数も「計画を当てはめる」所か、計画のない決まった後始末（理由は各ファイルのコメント）。
 * CookSection：runCook・runTip が計画（planCook・planTip）、restore が planRestore を当てはめる。
 * NewView：writePending・dropPending・noteSent・stashWhileSending・undoSendingStash・dropPendingIfUnchanged・handOffAlreadySaved が置き場を書く部品で、
 *   どれを呼ぶかは postPlan.ts の計画が決める。上の段は開いたときの ①・②（planPostDraft・planPostPending）。
 *   handOverKeptInput・goLoginKeeping・openParent は、親を読めた／読めなかった・ログイン画面へ移る出来事の後始末（計画の外。理由は各関数のコメント）
 * EditView：writePendingEdit・dropPendingEdit・stashWhileSending・undoSendingStash が書く部品で、どれを呼ぶかは editPlan.ts の計画が決める。
 *   load は開いたときの ①・②、restoreForDeleted は planEditDeleted、afterSaved・save は planEditReply を当てはめる。
 *   onBeforeUnmount・repost は「投稿し直す」の引き継ぎ（計画の外）
 * afterLogin.ts：ログインしたときに、別の人の預かりを捨てる（3 つの置き場をまとめて片づける所）。
 * createCookShare.ts は cs を通さず置き場を直接持つので、ここには出ない（ログイン画面の預かりを編集の預かりに移す所）
 */
const EXPECTED: Record<string, Record<string, number>> = {
  'afterLogin.ts': {
    'settleDraftsAfterLogin：cooks.discardIfOtherUser': 1,
    'settleDraftsAfterLogin：pendingEdit.discardIfOtherUser': 1,
    'settleDraftsAfterLogin：pendingPost.discardIfOtherUser': 1,
  },
  'components/CookSection.vue': {
    // restore：planRestore の計画を当てはめる（期限切れ・札を使う・中身のないコツ・ほかの記録のコツ）
    'restore：cooks.adoptKey': 1,
    'restore：cooks.dropKey': 1,
    'restore：cooks.dropPendingTip': 2,
    'restore：cooks.put': 1,
    // runTip：planTip の計画を当てはめる（記録の計画は cookExec.ts の applyCookPlan が当てはめる）
    'runTip：cooks.dropPendingTip': 1,
    'runTip：cooks.put': 1,
  },
  'views/EditView.vue': {
    'afterSaved：pendingEdit.remove': 1,
    'dropPendingEdit：pendingEdit.remove': 1,
    'load：draft.clear': 1,
    'load：pendingEdit.remove': 3,
    'onBeforeUnmount(…)：draft.clear': 1,
    'repost：draft.clear': 1,
    'repost：draft.save': 1,
    'restoreForDeleted：draft.clear': 1,
    'restoreForDeleted：pendingEdit.remove': 1,
    'save：draft.clear': 1,
    'save：draft.save': 1,
    'save：pendingEdit.remove': 1,
    'save：pendingEdit.save': 1,
    'stashWhileSending：pendingEdit.save': 1,
    'undoSendingStash：pendingEdit.remove': 1,
    'undoSendingStash：pendingEdit.save': 2, // 送る前の預かりに戻す・送っていない書きかけとして残す（M1）
    'writePendingEdit：pendingEdit.save': 1,
  },
  'views/NewView.vue': {
    'dropPendingIfUnchanged：pendingPost.remove': 1,
    'dropPending：pendingPost.remove': 1,
    'goLoginKeeping：draft.clear': 1,
    'goLoginKeeping：draft.save': 1,
    'handOffAlreadySaved：pendingEdit.save': 1,
    'handOverKeptInput：draft.clear': 1,
    'handOverKeptInput：draft.save': 1,
    'handOverKeptInput：pendingPost.remove': 1,
    'handOverKeptInput：pendingPost.upsert': 1,
    'noteSent：pendingPost.upsert': 1,
    'openParent：draft.clear': 1,
    'openParent：pendingPost.remove': 1,
    'stashWhileSending：pendingPost.upsert': 1,
    'undoSendingStash：pendingPost.remove': 1,
    'undoSendingStash：pendingPost.upsert': 2, // 送る前の預かりに戻す・送っていない書きかけとして残す（M1）
    'writePending：pendingPost.upsert': 1,
    '（上の段）：draft.clear': 2,
    '（上の段）：pendingPost.discardIfOtherUser': 1,
    '（上の段）：pendingPost.remove': 1,
  },
}

describe('実物：預かりを書く呼び出しは、決めた所だけ', () => {
  const actual = Object.fromEntries(
    sourceFiles()
      .filter((f) => !['draft.ts', 'cookStore.ts', 'commentStore.ts'].includes(f))
      .map((f) => [f, stashWriters(readFileSync(`${__dirname}/${f}`, 'utf8'), f)] as const)
      .filter(([, m]) => Object.keys(m).length > 0),
  )
  it('ファイル × 囲む関数ごとの件数が、一覧とちょうど同じ', () => {
    expect(actual).toEqual(EXPECTED)
  })
})
