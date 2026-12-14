import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { frontendSizeBudgetPlugin } from './scripts/frontend-size-budget.ts'
import { assertBuiltinSkillsCurrent } from './scripts/builtin-skills.mjs'

assertBuiltinSkillsCurrent()

const versionHistoryPath = process.env.CODEGHOST_VERSION_HISTORY_PATH
  ? resolve(process.env.CODEGHOST_VERSION_HISTORY_PATH)
  : resolve(fileURLToPath(new URL('.', import.meta.url)), 'src/data/versionHistory.generated.ts')

// https://vite.dev/config/
export default defineConfig({
  envDir: false,
  envPrefix: [],
  plugins: [tailwindcss(), react(), frontendSizeBudgetPlugin()],
  resolve: {
    alias: {
      // micromark 的浏览器入口访问 document，Worker 需使用同包的无 DOM 实现。
      'decode-named-character-reference': fileURLToPath(import.meta.resolve('decode-named-character-reference')),
      '@generated/version-history': versionHistoryPath,
    },
  },
  server: {
    // 明确绑定 IPv4 127.0.0.1，与 tauri.conf.json 的 devUrl 对齐
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**'] },
  },
  build: {
    sourcemap: false,
    minify: true,
    // 禁用 emptyOutDir：避免沙箱 DLP 在 build 时清空 dist/assets 时触发 safe-delete 拦截
    // 部署时手动删除 dist 即可
    emptyOutDir: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'syntax', test: /[\\/]node_modules[\\/]highlight\.js[\\/]/, priority: 20 },
            { name: 'vendor', test: /[\\/]node_modules[\\/]/ },
          ],
        },
      },
    },
  },
})
