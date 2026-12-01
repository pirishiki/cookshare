// テストだけが使う node の型（@types/node を入れずに済ませるため、使うものだけを書く）。
// form-review.test.ts の ⑨-2 が、本物のサーバーの文言を backend/recipes.go から読むのに使う
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string
  /** limits.test.ts が、画面のコードに文言の写しがないことを確かめるために使う */
  export function readdirSync(path: string, opts: { withFileTypes: true }): { name: string; isDirectory(): boolean }[]
  /** stash-imports-static.test.ts が、.vue・.css の import の行き先があるかを確かめるために使う */
  export function existsSync(path: string): boolean
}
/** stash-imports-static.test.ts が、import の行き先を src からの相対の名前にするために使う */
declare module 'node:path' {
  export function dirname(p: string): string
  export function relative(from: string, to: string): string
  export function resolve(...paths: string[]): string
}
/** テストのファイルがあるフォルダー（Vitest が入れる） */
declare const __dirname: string
