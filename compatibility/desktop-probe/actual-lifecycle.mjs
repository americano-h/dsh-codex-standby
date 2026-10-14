// G0.10 real-host runner. Import from existing Desktop probe; call only attempt16.
// Creates exactly two NEW header-only synthetic sessions via public API.
// No Agent/model turn, user-session mutation, session-list read, raw format write or host startup.
import {SessionId, SESSION_FORMAT_VERSION} from '@deepseek-ai/dsh-session';
import {randomUUID, createHash} from 'node:crypto';
import {mkdtemp, mkdir, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {performance} from 'node:perf_hooks';

const sha256 = s => createHash('sha256').update(s).digest('hex');
const tag = 'dsh-v0.2.0-rc.2';
const sourceEvidence = [
  {path: 'packages/session/session-persistence/src/index.ts', sha256: 'ac78517e2518f7baf00b4353944b96bb8040ee1edd9f2986ab663842eb763cb0', lines: {create: 150, open: 165, stat: 194}},
  {path: 'packages/session/session-persistence/src/handle.ts', sha256: '2fd8b5c5188ffdf5adee78a260b3dd0a9be97e5eb9fcdb5aafae5a8ed5471a31', lines: {header: 63, flush: 109, close: 116}},
  {path: 'packages/workspace/workspace/src/index.ts', sha256: '6130c03aee1809e193c278e69fdea37c2c840dbc1550f5ca9b183bf6319292df', lines: {getter: 342, archive: 363, persist: 378, stop: 383}},
  {path: 'packages/storage/storage-domain/src/domain.ts', sha256: 'e9801b98454e45c530ea90293e6aaf3cba2d532ddf751a7e869fbe2524b12958', lines: {durableSet: 195, emit: 197}},
].map(row => ({...row, url: `https://github.com/deepseek-ai/deepseek-harness/blob/${tag}/${row.path}`}));

/** inject: sessionPersistence, workspaceRegistry, subprocess, storageDomain.
 * Node must be a verified executable, not Electron without its required flags.
 * Result references synthetic session identities by hashes, never user IDs.
 * A 100 ms independent active monitor targets the <=1000 ms discovery bound.
 * There is no public session-delete API. Only created synthetic headers remain
 * archived after cleanup; this runner never deletes raw persistence files.
 */
export async function runActualLifecycle(ctx, options = {}) {
  const at = new Date().toISOString();
  const report = {at, tag, scope: 'real-Desktop-plugin-context-with-new-synthetic-parent-sessions',
    actualDesktopContext: true, actualUserArchive: false, modelInference: false,
    syntheticParents: [], sources: sourceEvidence, checks: [], timeline: [], processes: [],
    discoveryLimitMs: 1000, monitorIntervalMs: 100, pass: false,
    limitations: [
      'Parents are new synthetic header-only sessions; no real user archive tested.',
      'Worker is a harmless real managed Node subprocess, not Codex or a model turn.',
      'Persist-before-stop uses official post-durability domain/changed and public domain global state; no raw workspace file or user history read.',
      'Synthetic headers remain archived because SessionPersistence exposes no public delete method.',
    ]};
  const created = [], handles = new Set(), children = [], states = new Map();
  let stopDispose, changeDispose, timer;
  const check = (name, pass, detail = {}) => {
    report.checks.push({name, pass, detail});
    if (!pass) throw new Error(`lifecycle check failed: ${name}`);
  };
  const signalCheck = () => options.signal?.throwIfAborted();
  async function deadline(promise, ms, label) {
    let timeout;
    try { return await Promise.race([promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`${label} deadline`)), ms);
    })]); } finally {clearTimeout(timeout);}
  }
  async function openHeader(id) {
    const h = await ctx.sessionPersistence.open(id, 'read', {signal: options.signal});
    handles.add(h);
    try { return {idMatches: h.header.id === id, cwdMatches: h.header.cwd === report.syntheticCwd,
      readAccess: h.access === 'read', inheritedEventCount: h.inheritedEventCount}; }
    finally {await h.close(); handles.delete(h);}
  }
  async function launch(label, parentId) {
    signalCheck();
    const h = ctx.subprocess.spawn({argv: [options.node ?? '/opt/homebrew/bin/node', '-e',
      'process.stdout.write("standby-synthetic-ready\\n"); setInterval(()=>{},1000)'],
      cwd: report.syntheticCwd, stdio: {stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'},
      graceMs: 100, signal: options.signal});
    h.done.catch(() => {});
    const state = {label, parentId, h, frozen: false, queuePaused: false,
      terminateIssued: false, dispatches: 0, events: 0, ready: false};
    children.push(state); states.set(parentId, state);
    const ready = new Promise((resolveReady, reject) => {
      let buffer = '';
      h.stdout.on('data', chunk => {
        buffer += String(chunk);
        if (buffer.includes('standby-synthetic-ready\n')) {state.ready = true; resolveReady();}
      });
      h.stderr.on('data', () => {});
      h.done.then(() => {if (!state.ready) reject(new Error('synthetic worker exited before ready'));}, reject);
    });
    await deadline(ready, 10000, 'managed worker readiness');
    check(`${label} real managed worker ready`, state.ready);
    return state;
  }
  function freeze(state, cause) {
    if (state.terminateIssued) return;
    state.frozen = true; state.queuePaused = true; state.terminateIssued = true;
    state.discoveredAt = performance.now();
    report.timeline.push({event: 'freeze-and-terminate', parent: state.label, cause});
    state.h.terminate();
  }
  async function settled(state) {
    const empty = await state.h.waitForExit(AbortSignal.timeout(10000));
    const outcome = await deadline(state.h.done, 10000, 'managed worker completion');
    report.processes.push({parent: state.label, waitForExit: empty,
      outcome: {exitCode: outcome.exitCode ?? null, signal: outcome.signal ?? null},
      terminateIssued: state.terminateIssued});
    check(`${state.label} managed process range empty`, empty);
  }
  const canWrite = id => !ctx.workspaceRegistry.archivedSessionIds.includes(id);
  function dispatch(state) {
    if (!canWrite(state.parentId) || state.frozen || state.queuePaused) return false;
    state.dispatches++; return true;
  }
  try {
    signalCheck();
    check('required actual host public services available', !!ctx.sessionPersistence &&
      !!ctx.workspaceRegistry && !!ctx.subprocess && !!ctx.storageDomain);
    check('real host archive getter array', Array.isArray(ctx.workspaceRegistry.archivedSessionIds));
    report.syntheticCwd = await mkdtemp('/tmp/dsh-standby-dev/actual-lifecycle-');
    for (const label of ['default', 'stopActivity']) {
      signalCheck();
      const id = SessionId(`standby-synthetic-lifecycle-${label}-${randomUUID()}`);
      const h = await ctx.sessionPersistence.create({id, version: SESSION_FORMAT_VERSION,
        createdAt: Date.now(), isSeeded: false, delegationDepth: 0, cwd: report.syntheticCwd}, {signal: options.signal});
      created.push({id, label}); handles.add(h);
      await h.flush({signal: options.signal}); await h.close(); handles.delete(h);
      const meta = await openHeader(id);
      check(`${label} public create flush close read-header`, meta.idMatches && meta.cwdMatches && meta.readAccess && meta.inheritedEventCount === 0, meta);
      report.syntheticParents.push({label, idSha256: sha256(id), headerOnly: true, inference: false});
    }
    const known = new Set(created.map(row => row.id));
    const durableArchived = new Set();
    let stopCalls = 0;
    changeDispose = ctx.on('domain/changed', change => {
      if (change.domain !== 'workspace' || change.table !== '' || change.operation !== 'put') return;
      for (const {id, label} of created) {
        if (!change.value?.archivedSessionIds?.includes(id)) {durableArchived.delete(id); continue;}
        durableArchived.add(id);
        report.timeline.push({event: 'post-durability-archive-global', parent: label});
      }
    });
    stopDispose = ctx.on('workspace/session-stop', ({sessionId}) => {
      if (!known.has(sessionId)) return; // All other session stop requests are inert here.
      stopCalls++;
      const state = states.get(sessionId);
      const domainArchived = ctx.storageDomain.get('workspace').global.get().archivedSessionIds.includes(sessionId);
      const getterArchived = ctx.workspaceRegistry.archivedSessionIds.includes(sessionId);
      const committedBeforeStop = durableArchived.has(sessionId);
      report.timeline.push({event: 'target-stop-hook', parent: state?.label,
        committedBeforeStop, domainArchived, getterArchived});
      check('actual stop hook observes commit before stop', committedBeforeStop && domainArchived && getterArchived);
      if (state) freeze(state, 'workspace/session-stop');
    });
    const first = await launch('default', created[0].id);
    check('synthetic write and dispatch admitted before archive', canWrite(first.parentId) && dispatch(first));
    let detect;
    const detected = new Promise(resolveDetection => {detect = resolveDetection;});
    timer = setInterval(() => {
      if (!ctx.workspaceRegistry.archivedSessionIds.includes(first.parentId) || first.terminateIssued) return;
      freeze(first, 'independent-getter-monitor'); detect(first.discoveredAt);
    }, report.monitorIntervalMs);
    await ctx.workspaceRegistry.archiveSession(first.parentId);
    const archiveResolvedAt = performance.now();
    const foundAt = await deadline(detected, 2500, 'default archive monitor');
    clearInterval(timer); timer = undefined;
    check('actual default archive sends no target stop', stopCalls === 0);
    check('silent real worker frozen within 1000ms default archive discovery', first.frozen && first.queuePaused &&
      first.events === 0 && Math.max(0, foundAt - archiveResolvedAt) <= report.discoveryLimitMs,
      {delayAfterArchiveResolvedMs: Math.max(0, foundAt - archiveResolvedAt), emittedActivityEvents: 0});
    check('archived default parent gates writes and dispatch', !canWrite(first.parentId) && !dispatch(first) && first.dispatches === 1);
    await settled(first);
    const second = await launch('stopActivity', created[1].id);
    await ctx.workspaceRegistry.archiveSession(second.parentId, {stopActivity: true});
    check('actual stopActivity invokes target hook once and freezes', stopCalls === 1 && second.frozen && second.queuePaused);
    check('archived stopActivity parent gates writes and dispatch', !canWrite(second.parentId) && !dispatch(second));
    await settled(second);
    for (const state of children) {
      await ctx.workspaceRegistry.unarchiveSession(state.parentId);
      state.frozen = ctx.workspaceRegistry.archivedSessionIds.includes(state.parentId);
      check(`${state.label} unarchive unfreezes with queue paused`, !state.frozen && state.queuePaused && !dispatch(state));
    }
    check('unarchive dispatches no additional target stop', stopCalls === 1);
    report.pass = report.checks.every(row => row.pass);
  } catch (error) {
    report.failure = {name: error.name, message: error.message, messageSha256: sha256(String(error.message))};
  } finally {
    clearInterval(timer);
    stopDispose?.(); changeDispose?.();
    for (const state of children) {
      try {
        if (!state.terminateIssued) freeze(state, 'runner-cleanup');
        const empty = await state.h.waitForExit(AbortSignal.timeout(10000));
        if (!empty) throw new Error('synthetic managed range not empty');
      } catch (error) {report.pass = false; (report.cleanupFailures ??= []).push({kind: 'worker', name: error.name, messageSha256: sha256(String(error.message))});}
    }
    for (const h of handles) {
      try {await h.close();} catch (error) {report.pass = false; (report.cleanupFailures ??= []).push({kind: 'handle', name: error.name});}
    }
    // Only exact newly-created IDs; never touch any other parent or use raw-file deletion.
    report.syntheticCleanup = [];
    for (const {id, label} of created) {
      try {
        await ctx.workspaceRegistry.archiveSession(id);
        report.syntheticCleanup.push({parent: label, leftArchived: ctx.workspaceRegistry.archivedSessionIds.includes(id)});
      } catch (error) {report.pass = false; (report.cleanupFailures ??= []).push({kind: 'synthetic-archive', name: error.name, messageSha256: sha256(String(error.message))});}
    }
  }
  const outputDir = resolve(options.outputDir ?? '/Users/mac/d/dsh-subagents/dsh-codex-standby/compatibility/desktop-probe');
  await mkdir(outputDir, {recursive: true, mode: 0o700});
  const resultPath = join(outputDir, `result-actual-lifecycle-${at.replaceAll(':', '-').replaceAll('.', '-')}-${randomUUID().slice(0, 8)}.json`);
  await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n', {flag: 'wx', mode: 0o600});
  return {pass: report.pass, resultPath, checks: report.checks.length, failure: report.failure};
}
