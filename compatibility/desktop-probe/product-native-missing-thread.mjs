// Load only after the parent authorizes this dedicated real-Desktop read probe.
// No product-runtime imports, inference, thread creation/deletion, or Profile edits.
import { createHash, randomUUID } from 'node:crypto'
import { readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export const name = 'codex-standby-native-missing-thread-proof'
export const inject = ['subprocess']
const project = '/Users/mac/d/dsh-subagents/dsh-codex-standby'
const outputDir = join(project, 'compatibility', 'desktop-probe')
const hash = value => createHash('sha256').update(value).digest('hex')
const methods = new Set(['initialize', 'thread/read', 'thread/resume'])

/** ctx is the real Desktop plugin Context. This function never creates a Context.
 * Explicit authorization must accompany every run. No installation or run on import.
 * Optional node/cwd must be absolute, parent-verified, existing paths.
 */
export async function run(ctx, options = {}) {
  if (options.enabled !== true || options.readOnly !== true || options.authorizeNativeReadProbe !== true) {
    throw new Error('Native read probe requires explicit read-only authorization')
  }
  const at = new Date().toISOString()
  const runId = randomUUID()
  const missingId = randomUUID()
  const report = {
    kind: 'real-Desktop-owned-native-missing-thread-protocol-proof', at, runId,
    scope: 'Dedicated native app-server through real Desktop ctx.subprocess and official JsonRpcLineTransport',
    nativeVersion: '0.153.4', auditedCommit: '3d2ee51ca2d5db578f328aa75e20aa22c0197c9a',
    requestedMethods: [], errors: [], checks: [], pass: false,
    targetIdSha256: hash(missingId), initialized: false, serverRequestCount: 0, notificationCount: 0,
    installedProductClassifierExercised: false, actualA15Completed: false,
    inferenceRequested: false, threadCreateRequested: false, threadDeleteRequested: false,
    intentionalNativeStorageMutation: false, authFileRead: false, profileModified: false,
    managedProcessSpawned: false, managedRangeExited: false, doneSettled: false,
    limitations: [
      'Independent real-native protocol evidence; does not exercise the installed product controller or its retained mapping.',
      'Random absent UUID only; does not remove an existing thread or inject a product journal failure.',
      'Native initialization may perform its normal housekeeping; this probe does not access native storage or authentication files.',
    ],
  }
  let stage = 'host.preflight', child, transport, doneObserved
  let closing = false, streamFailed = false
  const lifetime = new AbortController()
  const deadline = setTimeout(() => lifetime.abort(new Error('Native read probe deadline')), 30000)
  const externalAbort = () => lifetime.abort(new Error('Native read probe cancelled'))
  options.signal?.addEventListener('abort', externalAbort, { once: true })
  if (options.signal?.aborted) externalAbort()
  const check = (name, pass) => {
    report.checks.push({ name, pass: !!pass })
    if (!pass) throw new Error('Native read probe assertion failed')
  }
  const bounded = async (promise, signal) => {
    signal.throwIfAborted()
    let abort
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        abort = () => reject(new Error('Native read probe operation aborted'))
        signal.addEventListener('abort', abort, { once: true })
      })])
    } finally { if (abort) signal.removeEventListener('abort', abort) }
  }
  const rpc = async (method, params) => {
    if (!methods.has(method)) throw new Error('Native read probe method not allowed')
    lifetime.signal.throwIfAborted()
    report.requestedMethods.push(method)
    return transport.request(method, params, lifetime.signal)
  }
  const onStreamError = () => {
    streamFailed = true
    if (!closing) lifetime.abort(new Error('Native read probe stream failed'))
  }
  try {
    check('real host subprocess and public loader available', typeof ctx.subprocess?.spawn === 'function' && typeof ctx.loader?.import === 'function')
    const node = options.node ?? process.execPath
    const cwdInput = options.cwd ?? project
    check('absolute executable and workspace supplied', typeof node === 'string' && isAbsolute(node) && typeof cwdInput === 'string' && isAbsolute(cwdInput))
    const cwd = await bounded(realpath(cwdInput), lifetime.signal)
    check('workspace is an existing directory', (await bounded(stat(cwd), lifetime.signal)).isDirectory())
    stage = 'public.dependencies'
    const sdk = await bounded(ctx.loader.import('@deepseek-ai/dsh-sdk-protocol'), lifetime.signal)
    check('official public wire transport available', typeof sdk.JsonRpcLineTransport === 'function' && typeof sdk.JsonRpcResponseError === 'function')
    const require = createRequire(join(project, 'package.json'))
    const packagePath = require.resolve('@openai/codex/package.json')
    const pkg = JSON.parse(await bounded(readFile(packagePath, 'utf8'), lifetime.signal))
    const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.codex
    check('fixed public Codex package and bin', pkg.name === '@openai/codex' && pkg.version === '0.153.4' && typeof bin === 'string' && !isAbsolute(bin))
    const wrapper = resolve(dirname(packagePath), bin)
    const binRelative = relative(dirname(packagePath), wrapper)
    check('public bin stays inside its package', binRelative !== '..' && !binRelative.startsWith(`..${sep}`))
    stage = 'native.spawn'
    lifetime.signal.throwIfAborted()
    child = ctx.subprocess.spawn({ argv: [node, wrapper, 'app-server'], cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, graceMs: 1000, signal: lifetime.signal })
    report.managedProcessSpawned = true
    doneObserved = child.done.then(outcome => {
      report.doneSettled = true
      report.processOutcome = { exitCode: Number.isSafeInteger(outcome.exitCode) ? outcome.exitCode : null,
        signal: outcome.signal === null ? null : 'signalled' }
      if (!closing) lifetime.abort(new Error('Native read probe process exited'))
    }, () => {
      report.doneSettled = true; report.processOutcomeFailed = true
      if (!closing) lifetime.abort(new Error('Native read probe process failed'))
    })
    child.stdin?.on('error', onStreamError)
    child.stdout?.on('error', onStreamError)
    child.stderr?.on('error', onStreamError)
    child.stderr?.resume()
    check('official piped protocol streams present', !!child.stdin && !!child.stdout)
    transport = new sdk.JsonRpcLineTransport(child.stdout, child.stdin)
    transport.onNotification(() => { report.notificationCount++ })
    transport.onRequest(async () => {
      report.serverRequestCount++
      lifetime.abort(new Error('Unexpected native server request'))
      throw new Error('Read-only native probe does not support server requests')
    })
    transport.start()
    stage = 'initialize'
    const initialized = await rpc('initialize', {
      clientInfo: { name: 'standby-readonly-native-error-proof', title: 'Read-only native missing-thread proof', version: '0.3.0-dev.1' },
      capabilities: { experimentalApi: false, requestAttestation: false },
    })
    check('native handshake confirms fixed version', typeof initialized?.userAgent === 'string' && /^[^/\s]+\/0\.153\.4(?: |$)/.test(initialized.userAgent))
    check('native handshake public facts have expected types', ['codexHome', 'platformFamily', 'platformOs'].every(key => typeof initialized?.[key] === 'string'))
    report.initialized = true
    transport.notify('initialized')
    await bounded(transport.flush(), lifetime.signal)
    for (const method of ['thread/read', 'thread/resume']) {
      stage = method
      const params = method === 'thread/read' ? { threadId: missingId, includeTurns: true } : { threadId: missingId }
      let caught
      try { await rpc(method, params) } catch (error) { caught = error }
      const expected = method === 'thread/read' ? `thread not loaded: ${missingId}` : `no rollout found for thread id ${missingId}`
      const observed = { method, officialResponseError: caught instanceof sdk.JsonRpcResponseError,
        code: Number.isSafeInteger(caught?.code) ? caught.code : null,
        dataAbsent: caught?.data === undefined, expectedMessageExact: caught?.message === expected }
      report.errors.push(observed)
      check(`${method} exact audited native missing response`, observed.officialResponseError && observed.code === -32600 && observed.dataAbsent && observed.expectedMessageExact)
    }
    check('only three allowed requests sent', report.requestedMethods.join(',') === 'initialize,thread/read,thread/resume')
    check('no unexpected native server requests', report.serverRequestCount === 0)
    report.pass = true
  } catch {
    report.failure = { stage, cancelled: options.signal?.aborted === true, operationAborted: lifetime.signal.aborted }
  } finally {
    closing = true
    clearTimeout(deadline)
    options.signal?.removeEventListener('abort', externalAbort)
    const cleanupStop = new AbortController()
    const cleanupTimer = setTimeout(() => cleanupStop.abort(), 10000)
    try { transport?.close() } catch { report.cleanupFailed = true; report.pass = false }
    try { child?.terminate() } catch { report.cleanupFailed = true; report.pass = false }
    try {
      if (child) {
        report.managedRangeExited = await bounded(child.waitForExit(cleanupStop.signal), cleanupStop.signal)
        await bounded(doneObserved, cleanupStop.signal)
      }
    } catch { report.cleanupFailed = true; report.pass = false }
    finally { clearTimeout(cleanupTimer) }
    report.streamFailed = streamFailed
    report.pass = report.pass && report.managedRangeExited && report.doneSettled && !report.processOutcomeFailed && !streamFailed
  }
  const resultPath = join(outputDir, `result-native-missing-thread-${at.replaceAll(':', '-').replaceAll('.', '-')}-${runId}.json`)
  await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  return { pass: report.pass, resultPath, checks: report.checks.length, actualA15Completed: false }
}

export async function apply(ctx, options = {}) {
  if (options.enabled !== true || options.readOnly !== true || options.authorizeNativeReadProbe !== true) {
    throw new Error('Native read probe requires explicit read-only authorization')
  }
  const stop = new AbortController()
  // Start after cleanup registration, so a reload always owns the active child.
  const task = Promise.resolve().then(() => run(ctx, { ...options, signal: stop.signal }))
  ctx.effect(() => async () => { stop.abort(); await task }, 'native missing-thread proof cleanup')
  await task
}
