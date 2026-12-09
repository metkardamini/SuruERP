import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { config } from './config.js';

// The API never uses a service (admin) key. Every request runs as the signed-in user, by passing their
// login token to Supabase, so the database's row-level security rules decide what they may read or change.
export type Db = SupabaseClient;
type Factory = (token?: string) => Db;

let factory: Factory = (token) =>
  createClient(config.supabaseUrl, config.supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: token ? { headers: { Authorization: `Bearer ${token}` } } : {},
  });

export const dbFor = (token?: string): Db => factory(token);
/** Tests swap in a stand-in database. */
export const setDbFactory = (f: Factory) => { factory = f; };
