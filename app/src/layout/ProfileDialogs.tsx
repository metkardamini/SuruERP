import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../auth/AuthContext';
import { useToast } from '../lib/toast';
import { PERM_AREAS } from '../pages/admin/RolesPermissions';
import { ROLE_LABEL } from './nav';

const Shell = ({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) => (
  <div className="modal-bg open" role="dialog" aria-label={title}><div className="modal"><div className="mh"><span className="mt">{title}</span><button className="xb" onClick={onClose}>✕</button></div>{children}</div></div>
);

/** Change my own PIN (current PIN required). */
export function ChangePin({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ currentPin: '', newPin: '', confirm: '' });
  const [err, setErr] = useState<{ msg: string; field?: string } | null>(null);
  const go = useMutation({
    mutationFn: () => api('/me/pin', { method: 'POST', body: { currentPin: f.currentPin, newPin: f.newPin } }),
    onSuccess: () => { toast('PIN changed. Use the new PIN next time you log in.'); onClose(); },
    onError: (e) => { const a = e as ApiError; setErr({ msg: a.message, field: a.field }); },
  });
  const pin = (k: 'currentPin' | 'newPin' | 'confirm', label: string) => (
    <div className={'fg' + (err?.field === k ? ' bad' : '')}><label>{label}</label>
      <input aria-label={label} type="password" inputMode="numeric" maxLength={4} autoComplete="off" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value.replace(/\D/g, '') })} /></div>);
  return (
    <Shell title="Change my PIN" onClose={onClose}>
      {err && <div className="serr show" role="alert">{err.msg}</div>}
      {pin('currentPin', 'Current PIN')}
      <div className="fr2">{pin('newPin', 'New PIN')}{pin('confirm', 'Confirm new PIN')}</div>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}><button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={go.isPending} onClick={() => { setErr(null); if (f.newPin !== f.confirm) { setErr({ msg: 'The two new PINs do not match.', field: 'confirm' }); return; } go.mutate(); }}>Change PIN</button></div>
    </Shell>
  );
}

/** Which areas my role can open. */
export function MyAccess({ onClose }: { onClose: () => void }) {
  const { me, can } = useAuth();
  return (
    <Shell title="My role access" onClose={onClose}>
      <div style={{ fontSize: 12, marginBottom: 10 }}>{me?.staff.name} · <strong>{ROLE_LABEL[me?.staff.role ?? ''] ?? me?.staff.role}</strong>{me?.staff.stages?.length ? ` · stages: ${me.staff.stages.join(', ')}` : ''}</div>
      <table className="tbl" id="my-access"><tbody>{PERM_AREAS.map((a) => <tr key={a.key}><td style={{ fontSize: 12 }}>{a.label}</td><td style={{ width: 90, textAlign: 'right' }}>{can(a.key) ? <span className="badge" style={{ background: '#EAF3DE', color: '#27500A' }}>Yes</span> : <span style={{ color: '#aaa', fontSize: 12 }}>No</span>}</td></tr>)}</tbody></table>
      <div style={{ fontSize: 11, color: '#888', marginTop: 8 }}>Access is set by Admin in Roles &amp; Permissions.</div>
    </Shell>
  );
}

/** Version and support. */
export function About({ onClose }: { onClose: () => void }) {
  return (
    <Shell title="About" onClose={onClose}>
      <div style={{ fontSize: 13, lineHeight: 1.8 }}>
        <div><strong>Suru ERP</strong> — manufacturing ERP for precision job shops</div>
        <div>Version <span className="mono">{import.meta.env.VITE_APP_VERSION ?? 'dev'}</span> · built {import.meta.env.VITE_BUILD_TIME ?? '—'}</div>
        <div>Built and supported by Daivo Solutions</div>
      </div>
    </Shell>
  );
}
