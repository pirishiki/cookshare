// テストの品質を守る lint（仕組み 3）。アプリ本体のコードの書き方は見ない（テストだけ）。
// 決まりの本体は docs/test-quality-lint.md。ここには規則の設定だけを書く。
// 作りの方針：「呼び方」を 1 つずつ止めると、別の書き方で回避される（レビューで 10 通り以上すり抜けた）。
// そこで、呼び方でなく「参照そのもの」（setTimeout という名前・skip という名前の取り出し）を止める。
import tseslint from 'typescript-eslint'
import vitest from 'eslint-plugin-vitest'

const TIMER_MSG = '時間まかせの待ちを書かない。待ちは合図（gate・deferred・vi.advanceTimersByTime など）で書く（docs/test-quality-lint.md）。偽の時計の上でだけ、理由つきの eslint-disable-next-line で許す。'
const SKIP_MSG = '黙って飛ばす書き方（skip・skipIf・runIf・fails）を使わない。飛ばしたテストは「通った」ことにならないが緑になる（docs/test-quality-lint.md）。'

// 「skip」などの名前を取り出す形を、呼ばなくても止める（const s = it.skip・ctx['skip']()・分割代入）
const skipSelectors = ['skip', 'skipIf', 'runIf', 'fails'].flatMap((name) => [
  { selector: `MemberExpression[computed=false][property.name='${name}']`, message: SKIP_MSG },
  { selector: `MemberExpression[computed=true][property.value='${name}']`, message: SKIP_MSG },
  { selector: `ObjectPattern > Property[key.name='${name}']`, message: SKIP_MSG },
])

// 時計の名前を、別の形で取り出す回避（const { setTimeout: st } = globalThis）を止める
const timerPatternSelectors = ['setTimeout', 'setInterval'].map((name) => ({
  selector: `ObjectPattern > Property[key.name='${name}']`,
  message: TIMER_MSG,
}))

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
      'no-restricted-syntax': ['error', ...skipSelectors, ...timerPatternSelectors],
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
      'no-restricted-syntax': ['error', ...skipSelectors],
    },
  },
)
