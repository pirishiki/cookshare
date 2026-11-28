// テストの品質を守る lint（仕組み 3）。アプリ本体のコードの書き方は見ない（テストだけ）。
// 決まりの本体は docs/test-quality-lint.md。ここには規則の設定だけを書く。
// 作りの方針：「呼び方」を 1 つずつ止めると、別の書き方で回避される（レビューで 10 通り以上すり抜けた）。
// そこで、呼び方でなく「参照そのもの」（setTimeout という名前・skip という名前の取り出し）を止める。
import tseslint from 'typescript-eslint'
import vitest from 'eslint-plugin-vitest'

const TIMER_MSG = '時間まかせの待ちを書かない。待ちは合図（gate・deferred・vi.advanceTimersByTime など）で書く（docs/test-quality-lint.md）。偽の時計の上でだけ、理由つきの eslint-disable-next-line で許す。'
const SKIP_MSG = '黙って飛ばす書き方（skip・skipIf・runIf・fails）を使わない。飛ばしたテストは「通った」ことにならないが緑になる（docs/test-quality-lint.md）。'

// ソースのファイルを読む形を、src/source-readers.test.ts の見張りが数えられる形（readFileSync を名前のまま import して呼ぶ）に限る
// （2026-11-28、再レビュー 5 回目の推奨 1・ユーザー決定 A：見張りを自分で広げず、import の形は lint で止める）。
// 名前空間・既定の import（fs.readFileSync）・別名（readFileSync as rf）・Vite の ?raw の取り込み・import.meta.glob を止める
const READ_MSG = 'ファイルは readFileSync を名前のまま import して読む（別名・fs.・?raw・import.meta.glob は、ソースを読む見張り src/source-readers.test.ts が数えられない）。ソースを読むなら testing/sourceAst.ts を通す。'
const sourceReadSelectors = [
  { selector: "ImportDeclaration[source.value=/^(node:)?fs(\\/promises)?$/] > ImportNamespaceSpecifier", message: READ_MSG },
  { selector: "ImportDeclaration[source.value=/^(node:)?fs(\\/promises)?$/] > ImportDefaultSpecifier", message: READ_MSG },
  { selector: "ImportSpecifier[imported.name=/^readFile/][local.name!=/^readFile(Sync)?$/]", message: READ_MSG },
  { selector: "ImportDeclaration[source.value=/^(node:)?fs\\/promises$/]", message: READ_MSG },
  { selector: 'ImportDeclaration[source.value=/[?](raw|inline|url)$/]', message: READ_MSG },
  { selector: "MemberExpression[object.type='MetaProperty'][property.name='glob']", message: READ_MSG },
  { selector: "CallExpression[callee.name='require']", message: READ_MSG },
]

// 「skip」「only」などの名前を取り出す形を、呼ばなくても止める（const s = it.skip・ctx['skip']()・ctx[`skip`]()・分割代入）。
// only は vitest/no-focused-tests が見るが、it['only']・分割代入は見ないので、ここでも止める
const skipSelectors = ['skip', 'skipIf', 'runIf', 'fails', 'only'].flatMap((name) => [
  { selector: `MemberExpression[computed=false][property.name='${name}']`, message: SKIP_MSG },
  { selector: `MemberExpression[computed=true][property.value='${name}']`, message: SKIP_MSG },
  { selector: `MemberExpression[computed=true][property.type='TemplateLiteral'][property.quasis.0.value.cooked='${name}']`, message: SKIP_MSG },
  { selector: `ObjectPattern > Property[key.name='${name}']`, message: SKIP_MSG },
  // Vitest のテストの options で飛ばす・絞る形：it('x', { skip: true }, fn)・it('x', fn, { skip: true })
  // （呼び出し先は、テストを宣言する関数だけ：it・test・describe・suite と、.skip・.concurrent・.each(表)(…) つき。
  //  api.list({ skip: 0 }) のような、ふつうの関数に渡すふつうのオブジェクトは止めない）
  {
    selector: `:matches(CallExpression[callee.name=/^(it|test|describe|suite)$/], CallExpression[callee.object.name=/^(it|test|describe|suite)$/], CallExpression[callee.callee.object.name=/^(it|test|describe|suite)$/], CallExpression[callee.callee.object.object.name=/^(it|test|describe|suite)$/]) > ObjectExpression > Property[key.name='${name}']`,
    message: SKIP_MSG,
  },
])

// 全体の入れ物（globalThis・window・self・global）の名前
const GLOBAL_OBJECTS = '/^(globalThis|window|self|global)$/'

// 時計の名前を、別の形で取り出す回避を止める。うっかり書きそうな形（別名・変数で名前を渡す・動的 import）は止める。
// 故意の回避（文字を足し算した名前を Reflect で読むなど）は止めない＝本体の「限界」に書いた（docs/test-quality-lint.md）
const timerPatternSelectors = [
  // const { setTimeout: st } = globalThis
  ...['setTimeout', 'setInterval'].map((name) => ({ selector: `ObjectPattern > Property[key.name='${name}']`, message: TIMER_MSG })),
  // const g = globalThis; g.setTimeout(…)（入れ物を別名に入れる回避）
  // （TypeScript では、(globalThis as any) のように型の断言が付くので、付く形・付かない形の両方を止める）
  ...['', '.expression'].flatMap((via) => [
    { selector: `VariableDeclarator[init${via}.name=${GLOBAL_OBJECTS}]`, message: '全体の入れ物（globalThis・window など）を別名に入れない。時計の回避になる（docs/test-quality-lint.md）。' },
    { selector: `AssignmentExpression[right${via}.name=${GLOBAL_OBJECTS}]`, message: '全体の入れ物（globalThis・window など）を別名に入れない。時計の回避になる（docs/test-quality-lint.md）。' },
    // globalThis[k]・globalThis[`setTimeout`]・globalThis['set' + 'Timeout']（名前が文字として決まらない読み方）
    {
      selector: `MemberExpression[computed=true][object${via}.name=${GLOBAL_OBJECTS}][property.type!='Literal']`,
      message: '全体の入れ物を、文字として決まらない名前で読まない。時計の回避になる（docs/test-quality-lint.md）。',
    },
  ]),
  // await import('node:timers/promises')（動的な取り込み。静的な import は no-restricted-imports が止める）
  { selector: `ImportExpression[source.value=/timers/]`, message: TIMER_MSG },
  // 入れ物が何であっても（(globalThis as any).setTimeout・二重の型断言の別名 g.setTimeout など）、.setTimeout・.setInterval の参照そのものを止める
  { selector: `MemberExpression[computed=false][property.name=/^(setTimeout|setInterval)$/]`, message: TIMER_MSG },
]

// 時計の規則（setTimeout・setInterval の参照・取り込み）。テストのファイルだけにかける（部品の fakeApi.ts・harness.ts は意図して使う）
const timerRules = {
  // setTimeout(...)・(0, setTimeout)(...)・run(setTimeout)・const t = setTimeout など、名前の参照を全部止める
  'no-restricted-globals': ['error', ...['setTimeout', 'setInterval'].map((name) => ({ name, message: TIMER_MSG }))],
  // globalThis.setTimeout・window['setTimeout']・setTimeout.call など
  'no-restricted-properties': [
    'error',
    ...['globalThis', 'window', 'self', 'global'].flatMap((object) =>
      ['setTimeout', 'setInterval'].map((property) => ({ object, property, message: TIMER_MSG })),
    ),
  ],
  // import { setTimeout as sleep } from 'node:timers/promises' のような「待つ道具」の取り込み
  'no-restricted-imports': [
    'error',
    { paths: ['node:timers/promises', 'timers/promises', 'node:timers', 'timers'].map((name) => ({ name, message: TIMER_MSG })) },
  ],
}

// 「飛ばす・絞る・確かめない」を止める規則（どのテスト関連ファイルにもかける）
const qualityRules = {
  // it.skip / describe.skip / xit ＝ 常に「通った」ことにならない偽の合格を止める
  'vitest/no-disabled-tests': 'error',
  // it.only / describe.only ＝ 残ると、ほかのテストが黙って走らなくなる
  'vitest/no-focused-tests': 'error',
}

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**'] },
  {
    // 使われていない eslint-disable を残さない（理由の古い許可が積もらないように）。
    // eslint-disable の「理由・件数」を縛る検査は frontend/src/testing/lint-rules.test.ts
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },
  {
    // テストのファイル：全部の規則
    files: ['src/**/*.{test,spec}.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    plugins: { vitest },
    rules: {
      ...qualityRules,
      // 確かめを補助関数の中に置くときは、その関数の名前を assert〜 か expect〜 で始める（check〜 などは許さない）
      // ※名前だけで通るので、中身のない assertNothing() は止められない（docs/test-quality-lint.md の「限界」）
      'vitest/expect-expect': ['error', { assertFunctionNames: ['expect', 'expect*', 'assert*'] }],
      // expect(値, '説明') の第 2 引数（Vitest の説明文）は正しい使い方なので、2 つまで許す
      'vitest/valid-expect': ['error', { maxArgs: 2 }],
      'no-restricted-syntax': ['error', ...skipSelectors, ...timerPatternSelectors, ...sourceReadSelectors],
      ...timerRules,
    },
  },
  {
    // テストの部品（standardScenes.ts は、ここで it を作る。抜けると場面を落とす仕組みの中心）：飛ばす・絞るだけ止める。
    // 時計は fakeApi.ts・harness.ts が意図して使うので対象外
    files: ['src/testing/**/*.ts'],
    ignores: ['src/**/*.{test,spec}.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    plugins: { vitest },
    rules: {
      ...qualityRules,
      'no-restricted-syntax': ['error', ...skipSelectors, ...sourceReadSelectors],
    },
  },
)
