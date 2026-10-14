// G0.10: fixed official WorkspaceRegistry, isolated synthetic headers and disk root.
// No Desktop session mutation, history/auth read, provider registration or host startup.
import {createRequire} from 'node:module';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {join, resolve} from 'node:path';
import {mkdtemp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {createHash, randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {performance} from 'node:perf_hooks';

const runtime = '/tmp/dsh-standby-dev/runtime';
const req = createRequire(join(runtime, 'package.json'));
const load = name => import(pathToFileURL(req.resolve(name)).href);
const tag = 'dsh-v0.2.0-rc.2';
const sha256 = value => createHash('sha256').update(value).digest('hex');
const sources = {
  'workspace-index.ts': 'packages/workspace/workspace/src/index.ts',
  'workspace-spec.ts': 'packages/workspace/workspace/src/spec.ts',
  'workspace-test.ts': 'packages/workspace/workspace/tests/workspace.spec.ts',
  'domain.ts': 'packages/storage/storage-domain/src/domain.ts',
  'atomic.ts': 'packages/storage/storage-json/src/atomic.ts',
};

/** Minimal parent integration: call only within an already-loaded real probe ctx.
 * Reads array shape/count, registers and retains an inert stop hook, never reads
 * session bodies/IDs into evidence or archives anything. Registration proves
 * only registration; an actual user archive/stop delivery remains acceptance.
 */
export function attachReadOnlyLifecycleProbe(ctx) {
  let stopHookRegistered = false;
  let stopHookCalls = 0;
  const snapshot = () => {
    const ids = ctx.workspaceRegistry.archivedSessionIds;
    if (!Array.isArray(ids)) throw new TypeError('archivedSessionIds is not an array');
    return {scope: 'existing-desktop-context-read-only', archiveGetterAvailable: true,
      archivedCount: ids.length, stopHookRegistered, stopHookInvoked: stopHookCalls > 0,
      stopHookCalls, actualArchivePerformed: false};
  };
  snapshot();
  const dispose = ctx.on('workspace/session-stop', () => { stopHookCalls++; });
  stopHookRegistered = true;
  return {snapshot, dispose: () => { dispose(); stopHookRegistered = false; }};
}

export async function runSyntheticLifecycle({outputDir = fileURLToPath(new URL('.', import.meta.url))} = {}) {
  const at = new Date().toISOString();
  const report = {at, tag, scope: 'isolated-official-runtime-core-semantics',
    actualDesktopContext: false, actualUserArchive: false, syntheticOnly: true,
    runtime, sources: [], packages: [], checks: [], timeline: [], pass: false,
    limitations: [
      'Not actual Desktop plugin context; real getter and stop-hook delivery require parent integration and later acceptance.',
      'Header-only sessionPersistence peer is synthetic; official WorkspaceRegistry, DomainFacility, Storage and JSON backend are real.',
      'Stopped work is a synthetic state counter; no Codex process or real running turn is claimed stopped.',
      'No dedicated workspace archive-change event; public domain/changed exists at storage-domain level. Polling the getter avoids requiring that coupling.',
      'Event-batch checks alone cannot bound a silent active turn; an independent timer is needed at archiveCheckIntervalMs.',
      'Default archive remains subject to other official activity providers; standby not reporting activity adds no veto.',
    ]};
  const check = (name, pass, detail = {}) => {
    report.checks.push({name, pass, detail});
    if (!pass) throw new Error(`check failed: ${name}`);
  };
  const sourceDir = '/tmp/dsh-standby-dev/tag-source/lifecycle';
  const fibers = [];
  let backend, facility, unregister, unmount, stopDispose, changeDispose, timer;
  try {
    await mkdir(sourceDir, {recursive: true, mode: 0o700});
    for (const [filename, path] of Object.entries(sources)) {
      // Fetch tag every run, saving each response without overwriting evidence.
      const {stdout} = await promisify(execFile)('gh', ['api',
        `repos/deepseek-ai/deepseek-harness/contents/${path}?ref=${tag}`,
        '-H', 'Accept: application/vnd.github.raw'], {maxBuffer: 8 * 1024 * 1024});
      const hash = sha256(stdout);
      await writeFile(join(sourceDir, `${filename}.${hash}`), stdout, {flag: 'wx', mode: 0o600}).catch(error => {
        if (error.code !== 'EEXIST') throw error;
      });
      const patterns = ['archivedSessionIds()', 'archiveSession(', 'stopActivity',
        "workspace/session-stop", "workspace/session-activity", 'await this.setState',
        'await this.unit.setGlobal', 'domain/changed', 'handle.sync()', 'fsyncDirectory'];
      report.sources.push({path, url: `https://github.com/deepseek-ai/deepseek-harness/blob/${tag}/${path}`,
        sha256: hash, signatures: stdout.split('\n').flatMap((text, i) =>
          patterns.some(pattern => text.includes(pattern)) ? [{line: i + 1, text: text.trim()}] : [])});
    }
    for (const name of ['@deepseek-ai/cordis', '@deepseek-ai/dsh-workspace',
      '@deepseek-ai/dsh-storage', '@deepseek-ai/dsh-storage-domain', '@deepseek-ai/dsh-storage-json', '@deepseek-ai/dsh-session']) {
      const pkg = JSON.parse(await readFile(req.resolve(`${name}/package.json`), 'utf8'));
      report.packages.push({name, version: pkg.version, exports: pkg.exports,
        entrySha256: sha256(await readFile(req.resolve(name)))});
      check(`${name} fixed version`, pkg.version === (name.endsWith('/cordis') ? '4.0.4' : '0.2.0-rc.2'));
    }
    const {Context} = await load('@deepseek-ai/cordis');
    const {default: Storage} = await load('@deepseek-ai/dsh-storage');
    const {DomainFacility} = await load('@deepseek-ai/dsh-storage-domain');
    const {JsonStorageBackend} = await load('@deepseek-ai/dsh-storage-json');
    const {WorkspaceRegistry, WorkspaceUnknownSessionError} = await load('@deepseek-ai/dsh-workspace');
    const {SessionId, SESSION_FORMAT_VERSION} = await load('@deepseek-ai/dsh-session');
    check('WorkspaceRegistry is public export', typeof WorkspaceRegistry === 'function');
    const root = await mkdtemp('/tmp/dsh-standby-dev/lifecycle-synthetic-');
    report.syntheticRoot = root;
    const ctx = new Context();
    fibers.push(ctx.plugin(Storage));
    await fibers[0];
    backend = new JsonStorageBackend(join(root, 'storage'));
    unregister = ctx.storage.backend.register('synthetic-json', backend);
    facility = new DomainFacility(ctx, {backend: 'synthetic-json', routes: {}});
    unmount = ctx.storage.mount('domain', facility);
    ctx.provide('storageDomain', facility);
    const ids = ['default', 'stop', 'unknown-check', 'silent'].map(suffix => SessionId(`standby-synthetic-${suffix}-${randomUUID()}`));
    const headers = ids.map(id => ({version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false}));
    let listCalls = 0;
    ctx.provide('sessionPersistence', {
      list: async () => { listCalls++; return headers.map(header => ({header, revision: 'synthetic-revision'})); },
      open: () => { throw new Error('session event-body read forbidden'); },
      stat: () => { throw new Error('per-session read forbidden'); },
    });
    fibers.push(ctx.plugin(WorkspaceRegistry));
    await fibers[1];
    const registry = ctx.workspaceRegistry;
    const disk = async () => JSON.parse(await readFile(join(root, 'storage', 'workspace.json'), 'utf8')).global;
    check('archive getter is array', Array.isArray(registry.archivedSessionIds));
    const readOnly = attachReadOnlyLifecycleProbe(ctx);
    check('minimal getter and hook integration register/dispose', readOnly.snapshot().stopHookRegistered && typeof readOnly.dispose === 'function');
    readOnly.dispose();
    let stopCalls = 0;
    const stopEvidence = [];
    stopDispose = ctx.on('workspace/session-stop', async ({sessionId}) => {
      stopCalls++;
      const stored = await disk();
      const evidence = {session: headers.findIndex(h => h.id === sessionId),
        getterAlreadyArchived: registry.archivedSessionIds.includes(sessionId),
        diskAlreadyArchived: stored.archivedSessionIds.includes(sessionId)};
      stopEvidence.push(evidence);
      report.timeline.push({event: 'stop-hook', ...evidence});
    });
    changeDispose = ctx.on('domain/changed', change => {
      if (change.domain === 'workspace' && change.table === '') {
        report.timeline.push({event: 'domain/changed', archivedCount: change.value.archivedSessionIds.length});
      }
    });
    // The standby synthetic worker is live, but no session-activity listener is registered.
    const defaultWorker = {running: true};
    await registry.archiveSession(ids[0]);
    check('unreported standby activity does not veto default archive', defaultWorker.running && registry.archivedSessionIds.includes(ids[0]));
    check('default archive persists and dispatches no stop', (await disk()).archivedSessionIds.includes(ids[0]) && stopCalls === 0);
    await registry.archiveSession(ids[1], {stopActivity: true});
    check('stopActivity hook sees disk and getter already archived', stopCalls === 1 && stopEvidence[0].getterAlreadyArchived && stopEvidence[0].diskAlreadyArchived, {stopEvidence});
    const timelineBeforeRepeat = report.timeline.length;
    await registry.archiveSession(ids[1], {stopActivity: true});
    check('repeated archive is idempotent without another stop/write', stopCalls === 1 && report.timeline.length === timelineBeforeRepeat);
    let unknown = false;
    try { await registry.archiveSession(SessionId(`standby-synthetic-missing-${randomUUID()}`)); }
    catch (error) { unknown = error instanceof WorkspaceUnknownSessionError; }
    check('unknown synthetic session rejects', unknown);
    await registry.unarchiveSession(ids[0]);
    check('unarchive persists and does not stop', !(await disk()).archivedSessionIds.includes(ids[0]) && !registry.archivedSessionIds.includes(ids[0]) && stopCalls === 1);
    // No event-batch activity: this timer is deliberately independent of worker events.
    const intervalMs = 1000;
    const worker = {running: true, frozen: false, queuePaused: false, stops: 0, emittedEvents: 0};
    let ticks = 0, archivedAt;
    const stopped = new Promise(resolveStopped => {
      timer = setInterval(() => {
        ticks++;
        if (!registry.archivedSessionIds.includes(ids[3]) || worker.frozen) return;
        worker.frozen = true;
        worker.queuePaused = true;
        worker.running = false;
        worker.stops++;
        resolveStopped(performance.now());
      }, intervalMs);
    });
    await registry.archiveSession(ids[3]);
    archivedAt = performance.now();
    let watchdog;
    const observedAt = await Promise.race([stopped, new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(new Error('synthetic archive monitor timed out')), 2500);
    })]).finally(() => clearTimeout(watchdog));
    clearInterval(timer); timer = undefined;
    const delayMs = observedAt - archivedAt;
    check('silent default archive freezes and stops synthetic worker by periodic getter check',
      worker.frozen && worker.queuePaused && !worker.running && worker.stops === 1 && worker.emittedEvents === 0 && stopCalls === 1 && delayMs <= intervalMs + 100,
      {archiveCheckIntervalMs: intervalMs, observedDelayMs: delayMs, schedulingAllowanceMs: 100, ticks, worker: {...worker}});
    const canAcceptWrite = () => !registry.archivedSessionIds.includes(ids[3]);
    check('archived parent rejects synthetic writes and turn dispatch', !canAcceptWrite());
    await registry.unarchiveSession(ids[3]);
    worker.frozen = registry.archivedSessionIds.includes(ids[3]);
    check('unarchive unfreezes with queue still paused', !worker.frozen && worker.queuePaused);
    report.headerOnlyPersistenceListCalls = listCalls;
    // Closing/reopening the official domain proves disk reconstruction, with no history read.
    await fibers[1].dispose(); fibers.pop();
    fibers.push(ctx.plugin(WorkspaceRegistry));
    await fibers[1];
    check('archive survives official Registry restart', ctx.workspaceRegistry.archivedSessionIds.includes(ids[1]) && ctx.workspaceRegistry.archivedSessionIds.length === 1);
    report.pass = report.checks.every(row => row.pass);
  } catch (error) {
    report.failure = {name: error.name, message: error.message};
  } finally {
    clearInterval(timer);
    stopDispose?.(); changeDispose?.();
    if (fibers[1]) await fibers[1].dispose();
    await facility?.closeAll();
    unmount?.(); unregister?.();
    await backend?.close();
    if (fibers[0]) await fibers[0].dispose();
  }
  const resultPath = join(resolve(outputDir), `result-lifecycle-${at.replaceAll(':', '-').replaceAll('.', '-')}-${randomUUID().slice(0, 8)}.json`);
  await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n', {flag: 'wx', mode: 0o600});
  return {pass: report.pass, resultPath, checks: report.checks.length, failure: report.failure};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outcome = await runSyntheticLifecycle();
  console.log(JSON.stringify(outcome));
  if (!outcome.pass) process.exitCode = 1;
}
