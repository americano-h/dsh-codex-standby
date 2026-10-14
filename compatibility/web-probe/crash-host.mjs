// Prepared A08 subset. Never mount/run without separately reviewed explicit configuration.
// No native protocol interception; stdin/stdout below carry probe control only.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
export const name = 'codex-standby-web-crash'
export const inject = ['connection', 'webServer', 'subprocess']
const claims = '/Users/mac/.dsh/profiles/standby-dev/plugin-data/web-probe-claims'
const hash = value => createHash('sha256').update(value).digest('hex')
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
const demand = (yes, code) => { if (!yes) throw Error(code) }
async function privateWrite(path, value) {
  demand(await realpath(dirname(path)) === claims, 'CLAIM_PARENT')
  const h = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { await h.writeFile(JSON.stringify(value)); await h.sync() } finally { await h.close() }
  const d = await open(claims, 'r'); try { await d.sync() } finally { await d.close() }
}
async function privateRead(path, maxBytes) {
  demand(await realpath(path) === path, 'READ_CANONICAL')
  const h = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const s = await h.stat()
    demand(s.isFile() && s.uid === process.getuid() && (s.mode & 0o077) === 0 && s.size <= maxBytes, 'READ_PRIVATE_BOUND')
    const bytes = await h.readFile(); demand(bytes.length <= maxBytes, 'READ_GROWTH_BOUND'); return bytes.toString('utf8')
  } finally { await h.close() }
}
export async function apply(ctx, config = {}) {
  if (config.run !== true) return
  const profile = ctx.get('profileContext'), runId = config.runId, sceneCase = config.case
  demand(process.platform === 'darwin' && profile?.name === 'standby-dev' && await realpath(profile.dir) === '/Users/mac/.dsh/profiles/standby-dev' && ctx.webServer.port === 19388 && config.expectedPort === 19388, 'ISOLATED_MAC_WEB_REQUIRED')
  demand(config.expectedHostPid === process.pid, 'REVIEWED_HOST_PID_REQUIRED')
  demand(config.authorizeFaultInjection === true && config.authorizeWorkspaceRegistration === true && config.authorizeActionWrites === true && /^[a-f0-9-]{36}$/.test(runId ?? '') && ['before-send', 'ack-confirmed'].includes(sceneCase), 'EXPLICIT_AUTHORIZATION_REQUIRED')
  const directory = dirname(fileURLToPath(import.meta.url)), project = resolve(directory, '../..')
  demand(await realpath(process.cwd()) === await realpath(project), 'HOST_CWD')
  // Pin the reviewed installed native binary and wrapper. No invented handle.pid.
  for (const key of ['nativeExecutable', 'codexWrapper', 'wrapperNodePath', 'nodePath']) demand(typeof config[key] === 'string' && await realpath(config[key]) === config[key], 'REVIEWED_EXECUTABLE_PATHS')
  demand(/^[a-f0-9]{64}$/.test(config.nativeSha256 ?? '') && hash(await readFile(config.nativeExecutable)) === config.nativeSha256, 'NATIVE_BINARY_HASH')
  demand(await realpath(dirname(claims)) === dirname(claims), 'CLAIMS_PARENT')
  await mkdir(claims, { recursive: true, mode: 0o700 })
  const cs = await stat(claims)
  demand(await realpath(claims) === claims && cs.uid === process.getuid() && (cs.mode & 0o777) === 0o700, 'CLAIMS_DIRECTORY')
  const hostModuleSha256 = hash(await readFile(fileURLToPath(import.meta.url)))
  try { await privateWrite(resolve(claims, `crash-host-claim-${runId}.json`), { runId, case: sceneCase, hostModuleSha256, state: 'claimed-never-replay', at: stamp() }) }
  catch (error) { if (error?.code === 'EEXIST') return; throw error }
  const cwd = await realpath(await mkdtemp(`/tmp/dsh-standby-crash-${sceneCase}-`))
  const lifetime = new AbortController(), started = Date.now(), deadline = started + 175000
  const report = { kind: 'web-crash-host', runId, case: sceneCase, at: stamp(), hostModuleSha256, cwdSha256: hash(cwd), scenarioPass: false, A08: 'incomplete: sent-noACK and external restart phase not exercised', cleanup: { nativeManagedWaitForExit: 'not observable without production changes', capturedProcessObservation: 'not yet sampled', escapedOrUncapturedDescendants: 'not proven absent' } }
  let child, timer, stopped = false, scene, prepared, target, captured = [], summary, stdoutBytes = 0, stderrBytes = 0
  const stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  function live() { demand(!stopped && !lifetime.signal.aborted && Date.now() < deadline, 'RUN_CANCELLED_OR_EXPIRED') }
  async function command(executable, argv, allowMissing = false) {
    live()
    const handle = ctx.subprocess.spawn({ argv: [executable, ...argv], cwd: project, stdio: { stdin: 'ignore', stdout: { maxBytes: 65536 }, stderr: { maxBytes: 4096 } }, graceMs: 200, signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(3000)]) })
    try {
      const outcome = await handle.done
      demand(outcome.signal === null && (outcome.exitCode === 0 || (allowMissing && outcome.exitCode === 1)), 'PROCESS_QUERY_FAILED')
      const output = handle.collected.stdout?.readFrom(0)
      demand(output && !output.lossy, 'PROCESS_QUERY_TRUNCATED')
      // dsh-subprocess collected reader returns text; validate the actual public shape.
      demand(typeof output.text === 'string', 'COLLECTED_READER_SHAPE')
      return output.text.trim()
    } finally { handle.terminate(); demand(await handle.waitForExit(AbortSignal.timeout(3000)), 'QUERY_RANGE_NOT_EMPTY') }
  }
  async function identity(pid) {
    demand(Number.isSafeInteger(pid) && pid > 1, 'PID_FORMAT')
    const value = await command('/bin/ps', ['-p', String(pid), '-o', 'pid=,ppid=,uid=,lstart='], true)
    if (!value) return null
    const match = value.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/)
    demand(match && Number(match[1]) === pid, 'PID_IDENTITY_FORMAT')
    return { pid, ppid: Number(match[2]), uid: Number(match[3]), start: match[4].trim() }
  }
  const same = (a, b) => !!a && !!b && a.pid === b.pid && a.ppid === b.ppid && a.uid === b.uid && a.start === b.start
  const sameLifetime = (a, b) => !!a && !!b && a.pid === b.pid && a.uid === b.uid && a.start === b.start
  const hostIdentity = await identity(process.pid)
  async function tree() {
    demand(same(await identity(process.pid), hostIdentity), 'HOST_IDENTITY_CHANGED')
    const found = new Map([[process.pid, hostIdentity]]), queue = [process.pid]
    while (queue.length) {
      live(); demand(found.size < 128, 'OWNED_TREE_BOUND')
      const parent = queue.shift(), value = await command('/usr/bin/pgrep', ['-P', String(parent)], true)
      for (const token of value ? value.split(/\s+/) : []) {
        demand(/^\d+$/.test(token), 'PGREP_FORMAT')
        const pid = Number(token)
        if (found.has(pid)) continue
        const row = await identity(pid)
        if (!row || row.ppid !== parent) continue
        demand(row.uid === hostIdentity.uid, 'DESCENDANT_UID')
        found.set(pid, row); queue.push(pid)
      }
    }
    return found
  }
  async function findTarget() {
    const owned = await tree(), candidates = []
    for (const row of owned.values()) {
      if (row.pid === process.pid) continue
      const executable = await command('/bin/ps', ['-p', String(row.pid), '-o', 'comm='], true)
      if (executable !== config.nativeExecutable) continue
      const args = await command('/bin/ps', ['-ww', '-p', String(row.pid), '-o', 'args='], true)
      if (args !== `${config.nativeExecutable} app-server`) continue
      const cwdRows = await command('/usr/sbin/lsof', ['-a', '-p', String(row.pid), '-d', 'cwd', '-Fn'])
      const paths = cwdRows.split('\n').filter(line => line.startsWith('n')).map(line => line.slice(1))
      if (paths.length !== 1 || await realpath(paths[0]) !== cwd) continue
      const parent = owned.get(row.ppid)
      demand(parent && same(await identity(parent.pid), parent), 'NATIVE_PARENT_CHANGED')
      demand(await command('/bin/ps', ['-ww', '-p', String(parent.pid), '-o', 'args=']) === `${config.wrapperNodePath} ${config.codexWrapper} app-server`, 'WRAPPER_ARGV')
      demand(same(await identity(row.pid), row), 'NATIVE_IDENTITY_CHANGED')
      let ancestor = parent
      for (let depth = 0; ancestor && depth < 128; depth++) {
        demand(same(await identity(ancestor.pid), ancestor), 'ANCESTRY_CHANGED')
        if (ancestor.pid === process.pid) break
        ancestor = owned.get(ancestor.ppid)
      }
      demand(ancestor?.pid === process.pid, 'HOST_ANCESTRY_NOT_PROVEN')
      candidates.push({ native: row, wrapper: parent, owned })
    }
    demand(candidates.length === 1, 'UNIQUE_OWNED_NATIVE_REQUIRED')
    return candidates[0]
  }
  async function journalProof(expected, phase = 'precrash') {
    demand(expected && ['parentId', 'workspaceId', 'standbyId', 'messageId', 'requestId', 'threadId'].every(key => id(expected[key])) && Number.isSafeInteger(expected.generation), 'SCENE_IDS')
    const path = resolve(profile.dir, 'plugin-data/codex-standby/agents', expected.standbyId, 'journal.jsonl')
    const text = await privateRead(path, 4 * 1024 * 1024)
    demand(text.endsWith('\n'), 'JOURNAL_PARTIAL_TAIL_RETRY_EXTERNALLY')
    const entries = text.trimEnd().split('\n').map(line => JSON.parse(line)), intents = new Map()
    let previous = '', sequence = 0, initial, message, activeTurn = null, paused = false, threadId, generation, execution, operation, proofSeq, terminal = false
    for (const e of entries) {
      demand(e.version === 1 && e.seq === ++sequence && e.prevHash === previous && e.payload?.agentId === expected.standbyId && Array.isArray(e.payload.input?.facts), 'JOURNAL_CHAIN')
      demand(e.checksum === hash(JSON.stringify({ version: e.version, seq: e.seq, prevHash: e.prevHash, payload: e.payload })), 'JOURNAL_CHECKSUM'); previous = e.checksum
      for (const fact of e.payload.input.facts) {
        if (fact.type === 'created') { demand(!initial, 'DUPLICATE_CREATE'); initial = fact.record; paused = initial.queuePaused; generation = initial.generation; if (fact.message.messageId === expected.messageId) message = fact.message }
        if (fact.type === 'message.accepted' && fact.message.messageId === expected.messageId) message = fact.message
        if (fact.type === 'message.delivery' && fact.messageId === expected.messageId) message = { ...message, state: fact.state, ...(fact.turnId !== undefined ? { codexTurnId: fact.turnId } : {}) }
        if (fact.type === 'thread.bound') threadId = fact.threadId
        if (fact.type === 'execution.changed') { execution = fact.execution; if (fact.activeTurnId !== undefined) activeTurn = fact.activeTurnId; if (fact.queuePaused !== undefined) paused = fact.queuePaused; if (fact.generation !== undefined) generation = fact.generation }
        if (fact.type === 'intent.prepared') intents.set(fact.intent.operationId, { ...fact.intent })
        if (fact.type === 'intent.settled') { const intent = intents.get(fact.operationId); demand(intent, 'INTENT_NOT_PREPARED'); intent.state = fact.state; if (intent.kind === 'turn.start' && intent.messageId === expected.messageId && fact.state === 'confirmed') { operation = intent; proofSeq = e.seq; demand(e.payload.input.facts.some(f => f.type === 'message.delivery' && f.messageId === expected.messageId && f.turnId === expected.turnId), 'ACK_BINDING_TRANSACTION') } }
        if (fact.type === 'turn.terminal' && fact.outcome.turnId === expected.turnId) terminal = true
      }
    }
    demand(initial?.parentSessionId === expected.parentId && initial.workspaceId === expected.workspaceId && initial.cwdRealpath === cwd && message?.requestId === expected.requestId && threadId === expected.threadId && generation === expected.generation, 'OWN_SCENE_JOURNAL_BINDING')
    const ownIntents = [...intents.values()].filter(i => i.kind === 'turn.start' && i.messageId === expected.messageId)
    if (sceneCase === 'before-send') {
      demand(ownIntents.length === 0 && message.state === 'queued' && message.codexTurnId === null && activeTurn === null && paused, 'BEFORE_SEND_PROOF')
      if (phase === 'postcrash') demand(execution === 'unavailable', 'BEFORE_SEND_RECOVERY_PROOF')
    } else {
      demand(id(expected.turnId) && operation?.state === 'confirmed' && ownIntents.length === 1 && operation.generation === generation && message.codexTurnId === expected.turnId && activeTurn === expected.turnId && !terminal && paused, 'ACK_BINDING_PROOF')
      if (phase === 'precrash') demand(message.state === 'submitted' && execution === 'running', 'ACK_ACTIVE_PROOF')
      else demand(['submitted', 'delivery_unknown'].includes(message.state) && execution === 'recovery_required', 'ACK_RECOVERY_PROOF')
    }
    return { sequence, checksum: previous, proofSeq: proofSeq ?? sequence, operationId: operation?.operationId ?? null }
  }
  const send = (seq, type, data) => { live(); child.stdin.write(JSON.stringify({ kind: 'crash-control', runId, seq, type, data }) + '\n') }
  async function handleFrame(frame, seq) {
    demand(frame?.kind === 'crash-control' && frame.runId === runId && frame.seq === seq, 'CONTROL_ENVELOPE')
    if (seq === 1) {
      demand(frame.type === 'prepared', 'CONTROL_STAGE')
      scene = frame.data
      prepared = await journalProof(scene)
      target = await findTarget()
      await privateWrite(resolve(claims, `crash-scene-armed-${runId}-${stamp()}.json`), { runId, case: sceneCase, cwd, ...scene, native: target.native, wrapper: target.wrapper, journalSequence: prepared.sequence })
      send(seq, 'armed', { sequence: prepared.sequence, proofSeq: prepared.proofSeq })
    } else if (seq === 2) {
      demand(frame.type === 'fire' && Number.isSafeInteger(frame.data?.publicRevision) && frame.data.publicRevision >= prepared.sequence, 'POSTCOMMIT_PUBLIC_REVISION')
      const next = await journalProof(scene)
      demand(next.operationId === prepared.operationId, 'OPERATION_CHANGED')
      const fresh = await findTarget()
      demand(same(fresh.native, target.native) && same(fresh.wrapper, target.wrapper), 'TARGET_REPLACED')
      const lastStageProof = await journalProof(scene)
      demand(lastStageProof.operationId === prepared.operationId, 'FINAL_STAGE_CHANGED')
      captured = [...fresh.owned.values()].filter(row => { let p = row; for (let n = 0; p && n < 128; n++) { if (p.pid === fresh.wrapper.pid) return true; p = fresh.owned.get(p.ppid) } return false })
      // Last identity/ancestry/cwd/argv check completed by findTarget; no await between
      // this final PID identity check and the one externally authorized fault signal.
      demand(same(await identity(fresh.native.pid), fresh.native), 'FINAL_NATIVE_IDENTITY')
      live(); process.kill(fresh.native.pid, 'SIGKILL')
      report.injected = { signal: 'SIGKILL', nativeIdentitySha256: hash(JSON.stringify(fresh.native)), capturedCount: captured.length, journalSequence: prepared.sequence, journalChecksumSha256: hash(prepared.checksum), operationSha256: prepared.operationId ? hash(prepared.operationId) : null }
      send(seq, 'injected', { signal: 'SIGKILL' })
    } else if (seq === 3) {
      demand(frame.type === 'observed' && report.injected && typeof frame.data?.scenarioPass === 'boolean', 'CONTROL_OBSERVATION')
      const finalProof = await journalProof(scene, 'postcrash')
      demand(finalProof.operationId === prepared.operationId, 'POSTCRASH_OPERATION_CHANGED')
      report.postcrashJournal = { sequence: finalProof.sequence, checksumSha256: hash(finalProof.checksum), sameDispatchIntent: true }
      const rows = []
      for (const row of captured) { const current = await identity(row.pid); rows.push({ identitySha256: hash(JSON.stringify(row)), originalIdentityAlive: sameLifetime(row, current), pidReused: !!current && !sameLifetime(row, current), reparented: sameLifetime(row, current) && row.ppid !== current.ppid }) }
      report.cleanup.capturedProcessObservation = rows
      report.cleanup.capturedIdentitiesGone = rows.length > 0 && rows.every(row => !row.originalIdentityAlive)
      report.scenarioPass = frame.data.scenarioPass
      send(seq, 'observed', { capturedIdentitiesGone: report.cleanup.capturedIdentitiesGone, managedRangeObserved: false })
    } else throw Error('CONTROL_COUNT')
  }
  async function run() {
    try {
      child = ctx.subprocess.spawn({ argv: [config.nodePath, resolve(directory, 'crash-browser.mjs'), `--run-id=${runId}`, `--host-module-sha256=${hostModuleSha256}`, `--case=${sceneCase}`, '--authorize-action-writes', '--authorize-workspace-registration'], cwd: project, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: lifetime.signal, graceMs: 1000 })
      child.stdin.on('error', () => { stopped = true; lifetime.abort() })
      child.stderr.on('data', chunk => { stderrBytes += chunk.length; stderrHash.update(chunk) })
      child.stdout.on('data', chunk => { stdoutBytes += chunk.length; stdoutHash.update(chunk); if (stdoutBytes > 131072) { stopped = true; lifetime.abort() } })
      timer = setTimeout(() => { report.deadlineReached = true; stopped = true; lifetime.abort() }, Math.max(1, deadline - Date.now()))
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      send(0, 'initialize', { url: ctx.connection.authenticatedUrl('http://127.0.0.1:19388/'), cwd, hostPid: process.pid, hostModuleSha256, case: sceneCase })
      let sequence = 0
      for await (const line of lines) {
        live(); demand(line.length <= 16384, 'CONTROL_LINE_BOUND')
        const frame = JSON.parse(line)
        if (frame.kind === 'web-crash-browser') { demand(frame.runId === runId && typeof frame.scenarioPass === 'boolean' && !summary, 'SUMMARY'); summary = { kind: frame.kind, scenarioPass: frame.scenarioPass }; continue }
        demand(!summary, 'CONTROL_AFTER_SUMMARY'); await handleFrame(frame, ++sequence)
      }
      const outcome = await child.done
      report.outcome = { exitCode: outcome.exitCode, signal: outcome.signal }
      report.scenarioPass = report.scenarioPass && sequence === 3 && summary?.scenarioPass === true && outcome.exitCode === 0
    } catch (error) { report.scenarioPass = false; report.failureSha256 = hash(String(error?.message ?? error)); report.failureCode = /^[A-Z0-9_]{1,80}$/.test(error?.message ?? '') ? error.message : 'PROBE_FAILED_OR_UNCERTAIN' }
    finally {
      clearTimeout(timer); stopped = true; lifetime.abort()
      if (child) { child.terminate(); try { report.browserManagedRangeExited = await child.waitForExit(AbortSignal.timeout(5000)); await child.done } catch { report.browserManagedRangeExited = false } }
      report.browserSummary = summary ?? null
      Object.assign(report, { elapsedMs: Date.now() - started, stdoutBytes, stderrBytes, stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex'), syntheticSceneRetained: true, restartPhase: 'reserved for explicit external execution' })
      await writeFile(resolve(directory, `result-crash-host-${stamp()}-${runId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    }
  }
  const done = run()
  ctx.effect(() => async () => { stopped = true; lifetime.abort(); child?.terminate(); await done }, 'Web crash probe managed cleanup')
  done.catch(() => ctx.logger('web-crash').warn('Crash probe failed; inspect sanitized receipt.'))
}
