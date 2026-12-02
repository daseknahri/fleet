import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// GA round-9 Wave 3 (R9-15): a missing root-level static must 404,
// not serve the SPA shell with 200. File-only test: no DB, no app.
// The regex location must sit before `location /`, match root-level
// files only, and `location /` must keep its SPA fallback.

const conf = (dir: string) => fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', dir, 'nginx.conf'), 'utf-8')
  // The conf files are CRLF on disk; normalise so the anchors below
  // read the same on any checkout.
  .replace(/\r\n/g, '\n')

describe('R9-15 — nginx missing root-level statics 404', () => {
  it.each(['frontend', 'admin'])('%s serves a 404 for a missing root-level static, keeps the SPA fallback', (dir) => {
    const text = conf(dir)
    const regexAt = text.indexOf('location ~*')
    expect(regexAt).toBeGreaterThan(-1)
    const slashAt = text.indexOf('\n\tlocation /\n\t{')
    expect(slashAt).toBeGreaterThan(-1)
    expect(regexAt).toBeLessThan(slashAt)
    const block = text.slice(regexAt, text.indexOf('}', regexAt) + 1)
    expect(block).toContain('^/[^/]+\\.(')
    expect(block).toContain('try_files $uri =404')
    expect(block).toContain('png|jpg')
    expect(text).toContain('try_files $uri $uri/ /index.html =404')
  })
})
