// Read-only A17 source/dependency audit. Never imports production modules or launches Codex.
// Run: <managed-node> compatibility/desktop-probe/official-reuse-audit.mjs [--record]
// --record creates a new private evidence file beside this script; no existing file is overwritten.
import ts from 'typescript'
import { readFile, writeFile, realpath } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, resolve, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const directory = dirname(fileURLToPath(import.meta.url))
const root = resolve(directory, '../..')
const args = process.argv.slice(2)
if (args.some(value => value !== '--record')) throw new Error('Only --record is supported')
const sha256 = value => createHash('sha256').update(value).digest('hex')
const rel = file => relative(root, file).split(sep).join('/')
const manifestText = await readFile(resolve(root, 'package.json'), 'utf8')
const manifest = JSON.parse(manifestText)
const dependencyInventory = []
for (const name of [...new Set(['dependencies','peerDependencies','devDependencies'].flatMap(section => Object.keys(manifest[section] ?? {})))].sort()) {
  const declaration = Object.fromEntries(['dependencies','peerDependencies','devDependencies'].filter(section => name in (manifest[section] ?? {})).map(section => [section,manifest[section][name]]))
  try {
    const bytes = await readFile(resolve(root,'node_modules',name,'package.json'))
    const installed = JSON.parse(bytes)
    dependencyInventory.push({ name, declarations: declaration, installedVersion: installed.version, manifestSha256: sha256(bytes), exactVersionsMatch: Object.values(declaration).every(version => version === installed.version) })
  } catch { dependencyInventory.push({ name, declarations: declaration, installedVersion: null, exactVersionsMatch: false }) }
}
const sourceFiles = ts.sys.readDirectory(resolve(root, 'src'), ['.ts', '.tsx'], [], ['**/*']).sort()
const configs = ['tsconfig.json', 'tsconfig.client.json'].map(file => {
  const parsed = ts.readConfigFile(resolve(root, file), ts.sys.readFile)
  if (parsed.error) throw new Error('Cannot parse compiler configuration')
  return ts.parseJsonConfigFileContent(parsed.config, ts.sys, root)
})
const program = ts.createProgram(sourceFiles, { ...configs[0].options, ...configs[1].options, types: ['node', 'react'], noEmit: true, declaration: false, composite: false })
const checker = program.getTypeChecker()
const imports = [], calls = [], members = [], exceptions = [], findings = [], snapshots = [], localArtifacts = [], dynamicLoads = [], hostEvents = []
const moduleCache = new Map()
const locate = (sf, node) => ({ file: rel(sf.fileName), line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 })
function fail(code, location, detail) { findings.push({ code, ...location, detail }) }
function exportSelection(value, condition) {
  if (typeof value === 'string') return value
  if (!value || typeof value !== 'object') return null
  if (Array.isArray(value)) return value.map(item => exportSelection(item, condition)).find(Boolean) ?? null
  for (const key of [condition, 'import', 'default', 'node']) if (key in value) {
    const selected = exportSelection(value[key], condition)
    if (selected) return selected
  }
  return null
}
async function publicContract(specifier) {
  if (moduleCache.has(specifier)) return moduleCache.get(specifier)
  const parts = specifier.split('/')
  const name = specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
  const subpath = '.' + specifier.slice(name.length)
  const packagePath = resolve(root, 'node_modules', name, 'package.json')
  const packageText = await readFile(packagePath, 'utf8')
  const pkg = JSON.parse(packageText)
  let selected = pkg.exports
  if (selected && typeof selected === 'object' && !Array.isArray(selected) && Object.keys(selected).some(key => key.startsWith('.'))) {
    selected = selected[subpath]
    if (!selected) for (const [key, value] of Object.entries(pkg.exports)) {
      const [prefix, suffix] = key.split('*')
      if (suffix !== undefined && subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
        const captured = subpath.slice(prefix.length, subpath.length - suffix.length)
        selected = JSON.parse(JSON.stringify(value).replaceAll('*', captured)); break
      }
    }
  } else if (pkg.exports && subpath !== '.') selected = null
  const legacy = !pkg.exports
  const publicPath = legacy || !!selected
  const types = exportSelection(selected, 'types') ?? (subpath === '.' ? pkg.types : null)
  const runtime = exportSelection(selected, 'import') ?? (legacy ? (subpath === '.' ? pkg.main : subpath.slice(2)) : null)
  const targetFacts = async target => {
    if (!target) return null
    const absolute = resolve(dirname(packagePath), target)
    try { const bytes = await readFile(absolute); return { target, exists: true, sha256: sha256(bytes) } }
    catch { return { target, exists: false } }
  }
  const contract = { specifier, package: name, version: pkg.version, declaredDependency: manifest.dependencies?.[name] ?? manifest.peerDependencies?.[name] ?? manifest.devDependencies?.[name] ?? null, publicPath, legacyNodePackage: legacy, packageManifestSha256: sha256(packageText), types: await targetFacts(types), runtime: await targetFacts(runtime) }
  moduleCache.set(specifier, contract)
  return contract
}
const runtimeOfficialAllowlist = new Set(['@deepseek-ai/dsh-subagent', '@deepseek-ai/dsh-sdk-protocol', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-typert-protocol', '@deepseek-ai/dsh-api-gateway/client'])
const forbiddenCalls = new Set(['registerProvider', 'startContinuable', 'prepareContinuable', 'setFactory', 'registerAdapter', '$on'])
function visit(sf, node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) && node.moduleSpecifier) {
    const value = node.moduleSpecifier
    if (!ts.isStringLiteral(value)) fail('NON_LITERAL_MODULE', locate(sf, node), 'Static module path is not a string literal')
    else {
      const specifier = value.text
      const clause = ts.isImportDeclaration(node) ? node.importClause : null
      const bindings = []
      if (clause?.name) bindings.push({ imported: 'default', local: clause.name.text, typeOnly: clause.isTypeOnly })
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) for (const binding of clause.namedBindings.elements) bindings.push({ imported: binding.propertyName?.text ?? binding.name.text, local: binding.name.text, typeOnly: clause.isTypeOnly || binding.isTypeOnly })
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) bindings.push({ imported: '*', local: clause.namedBindings.name.text, typeOnly: clause.isTypeOnly })
      const typeOnly = ts.isImportDeclaration(node) ? !!clause && (clause.isTypeOnly || bindings.length > 0 && bindings.every(item => item.typeOnly)) : !!node.isTypeOnly
      const moduleSymbol = checker.getSymbolAtLocation(value)
      const exports = moduleSymbol ? new Set(checker.getExportsOfModule(moduleSymbol).map(symbol => symbol.name)) : null
      const symbolFacts = bindings.map(binding => ({ ...binding, exportedByPublicEntry: binding.imported === '*' ? !!moduleSymbol : binding.imported === 'default' && moduleSymbol?.exports?.has(ts.InternalSymbolName.ExportEquals) && program.getCompilerOptions().allowSyntheticDefaultImports !== false ? true : exports?.has(binding.imported) ?? false }))
      imports.push({ ...locate(sf, node), specifier, typeOnly, symbols: symbolFacts })
      if (specifier.startsWith('.')) {
        const target = resolve(dirname(sf.fileName), specifier)
        if (relative(root, target).startsWith('..')) fail('LOCAL_IMPORT_ESCAPES_PLUGIN', locate(sf, node), specifier)
        else if (!rel(target).startsWith('src/')) localArtifacts.push({ ...locate(sf,node), specifier, target: rel(target), classification: 'own-generated-artifact' })
      }
      if (!specifier.startsWith('.') && !specifier.startsWith('node:')) {
        if (!moduleSymbol) fail('UNRESOLVED_MODULE', locate(sf, node), specifier)
        for (const item of symbolFacts) if (!item.exportedByPublicEntry) fail('UNRESOLVED_PUBLIC_SYMBOL', locate(sf, node), `${specifier}:${item.imported}`)
        if (specifier.startsWith('@deepseek-ai/') && !typeOnly && !runtimeOfficialAllowlist.has(specifier)) fail('CROSS_PLUGIN_OR_UNREVIEWED_RUNTIME_IMPORT', locate(sf, node), specifier)
      }
      if (specifier === 'node:child_process' || specifier === 'child_process') fail('CUSTOM_PROCESS_LAYER', locate(sf, node), specifier)
    }
  }
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    const expression = node.expression
    const callee = expression.getText(sf)
    const property = ts.isPropertyAccessExpression(expression) ? expression.name.text : ts.isElementAccessExpression(expression) && expression.argumentExpression && ts.isStringLiteral(expression.argumentExpression) ? expression.argumentExpression.text : null
    calls.push({ ...locate(sf, node), callee, kind: ts.isNewExpression(node) ? 'new' : 'call' })
    if (forbiddenCalls.has(property)) fail('FORBIDDEN_API_CALL', locate(sf, node), property)
    if (['require','resolve'].includes(property) && ts.isCallExpression(expression.expression) && expression.expression.expression.getText(sf) === 'createRequire') {
      const target = node.arguments?.[0]
      const specifier = target && ts.isStringLiteral(target) ? target.text : null
      dynamicLoads.push({ ...locate(sf,node), operation: property, specifier })
      if (property !== 'resolve' || specifier !== '@openai/codex/package.json') fail('UNREVIEWED_CREATE_REQUIRE_PATH', locate(sf,node), specifier ?? 'nonliteral')
    }
    if (property === 'on' && node.arguments?.[0] && ts.isStringLiteral(node.arguments[0]) && ['ctx','this.ctx'].includes(expression.expression.getText(sf))) hostEvents.push({ ...locate(sf,node), event: node.arguments[0].text })
    if (callee === 'process.kill') {
      if (node.arguments?.length === 2 && ts.isNumericLiteral(node.arguments[1]) && node.arguments[1].text === '0' && rel(sf.fileName) === 'src/persistence/journal.ts') exceptions.push({ ...locate(sf, node), rule: 'process.kill', disposition: 'signal-zero store lock liveness probe; not process termination', reviewRequiredIfChanged: true })
      else fail('UNMANAGED_PROCESS_SIGNAL', locate(sf, node), callee)
    }
    if (['eval', 'Function', 'WebSocket', 'EventSource', 'Worker', 'fetch', 'require'].includes(callee) || expression.kind === ts.SyntaxKind.ImportKeyword) fail('UNREVIEWED_DYNAMIC_OR_TRANSPORT_PATH', locate(sf, node), callee)
    if (property === 'on' && node.arguments?.[0] && ts.isStringLiteral(node.arguments[0]) && ['workspace/session-activity', 'approval/request'].includes(node.arguments[0].text)) fail('FORBIDDEN_HOST_RESPONDER', locate(sf, node), node.arguments[0].text)
    if (property === 'resolve' && node.arguments?.[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === '@openai/codex/package.json') exceptions.push({ ...locate(sf, node), rule: 'payload-location', disposition: 'Read installed exact Codex package metadata, use manifest-declared bin/codex.js; no Codex module is executed by audit' })
  }
  if (ts.isPropertyAccessExpression(node)) {
    const name = node.name.text
    if (name === 'approval') {
      const owner = checker.getTypeAtLocation(node.expression)
      const ownerSymbols = [owner.symbol?.name, owner.aliasSymbol?.name]
      const isContext = ownerSymbols.includes('Context') || node.expression.getText(sf) === 'ctx' || node.expression.getText(sf) === 'this.ctx'
      if (isContext) fail('FORBIDDEN_APPROVAL_SERVICE', locate(sf, node), node.getText(sf))
    }
    if (['spawn', 'terminate', 'waitForExit', 'register', '$mount', '$stream', 'archivedSessionIds', 'invocation', 'operator'].includes(name)) {
      const symbol = checker.getSymbolAtLocation(node.name)
      members.push({ ...locate(sf, node), expression: node.getText(sf), declarations: (symbol?.declarations ?? []).map(declaration => ({ file: rel(declaration.getSourceFile().fileName), line: declaration.getSourceFile().getLineAndCharacterOfPosition(declaration.getStart()).line + 1 })) })
    }
  }
  ts.forEachChild(node, child => visit(sf, child))
}
for (const file of sourceFiles) {
  const sf = program.getSourceFile(file)
  if (!sf) throw new Error('Missing source in program')
  snapshots.push({ file: rel(file), sha256: sha256(sf.text), generatedProtocol: rel(file).startsWith('src/protocol/generated/') })
  for (const diagnostic of sf.parseDiagnostics) fail('PARSE_ERROR', { file: rel(file), line: 1 }, ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '))
  visit(sf, sf)
}
for (const dependency of dependencyInventory) if (!dependency.exactVersionsMatch) fail('DECLARED_DEPENDENCY_VERSION_MISMATCH', {file:'package.json',line:1},dependency.name)
for (const item of imports.filter(item => !item.specifier.startsWith('.') && !item.specifier.startsWith('node:'))) {
  const contract = await publicContract(item.specifier)
  if (!contract.publicPath) fail('UNEXPORTED_PACKAGE_SUBPATH', item, item.specifier)
  if (contract.package.startsWith('@deepseek-ai/') && contract.version !== (contract.package === '@deepseek-ai/cordis' ? '4.0.4' : '0.2.0-rc.2')) fail('OFFICIAL_BASELINE_MISMATCH', item, contract.version)
  if (!contract.declaredDependency) fail('UNDECLARED_DEPENDENCY', item, contract.package)
  if (!item.typeOnly && contract.runtime && !contract.runtime.exists) fail('MISSING_PUBLIC_RUNTIME_TARGET', item, item.specifier)
}
const codex = await publicContract('@openai/codex/package.json')
if (codex.version !== '0.153.4') fail('CODEX_BASELINE_MISMATCH', { file: 'package.json', line: 28 }, codex.version)
const codexManifest = JSON.parse(await readFile(resolve(root, 'node_modules/@openai/codex/package.json'), 'utf8'))
if (codexManifest.bin?.codex !== 'bin/codex.js') fail('CODEX_BIN_CONTRACT_CHANGED', { file: 'src/protocol/transport.ts', line: 25 }, 'Wrapper location no longer matches manifest bin')
const curated = [
  ['cwd', 'resolveChildCwd', ['R09', 'R12', 'G0.8'], 'src/host/adapter.ts', 'call', 'resolveChildCwd'],
  ['stdio-framing-and-rpc-correlation', 'JsonRpcLineTransport', ['R12', 'N06', 'G0.8'], 'src/protocol/transport.ts', 'new', 'JsonRpcLineTransport'],
  ['managed-process', 'ctx.subprocess.spawn / handle.terminate / handle.waitForExit', ['R10', 'R12', 'G0.4', 'G0.8'], 'src/protocol/transport.ts', 'call', 'ctx.subprocess.spawn'],
  ['tool-dsl-and-policy', 'defineTool / ctx.tools.register', ['R07', 'R12', 'N09', 'G0.2', 'G0.8'], 'src/tools/index.ts', 'call', 'ctx.tools.register'],
  ['remote-service', 'TypertRemoteService / @Remote including stream', ['R04', 'R07', 'R08', 'R12', 'N09', 'G0.9'], 'src/service/remote.ts', null, null],
  ['client-remote-mount', 'ctx.remote.$mount', ['R12', 'N09', 'G0.9'], 'src/client/index.tsx', 'call', 'ctx.remote.$mount'],
  ['client-stream', 'ctx.remote.$stream', ['R04', 'R12', 'N09', 'G0.9'], 'src/client/standby-panel.tsx', 'call', 'ctx.remote.$stream<EventFrame>'],
  ['client-seat', 'dsh.client / ctx.slots.inject / ctx.slots.register', ['R07', 'R12', 'N09', 'G0.7'], 'src/client/index.tsx', 'call', 'ctx.slots.register'],
  ['session-stop', 'workspace/session-stop', ['R10', 'R12', 'G0.10'], 'src/index.ts', 'call', 'ctx.on'],
  ['archive-collection', 'ctx.workspaceRegistry.archivedSessionIds', ['R10', 'R12', 'G0.10'], 'src/host/adapter.ts', null, null],
]
const sourceAt = file => program.getSourceFile(resolve(root, file))
for (const artifact of localArtifacts) {
  try { const bytes = await readFile(resolve(root,artifact.target)); artifact.exists = true; artifact.sha256 = sha256(bytes) }
  catch { artifact.exists = false; fail('MISSING_OWN_GENERATED_ARTIFACT', artifact, artifact.target) }
}
for (const expression of ['ctx.subprocess.spawn','this.handle.terminate','this.handle.waitForExit','ctx.tools.register','ctx.remote.$mount','ctx.remote.$stream','ctx.slots.register','ctx.workspaceRegistry.archivedSessionIds']) {
  const sites = members.filter(member => member.expression === expression)
  if (!sites.length || sites.some(member => !member.declarations.some(declaration => declaration.file.includes('node_modules/') && declaration.file.includes('@deepseek-ai/')))) fail('PUBLIC_MEMBER_CONTRACT_NOT_RESOLVED', {file:'src',line:1},expression)
}
if (!hostEvents.some(site => site.event === 'workspace/session-stop')) fail('SESSION_STOP_HOOK_MISSING', {file:'src/index.ts',line:1},'workspace/session-stop')
if (!calls.some(call => call.file === 'src/tools/index.ts' && call.callee === 'defineTool')) fail('TOOL_DSL_NOT_CALLED', {file:'src/tools/index.ts',line:1},'defineTool')
const requiredReuse = curated.map(([id, seam, requirements, file, kind, callee]) => {
  let locations = calls.filter(call => call.file === file && call.kind === kind && (callee === 'ctx.remote.$stream<EventFrame>' ? call.callee === 'ctx.remote.$stream' : call.callee === callee)).map(({file,line}) => ({file,line}))
  if (id === 'remote-service') locations = imports.filter(item => item.file === file && item.symbols.some(symbol => symbol.imported === 'TypertRemoteService')).map(({file,line})=>({file,line}))
  if (id === 'archive-collection') locations = members.filter(item => item.file === file && item.expression === 'ctx.workspaceRegistry.archivedSessionIds').map(({file,line})=>({file,line}))
  if (!locations.length) fail('REQUIRED_SEAM_NOT_FOUND', { file, line: 1 }, seam)
  return { id, seam, requirements, sourceLocations: locations, actualUse: locations.length > 0 }
})
// Decorator AST review, not a comment/grep assertion.
const remote = sourceAt('src/service/remote.ts')
const remoteDecorators = []
function decorators(node) {
  for (const decorator of ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : []) {
    const expression = decorator.expression
    if (ts.isIdentifier(expression) && expression.text === 'Remote' || ts.isCallExpression(expression) && expression.expression.getText(remote) === 'Remote') remoteDecorators.push({ ...locate(remote, decorator), stream: ts.isCallExpression(expression) && expression.arguments.some(arg => ts.isObjectLiteralExpression(arg) && arg.properties.some(prop => ts.isPropertyAssignment(prop) && prop.name.getText(remote) === 'mode' && ts.isStringLiteral(prop.initializer) && prop.initializer.text === 'stream')) })
  }
  ts.forEachChild(node, decorators)
}
decorators(remote)
if (!remoteDecorators.some(item => item.stream)) fail('STREAM_REMOTE_DECORATOR_MISSING', { file: 'src/service/remote.ts', line: 1 }, '@Remote({mode:stream})')
if (!manifest.dsh?.client || !manifest.exports?.['./client']) fail('CLIENT_PLUGIN_CONTRACT_MISSING', {file:'package.json',line:1}, 'dsh.client and ./client are required')
const decisions = [
  { interfaces: ['registerProvider','prepareContinuable','startContinuable','ctx.agents','ctx.llm.registerAdapter'], status: 'not-adopted', reason: 'Native DSH loop/provider contracts do not own persistent external Codex harness turns; standalone supervisor required.', specLines: [39,40,41,42,43] },
  { interfaces: ['send_message','interrupt_agent','list_agents'], status: 'not-adopted', reason: 'Native continuation ownership graph excludes plugin standby; dedicated codex_standby tools used.', specLines: [44] },
  { interfaces: ['NO_START_CAPABILITIES','settleRunResult','subprocessRunHandle'], status: 'not-adopted', reason: 'One-shot run/one result disposal differs from persistent thread/multiple turns; supervisor settlement is new domain logic.', specLines: [45] },
  { interfaces: ['official subagent UI components'], status: 'unavailable', reason: 'No public component exports; self-owned panel on official slots, no runtime component import.', specLines: [51,65] },
  { interfaces: ['ctx.remote.$on'], status: 'not-adopted', reason: 'Fixed forwarded-event whitelist; official generated stream transport used instead.', specLines: [53] },
  { interfaces: ['ctx.approval','approval/request'], status: 'not-adopted', reason: 'Parent-turn lifetime and possible machine responder mismatch; own approval records over official Remote.', specLines: [54] },
  { interfaces: ['workspace/session-activity'], status: 'not-adopted', reason: 'A nonempty answer blocks parent archive; stop hook plus bounded archive polling used.', specLines: [55] },
  { interfaces: ['dedicated plugin-data getter'], status: 'gap-with-registered-alternative', reason: 'No proved public dedicated getter; derive plugin-private path from public profileContext.dir as already recorded in compatibility.', compatibilityLines: [137,141,153] },
  { interfaces: ['wire approval RPC id in handler'], status: 'gap-with-registered-alternative', reason: 'Official RequestHandler exposes method/params only; UUID token tracks callback Promise; official transport owns wire correlation.', compatibilityLines: [165] },
]
const review = [
  { file: 'src/protocol/transport.ts', lines: [26,65,112,178,258,260], conclusion: 'Official subprocess and line transport own streams, wire IDs, replies, termination and range-exit waiting. Ack timer and local approval token do not replace wire framing/correlation.' },
  { file: 'src/persistence/journal.ts', lines: [55,103], conclusion: 'JSON serialization parses plugin-owned durable journal; signal-zero process probe checks journal writer ownership, not child termination.' },
  { file: 'src/tools/index.ts', lines: [103,109,114], conclusion: 'Tool definitions go through official registration; strict parameter validation wrapper preserves definition execute inside official tool pipeline.' },
  { file: 'src/client/index.tsx', lines: [3,18,26,29], conclusion: 'Gateway RemoteStreamCarrierError is a public transport contract, not a private UI component. Generated mount and official slots used.' },
  { file: 'src/client/standby-panel.tsx', lines: [316,318], conclusion: 'Official $stream owns connection generations/reopen; plugin only owns domain event sequence/replay cursor.' },
  { file: 'src/index.ts', lines: [20,36,38], conclusion: 'Structural public profileContext access avoids importing boot internals; generated contribution registered via official Typert; session-stop hook is public.' },
]
const snapshotChanges = []
for (const snapshot of snapshots) if (sha256(await readFile(resolve(root,snapshot.file))) !== snapshot.sha256) snapshotChanges.push(snapshot.file)
if (sha256(await readFile(resolve(root,'package.json'))) !== sha256(manifestText)) snapshotChanges.push('package.json')
if (snapshotChanges.length) fail('SOURCE_CHANGED_DURING_AUDIT', {file:'src',line:1},snapshotChanges.join(', '))
const result = {
  auditScript: { file: rel(fileURLToPath(import.meta.url)), sha256: sha256(await readFile(fileURLToPath(import.meta.url))) },
  packageManifestSha256: sha256(manifestText), dependencyInventory, snapshotStableThroughChecks: snapshotChanges.length === 0,
  kind: 'official-reuse-source-audit', version: 1, at: new Date().toISOString(), runId: randomUUID(),
  scope: 'A17 production source and installed public-contract audit; no inference, Desktop acceptance, build, generated output modification or Profile access',
  baseline: { host: '0.2.0-rc.2', tag: 'dsh-v0.2.0-rc.2', codex: '0.153.4', officialEvidenceRegistry: 'compatibility/host-0.2.0-rc.2.md', registrySha256: sha256(await readFile(resolve(root,'compatibility/host-0.2.0-rc.2.md'))), compiler: ts.version },
  pass: findings.length === 0,
  counts: { sourceFiles: snapshots.length, handwrittenSourceFiles: snapshots.filter(item => !item.generatedProtocol).length, staticImportsAndReexports: imports.length, externalImportSites: imports.filter(item => !item.specifier.startsWith('.') && !item.specifier.startsWith('node:')).length, officialPublicEntries: [...moduleCache.values()].filter(item => item.package.startsWith('@deepseek-ai/')).length },
  requiredReuse, remoteDecorators, decisions: decisions.map(decision => ({ ...decision, requirements: ['R12','N07','N08','N09','G0.3','G0.8','G0.9','G0.10','A17'] })), manualSourceReview: review, exceptions, findings, ownGeneratedArtifacts: localArtifacts, dynamicModuleOperations: dynamicLoads, hostEventRegistrations: hostEvents,
  evidenceDistinctions: { automatedResult: 'AST import/call traversal, exact dependency versions, exports entry resolution, public named type symbols, public seam member declaration origins; see findings for failure', manualResult: 'Listed source review covers semantics of transport/managed termination/tool wrapper/domain journal/token/client stream; static checker is not a duplicate-implementation proof', requirementRegister: 'Decision matrix maps unadopted and missing seams to spec 2.1 and compatibility; parent must append this result to compatibility registry for A17 signoff' },
  publicContracts: [...moduleCache.values()], externalImports: imports.filter(item => !item.specifier.startsWith('.') && !item.specifier.startsWith('node:')), officialMemberContractSites: members, sourceSnapshots: snapshots,
  remainingManualLimits: [
    'AST traversal and TypeScript module symbols cover current static source imports and explicit call/member syntax; this is not whole-program alias/dataflow or formal equivalence proof. Indirect/computed runtime behavior requires reviewer inspection.',
    'Manual source review listed above applies to this recorded source SHA snapshot. A rerun inventories changes but does not independently repeat human semantic review.',
    'Installed package exports/types and exact versions validate public entry contracts; registry links identify fixed-tag official evidence. This audit does not refetch tags or compare every installed implementation byte to upstream.',
    'Generated protocol types are traversed/inventoried but generator provenance is established by separate fixed-Codex generation evidence; generated files are not edited.',
    'Official policy-chain, authenticated Gateway invocation, live slot rendering, streaming reconnect, managed exit and archive timing need separate real Desktop evidence; A17 source review alone does not prove them.',
    'Compatibility registration completeness and final A17 signoff require a reviewer to reconcile this result with the current registry. No A18 or overall product signoff is asserted.',
  ],
}
if (args.includes('--record')) {
  const file = resolve(directory, `result-official-reuse-${result.at.replace(/[:.]/g,'-')}-${result.runId}.json`)
  if (await realpath(dirname(file)) !== await realpath(directory)) throw new Error('Evidence directory mismatch')
  await writeFile(file, JSON.stringify(result,null,2)+'\n', { flag: 'wx', mode: 0o600 })
  console.log(JSON.stringify({ kind: result.kind, pass: result.pass, counts: result.counts, findings: result.findings, resultFile: rel(file) }))
} else console.log(JSON.stringify(result,null,2))
process.exitCode = result.pass ? 0 : 1
