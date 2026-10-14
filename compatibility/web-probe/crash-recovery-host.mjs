// Preparation only. Mount separately AFTER an externally executed cold restart.
// Reads one exact reviewed private source receipt and this plugin's own journal.
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
export const name = 'codex-standby-web-crash-recovery'
export const inject = ['connection', 'webServer', 'subprocess']
const claims = '/Users/mac/.dsh/profiles/standby-dev/plugin-data/web-probe-claims'
const hash = value => createHash('sha256').update(value).digest('hex')
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')
const uuid = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value)
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)
const demand = (yes, code) => { if (!yes) throw Error(code) }
async function privateRead(path, maximum) {
  demand(await realpath(path) === path, 'PRIVATE_READ_CANONICAL')
  const h = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try { const s = await h.stat(); demand(s.isFile() && s.uid === process.getuid() && (s.mode & 0o777) === 0o600 && s.size <= maximum, 'PRIVATE_READ_PERMISSIONS'); const b = await h.readFile(); demand(b.length <= maximum, 'PRIVATE_READ_BOUND'); return b } finally { await h.close() }
}
async function privateWrite(name, value) {
  demand(await realpath(claims) === claims && basename(name) === name, 'PRIVATE_WRITE_PARENT')
  const h = await open(resolve(claims, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try { await h.writeFile(JSON.stringify(value)); await h.sync() } finally { await h.close() }
  const d = await open(claims, 'r'); try { await d.sync() } finally { await d.close() }
}
export async function apply(ctx, config = {}) {
  if (config.run !== true) return
  const profile = ctx.get('profileContext'), runId = config.runId, sourceRunId = config.sourceRunId
  demand(profile?.name === 'standby-dev' && await realpath(profile.dir) === '/Users/mac/.dsh/profiles/standby-dev' && ctx.webServer.port === 19388 && config.expectedPort === 19388 && config.expectedHostPid === process.pid, 'REVIEWED_ISOLATED_HOST')
  demand(uuid(runId) && uuid(sourceRunId) && runId !== sourceRunId && config.authorizeRecoveryRead === true && typeof config.authorizeRecoveryResume === 'boolean' && typeof config.authorizeRecoveryInspect === 'boolean', 'RECOVERY_AUTHORIZATION')
  const directory = dirname(fileURLToPath(import.meta.url)), project = resolve(directory, '../..')
  demand(await realpath(process.cwd()) === await realpath(project) && typeof config.nodePath === 'string' && await realpath(config.nodePath) === config.nodePath, 'REVIEWED_EXECUTION_PATHS')
  demand(await realpath(claims) === claims && await realpath(dirname(claims)) === dirname(claims), 'CLAIMS_CANONICAL')
  const cs = await stat(claims); demand(cs.uid === process.getuid() && (cs.mode & 0o777) === 0o700, 'CLAIMS_PRIVATE')
  const sourcePath = config.sourceReceiptPath
  demand(typeof sourcePath === 'string' && dirname(sourcePath) === claims && new RegExp(`^crash-scene-postcrash-${sourceRunId}-[0-9TZ-]+\\.json$`).test(basename(sourcePath)), 'EXACT_SOURCE_RECEIPT_REQUIRED')
  demand(/^[a-f0-9]{64}$/.test(config.sourceReceiptSha256 ?? ''), 'SOURCE_HASH_REQUIRED')
  const sourceBytes = await privateRead(sourcePath, 16384)
  demand(hash(sourceBytes) === config.sourceReceiptSha256, 'SOURCE_HASH_MISMATCH')
  const raw = JSON.parse(sourceBytes.toString('utf8'))
  demand(raw.runId === sourceRunId && raw.phase === 'postcrash' && ['before-send', 'ack-confirmed'].includes(raw.case) && ['parentId', 'workspaceId', 'standbyId', 'messageId', 'requestId', 'threadId'].every(key => id(raw[key])) && Number.isSafeInteger(raw.generation) && raw.generation > 0, 'SOURCE_RECEIPT_SHAPE')
  demand((raw.case === 'before-send' && raw.turnId === null) || (raw.case === 'ack-confirmed' && id(raw.turnId)), 'SOURCE_TURN_BINDING')
  demand(typeof raw.cwd === 'string' && raw.cwd.startsWith(`/private/tmp/dsh-standby-crash-${raw.case}-`) && await realpath(raw.cwd) === raw.cwd, 'SOURCE_CWD')
  const sourceCwd = await stat(raw.cwd); demand(sourceCwd.isDirectory() && sourceCwd.uid === process.getuid() && (sourceCwd.mode & 0o777) === 0o700, 'SOURCE_CWD_OWNERSHIP')
  demand(!config.authorizeRecoveryResume || raw.case === 'before-send', 'ACK_RESUME_FORBIDDEN')
  // Inspect reconciliation is review-scoped to the ack-confirmed case and never combines with resume.
  demand(!config.authorizeRecoveryInspect || (!config.authorizeRecoveryResume && raw.case === 'ack-confirmed'), 'ACK_INSPECT_SCOPE')
  // Forward only synthetic identities; never forward arbitrary receipt properties.
  const scene = Object.fromEntries(['case', 'cwd', 'parentId', 'workspaceId', 'standbyId', 'messageId', 'requestId', 'threadId', 'turnId', 'generation'].map(key => [key, raw[key]]))
  const hostModuleSha256 = hash(await readFile(fileURLToPath(import.meta.url)))
  const metadata = { runId, sourceRunId, kind: 'web-crash-recovery-host', case: scene.case, hostModuleSha256, sourceReceiptSha256: config.sourceReceiptSha256, authorizeRecoveryResume: config.authorizeRecoveryResume, authorizeRecoveryInspect: config.authorizeRecoveryInspect, at: stamp() }
  try { await privateWrite(`crash-host-claim-${runId}.json`, { ...metadata, state: 'claimed-never-replay' }) } catch (e) { if (e?.code === 'EEXIST') return; throw e }
  const report = { ...metadata, readOnlyPass: false, resumeRequested: config.authorizeRecoveryResume, resumePass: false, inspectRequested: config.authorizeRecoveryInspect, inspectPass: false, scenarioPass: false, A08: 'incomplete; this report covers the configured recovery subset only', nativeManagedRangeObserved: false, restartBoundary: 'externally established; the source receipt alone does not prove a host restart' }
  const lifetime = new AbortController(), deadline = Date.now() + 175000
  const stdoutHash = createHash('sha256'), stderrHash = createHash('sha256')
  let child, timer, stopped = false, stdoutBytes = 0, stderrBytes = 0, baseline, lastReadProof, resumedProof, resumeRequestId, inspectedProof, inspectRequestId, summary, finished = false
  const live = () => demand(!stopped && !lifetime.signal.aborted && Date.now() < deadline, 'RECOVERY_CANCELLED_OR_EXPIRED')
  async function proof(mode) {
    const bytes = await privateRead(resolve(profile.dir, 'plugin-data/codex-standby/agents', scene.standbyId, 'journal.jsonl'), 4 * 1024 * 1024)
    const text = bytes.toString('utf8'); demand(text.endsWith('\n'), 'JOURNAL_PARTIAL_TAIL')
    const messages = new Map(), intents = new Map(), outcomes = new Map(), bindings = new Map(), requests = new Map()
    let record, sequence = 0, previous = ''
    for (const line of text.trimEnd().split('\n')) {
      const e = JSON.parse(line)
      demand(e.version === 1 && e.seq === ++sequence && e.prevHash === previous && e.payload?.agentId === scene.standbyId && Array.isArray(e.payload.input?.facts), 'JOURNAL_CHAIN')
      demand(e.checksum === hash(JSON.stringify({ version: e.version, seq: e.seq, prevHash: e.prevHash, payload: e.payload })), 'JOURNAL_CHECKSUM'); previous = e.checksum
      const input = e.payload.input
      if (input.request?.receipt?.requestId) requests.set(input.request.receipt.requestId, input.request.receipt)
      for (const f of input.facts) {
        if (f.type === 'created') { demand(!record, 'DUPLICATE_CREATE'); record = { ...f.record }; messages.set(f.message.messageId, { ...f.message }) }
        if (f.type === 'message.accepted') { demand(!messages.has(f.message.messageId), 'DUPLICATE_MESSAGE'); messages.set(f.message.messageId, { ...f.message }) }
        if (f.type === 'message.delivery') { const m = messages.get(f.messageId); demand(m, 'MESSAGE_NOT_FOUND'); m.state = f.state; if (f.turnId !== undefined) m.codexTurnId = f.turnId }
        if (f.type === 'execution.changed') { demand(record, 'RECORD_NOT_FOUND'); for (const key of ['execution', 'queuePaused', 'activeTurnId', 'generation', 'parentFrozen']) if (f[key] !== undefined) record[key] = f[key] }
        if (f.type === 'thread.bound') record.codexThreadId = f.threadId
        if (f.type === 'intent.prepared') { demand(!intents.has(f.intent.operationId), 'DUPLICATE_INTENT'); intents.set(f.intent.operationId, { ...f.intent }) }
        if (f.type === 'intent.settled') {
          const intent = intents.get(f.operationId); demand(intent, 'INTENT_NOT_FOUND'); intent.state = f.state
          if (intent.kind === 'turn.start' && f.state === 'confirmed') {
            const delivery = input.facts.find(row => row.type === 'message.delivery' && row.messageId === intent.messageId && id(row.turnId))
            demand(delivery, 'CONFIRMED_TURN_BINDING'); bindings.set(intent.operationId, delivery.turnId)
          }
        }
        if (f.type === 'turn.terminal') outcomes.set(f.outcome.turnId, f.outcome)
      }
    }
    demand(record?.agentId === scene.standbyId && record.parentSessionId === scene.parentId && record.workspaceId === scene.workspaceId && record.cwdRealpath === scene.cwd && record.codexThreadId === scene.threadId && messages.size === 2, 'PERSISTED_SCENE_BINDING')
    const message = messages.get(scene.messageId), warm = [...messages.values()].filter(m => m.messageId !== scene.messageId)
    demand(message?.requestId === scene.requestId && warm.length === 1 && warm[0].state === 'completed' && id(warm[0].codexTurnId), 'PERSISTED_MESSAGES')
    const starts = [...intents.values()].filter(i => i.kind === 'turn.start'), own = starts.filter(i => i.messageId === scene.messageId), threadStarts = [...intents.values()].filter(i => i.kind === 'thread.start')
    demand(threadStarts.length === 1 && threadStarts[0].state === 'confirmed' && starts.filter(i => i.messageId === warm[0].messageId).length === 1, 'NO_EXTRA_THREAD_OR_WARMUP_START')
    const stable = { messageIds: [...messages.keys()].sort(), warmTurnId: warm[0].codexTurnId, threadStart: threadStarts[0].operationId }
    if (baseline) demand(JSON.stringify(stable) === JSON.stringify(baseline.stable), 'BASELINE_IDENTITIES_CHANGED')
    if (mode === 'readonly') {
      demand(record.queuePaused && record.generation === scene.generation, 'READONLY_NO_NATIVE_RESTART')
      if (scene.case === 'before-send') demand(['paused', 'unavailable'].includes(record.execution) && record.activeTurnId === null && message.state === 'queued' && message.codexTurnId === null && own.length === 0 && starts.length === 1, 'UNSENT_PERSISTENCE_PROOF')
      else demand(record.execution === 'recovery_required' && record.activeTurnId === scene.turnId && ['submitted', 'delivery_unknown'].includes(message.state) && message.codexTurnId === scene.turnId && own.length === 1 && starts.length === 2 && own[0].state === 'confirmed' && own[0].generation === scene.generation && bindings.get(own[0].operationId) === scene.turnId && !outcomes.has(scene.turnId), 'ACK_PERSISTENCE_PROOF')
    } else if (mode === 'inspected') {
      // Reads and resume are not journal intents; the cold connect is proven by generation alone.
      demand(config.authorizeRecoveryInspect && inspectRequestId, 'INSPECT_NOT_AUTHORIZED')
      const receipt = requests.get(inspectRequestId)
      demand(receipt?.accepted === true && receipt.agentId === scene.standbyId && receipt.deliveryState === 'reconcile', 'DURABLE_INSPECT_RECEIPT')
      demand(record.queuePaused && record.generation === scene.generation + 1, 'INSPECT_COLD_CONNECT')
      demand(own.length === 1 && own[0].state === 'confirmed' && starts.length === 2, 'INSPECT_INTENTS_UNCHANGED')
      const outcome = outcomes.get(scene.turnId)
      if (outcome) demand(record.activeTurnId === null && record.execution === 'paused' && ['completed', 'failed', 'cancelled'].includes(message.state) && message.codexTurnId === scene.turnId, 'INSPECT_TERMINAL_RECOVERY')
      else demand(record.activeTurnId === scene.turnId && record.execution === 'running' && message.state === 'submitted' && message.codexTurnId === scene.turnId, 'INSPECT_IN_PROGRESS_RETAINED')
    } else {
      demand(scene.case === 'before-send' && config.authorizeRecoveryResume && resumeRequestId, 'RESUME_NOT_AUTHORIZED')
      const receipt = requests.get(resumeRequestId)
      demand(receipt?.accepted === true && receipt.agentId === scene.standbyId, 'DURABLE_RESUME_RECEIPT')
      demand(record.generation === scene.generation + 1 && record.activeTurnId === null && record.execution === 'idle' && !record.queuePaused && message.state === 'completed' && id(message.codexTurnId) && message.codexTurnId !== warm[0].codexTurnId && outcomes.get(message.codexTurnId)?.status === 'completed', 'ORIGINAL_MESSAGE_COMPLETED_SAME_THREAD')
      demand(own.length === 1 && starts.length === 2 && own[0].state === 'confirmed' && own[0].generation === record.generation && bindings.get(own[0].operationId) === message.codexTurnId, 'EXACTLY_ONE_RESUMED_START')
    }
    const intentIds = starts.map(i => i.operationId).sort()
    if (baseline && mode !== 'resumed') demand(JSON.stringify(intentIds) === JSON.stringify(baseline.intentIds), mode === 'readonly' ? 'READONLY_NEW_DISPATCH_INTENT' : 'INSPECT_NEW_DISPATCH_INTENT')
    return { sequence, checksum: previous, stable, intentIds, execution: record.execution, messageState: message.state, generation: record.generation, outcomeStatus: outcomes.get(scene.turnId)?.status ?? null, resumedTurnId: mode === 'resumed' ? message.codexTurnId : null }
  }
  const respond = (seq, type, data = {}) => { live(); child.stdin.write(JSON.stringify({ kind: 'crash-recovery-control', runId, sourceRunId, seq, type, data }) + '\n') }
  async function handle(frame, seq) {
    demand(frame.kind === 'crash-recovery-control' && frame.runId === runId && frame.sourceRunId === sourceRunId && frame.seq === seq && !finished, 'CONTROL_ENVELOPE')
    if (seq === 1) {
      demand(frame.type === 'read-only' && Number.isSafeInteger(frame.data?.firstRevision) && frame.data.firstRevision >= baseline.sequence && frame.data.samples === 10 && frame.data.elapsedMs >= 2000, 'READONLY_OBSERVATION')
      lastReadProof = await proof('readonly')
      respond(seq, 'read-only-proof', { sequence: lastReadProof.sequence })
    } else if (seq === 2) {
      demand(Number.isSafeInteger(frame.data?.publicRevision) && frame.data.publicRevision >= lastReadProof.sequence, 'READONLY_POSTCOMMIT_PROOF')
      const finalRead = await proof('readonly')
      report.readOnlyPass = true; report.readOnlyJournal = { sequence: finalRead.sequence, checksumSha256: hash(finalRead.checksum), execution: finalRead.execution, noNewDispatchIntent: true }
      if (!config.authorizeRecoveryResume && !config.authorizeRecoveryInspect) { demand(frame.type === 'complete', 'READONLY_COMPLETE'); finished = true; report.scenarioPass = true; respond(seq, 'complete'); return }
      if (!config.authorizeRecoveryResume) {
        demand(frame.type === 'inspect-intent' && uuid(frame.data?.requestId), 'INSPECT_INTENT')
        inspectRequestId = frame.data.requestId
        await privateWrite(`crash-scene-recovery-inspect-intent-${runId}-${stamp()}.json`, { ...scene, runId, sourceRunId, phase: 'recovery-inspect-intent', inspectRequestId, state: 'one-public-inspect-only-never-retry', journalSequence: finalRead.sequence })
        respond(seq, 'inspect-authorized', { requestId: inspectRequestId })
        return
      }
      demand(frame.type === 'resume-intent' && uuid(frame.data.requestId), 'RESUME_INTENT')
      resumeRequestId = frame.data.requestId
      await privateWrite(`crash-scene-recovery-resume-intent-${runId}-${stamp()}.json`, { ...scene, runId, sourceRunId, phase: 'recovery-resume-intent', resumeRequestId, state: 'one-public-queue-resume-only-never-retry', journalSequence: finalRead.sequence })
      respond(seq, 'resume-authorized', { requestId: resumeRequestId })
    } else if (seq === 3) {
      if (config.authorizeRecoveryInspect) {
        demand(!config.authorizeRecoveryResume && inspectRequestId && frame.data?.requestId === inspectRequestId, 'INSPECT_OBSERVATION')
        if (frame.type === 'inspect-rejected') {
          // A rejected inspect is a scenario failure; record the public code without claiming any recovered mapping.
          demand(typeof frame.data.code === 'string' && frame.data.code.length > 0, 'INSPECT_REJECTION_CODE')
          report.inspectRejected = frame.data.code; report.inspectPass = false; report.scenarioPass = false
          finished = true; respond(seq, 'complete'); return
        }
        demand(frame.type === 'inspect-completed' && Number.isSafeInteger(frame.data.publicRevision) && frame.data.publicRevision >= lastReadProof.sequence, 'INSPECT_POSTCOMMIT_PROOF')
        inspectedProof = await proof('inspected')
        respond(seq, 'inspect-proof', { sequence: inspectedProof.sequence })
        return
      }
      demand(config.authorizeRecoveryResume && resumeRequestId && frame.data?.requestId === resumeRequestId, 'RESUME_OBSERVATION')
      if (frame.type === 'resume-rejected') {
        demand(frame.data.code === 'codexStandby/DELIVERY_UNKNOWN', 'UNEXPECTED_RESUME_REJECTION')
        await proof('readonly'); report.resumeRejected = frame.data.code; report.resumePass = false; report.scenarioPass = false
      } else {
        demand(frame.type === 'resume-completed', 'RESUME_STAGE')
        resumedProof = await proof('resumed')
        respond(seq, 'resume-proof', { sequence: resumedProof.sequence })
        return
      }
      finished = true; respond(seq, 'complete')
    } else if (seq === 4) {
      if (config.authorizeRecoveryInspect) {
        demand(inspectedProof && frame.type === 'inspect-committed' && frame.data?.requestId === inspectRequestId && Number.isSafeInteger(frame.data.publicRevision) && frame.data.publicRevision >= inspectedProof.sequence, 'INSPECT_FINAL_PROOF')
        const last = await proof('inspected')
        report.inspectJournal = { sequence: last.sequence, checksumSha256: hash(last.checksum), generation: last.generation, execution: last.execution, outcomeStatus: last.outcomeStatus, noNewThreadStart: true, noNewDispatchIntent: true, publicCommitConfirmed: true }
        report.inspectPass = true; report.scenarioPass = true; finished = true; respond(seq, 'complete'); return
      }
      demand(config.authorizeRecoveryResume && resumedProof && frame.type === 'resume-committed' && frame.data?.requestId === resumeRequestId && Number.isSafeInteger(frame.data.publicRevision) && frame.data.publicRevision >= resumedProof.sequence, 'RESUME_POSTCOMMIT_PROOF')
      await proof('resumed')
      report.resumeJournal = { sequence: resumedProof.sequence, checksumSha256: hash(resumedProof.checksum), generation: resumedProof.generation, turnSha256: hash(resumedProof.resumedTurnId), oneNewTurnStart: true, publicCommitConfirmed: true }
      report.resumePass = true; report.scenarioPass = true; finished = true; respond(seq, 'complete')
    } else throw Error('CONTROL_COUNT')
  }
  async function run() {
    try {
      baseline = await proof('readonly')
      const runner = resolve(directory, 'crash-recovery-browser.mjs')
      child = ctx.subprocess.spawn({ argv: [config.nodePath, runner, `--run-id=${runId}`, `--source-run-id=${sourceRunId}`, `--host-module-sha256=${hostModuleSha256}`], cwd: project, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' }, signal: lifetime.signal, graceMs: 1000 })
      child.stdin.on('error', () => { stopped = true; lifetime.abort() })
      child.stdout.on('data', b => { stdoutBytes += b.length; stdoutHash.update(b); if (stdoutBytes > 131072) { stopped = true; lifetime.abort() } })
      child.stderr.on('data', b => { stderrBytes += b.length; stderrHash.update(b) })
      timer = setTimeout(() => { report.deadlineReached = true; stopped = true; lifetime.abort() }, Math.max(1, deadline - Date.now()))
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
      respond(0, 'initialize', { url: ctx.connection.authenticatedUrl('http://127.0.0.1:19388/'), scene, sequence: baseline.sequence, stable: baseline.stable, authorizeRecoveryResume: config.authorizeRecoveryResume, authorizeRecoveryInspect: config.authorizeRecoveryInspect, sourceReceiptSha256: config.sourceReceiptSha256 })
      let seq = 0
      for await (const line of lines) {
        live(); demand(line.length <= 16384, 'CONTROL_LINE_BOUND'); const row = JSON.parse(line)
        if (row.kind === 'web-crash-recovery-browser') { demand(row.runId === runId && row.sourceRunId === sourceRunId && typeof row.scenarioPass === 'boolean' && !summary, 'SUMMARY'); summary = { readOnlyPass: row.readOnlyPass === true, inspectPass: row.inspectPass === true, scenarioPass: row.scenarioPass }; continue }
        demand(!summary, 'CONTROL_AFTER_SUMMARY'); await handle(row, ++seq)
      }
      const outcome = await child.done; report.outcome = { exitCode: outcome.exitCode, signal: outcome.signal }
      report.scenarioPass = report.scenarioPass && finished && summary?.scenarioPass === true && outcome.exitCode === 0
      report.readOnlyPass = report.readOnlyPass && summary?.readOnlyPass === true
      if (config.authorizeRecoveryInspect) report.inspectPass = report.inspectPass && summary?.inspectPass === true
    } catch (error) { report.scenarioPass = false; report.failureSha256 = hash(String(error?.message ?? error)); report.failureCode = /^[A-Z0-9_]{1,80}$/.test(error?.message ?? '') ? error.message : 'RECOVERY_PROBE_FAILED' }
    finally {
      clearTimeout(timer); stopped = true; lifetime.abort()
      if (child) { child.terminate(); try { report.browserManagedRangeExited = await child.waitForExit(AbortSignal.timeout(5000)); await child.done } catch { report.browserManagedRangeExited = false } }
      Object.assign(report, { stdoutBytes, stderrBytes, stdoutSha256: stdoutHash.digest('hex'), stderrSha256: stderrHash.digest('hex'), sceneRetained: true, noAutomaticInspectOrResend: true })
      await writeFile(resolve(directory, `result-crash-host-${stamp()}-${runId}.json`), JSON.stringify(report, null, 2), { flag: 'wx', mode: 0o600 })
    }
  }
  const done = run()
  ctx.effect(() => async () => { stopped = true; lifetime.abort(); child?.terminate(); await done }, 'Web crash recovery managed cleanup')
  done.catch(() => ctx.logger('web-crash-recovery').warn('Recovery probe receipt failed; raw output suppressed.'))
}
