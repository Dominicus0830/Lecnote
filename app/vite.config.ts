import { readFileSync } from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// 브라우저 미리보기(개발용)에서만: /api → daemon. 토큰은 여기서 헤더로 붙여 브라우저 코드에 노출하지 않는다.
// Tauri 앱에서는 이 경로를 안 쓰고 Rust 쪽 명령이 daemon을 부른다.
function daemon() {
  const home = process.env.LECNOTE_HOME ?? join(process.env.APPDATA ?? '', 'lecnote')
  try {
    return JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8')) as { port: number; token: string }
  } catch {
    return null
  }
}

/** daemon이 재시작되면 포트/토큰이 바뀌므로 요청마다 daemon.json을 읽어 전달한다. 응답은 스트림 그대로(SSE 포함). */
function daemonProxy(): Plugin {
  return {
    name: 'lecnote-daemon-proxy',
    configureServer(server) {
      server.middlewares.use('/api', (req, res) => {
        const d = daemon()
        if (!d) {
          res.statusCode = 503
          res.end('daemon.json 없음 (daemon이 꺼져 있음)')
          return
        }
        const up = request(
          { host: '127.0.0.1', port: d.port, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${d.port}`, authorization: `Bearer ${d.token}` } },
          (r) => {
            res.writeHead(r.statusCode ?? 502, r.headers)
            r.pipe(res)
          },
        )
        up.on('error', (e) => {
          res.statusCode = 502
          res.end(String(e))
        })
        req.pipe(up)
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), daemonProxy()],
  resolve: { alias: { '@': join(import.meta.dirname, 'src') } },
  clearScreen: false,
  server: { port: 1420, strictPort: true },
})
