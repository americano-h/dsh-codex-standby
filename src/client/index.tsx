import type { Context } from '@deepseek-ai/cordis'
import React from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { Button, Input, Switch, IconDragHandleOutlineRegular, IconTrashOutlineRegular, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { StandbySettings, StandbySettingsInput } from '../types.ts'
import { decorateGraphDetails } from './graph-details.ts'
import { decorateGraph } from './graph-cards.ts'
import { registerModelPicker, ModelOptions, modelsChanged } from './model-picker.tsx'
import { isChildComposer, registerConversations } from './mentions.tsx'
import { registerStandbyLocale, type Translate } from './locale.ts'
import { registerApprovals } from './approvals.tsx'
import { failureText, valueOf } from './standby-panel.tsx'
import logo from '../../icon.png'
import TYPERT_REMOTE from '../../lib/typert.remote-client.js'

export const name = 'codex-standby-client'
export const inject = ['remote']
const kind = 'codex-standby'
function Logo({ size = 16 }: { size?: number }) {
  return <img src={logo} width={size} height={size} alt="" />
}
export async function apply(ctx: Context): Promise<void> {
  await ctx.remote.$mount(TYPERT_REMOTE)
  ctx.plugin({ name: 'codex-standby-surfaces', inject: ['locale', 'slots', 'sessions', 'sidebarRight', 'inputTriggers', 'remote.outsidersStandby'], apply: mount })
}
function mount(ctx: Context): void {
  const { t, useLanguage } = registerStandbyLocale(ctx)
  const api = ctx.remote.outsidersStandby
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: kind, order: 95, label: 'Codex Standby',
  }, function SettingsPage() {
    useLanguage()
    return <Settings ctx={ctx} t={t} />
  }))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: kind,
  }, ({ size }) => <Logo size={size} />))


  ctx.effect(() => decorateGraph(ctx.sessions.list, logo), 'codex-standby graph cards')
  ctx.effect(() => decorateGraphDetails(logo), 'codex-standby graph details')

  ctx.effect(() => ctx.inputTriggers.registerSource({
    trigger: '@', name: 'Standby', order: -100, showGroupTitle: false,
    async candidates({ sessionId }, req) {
      if (req.quoted || isChildComposer(ctx, sessionId) || !'codex standby'.includes(req.query.toLowerCase()) || !valueOf(await api.settings()).enabled) return []
      return [{ name: 'Codex standby', label: 'Codex standby', section: 'Standby', icon: Logo }]
    },
    onPick() {
      return { insert: { source: 'Standby', ref: 'codex', label: 'Codex standby', clipboardText: '@Codex standby' } }
    },
    codec: { clipboardText: () => '@Codex standby', async serialize() {
      return '[Delegate to Codex Standby]'
    } },
  }))
  registerModelPicker(ctx, t, useLanguage)
  registerApprovals(ctx, t, useLanguage)
  registerConversations(ctx, t)
}

const defaults: StandbySettingsInput = {
  models: [], enabled: true, approvalPolicy: 'on-request', model: null, reasoningEffort: null, codexExecutable: null, maxProcesses: 3, wakeBudget: 5,
}
const efforts = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high' } as const

function Settings({ ctx, t }: { ctx: Context; t: Translate }) {
  const api = React.useMemo(() => ctx.remote.outsidersStandby, [ctx])
  const [draft, setDraft] = React.useState<StandbySettings>()
  const [feedback, setFeedback] = React.useState<{ error: true; cause: unknown } | { error: false }>()
  const dragIndex = React.useRef<number | null>(null)
  const [busy, setBusy] = React.useState(false)
  React.useEffect(() => {
    let live = true
    void api.settings().then(valueOf).then(value => { if (live) setDraft(value) }).catch(error => { if (live) setFeedback({ cause: error, error: true }) })
    return () => { live = false }
  }, [api])
  if (!draft) return <p role={feedback?.error ? 'alert' : 'status'}>{feedback?.error ? failureText(feedback.cause, t) : t('Loading…')}</p>
  const disabled = (key: keyof StandbySettingsInput) => busy || draft.locked.includes(key)
  const update = <K extends keyof StandbySettingsInput,>(key: K, value: StandbySettingsInput[K]) => setDraft(old => old && ({ ...old, [key]: value }))
  function moveRow(from: number, to: number) {
    setDraft(old => {
      if (!old?.models || from === to || to < 0 || to >= old.models.length) return old
      const models = [...old.models]
      models.splice(to, 0, ...models.splice(from, 1))
      return { ...old, models }
    })
  }
  const save = async () => {
    setBusy(true); setFeedback(undefined)
    try {
      const { locked: _locked, ...input } = draft
      const ids = input.models?.map(m => m.id.trim()) ?? []
      if (new Set(ids).size !== ids.length) {
        setFeedback({ error: true, cause: t('Model IDs must be unique.') }); return
      }
      const next = valueOf(await api.saveSettings({ ...input, model: input.model?.trim() || null, codexExecutable: input.codexExecutable?.trim() || null }))
      modelsChanged.dispatchEvent(new Event('change'))
      setDraft(next); setFeedback({ error: false })
    } catch (error) { setFeedback({ cause: error, error: true }) }
    finally { setBusy(false) }
  }
  return <form data-standby-settings="" style={{ width: '100%', maxWidth: 720 }} onSubmit={event => { event.preventDefault(); void save() }}>
    <h2>Codex Standby</h2>
    <p>{t('Defaults apply to subsequent Codex turns. Authentication comes from your local Codex CLI.')}</p>
    <div style={{ borderTop: '1px solid var(--dsw-alias-border-default, #8885)' }}>
      <SettingRow title={t('Enable Codex')} description={t('Disabling pauses new deliveries. History remains available.')}>
        <Switch label={t('Enable Codex')} checked={draft.enabled} disabled={disabled('enabled')} onChange={value => update('enabled', value)} />
      </SettingRow>
      <SettingRow title={t('Default Codex approval policy')} description={t('Read-only turns never request escalation. Codex approvals are routed to you.')}>
        <select aria-label={t('Default Codex approval policy')} disabled={disabled('approvalPolicy')} value={draft.approvalPolicy ?? 'on-request'}
          onChange={event => update('approvalPolicy', event.target.value as StandbySettingsInput['approvalPolicy'])}>
          <option value="on-request">{t('On request')}</option>
          <option value="untrusted">{t('Untrusted commands')}</option>
          <option value="never">{t('Never request approval')}</option>
        </select>
      </SettingRow>
      <section aria-label={t('Model catalog')}>
        <h3>{t('Model catalog')}</h3>
        {(draft.models ?? []).map((row, index) => {
          const edit = (field: 'id' | 'name', value: string) => setDraft(old => old && ({ ...old,
            model: field === 'id' && row.id && old.model === row.id ? value || null : old.model,
            models: old.models?.map((m, i) => i === index ? { ...m, [field]: value } : m),
          }))
          return <div key={index} data-standby-catalog-row="" onDragOver={e => { if (dragIndex.current !== null) e.preventDefault() }}
            onDrop={e => { e.preventDefault(); if (dragIndex.current !== null) moveRow(dragIndex.current, index); dragIndex.current = null }}>
            <Button type="button" variant="ghost" size="sm" disabled={disabled('models')} draggable={!disabled('models')}
              title={t('Reorder model')} aria-label={t('Reorder model')} icon={<IconDragHandleOutlineRegular size={14} />}
              onDragStart={e => { dragIndex.current = index; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', row.id) }}
              onDragEnd={() => { dragIndex.current = null }}
              onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); moveRow(index, index + (e.key === 'ArrowUp' ? -1 : 1)) } }} />
            <Input required maxLength={128} aria-label={t('Model ID')} placeholder={t('Model ID')} value={row.id}
              disabled={disabled('models') || (disabled('model') && row.id === draft.model)} onChange={e => edit('id', e.target.value)} />
            <Input required maxLength={128} aria-label={t('Display name')} placeholder={t('Display name')} value={row.name}
              disabled={disabled('models')} onChange={e => edit('name', e.target.value)} />
            <Button type="button" variant="ghost" size="sm" icon={<IconTrashOutlineRegular size={15} />} aria-label={t('Remove model')} title={t('Remove model')} disabled={disabled('models') ||
              (disabled('model') && row.id === draft.model)} onClick={() => setDraft(old => old && ({ ...old,
              models: old.models?.filter((_, i) => i !== index), model: old.model === row.id ? null : old.model,
            }))} />
          </div>
        })}
        <Button type="button" icon={<IconPlusOutlineRegular size={14} />} disabled={disabled('models')} onClick={() => update('models', [...draft.models ?? [], { id: '', name: '' }])}>
          {t('Add model')}
        </Button>
      </section>
      <SettingRow title={t('Default model')} description={t('Applied on subsequent turns.')}>
        <select aria-label={t('Default model')} value={draft.model ?? ''} disabled={disabled('model')} onChange={e => update('model', e.target.value || null)}>
          <ModelOptions models={draft.models ?? []} t={t} />
        </select>
      </SettingRow>
      <SettingRow title={t('Default reasoning effort')} description={t('Applied on subsequent turns.')}>
        <select aria-label={t('Default reasoning effort')} value={draft.reasoningEffort ?? ''} disabled={disabled('reasoningEffort')} onChange={event => update('reasoningEffort', (event.target.value || null) as StandbySettingsInput['reasoningEffort'])} style={{ width: '100%', color: 'inherit', background: 'transparent', border: '1px solid var(--dsw-alias-border-default, #8885)', borderRadius: 8, padding: 8 }}>
          <option value="">{t('Inherit CLI settings')}</option>
          {Object.entries(efforts).map(([effort, label]) => <option key={effort} value={effort}>{t(label)}</option>)}
        </select>
      </SettingRow>
      <SettingRow title={t('Codex CLI path')} description={t('Leave blank to discover codex on PATH.')}>
        <Input aria-label={t('Codex CLI path')} disabled={disabled('codexExecutable')} value={draft.codexExecutable ?? ''} placeholder="codex" onChange={event => update('codexExecutable', event.target.value)} />
      </SettingRow>
      <SettingRow title={t('Maximum concurrent processes')} description={t('1–5 processes across workspaces.')}>
        <Input aria-label={t('Maximum concurrent processes')} type="number" min={1} max={5} required value={draft.maxProcesses || ''} disabled={disabled('maxProcesses')} onChange={event => update('maxProcesses', Number(event.target.value))} />
      </SettingRow>
      <SettingRow title={t('Automatic wake budget')} description={t('0 keeps reports without waking the main agent. Direct messages are always silent.')}>
        <Input aria-label={t('Automatic wake budget')} type="number" min={0} max={100} required value={draft.wakeBudget} disabled={disabled('wakeBudget')} onChange={event => update('wakeBudget', Number(event.target.value))} />
      </SettingRow>
    </div>
    {draft.locked.length > 0 && <p>{t('Some settings are pinned by the profile configuration.')}</p>}
    <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
      <Button type="button" disabled={busy} onClick={() => setDraft(old => {
        if (!old) return old
        const editable = Object.entries(defaults).filter(([key]) => !old.locked.includes(key))
        const reset = { ...old, ...Object.fromEntries(editable) }
        if (old.locked.includes('model') && old.model && !old.locked.includes('models')) reset.models = old.models?.filter(m => m.id === old.model)
        return reset
      })}>{t('Restore defaults')}</Button>
      <Button type="submit" variant="primary" disabled={busy}>{t('Save settings')}</Button>
    </div>
    {feedback && <p role={feedback.error ? 'alert' : 'status'}>{feedback.error ? (typeof feedback.cause === 'string' ? feedback.cause : failureText(feedback.cause, t)) : t('Settings saved')}</p>}
  </form>
}

function SettingRow({ title, description, children }: React.PropsWithChildren<{ title: string; description: string }>) {
  return <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', padding: '12px 0', borderBottom: '1px solid var(--dsw-alias-border-default, #8885)' }}>
    <div><strong>{title}</strong><div style={{ color: 'var(--dsw-alias-label-secondary)', fontSize: 13, lineHeight: 1.55, marginTop: 4 }}>{description}</div></div>
    <div style={{ minWidth: 170 }}>{children}</div>
  </div>
}
