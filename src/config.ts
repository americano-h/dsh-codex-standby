import { z } from 'zod'

/** Only trusted plugin configuration can select runtime details. */
export const Config = z.object({
  runtimeVersion: z.literal('0.153.4').default('0.153.4'),
  toolPrefix: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).default('codex_standby_'),
  maxProcesses: z.number().int().min(1).max(16).default(2),
  idleProcessTtlMs: z.number().int().min(1000).default(600000),
  maxPendingMessagesPerAgent: z.number().int().min(1).max(1000).default(100),
  maxMessageBytes: z.number().int().min(1).max(1048576).default(65536),
  eventFlushIntervalMs: z.number().int().min(1).max(200).default(200),
  interruptGraceMs: z.number().int().min(100).default(5000),
  disposeGraceMs: z.number().int().min(100).default(3000),
  archiveCheckIntervalMs: z.number().int().min(10).max(1000).default(1000),
  rpcAckTimeoutMs: z.number().int().min(100).default(30000),
  resumeQueueOnRestart: z.literal(false).default(false),
  model: z.string().min(1).optional(),
  nodeExecutable: z.string().min(1).optional(),
  codexWrapper: z.string().min(1).optional(),
}).strict()
export type StandbyConfig = z.infer<typeof Config>
export const parseConfig = (input: unknown): StandbyConfig => Config.parse(input ?? {})
