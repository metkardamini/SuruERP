import { useRef, useState } from 'react';
import { fmtSize, openFile, uploadFile, type FileKind, type FileRef } from '../lib/api';
import { useToast } from '../lib/toast';

/** A drop zone / picker that uploads files and hands back their references. */
export function FileDrop({ kind, entity, onUploaded, onPicked, accept, multiple = true, label }: {
  kind: FileKind; entity: string; onUploaded: (f: FileRef) => void; onPicked?: (f: File) => void; accept?: string; multiple?: boolean; label?: string;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(0);
  const [over, setOver] = useState(false);
  const send = async (list: FileList | null) => {
    if (!list?.length) return;
    for (const f of Array.from(list)) {
      setBusy((n) => n + 1);
      try { const ref = await uploadFile(kind, entity, f); onPicked?.(f); onUploaded(ref); } catch (e) { toast((e as Error).message, 'warn'); } finally { setBusy((n) => n - 1); }
    }
    if (input.current) input.current.value = '';
  };
  return (
    <div className="uz" style={{ borderColor: over ? 'var(--accent)' : undefined, cursor: 'pointer' }}
      onClick={() => input.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); void send(e.dataTransfer.files); }}>
      <input ref={input} type="file" hidden multiple={multiple} accept={accept} aria-label={label ?? 'Upload file'} onClick={(e) => e.stopPropagation()} onChange={(e) => void send(e.target.files)} />
      <i className="ti ti-upload" /> {busy ? `Uploading ${busy} file${busy > 1 ? 's' : ''}…` : label ?? 'Click or drop files here'} <span style={{ color: '#888', fontSize: 11 }}>· max 20 MB</span>
    </div>
  );
}

/** Stored files: click to open (signed link); optional remove takes it off this record only. */
export function FileList({ files, onRemove, compact }: { files: FileRef[]; onRemove?: (f: FileRef) => void; compact?: boolean }) {
  const toast = useToast();
  if (!files.length) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, margin: '6px 0' }}>
      {files.map((f) => (
        <div key={f.path} className="file-row" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, padding: '5px 8px', background: '#F8F8FA', borderRadius: 6 }}>
          <i className={'ti ' + (f.type.startsWith('image/') ? 'ti-photo' : f.type === 'application/pdf' ? 'ti-file-type-pdf' : 'ti-file')} />
          <a href="#" onClick={(e) => { e.preventDefault(); openFile(f).catch((x) => toast((x as Error).message, 'warn')); }} style={{ flex: 1, color: 'var(--text)', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: compact ? 'normal' : 'nowrap', wordBreak: compact ? 'break-all' : undefined }}>{f.name}</a>
          {!compact && <span style={{ color: '#888', fontSize: 10.5 }}>{fmtSize(f.size)}{f.uploadedBy ? ` · ${f.uploadedBy}` : ''}</span>}
          {onRemove && <button type="button" className="btn sm" aria-label={`Remove ${f.name}`} onClick={() => onRemove(f)}>✕</button>}
        </div>
      ))}
    </div>
  );
}
