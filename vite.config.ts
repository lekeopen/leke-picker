import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export function createViteConfig(isLekeopenWeb: boolean) {
  return {
    base: isLekeopenWeb ? '/products/leke-picker/app/' : './',
    build: {
      outDir: isLekeopenWeb ? 'dist-lekeopen' : 'dist',
      target: 'chrome108',
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
    },
    plugins: [
      react(),
      ...(isLekeopenWeb ? [{
        name: 'lekeopen-web-noindex',
        transformIndexHtml(html: string) {
          return html.replace('<head>', '<head>\n    <meta name="robots" content="noindex, nofollow" />')
        },
      }] : []),
    ],
  }
}

// https://vite.dev/config/
export default defineConfig(createViteConfig(process.env.LEKEOPEN_WEB_DISTRIBUTION === '1'))
