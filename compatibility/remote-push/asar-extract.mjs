import { openSync, readSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
const [file, prefix, dest] = process.argv.slice(2)
const fd = openSync(file, 'r')
const head = Buffer.alloc(16); readSync(fd, head, 0, 16, 0)
const headerSize = head.readUInt32LE(4), jsonSize = head.readUInt32LE(12)
const buf = Buffer.alloc(jsonSize); readSync(fd, buf, 0, jsonSize, 16)
const header = JSON.parse(buf.toString('utf8')); const base = 8 + headerSize
let n = 0, links = 0, skipped = 0
const walk = (node, p) => { for (const [k, v] of Object.entries(node.files ?? {})) { const q = p + '/' + k
  if (v.files) { walk(v, q); continue }
  if (!q.startsWith(prefix)) continue
  const out = join(dest, q.slice(prefix.length)); mkdirSync(dirname(out), { recursive: true })
  if (v.link !== undefined) { try { symlinkSync(join(dest, ('/' + v.link).slice(prefix.length)), out) } catch {} ; links++; continue }
  if (v.unpacked) { skipped++; continue }
  const b = Buffer.alloc(v.size); readSync(fd, b, 0, v.size, base + Number(v.offset)); writeFileSync(out, b); n++ } }
walk(header, '')
console.log({ n, links, skipped })
