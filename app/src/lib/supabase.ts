import { createClient } from '@supabase/supabase-js';

// The browser uses Supabase only to keep the session fresh. Signing in and all data go through the Node API.
const url = import.meta.env.VITE_SUPABASE_URL ?? 'https://hjqgqevhqabpljbapzdw.supabase.co';
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY ?? 'sb_publishable_tIoEi1-J-qpSCJeHeBJvzA_A3I1UT0B';
export const supabase = createClient(url, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'suru_erp_auth' } });
