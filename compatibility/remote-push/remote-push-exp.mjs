// Minimal experiment: can a third-party `@Remote` namespace push host->client
// events with afterSeq resume on DSH Desktop 0.2.0-rc.2's own runtime packages?
// Runtime under test: packages extracted from the installed app.asar (dsh/node_modules).
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { join, dirname } from 'node:path'
import { readFileSync } from 'node:fs'

const RUNTIME = process.argv[2]
const require = createRequire(join(RUNTIME, 'package.json'))
const load = async (spec) => import(pathToFileURL(require.resolve(spec)).href)
const pkgDir = spec => dirname(require.resolve(`${spec}/package.json`))
const version = spec => JSON.parse(readFileSync(join(pkgDir(spec), 'package.json'), 'utf8')).version

const cordis = await load('@deepseek-ai/cordis')
const { Context } = cordis
const zod = await load('zod')
const { z } = zod
const { default: WebServer } = await load('@deepseek-ai/dsh-host-webserver')
const { default: TypertRegistry } = await load('@deepseek-ai/dsh-typert-registry')
const { default: TypertGatewayService } = await load('@deepseek-ai/dsh-api-gateway')
const connectionHost = await load('@deepseek-ai/dsh-client-connection')
const apiRemotesHost = await load('@deepseek-ai/dsh-api-remotes')
const { Remote, TypertRemoteService, RemoteError } = await load('@deepseek-ai/dsh-typert-protocol')
const { default: WS } = await load('ws')

const report = { runtime: {}, checks: [] }
for (const spec of ['@deepseek-ai/dsh-api-gateway', '@deepseek-ai/dsh-api-remotes', '@deepseek-ai/dsh-typert-protocol', '@deepseek-ai/dsh-client-connection']) {
  report.runtime[spec] = version(spec)
}
const check = (name, pass, detail) => { report.checks.push({ name, pass, detail }); console.error(`${pass ? 'PASS' : 'FAIL'}  ${name}`) }
const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---- Third-party service: plain JS, no Typert generator output on the Host (SRC mode) ----
const initializers = []
const decorate = (decorator, name) => decorator(undefined, {
  kind: 'method', name, private: false, static: false,
  addInitializer(fn) { initializers.push(fn) },
})
class ColleagueEvents extends TypertRemoteService {
  journal = new Map()
  waiters = new Set()
  constructor(ctx) {
    super(ctx, 'codexColleagues', { namespace: 'codexColleagues' })
    for (const fn of initializers) fn.call(this)
  }
  entries(agentId) {
    let list = this.journal.get(agentId)
    if (list === undefined) this.journal.set(agentId, list = [])
    return list
  }
  // Host-internal producer (what the supervisor's EventProjector would call).
  publish(agentId, text) {
    const list = this.entries(agentId)
    const entry = { seq: list.length + 1, text, hostAt: performance.now() }
    list.push(entry)
    for (const wake of this.waiters) wake()
    return entry
  }
  async append(agentId, text) {
    if (typeof text !== 'string' || text.length === 0) {
      throw new RemoteError('codexColleagues/bad-message', 'empty message', { agentId })
    }
    return { seq: this.publish(agentId, text).seq }
  }
  async *events(agentId, afterSeq, signal) {
    const list = this.entries(agentId)
    let cursor = afterSeq
    // Opening frame taken in the same synchronous step as the cursor: no gap between replay and follow.
    yield { kind: 'ready', highWater: list.length, afterSeq }
    while (!signal.aborted) {
      while (cursor < list.length) yield { kind: 'entry', ...list[cursor++] }
      await new Promise((resolve) => {
        const wake = () => { this.waiters.delete(wake); signal.removeEventListener('abort', wake); resolve() }
        this.waiters.add(wake)
        signal.addEventListener('abort', wake, { once: true })
      })
    }
  }
}
decorate(Remote('append'), 'append')
decorate(Remote({ mode: 'stream' }), 'events')

// ---- Host composition (same seams the official built-lib e2e uses) ----
const host = new Context()
await host.plugin(WebServer, { host: '127.0.0.1', port: 0 })
const records = new Map()
host.provide('credentials', {
  readRecord(key) { return Promise.resolve(records.get(key)) },
  async modifyRecord(key, mutate) {
    const current = records.get(key)
    const next = await mutate(current)
    if (next !== undefined) records.set(key, next)
    return next ?? current
  },
})
await host.plugin(TypertRegistry)
await host.plugin(TypertGatewayService, {})
await host.plugin({ inject: [...connectionHost.inject], apply: connectionHost.apply })
await host.plugin({ inject: [...apiRemotesHost.inject], apply: apiRemotesHost.apply })
await host.plugin(ColleagueEvents)
const svc = host.codexColleagues
const origin = `http://127.0.0.1:${String(host.webServer.port)}`

const cookie = (() => {
  const target = new URL(host.connection.authenticatedUrl(origin))
  let setCookie
  host.connection.authorizeIndex(
    { method: 'GET', url: `${target.pathname}${target.search}`, headers: { host: target.host } },
    { writeHead(_s, headers) { setCookie = headers?.['set-cookie'] }, end() {} },
  )
  return setCookie.split(';', 1)[0]
})()

// ===== Check 1: in-process carrier, incremental delivery =====
{
  const ac = new AbortController()
  const stream = await host.typertGateway.stream({
    namespace: 'codexColleagues', method: 'events', args: { agentId: 'a-inproc', afterSeq: 0 }, signal: ac.signal,
  })
  const got = []
  const reader = (async () => { try { for await (const item of stream) got.push({ ...item, at: performance.now() }) } catch {} })()
  await sleep(30)
  const before = got.length
  svc.publish('a-inproc', 'one'); await sleep(30)
  const mid = got.length
  svc.publish('a-inproc', 'two'); await sleep(30)
  ac.abort(); await reader
  check('1 in-process stream delivers items one by one while the method is still running',
    before === 1 && mid === 2 && got.length === 3, { counts: [before, mid, got.length], kinds: got.map(g => g.kind) })
}

// ===== Check 2: real WebSocket mux, raw frames (third-party namespace, Host in SRC mode) =====
const openSocket = async () => {
  const socket = new WS(`ws://127.0.0.1:${String(host.webServer.port)}/api/remote.mux`, { headers: { cookie } })
  const frames = []
  socket.on('message', (data) => { frames.push({ ...JSON.parse(data.toString('utf8')), at: performance.now() }) })
  await once(socket, 'open')
  return { socket, frames }
}
let lastSeq = 0
{
  const { socket, frames } = await openSocket()
  socket.send(JSON.stringify({ type: 'open', streamId: 's1', endpoint: 'codexColleagues/events', payload: { args: { agentId: 'a-ws', afterSeq: 0 } } }))
  await sleep(100)
  const latencies = []
  for (let i = 1; i <= 20; i++) {
    const entry = svc.publish('a-ws', `live-${i}`)
    await sleep(25)
    const frame = frames.find(f => f.type === 'item' && f.value?.seq === entry.seq)
    if (frame !== undefined) latencies.push(frame.at - entry.hostAt)
  }
  const items = frames.filter(f => f.type === 'item')
  latencies.sort((a, b) => a - b)
  const p95 = latencies[Math.ceil(latencies.length * 0.95) - 1]
  lastSeq = items.at(-1)?.value?.seq ?? 0
  check('2a WebSocket mux pushes each Host event to the Client as it is produced',
    items[0]?.value?.kind === 'ready' && latencies.length === 20 && !frames.some(f => f.type === 'end' || f.type === 'error'),
    { received: items.length, latencyMs: { min: +latencies[0].toFixed(2), p95: +p95.toFixed(2), max: +latencies.at(-1).toFixed(2) } })

  // Drop the physical carrier mid-stream, keep producing on the Host.
  socket.terminate(); await once(socket, 'close')
  for (let i = 1; i <= 3; i++) svc.publish('a-ws', `offline-${i}`)
  await sleep(50)
  const second = await openSocket()
  second.socket.send(JSON.stringify({ type: 'open', streamId: 's2', endpoint: 'codexColleagues/events', payload: { args: { agentId: 'a-ws', afterSeq: lastSeq } } }))
  await sleep(100)
  svc.publish('a-ws', 'after-reconnect')
  await sleep(100)
  const seqs = second.frames.filter(f => f.type === 'item' && f.value.kind === 'entry').map(f => f.value.seq)
  check('2b reopening with afterSeq replays exactly the missed entries, then follows live',
    JSON.stringify(seqs) === JSON.stringify([21, 22, 23, 24]), { afterSeq: lastSeq, replayedThenLive: seqs })

  // Cooperative cancel reaches the Host method's signal.
  const waitersBefore = svc.waiters.size
  second.socket.send(JSON.stringify({ type: 'cancel', streamId: 's2' }))
  await sleep(100)
  check('2c Client cancel frame stops the Host generator (no leaked follower)',
    waitersBefore === 1 && svc.waiters.size === 0, { waitersBefore, waitersAfter: svc.waiters.size })
  second.socket.close(); await once(second.socket, 'close')
}

// ===== Check 3: forwarded Host events ($events / ctx.remote.$on) are a closed allowlist =====
{
  const { socket, frames } = await openSocket()
  socket.send(JSON.stringify({ type: 'open', streamId: 'ev', endpoint: '$events', payload: { args: {} } }))
  await sleep(100)
  host.emit('codex-colleagues/changed', { agentId: 'a-ws' })
  host.emit('schedule/changed')
  await sleep(100)
  const events = frames.filter(f => f.type === 'item').map(f => f.value)
  const names = events.map(e => e.type === 'ready' ? 'ready' : (e.event ?? JSON.stringify(e)))
  check('3 a plugin-defined Cordis event is NOT forwarded; only the application allowlist is',
    names.includes('schedule/changed') && !names.some(n => n.includes('codex-colleagues')),
    { forwarded: names, allowlistSize: apiRemotesHost.API_REMOTE_FORWARDED_EVENTS.length,
      allowlistHasPluginEvent: apiRemotesHost.API_REMOTE_FORWARDED_EVENTS.some(e => e.event.startsWith('codex')) })
  socket.close(); await once(socket, 'close')
}

// ===== Check 4: the real Client `ctx.remote` with a plugin-mounted contribution =====
{
  const sockets = new Set()
  class CookieWebSocket extends WS {
    constructor(url, protocols) { super(url, protocols, { headers: { cookie } }); sockets.add(this) }
  }
  const previousFetch = globalThis.fetch
  globalThis.document = { baseURI: `${origin}/` }
  globalThis.location = { hostname: '127.0.0.1', origin, search: '', protocol: 'http:', host: `127.0.0.1:${String(host.webServer.port)}`, href: `${origin}/` }
  globalThis.WebSocket = CookieWebSocket
  globalThis.fetch = (input, init = {}) => {
    const headers = new Headers(init.headers)
    headers.set('cookie', cookie)
    return previousFetch(new URL(input, document.baseURI), { ...init, headers })
  }
  const handoffs = new Map()
  globalThis.window = { __ModuleLoader__: { load(handoff) { handoffs.set(handoff.id, handoff) } } }
  for (const spec of ['@deepseek-ai/dsh-typert-registry', '@deepseek-ai/dsh-client-connection', '@deepseek-ai/dsh-api-gateway']) {
    await import(pathToFileURL(join(pkgDir(spec), 'lib/client.js')).href)
  }
  const instantiate = (id) => handoffs.get(id).factory((specifier) => {
    if (specifier === '@deepseek-ai/cordis') return cordis
    if (specifier === 'zod') return zod
    throw new Error(`unexpected Client external ${specifier}`)
  })
  const client = new Context()
  for (const id of ['@deepseek-ai/dsh-typert-registry', '@deepseek-ai/dsh-client-connection', '@deepseek-ai/dsh-api-gateway']) {
    const plugin = instantiate(id)
    await client.plugin({ inject: plugin.inject, apply: plugin.apply })
  }

  // Hand-written contribution in the generator's output shape: what a third-party
  // client plugin would mount itself, outside the application's dsh-api-remotes assembly.
  const param = (name, create) => ({ name, wire: name, source: 'json', codec: { mode: 'strict', typeSymbol: `exp#${name}`, create } })
  const CONTRIBUTION = {
    package: 'exp-codex-colleagues',
    descriptors: [
      {
        id: 'exp-codex-colleagues#codexColleagues/append', service: 'codexColleagues', namespace: 'codexColleagues', method: 'append',
        invocation: { kind: 'direct' },
        parameters: [param('agentId', () => z.string()), param('text', () => z.string())],
        result: { mode: 'strict', typeSymbol: 'exp#AppendValue', create: () => z.object({ seq: z.number() }) },
      },
      {
        id: 'exp-codex-colleagues#codexColleagues/events', service: 'codexColleagues', namespace: 'codexColleagues', method: 'events', mode: 'stream',
        invocation: { kind: 'direct' },
        parameters: [param('agentId', () => z.string()), param('afterSeq', () => z.number())],
        cancellation: { parameter: 'signal' },
        result: { mode: 'strict', typeSymbol: 'exp#EventFrame', create: () => z.unknown() },
      },
    ],
  }
  let mounted = false
  let mountError
  const pluginCtx = client.extend()
  try { await pluginCtx.remote.$mount(CONTRIBUTION); mounted = true } catch (error) { mountError = String(error) }
  check('4a a client plugin can $mount its own namespace at runtime (not in the app assembly)', mounted, { mountError })

  if (mounted) {
    const ok = await pluginCtx.remote.codexColleagues.append('a-client', 'hello')
    const bad = await pluginCtx.remote.codexColleagues.append('a-client', '')
    check('4b unary call returns RemoteResult; plugin error code crosses the wire unchanged',
      ok.ok === true && ok.value.seq === 1 && bad.ok === false && bad.error.code === 'codexColleagues/bad-message',
      { ok, badCode: bad.ok ? undefined : bad.error.code })

    // Cursor-resuming logical stream across a carrier loss, supervised by ctx.remote.$stream.
    let cursor = 0
    const seen = []
    const generations = new Set()
    const carrierLosses = []
    const logical = pluginCtx.remote.$stream({
      name: 'codexColleagues.events',
      open: signal => pluginCtx.remote.codexColleagues.events('a-client', cursor, signal),
      ended: () => new Error('events stream ended'),
      carrierFailed: (error) => { carrierLosses.push(error.message) },
    })
    let streamError
    const consumer = (async () => {
      try {
        for await (const item of logical) {
          generations.add(item.generation)
          if (item.value.kind === 'ready') { item.accept(); continue }
          cursor = item.value.seq
          seen.push({ seq: item.value.seq, generation: item.generation, lagMs: performance.now() - item.value.hostAt })
        }
      } catch (error) { streamError = String(error) }
    })()
    await sleep(300)
    for (let i = 2; i <= 6; i++) { svc.publish('a-client', `live-${i}`); await sleep(20) }
    await sleep(100)
    const beforeDrop = seen.length
    for (const socket of sockets) socket.terminate()
    for (let i = 7; i <= 9; i++) svc.publish('a-client', `offline-${i}`)
    const deadline = Date.now() + 15000
    while (seen.length < 9 && Date.now() < deadline && streamError === undefined) await sleep(50)
    svc.publish('a-client', 'live-10')
    while (seen.length < 10 && Date.now() < deadline && streamError === undefined) await sleep(50)
    const seqs = seen.map(s => s.seq)
    const liveLag = seen.filter(s => s.seq >= 2 && s.seq <= 6).map(s => s.lagMs).sort((a, b) => a - b)
    check('4c ctx.remote.$stream reopens after carrier loss; domain cursor resumes with no gap and no duplicate',
      JSON.stringify(seqs) === JSON.stringify([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) && generations.size >= 2 && streamError === undefined,
      { seqs, beforeDrop, generations: [...generations], carrierLosses, streamError,
        liveLagMs: liveLag.length ? { min: +liveLag[0].toFixed(2), max: +liveLag.at(-1).toFixed(2) } : undefined })
    await logical.dispose(); await consumer
  }
  await client.fiber.dispose()
  globalThis.fetch = previousFetch
}

await host.fiber.dispose()
console.log(JSON.stringify(report, null, 2))
process.exit(report.checks.every(c => c.pass) ? 0 : 1)
