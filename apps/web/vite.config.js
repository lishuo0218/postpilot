import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // 开发时将 API 与后端服务代理到 2269
    proxy: {
      '/api': {
        target: 'http://localhost:2269',
        changeOrigin: true,
      },
      '/login.html': {
        target: 'http://localhost:2269',
        changeOrigin: true,
      },
      // WebSocket 实时推送（生产环境由 nginx 代理）
      '/ws': {
        target: 'http://localhost:2269',
        ws: true,
        changeOrigin: true,
      },
      // 祝福邮件模板预览（后端静态服务）
      '/祝福邮件模板': {
        target: 'http://localhost:2269',
        changeOrigin: true,
      },
    },
  },
  build: {
    // 构建产物输出到项目根 public/，由 Express 静态服务
    outDir: '../../public',
    emptyOutDir: true,
    // Vite 8 默认用 Lightning CSS 压缩 CSS，它会基于目标浏览器把"冗余"的标准属性删除，
    // 例如把 backdrop-filter 删除只保留 -webkit-backdrop-filter。
    // 现代浏览器 Chrome 76+ 已不识别 -webkit- 前缀，导致 backdrop-filter 实际为 none，
    // 毛玻璃效果完全失效。改回 esbuild 压缩，保留 CSS 源码中所有属性。
    cssMinify: 'esbuild',
    // 生成产物文件名不带 hash 后缀，便于后端 CSP nonce 注入正则匹配
    // 实际 Vite 默认带 hash，这里保留默认即可，nonce 注入正则能匹配所有 <script> 标签
    rollupOptions: {
      output: {
        // Share syntax parsers between the on-demand HTML editing tools.
        codeSplitting: {
          groups: [{ name: 'syntax', test: /[\\/]node_modules[\\/]@lezer[\\/]/ }],
        },
        // 静态资源分目录输出
        assetFileNames: (assetInfo) => {
          const name = assetInfo.name || ''
          if (name.endsWith('.css')) return 'assets/css/[name]-[hash][extname]'
          if (/\.(png|jpe?g|svg|gif|webp|ico)$/.test(name)) return 'assets/images/[name]-[hash][extname]'
          if (/\.(woff2?|ttf|eot)$/.test(name)) return 'assets/fonts/[name]-[hash][extname]'
          return 'assets/[name]-[hash][extname]'
        },
      },
    },
  },
})
