// テストの品質を守る lint（仕組み 3）。アプリ本体のコードの書き方は、変える道が台帳を通るかの 1 つ（ledgerSelectors）だけを見る。
// 決まりの本体は docs/test-quality-lint.md。ここには規則の設定だけを書く。
// 作りの方針：「呼び方」を 1 つずつ止めると、別の書き方で回避される（レビューで 10 通り以上すり抜けた）。
// そこで、呼び方でなく「参照そのもの」（setTimeout という名前・skip という名前の取り出し）を止める。
import tseslint from 'typescript-eslint'
import vitest from 'eslint-plugin-vitest'
import vueParser from 'vue-eslint-parser'

// 本体の「変える道は台帳（changeLedger.ts の write）を通る」（2026-11-30、C-F3・F4 の再レビュー 1 回目の R3・ユーザー決定 A。決まりの本体は docs/change-ledger.md の 8 節）。
// 構文解析の見張り（src/change-ledger-static.test.ts）がすり抜けた形を、参照そのもので止める：session を別名・分割代入・代入で取り出す・
// session.call を呼ばずに取り出す（別名・bind）・GET 以外で呼ぶ・fetch・sendBeacon・XMLHttpRequest・write の展開。
// 許すのは、通信の部品（session.ts）・台帳（changeLedger.ts）・組み立て（createCookShare.ts・main.ts）だけ（下の設定の ignores）。
// 限界（止めない）：template の中の式・キーを文字で作る読み方（cs['session']）。人が見る（sourceAst.ts の冒頭と同じ考え）
const LEDGER_MSG = '変える道は changeLedger.ts の write を通す（session を別名にしない・session.call を GET 以外で呼ばない・取り出さない。fetch・sendBeacon・XMLHttpRequest は使わない）。docs/change-ledger.md の 8 節'
// 許す形の一覧で止める（2026-11-30、再レビュー 2 回目の推奨 4・ユーザー決定 A：1 回目は「止める形」を並べていて、as・非 null・三項・引数・
// オブジェクトの値・return ですり抜けた）。session（cs.session と、同じ名前のまま取り出した session）は、すぐ後ろに次の名前が続く形だけ許す：
const SESSION_OK = '/^(state|call|whenReady|logout|loginIf|loginIfNone|register)$/'
const ledgerSelectors = [
  // 1. 値として使わない（すぐ後ろに .名前 が続かない形は全部止める：別名・as・!・三項・引数・値・return・配列・代入）
  { selector: "MemberExpression[property.name='session']:not(MemberExpression > MemberExpression.object)", message: LEDGER_MSG },
  {
    selector:
      "Identifier[name='session']:not(MemberExpression > Identifier.object):not(MemberExpression > Identifier.property):not(ObjectPattern > Property > Identifier.key):not(ObjectPattern > Property > Identifier.value):not(TSPropertySignature > Identifier.key)",
    message: LEDGER_MSG,
  },
  // 2. 後ろに続けてよい名前は、いま本体が使うものだけ。添え字（session[x]・session['call']）は、中身が何でも止める
  //    （添え字の変数の名前が許す名前と同じだと、名前の比べをすり抜ける：const state = 'call'; cs.session[state]('PUT')。再レビュー 3 回目の R-3）
  { selector: `MemberExpression[computed=false][object.property.name='session']:not([property.name=${SESSION_OK}])`, message: LEDGER_MSG },
  { selector: `MemberExpression[computed=false][object.name='session']:not([property.name=${SESSION_OK}])`, message: LEDGER_MSG },
  { selector: "MemberExpression[computed=true][object.property.name='session']", message: LEDGER_MSG },
  { selector: "MemberExpression[computed=true][object.name='session']", message: LEDGER_MSG },
  // 3. call は呼ぶ形だけで、メソッドは文字の 'GET' だけ（テンプレートの GET も止める＝構文解析の見張りと同じ）
  ...['object.property.name', 'object.name'].flatMap((obj) => [
    { selector: `CallExpression[callee.property.name='call'][callee.${obj}='session']:not([arguments.0.value='GET'])`, message: LEDGER_MSG },
    { selector: `MemberExpression[property.name='call'][${obj}='session']:not(CallExpression > MemberExpression.callee)`, message: LEDGER_MSG },
  ]),
  // 4. 取り出すのは同じ名前のままだけ（{ session: s } は止める）
  { selector: "ObjectPattern > Property[key.name='session'][value.name!='session']", message: LEDGER_MSG },
  { selector: "CallExpression[callee.name='fetch']", message: LEDGER_MSG },
  { selector: "MemberExpression[property.name=/^(fetch|sendBeacon)$/]", message: LEDGER_MSG },
  { selector: "Identifier[name='XMLHttpRequest']", message: LEDGER_MSG },
  { selector: "CallExpression[callee.name='write'] > SpreadElement", message: LEDGER_MSG },
]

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

// 預かりの置き場の規則（本体だけ。2026-12-01、4-1 の C-F6 の再レビュー 1 回目の推奨 1・ユーザー決定 A「すべてを 1 つの受付に」）：
// sessionStorage・localStorage を本体から直接読まない（預かりは受付 stash.ts の書き手を通す。札は session.ts が deps で受け取る）。
// どの Storage を使うかを選ぶのは main.ts だけ。置き場を作る関数の名前は src/stash-writers-static.test.ts が見る。効いていることは src/testing/lint-rules.test.ts
const STORAGE_MSG = '預かりは受付（stash.ts）の書き手を通す。sessionStorage・localStorage を直接読まない（Storage は main.ts が選んで deps で渡す）'
const STORAGE_NAMES = ['sessionStorage', 'localStorage']
// 名前そのものを止める（2026-12-01、4-1 の C-F6 の再レビュー 5 回目の推奨 1・ユーザー決定「名前そのものを止める」：上の 2 つは、入れ物の名前
// 〔window・document など〕の字面だけを見ていて、window.top.sessionStorage・document.defaultView.sessionStorage・e.view.localStorage が通った）。
// 本体で sessionStorage・localStorage の名前を書いてよいのは、受け取った deps の欄（deps.sessionStorage）・型の欄・deps.X を渡す欄の名前だけ。
// 字（'sessionStorage'・`localStorage`）も止める。限界：字をつないで作る名前（'session' + 'Storage'）は止めない（故意の回避。test-quality-lint.md と同じ考え）
const STORAGE_NAME = '/^(session|local)Storage$/'
// deps の欄（deps.sessionStorage・{ sessionStorage: deps.sessionStorage }）を許すのは、受け取った deps を渡すファイル（DEPS_FILES）だけ
// （2026-12-02、再レビュー 6 回目の推奨 R4・ユーザー決定：前は deps という名前ならどのファイルでも通し、const deps = window で抜けた。
// DEPS_FILES の deps が関数の引数であることは src/stash-imports-static.test.ts が確かめる）
const DEPS_FILES = ['src/stash.ts', 'src/createCookShare.ts', 'src/session.ts']
const storageSelectorsWith = (allowDeps) => [
  {
    selector: allowDeps
      ? `Identifier[name=${STORAGE_NAME}]:not(MemberExpression[object.name='deps'] > Identifier.property):not(TSPropertySignature > Identifier.key):not(Property[value.object.name='deps'] > Identifier.key)`
      : `Identifier[name=${STORAGE_NAME}]:not(TSPropertySignature > Identifier.key)`,
    message: STORAGE_MSG,
  },
  { selector: `Literal[value=${STORAGE_NAME}]`, message: STORAGE_MSG },
  { selector: 'TemplateElement[value.cooked=/(session|local)Storage/]', message: STORAGE_MSG },
]
// 本体で、何を読み込むかが import の決まりから見えない書き方（Vite のまとめて読み込む import.meta.glob・require）を止める
// （2026-12-02、再レビュー 6 回目の必須＝検査の網のすり抜けの 11 回目：本体では止まらず、stash.ts を読み込めた。
// 守りそのものは「stash.ts が守りの外の口を書き出さない」で持ち、ここは補助）
const HIDDEN_LOAD_MSG = '本体では、何を読み込むかが import の決まりから見えない書き方（動的な import・import.meta.glob・require・import x = require・eval）を使わない（docs/screen-design.md の 2.4 節）'
// import.meta は「import.meta.env」の形だけ許す（許す形の一覧。2026-12-02、再レビュー 7 回目の小さい 4：止める形を並べると、
// 分割代入〔const { glob } = import.meta〕・添え字〔import.meta['glob']〕・?. が通った）。eval・new Function は既製の規則（hiddenLoadRules）で止める
const hiddenLoadSelectors = [
  { selector: 'MetaProperty[meta.name=import]:not(MemberExpression[property.name=env] > MetaProperty.object)', message: HIDDEN_LOAD_MSG },
  { selector: "CallExpression[callee.name='require']", message: HIDDEN_LOAD_MSG },
  { selector: 'TSExternalModuleReference', message: HIDDEN_LOAD_MSG },
  { selector: 'ImportExpression', message: HIDDEN_LOAD_MSG },
]
// 字を実行する道（eval・new Function・setTimeout に字を渡す）：既製の規則で、書き方によらず止める
const hiddenLoadRules = { 'no-eval': 'error', 'no-implied-eval': 'error', 'no-new-func': 'error' }
const storageRules = {
  // sessionStorage.setItem(…)・const s = localStorage など、名前の参照を全部止める
  'no-restricted-globals': ['error', ...STORAGE_NAMES.map((name) => ({ name, message: STORAGE_MSG }))],
  // window.sessionStorage・globalThis['localStorage']・const { sessionStorage } = window など
  'no-restricted-properties': [
    'error',
    ...['globalThis', 'window', 'self', 'global', 'document'].flatMap((object) => STORAGE_NAMES.map((property) => ({ object, property, message: STORAGE_MSG }))),
  ],
}

// 画面に鍵（書き手）を渡さない規則（本体だけ。2026-12-01、4-1 の C-F6 の再レビュー 4 回目・ユーザー決定「鍵を渡さない形にする」。
// 決まりの本体は docs/screen-design.md の 2.4 節「預かりの受付（離れた画面の後始末）」）。画面の口（useStash の結果）には書く口が実物ごとない。
// 残る道は、受付の中身を引く口を import することだけなので、import の形（名前つき・別名・名前空間・書き出しの中継）を全部止める。
// 受付を作るのは createCookShare.ts（createStash・frontOf）、依頼書を実行するのは stash.ts（applyOp）、画面の口をもらうのは context.ts（useScreenStash）。
// 中の書き手は書き出さない（テストは createCookShare の onStash で受け取る）。この規則は「うっかり」を止める補助で、
// 守りそのものは「stash.ts が守りの外の口を書き出さない」が持つ（2026-12-02、再レビュー 7 回目・ユーザーと決めた割り切り）。
// 効いていることは src/testing/lint-rules.test.ts
const STASH_MSG = '画面は受付の中身（書き手）を引かない。預かりに書くときは useStash() の run に stashOps.ts の op を渡す（docs/screen-design.md の 2.4 節）'
const stashImports = (names) => ({
  'no-restricted-imports': ['error', { patterns: [{ regex: '(^|/)stash(Ops)?([.][cm]?[jt]s)?([?#].*)?$', importNames: names, message: STASH_MSG }] }],
})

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
  {
    // 本体（.ts・.vue）：変える道は台帳を通る（上の ledgerSelectors）。テストの規則はかけない
    files: ['src/**/*.{ts,vue}'],
    ignores: ['src/**/*.{test,spec}.{ts,tsx}', 'src/testing/**', 'src/**/*.d.ts', ...DEPS_FILES, 'src/changeLedger.ts', 'src/main.ts'],
    languageOptions: { parser: vueParser, parserOptions: { parser: tseslint.parser, extraFileExtensions: ['.vue'], sourceType: 'module' } },
    rules: { 'no-restricted-syntax': ['error', ...ledgerSelectors, ...storageSelectorsWith(false), ...hiddenLoadSelectors] },
  },
  {
    // 受付（stash.ts）：台帳の決まりと、deps の欄を許す storage の名前の決まり（同じ規則の名前は後ろの設定が上書きするので、別に置く）
    files: ['src/stash.ts'],
    languageOptions: { parser: tseslint.parser },
    rules: { 'no-restricted-syntax': ['error', ...ledgerSelectors, ...storageSelectorsWith(true), ...hiddenLoadSelectors] },
  },
  {
    // 台帳の決まりの外の本体（通信の部品・組み立て）：storage の名前の決まり（deps の欄を許す）と、見えない読み込みの決まり
    files: DEPS_FILES.filter((f) => f !== 'src/stash.ts'),
    languageOptions: { parser: tseslint.parser },
    rules: { 'no-restricted-syntax': ['error', ...storageSelectorsWith(true), ...hiddenLoadSelectors] },
  },
  {
    // 台帳：storage の名前の決まり（deps を使わないので許さない）と、見えない読み込みの決まり。main.ts は Storage を選ぶ所なので除く
    files: ['src/changeLedger.ts'],
    languageOptions: { parser: tseslint.parser },
    rules: { 'no-restricted-syntax': ['error', ...storageSelectorsWith(false), ...hiddenLoadSelectors] },
  },
  {
    // 本体（.ts・.vue）：受付の中身を引く口を import しない（上の stashImports）。受付そのもの（stash.ts）・組み立て（createCookShare.ts）・
    // 画面の口をもらう所（context.ts の useStash）は下で別に決める
    files: ['src/**/*.{ts,vue}'],
    ignores: ['src/**/*.{test,spec}.{ts,tsx}', 'src/testing/**', 'src/**/*.d.ts', 'src/stash.ts', 'src/createCookShare.ts', 'src/context.ts'],
    languageOptions: { parser: vueParser, parserOptions: { parser: tseslint.parser, extraFileExtensions: ['.vue'], sourceType: 'module' } },
    rules: stashImports(['createStash', 'frontOf', 'applyOp', 'useScreenStash']),
  },
  {
    // 組み立て：受付を作って表を置く（createStash・frontOf）だけ
    files: ['src/createCookShare.ts'],
    languageOptions: { parser: tseslint.parser },
    rules: stashImports(['applyOp', 'useScreenStash']),
  },
  {
    // 画面の口をもらう所（useStash＝useScreenStash）だけ。受付を作らない
    files: ['src/context.ts'],
    languageOptions: { parser: tseslint.parser },
    rules: stashImports(['createStash', 'frontOf', 'applyOp']),
  },
  {
    // 本体（.ts・.vue）：字を実行する道（eval・new Function・setTimeout に字）を止める（上の hiddenLoadRules）。
    // no-implied-eval は、setTimeout などが全体の名前と分かるときだけ働くので、その名前をここで知らせる
    files: ['src/**/*.{ts,vue}'],
    ignores: ['src/**/*.{test,spec}.{ts,tsx}', 'src/testing/**', 'src/**/*.d.ts', 'src/main.ts'],
    languageOptions: { globals: { setTimeout: 'readonly', setInterval: 'readonly', execScript: 'readonly' } },
    rules: hiddenLoadRules,
  },
  {
    // 本体（.ts・.vue）：預かりの置き場に直接触らない（上の storageRules）。main.ts だけが Storage を選ぶ
    files: ['src/**/*.{ts,vue}'],
    ignores: ['src/**/*.{test,spec}.{ts,tsx}', 'src/testing/**', 'src/**/*.d.ts', 'src/main.ts'],
    languageOptions: { parser: vueParser, parserOptions: { parser: tseslint.parser, extraFileExtensions: ['.vue'], sourceType: 'module' } },
    rules: storageRules,
  },
)
