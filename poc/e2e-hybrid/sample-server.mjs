// Stand-in for examples/sample-stack (docker unavailable in this environment).
// Mirrors examples/sample-stack/nginx.conf:
//   GET /health -> "ok"
//   try_files $uri $uri.html $uri/ /index.html   (files only; directories are not served)
//   error_page 405 =200 $uri                     (a POST is answered like a GET of the same URI)
// Set SAMPLE_LEGACY_NGINX=1 to reproduce the pre-#5 config (no $uri.html, POST -> 405).
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, normalize } from 'node:path'
const root = process.env.SAMPLE_HTML_DIR ?? new URL('../../examples/sample-stack/html/', import.meta.url).pathname
const port = Number(process.env.PORT ?? 3000)
const legacy = process.env.SAMPLE_LEGACY_NGINX === '1'
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok\n') }
  if (legacy && req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'content-type': 'text/html' }); return res.end('<html><head><title>405 Not Allowed</title></head><body><center><h1>405 Not Allowed</h1></center><hr><center>nginx</center></body></html>')
  }
  const p = normalize(url.pathname).replace(/^(\.\.[/\\])+/, '')
  const candidates = [p === '/' ? '/index.html' : p, ...(legacy ? [] : [p + '.html']), '/index.html']
  for (const c of candidates) {
    try { const body = await readFile(join(root, c)); res.writeHead(200, { 'content-type': c.endsWith('.html') ? 'text/html' : 'application/octet-stream' }); return res.end(body) } catch {}
  }
  res.writeHead(404); res.end()
}).listen(port, () => console.log(`sample-stack stand-in on :${port} (root=${root}, legacy=${legacy})`))
