// Settings come from environment variables (set on Render). The Supabase URL and publishable key are
// public values (the browser has them too); security comes from each user's login token + database rules.
export const config = {
  port: Number(process.env.PORT ?? 8787),
  supabaseUrl: process.env.SUPABASE_URL ?? 'https://hjqgqevhqabpljbapzdw.supabase.co',
  supabaseKey: process.env.SUPABASE_PUBLISHABLE_KEY ?? 'sb_publishable_tIoEi1-J-qpSCJeHeBJvzA_A3I1UT0B',
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:5173').split(',').map((s) => s.trim()).filter(Boolean),
};
