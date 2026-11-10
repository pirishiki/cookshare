import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  // 画面のテスト：本物のブラウザの代わりに jsdom（Node の中の簡易ブラウザ）で動かす
  test: { environment: 'jsdom', include: ['src/**/*.test.ts'] },
  server: {
    port: 5180,
    // /api で始まる要求は、Go のサーバー（8080 番）へ転送する。
    // こうすると画面とサーバーが同じ住所に見え、CORS（別の住所への通信の許可）の設定がいらない
    proxy: {
      '/api': 'http://localhost:8080',
    },
  },
})
