// Settlement rows through the service client: the only writer of public.settlements and
// public.payout_wallets. Callers must have established who the user is first.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Network } from '../src/engine/settlement.js'
import type { SettlementRow, SettlementStore } from './settlement.server'

export function createStore(supabaseAdmin: SupabaseClient) {
  const asRow = (data: unknown) => data as SettlementRow

  const settlementStore: SettlementStore = {
    async find(submissionId: string, network: Network) {
      const { data, error } = await supabaseAdmin
        .from('settlements')
        .select('*')
        .eq('submission_id', submissionId)
        .eq('network', network)
        .maybeSingle()
      if (error) throw new Error('Settlement records could not be read.')
      return data ? asRow(data) : null
    },
    async byId(id) {
      const { data, error } = await supabaseAdmin
        .from('settlements')
        .select('*')
        .eq('id', id)
        .maybeSingle()
      if (error) throw new Error('Settlement records could not be read.')
      return data ? asRow(data) : null
    },
    async create(row) {
      const { data, error } = await supabaseAdmin
        .from('settlements')
        .insert(row)
        .select('*')
        .maybeSingle()
      if (data) return asRow(data)
      // a racing session created it first: one row per winner and network
      const existing = await this.find(row.submission_id, row.network)
      if (existing) return existing
      throw new Error(
        /invalid_settlement/.test(error?.message ?? '')
          ? 'The recorded winner, price or payout wallet does not allow a settlement.'
          : 'The settlement could not be opened.'
      )
    },
    async patch(row, patch) {
      let query = supabaseAdmin
        .from('settlements')
        .update(patch)
        .eq('id', row.id)
        .eq('status', row.status)
      query =
        row.attempt_id === null ? query.is('attempt_id', null) : query.eq('attempt_id', row.attempt_id)
      query =
        row.signature === null ? query.is('signature', null) : query.eq('signature', row.signature)
      const { data, error } = await query.select('*')
      // a unique-signature conflict or a guard refusal changes nothing
      if (error) return null
      return data.length === 1 ? asRow(data[0]) : null
    },
  }

  async function insertPayoutWallet(
    submissionId: string,
    sellerId: string,
    address: string
  ): Promise<'saved' | 'locked' | 'refused'> {
    const { error } = await supabaseAdmin
      .from('payout_wallets')
      .insert({ submission_id: submissionId, seller_id: sellerId, address })
    if (!error) return 'saved'
    return error.code === '23505' ? 'locked' : 'refused'
  }

  return { settlementStore, insertPayoutWallet }
}
