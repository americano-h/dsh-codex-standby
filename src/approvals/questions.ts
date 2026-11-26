import type { JsonValue } from '../types.js'

export interface Question { id: string; text: string; options: string[]; freeText: boolean }
function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
/** Only non-secret questions can be shown or retained in the standby history. */
export function questions(raw: unknown): Question[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 32) throw new Error('Unsupported question list')
  const ids = new Set<string>()
  return raw.map(q => {
    if (!object(q) || q.isSecret || typeof q.id !== 'string' || !q.id || ids.has(q.id) ||
        typeof q.question !== 'string' || !q.question.trim()) throw new Error('Unsupported user question')
    ids.add(q.id)
    const options = (q.options ?? []) as unknown
    if (!Array.isArray(options) || !options.every(o => object(o) && typeof o.label === 'string')) throw new Error('Unsupported question options')
    return { id: q.id, text: q.question, options: options.map(o => String(o.label)), freeText: q.isOther === true || options.length === 0 }
  })
}
export function validAnswers(scope: JsonValue, reply: JsonValue): boolean {
  if (!object(reply) || !object(reply.answers)) return false
  const answers = reply.answers
  const items = questions(scope)
  return Object.keys(answers).length === items.length && items.every(q => {
    const item = answers[q.id]
    if (!object(item) || !Array.isArray(item.answers) || item.answers.length !== 1) return false
    const answer = item.answers[0]
    return typeof answer === 'string' && !!answer.trim() && answer.length <= 8000 && (q.freeText || q.options.includes(answer))
  })
}
