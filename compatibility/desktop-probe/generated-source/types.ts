export interface StandbyProbeEvent { readonly seq: number; readonly agentId: string; readonly kind: 'probe' }
export interface StandbyProbeIdentity {
  readonly agentIdAvailable: boolean
  readonly sessionIdMatches: boolean
  readonly cwdAvailable: boolean
  readonly agentContextAvailable: boolean
}
