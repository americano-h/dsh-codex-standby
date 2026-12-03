import { z } from 'zod'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { childPermissions, type ChildPermission, type StandbySettings, type StandbySettingsInput } from './types.ts'
import { dirname, resolve } from 'node:path'

/** Only trusted plugin configuration can select runtime details. */
const modelId = z.string().trim().min(1).max(128)
const catalog = z.array(z.object({ id: modelId, name: z.string().trim().min(1).max(128) }).strict())
  .refine(rows => new Set(rows.map(row => row.id)).size === rows.length, 'Duplicate model ID')
export const Config = z.object({
  models: catalog.optional(),
  approvalPolicy: z.enum(['on-request', 'untrusted', 'never']).default('on-request'),
  childPermissions: z.record(z.string(), z.enum(childPermissions)).optional(),
  childModels: z.record(z.string(), modelId.nullable()).optional(),
  runtimeVersion: z.literal('0.153.4').default('0.153.4'),
  toolPrefix: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).default('outsiders_standby_'),
  enabled: z.boolean().default(true),
  wakeBudget: z.number().int().min(0).max(100).default(5),
  maxProcesses: z.number().int().min(1).max(5).default(3),
  idleProcessTtlMs: z.number().int().min(1000).default(600000),
  maxPendingMessagesPerAgent: z.number().int().min(1).max(1000).default(100),
  maxMessageBytes: z.number().int().min(1).max(1048576).default(65536),
  eventFlushIntervalMs: z.number().int().min(1).max(200).default(200),
  interruptGraceMs: z.number().int().min(100).default(5000),
  disposeGraceMs: z.number().int().min(100).default(3000),
  archiveCheckIntervalMs: z.number().int().min(10).max(1000).default(1000),
  rpcAckTimeoutMs: z.number().int().min(100).default(30000),
  resumeQueueOnRestart: z.literal(false).default(false),
  model: z.string().trim().min(1).optional(),
  reasoningEffort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']).optional(),
  configFile: z.string().min(1).optional(),
  codexExecutable: z.string().min(1).default('codex'),
  autoUpdateCodex: z.boolean().default(false),
  codexUpdateCommand: z.array(z.string().min(1)).min(1).default(['npm', 'install', '--global', '@openai/codex@latest']),
  nodeExecutable: z.string().min(1).optional(),
  codexWrapper: z.string().min(1).optional(),
}).strict()
export type StandbyConfig = z.infer<typeof Config>
// Cordis parses a row before apply. Keep defaults out of that schema so only
// explicit row values can override the user's file (Zod 4 partial keeps defaults).
export const PluginConfig = z.object(Object.fromEntries(
  Object.entries(Config.shape).map(([key, field]) => [key, field instanceof z.ZodDefault ? field.removeDefault().optional() : field]),
)).strict()
export const SettingsInput = z.object({
  approvalPolicy: Config.shape.approvalPolicy.removeDefault().optional(),
  models: catalog.optional(),
  enabled: z.boolean(),
  wakeBudget: Config.shape.wakeBudget.removeDefault(),
  model: z.string().trim().min(1).max(128).nullable(),
  reasoningEffort: Config.shape.reasoningEffort.unwrap().nullable(),
  codexExecutable: z.string().trim().min(1).max(4096).nullable(),
  maxProcesses: Config.shape.maxProcesses.removeDefault(),
}).strict()
export const parseConfig = (input: unknown): StandbyConfig => Config.parse(input ?? {})

const loading = new Map<string, Promise<StandbyConfig>>()

/** Loading is explicit: parsing a test/tool configuration never writes to a profile. */
export async function loadConfig(input: unknown, profileDirectory: string): Promise<StandbyConfig> {
  const options = parseConfig(input)
  const path = resolve(profileDirectory, options.configFile ?? 'codex-standby.config.json')
  const previous = loading.get(path)
  const task = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(() => readConfig(input, path))
  loading.set(path, task)
  try { return await task }
  finally { if (loading.get(path) === task) loading.delete(path) }
}

async function readConfig(input: unknown, path: string): Promise<StandbyConfig> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    await mkdir(dirname(path), { recursive: true })
    const defaults = `${JSON.stringify(parseConfig({}), null, 2)}\n`
    try { await writeFile(path, defaults, { flag: 'wx', mode: 0o600 }) }
    catch (creationError) {
      // Another plugin loader may have created the same file; read its values instead.
      if (!(creationError instanceof Error && 'code' in creationError && creationError.code === 'EEXIST')) throw creationError
    }
    text = await readFile(path, 'utf8')
  }
  let file: unknown
  try { file = JSON.parse(text) } catch { throw new Error('Codex standby configuration must be valid JSON.') }
  // Validate each source before merging: overrides cannot hide invalid or unknown settings.
  Config.omit({ configFile: true }).parse(file)
  const defined = Object.fromEntries(Object.entries((input ?? {}) as Record<string, unknown>).filter(([, value]) => value !== undefined))
  return parseConfig({ ...file as Record<string, unknown>, ...defined, configFile: path })
}

// Older profiles stored just a default ID. Expose it as an editable catalog row.
function modelsOf(config: StandbyConfig) {
  const rows = config.models ?? []
  return config.model && !rows.some(row => row.id === config.model)
    ? [...rows, { id: config.model, name: config.model }] : rows
}
export function childModel(config: StandbyConfig, parent: string, child: string) {
  const chosen = config.childModels?.[parent + '/' + child]
  if (chosen === null) return null
  return chosen && modelsOf(config).some(m => m.id === chosen) ? chosen : config.model ?? null
}
/** Only installer-supplied row settings override operator preferences. */
export class ProfileSettings {
  private writes: Promise<unknown> = Promise.resolve()
  constructor(private readonly config: StandbyConfig, private readonly row: unknown, private readonly onSaved: () => void) {}
  get(): StandbySettings {
    const { enabled, model, reasoningEffort, codexExecutable, maxProcesses, wakeBudget, approvalPolicy } = this.config
    const locked = Object.keys(SettingsInput.shape).filter(key => (this.row as Record<string, unknown> | undefined)?.[key] !== undefined)
    return { enabled, approvalPolicy, models: modelsOf(this.config), model: model ?? null, reasoningEffort: reasoningEffort ?? null, codexExecutable: codexExecutable === 'codex' ? null : codexExecutable, maxProcesses, wakeBudget, locked }
  }
  save(input: StandbySettingsInput): Promise<StandbySettings> {
    return this.write(file => {
      const current = this.get()
      for (const [key, value] of Object.entries(input)) {
        if (current.locked.includes(key)) continue
        if (value === null) delete file[key]
        else file[key] = value
      }
      const effective = parseConfig({ ...file, ...this.row as object })
      if (input.models && effective.model && !effective.models?.some(m => m.id === effective.model)) {
        throw new Error('The default model must be in the catalog.')
      }
      if (input.models && file.childModels) {
        file.childModels = Object.fromEntries(Object.entries(effective.childModels ?? {})
          .filter(([, id]) => id === null || effective.models?.some(m => m.id === id)))
      }
    }).then(() => { this.onSaved(); return this.get() })
  }
  options(parent: string, child: string) {
    return { models: modelsOf(this.config), model: childModel(this.config, parent, child) }
  }
  async select(parent: string, child: string, model: string | null) {
    await this.write(file => {
      if (model !== null && !modelsOf(this.config).some(row => row.id === model)) throw new Error('Unknown model ID.')
      file.childModels = { ...this.config.childModels, [parent + '/' + child]: model }
    })
    return this.options(parent, child)
  }
  permission(parent: string, child: string): ChildPermission | null {
    return this.config.childPermissions?.[parent + '/' + child] ?? null
  }
  async selectPermission(parent: string, child: string, permission: ChildPermission | null) {
    await this.write(file => {
      const selections = { ...file.childPermissions as Record<string, ChildPermission> | undefined }
      const key = parent + '/' + child
      if (permission === null) delete selections[key]
      else selections[key] = permission
      file.childPermissions = selections
    })
  }
  private write(update: (file: Record<string, unknown>) => void) {
    const result = this.writes.then(async () => {
      const path = this.config.configFile!
      const file = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
      update(file)
      const next = parseConfig({ ...file, ...this.row as object, configFile: path })
      const temporary = path + '.' + randomUUID() + '.tmp'
      try {
        await writeFile(temporary, JSON.stringify(file, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
        await rename(temporary, path)
      } finally {
        await rm(temporary, { force: true })
      }
      // Explicitly clear omitted optional fields in the live config.
      Object.assign(this.config, next, { model: next.model, reasoningEffort: next.reasoningEffort })
    })
    this.writes = result.catch(() => {})
    return result
  }
}
