import { createClient } from '@supabase/supabase-js';

// The browser uses Supabase only to sign in and keep the session fresh. All data goes through the Node API.
const url = import.meta.env.VITE_SUPABASE_URL ?? 'https://hjqgqevhqabpljbapzdw.supabase.co';
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_KEY ?? 'sb_publishable_tIoEi1-J-qpSCJeHeBJvzA_A3I1UT0B';
export const supabase = createClient(url, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'suru_erp_auth' } });

// Same login scheme the database was built with (migration 009): one Supabase user per staff member.
export const staffLoginEmail = (staffId: string) => `${staffId.toLowerCase()}@staff.suruerp.invalid`;
export const pinToPassword = (pin: string) => `Suru#${pin}`;
