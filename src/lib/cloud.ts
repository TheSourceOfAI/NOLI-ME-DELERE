import { createClient } from '@supabase/supabase-js'
import type { Database } from './database'
// All RLS identities are supplied by the user's own session. No browser persistence.
export const db = createClient<Database>(window.location.origin, 'source-public', {
  auth: {
    persistSession: false,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    storageKey: 'source-session',
  },
})
export type Challenge = Database['public']['Tables']['challenges']['Row']
export type Bid = Database['public']['Tables']['submissions']['Row']
