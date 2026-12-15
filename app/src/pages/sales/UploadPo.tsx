import { useRef, useState } from 'react';
import { ApiError, type FileRef } from '../../lib/api';
import { supabase } from '../../lib/supabase';
import { AddPo, type PoRead } from './AddPo';

const BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
type Result = { file: FileRef; read: PoRead | null; problem: { code: string; message: string } | null };

async function readPo(file: File): Promise<Result> {
  if (file.size > 20 * 1024 * 1024) throw new ApiError(413, 'too_large', `${file.name} is larger than 20 MB.`);
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/po-read?name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: file });
  } catch { throw new ApiError(0, 'offline', 'Cannot reach the server. Check the internet connection and try again.'); }
  const json = await res.json().catch(() => null);
  if (!res.ok) { const e = json?.error ?? {}; throw new ApiError(res.status, e.code ?? 'error', e.message ?? `Upload failed (${res.status}).`); }
  return json as Result;
}

// Upload a customer PO (PDF or photo): Claude reads it, then the PO form opens filled in for checking (original handleUpload).
export function UploadPo({ onClose }: { onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const go = async (f: File | undefined) => {
    if (!f) return;
    setErr(''); setBusy(f.name);
    try { setResult(await readPo(f)); } catch (e) { setErr((e as Error).message); } finally { setBusy(null); if (input.current) input.current.value = ''; }
  };
  if (result) return <AddPo onClose={onClose} read={result.read} file={result.file} problem={result.problem?.message ?? null} />;
  return (
    <div className="modal-bg open" role="dialog" aria-label="Upload PO">
      <div className="modal">
        <div className="mh"><span className="mt">Upload customer PO</span><button className="xb" onClick={onClose} disabled={!!busy}>✕</button></div>
        {err && <div className="serr show" role="alert">{err}</div>}
        <div className={'uz' + (busy ? ' ld' : '')} style={{ cursor: busy ? 'default' : 'pointer', padding: '2rem 1rem', textAlign: 'center', position: 'relative' }}
          onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); if (!busy) void go(e.dataTransfer.files[0]); }} onClick={() => !busy && input.current?.click()}>
          <input ref={input} type="file" hidden accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/*" aria-label="PO file" onClick={(e) => e.stopPropagation()} onChange={(e) => void go(e.target.files?.[0])} />
          {busy ? <><div className="spinner" style={{ margin: '0 auto .5rem' }} /><div style={{ fontWeight: 600 }}>Claude is reading {busy}…</div><div style={{ fontSize: 11, color: '#888', marginTop: 4 }}>Multi-page POs take up to a minute.</div></>
            : <><i className="ti ti-file-upload" style={{ fontSize: 28 }} /><div style={{ fontWeight: 600, marginTop: 6 }}>Drop the PO here or click to choose</div><div style={{ fontSize: 11, color: '#888', marginTop: 4 }}>PDF or photo (PNG, JPG), up to 20 MB. You check the result before anything is saved.</div></>}
        </div>
      </div>
    </div>
  );
}
