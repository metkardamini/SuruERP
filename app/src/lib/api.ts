import { supabase } from './supabase';

const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public field?: string) { super(message); }
}

/** Calls the Node API with the signed-in user's token. Errors come back as ApiError with a plain message. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  let res: Response;
  try {
    res = await fetch(`${BASE}/api${path}`, {
      method: init.method ?? 'GET',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch {
    throw new ApiError(0, 'offline', 'Cannot reach the server. Check the internet connection and try again.');
  }
  const json = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const e = json?.error ?? {};
    throw new ApiError(res.status, e.code ?? 'error', e.message ?? `Request failed (${res.status}).`, e.field);
  }
  return json as T;
}

/** A stored file (private bucket): what rows keep. */
export type FileRef = { path: string; name: string; size: number; type: string; uploadedAt: string; uploadedBy: string };
export type FileKind = 'drawing' | 'product-doc' | 'qc-photo' | 'dispatch-doc' | 'po' | 'vendor-doc' | 'logo';
export const MAX_FILE_MB = 20;

/** Upload one file through the API (the user's own login applies). */
export async function uploadFile(kind: FileKind, entity: string, file: File): Promise<FileRef> {
  if (file.size > MAX_FILE_MB * 1024 * 1024) throw new ApiError(413, 'too_large', `${file.name} is larger than ${MAX_FILE_MB} MB.`);
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const q = new URLSearchParams({ kind, entity, name: file.name });
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/files?${q}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: file });
  } catch {
    throw new ApiError(0, 'offline', 'Cannot reach the server. Check the internet connection and try again.');
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) { const e = json?.error ?? {}; throw new ApiError(res.status, e.code ?? 'error', e.message ?? `Upload failed (${res.status}).`); }
  return json as FileRef;
}

/** Open a stored file in a new tab through a short-lived signed link. */
export async function openFile(f: Pick<FileRef, 'path'>) {
  const w = window.open('', '_blank');
  try {
    const { url } = await api<{ url: string }>(`/files/url?path=${encodeURIComponent(f.path)}`);
    if (w) w.location.href = url; else window.location.href = url;
  } catch (e) { w?.close(); throw e; }
}
export const fmtSize = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
