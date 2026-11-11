// テストだけが使う node の型（@types/node を入れずに済ませるため、使うものだけを書く）。
// form-review.test.ts の ⑨-2 が、本物のサーバーの文言を backend/recipes.go から読むのに使う
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string
}
/** テストのファイルがあるフォルダー（Vitest が入れる） */
declare const __dirname: string
