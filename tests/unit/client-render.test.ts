import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setImmediate as nextTick } from 'node:timers/promises'
import { Context, symbols } from '@deepseek-ai/cordis'
import { build } from 'esbuild'
import React from 'react'
import type { WireEventFrame, WireStandbySnapshot } from '../../src/types.ts'

const require = createRequire(import.meta.url)
interface RenderRoot { toJSON(): unknown; update(element: React.ReactElement): void; unmount(): void }
const renderer = require('react-test-renderer') as {
  create(element: React.ReactElement): RenderRoot
  act(run: () => void | Promise<void>): Promise<void>
}
// Compile the actual panel in memory, retaining the same React instance as the renderer.
// This test does not need generated loader execution, a DOM, or Desktop credentials.
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../../src/client/standby-panel.tsx', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'shared-react', setup(builder) {
    builder.onResolve({ filter: /^react(?:\/.*)?$/ }, args => ({ path: pathToFileURL(require.resolve(args.path)).href, external: true }))
  } }],
})
const { StandbyPanel } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles![0]!.text).toString('base64')}`) as {
  StandbyPanel: React.ComponentType<{ ctx: Context; carrierEnded: () => Error }>
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
const success = <T>(value: T) => ({ ok: true, value })
function snapshot(): WireStandbySnapshot {
  return {
    record: { schemaVersion: 1, agentId: 'standby-a', name: 'Rendered standby', hostProfileId: 'profile', parentSessionId: 'main-a', workspaceId: 'workspace', cwdRealpath: '/tmp', codexThreadId: 'thread', codexHomeFingerprint: 'fingerprint', runtimeVersion: '0.153.4', lifecycle: 'active', execution: 'running', queuePaused: false, parentFrozen: false, activeTurnId: 'turn', lastOutcome: null, nextEventSeq: 1, revision: 1, generation: 1, createdAt: '2026-10-11T00:00:00Z', updatedAt: '2026-10-11T00:00:00Z', actualModel: 'model', diagnosticCode: null },
    messages: [], outcomes: [], approvals: [], notifications: [], waitingReason: null,
  }
}

test('real Cordis nested namespaces are fresh proxies rather than stable render dependencies', () => {
  const ctx = new Context()
  ctx.provide('remote', { [symbols.tracker]: {}, codexStandby: { [symbols.tracker]: {}, status() {} } })
  const remote = ctx.get('remote') as unknown as { codexStandby: object }
  assert.notEqual(remote.codexStandby, remote.codexStandby)
})

test('rendering history, output and status retains the live stream; selection and unmount dispose it', async () => {
  const actEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previousEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true
  const ctx = new Context(), state = snapshot()
  const counts = { list: 0, status: 0, output: 0, events: 0, watch: 0, streams: 0, disposed: 0, accepted: 0 }
  const history = deferred<ReturnType<typeof success<{ events: never[]; nextCursor: null }>>>()
  const output = deferred<ReturnType<typeof success<{ text: string; items: never[]; nextCursor: null; partial: boolean; turnId: string }>>>()
  let selection = { phase: 'ready', byId: { main: { id: 'main-a', displayTitle: 'Main A', retainedBy: { mainView: 1 } } } }
  const listeners = new Set<() => void>()
  const streams: { push(frame: WireEventFrame): void }[] = []
  const api = {
    [symbols.tracker]: {},
    async list() { counts.list++; return success({ records: [structuredClone(state.record)], nextCursor: null }) },
    async status() { counts.status++; return success(structuredClone(state)) },
    output() { counts.output++; return output.promise },
    events() { counts.events++; return history.promise },
    watch() { counts.watch++; return {} },
  }
  ctx.provide('sessions', { list: {
    getSnapshot: () => selection,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
  } })
  ctx.provide('remote', {
    [symbols.tracker]: {}, codexStandby: api,
    $stream(options: { open(signal: AbortSignal): unknown }) {
      if (++counts.streams > 5) throw new Error('Render repeatedly restarted the stream')
      const signal = new AbortController().signal
      const queue: WireEventFrame[] = [], wake = { current: () => {} }
      let disposed = false
      const push = (frame: WireEventFrame) => { queue.push(frame); wake.current() }
      streams.push({ push })
      return {
        async *[Symbol.asyncIterator]() {
          options.open(signal)
          push({ kind: 'ready', agentId: 'standby-a', highWater: 0, generation: 1 })
          while (!disposed) {
            if (!queue.length) await new Promise<void>(resolve => { wake.current = resolve })
            if (disposed) return
            const value = queue.shift()!
            yield { value, signal, accept() { counts.accepted++ } }
          }
        },
        async dispose() { if (!disposed) { disposed = true; counts.disposed++; wake.current() } },
      }
    },
  })
  const carrierEnded = () => new Error('Carrier ended')
  const element = () => React.createElement(StandbyPanel, { ctx, carrierEnded })
  let root: RenderRoot | undefined
  const flush = () => renderer.act(async () => { await nextTick(); await nextTick() })
  try {
    await renderer.act(async () => { root = renderer.create(element()); await nextTick() })
    await flush()
    assert.equal(counts.streams, 1)
    assert.equal(counts.disposed, 0)
    assert.equal(counts.events, 1)
    assert.equal(counts.list, 1)
    // History setState must not dispose the stream before its first ready frame.
    await renderer.act(async () => { history.resolve(success({ events: [], nextCursor: null })); await nextTick() })
    await flush()
    assert.equal(counts.accepted, 1)
    assert.match(JSON.stringify(root!.toJSON()), /Live updates/)
    await renderer.act(async () => { output.resolve(success({ text: 'Saved output', items: [], nextCursor: null, partial: false, turnId: 'turn' })); await nextTick() })
    await flush()
    assert.match(JSON.stringify(root!.toJSON()), /Saved output/)
    await renderer.act(async () => {
      streams[0]!.push({ kind: 'event', event: { eventId: 'event-1', agentId: 'standby-a', seq: 1, generation: 1, threadId: 'thread', turnId: 'turn', itemId: null, at: '2026-10-11T00:00:01Z', kind: 'command.output', data: { text: 'Live output' } } })
      await new Promise(resolve => setTimeout(resolve, 120))
    })
    assert.match(JSON.stringify(root!.toJSON()), /Live output/)
    // Let actual status/output polling trigger fresh snapshots and React renders.
    state.record.revision = 2; state.record.execution = 'paused'
    await renderer.act(async () => { await new Promise(resolve => setTimeout(resolve, 2100)) })
    await flush()
    assert.ok(counts.status >= 3)
    assert.ok(counts.output >= 2)
    assert.equal(counts.streams, 1)
    assert.equal(counts.watch, 1)
    assert.equal(counts.events, 1)
    assert.equal(counts.disposed, 0)
    assert.match(JSON.stringify(root!.toJSON()), /Paused/)
    await renderer.act(async () => { root!.update(element()); await nextTick() })
    assert.equal(counts.streams, 1)
    await renderer.act(async () => {
      selection = { phase: 'ready', byId: { main: { id: 'main-b', displayTitle: 'Main B', retainedBy: { mainView: 1 } } } }
      for (const listener of listeners) listener()
      await nextTick()
    })
    await flush()
    assert.equal(counts.streams, 2)
    assert.equal(counts.watch, 2)
    assert.equal(counts.disposed, 1)
  } finally {
    if (root) await renderer.act(() => { root!.unmount() })
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousEnvironment
  }
  assert.equal(counts.disposed, counts.streams)
  assert.equal(listeners.size, 0)
})
