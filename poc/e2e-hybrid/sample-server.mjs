// Stand-in for examples/sample-stack (docker unavailable in this environment).
// Mirrors nginx.conf: GET /health -> "ok"; static files from html/ with
// try_files $uri $uri.html-less fallback to /index.html; non-GET on static -> 405 (nginx default).
// Note: nginx's try_files `$uri $uri/ /index.html` does NOT map /login -> login.html; the original
// stack therefore serves index.html for /login. We mirror that faithfully unless SAMPLE_HTML_EXT=1.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, normalize } from 'node:path'
const root = process.env.SAMPLE_HTML_DIR ?? new URL('../../examples/sample-stack/html/', import.meta.url).pathname
const port = Number(process.env.PORT ?? 3000)
const tryExt = process.env.SAMPLE_HTML_EXT === '1'
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok\n') }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'content-type': 'text/html' }); return res.end('<html><head><title>405 Not Allowed</title></head><body><center><h1>405 Not Allowed</h1></center><hr><center>nginx</center></body></html>')
  }
  const p = normalize(url.pathname).replace(/^(\.\.[/\\])+/, '')
  const candidates = [p === '/' ? '/index.html' : p, ...(tryExt ? [p + '.html'] : []), '/index.html']
  for (const c of candidates) {
    try { const body = await readFile(join(root, c)); res.writeHead(200, { 'content-type': c.endsWith('.html') ? 'text/html' : 'application/octet-stream' }); return res.end(body) } catch {}
  }
  res.writeHead(404); res.end()
}).listen(port, () => console.log(`sample-stack stand-in on :${port} (root=${root}, tryExt=${tryExt})`))
