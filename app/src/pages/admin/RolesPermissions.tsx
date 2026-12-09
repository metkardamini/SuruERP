import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useToast } from '../../lib/toast';
import { ROLE_LABEL } from '../../layout/nav';

type Grid = Record<string, Record<string, boolean>>;
export const PERM_AREAS: { key: string; label: string }[] = [
  { key: 'poinbox', label: 'Sale Orders' }, { key: 'proddash', label: 'Production / Order Dashboard' }, { key: 'prodqueue', label: 'Production Queue' },
  { key: 'qc', label: 'QC Dashboard & Rework' }, { key: 'rminv', label: 'Raw Material Inventory' }, { key: 'fgtools', label: 'Finished Goods & Tools' },
  { key: 'procurement', label: 'Procurement' }, { key: 'inward', label: 'Inward & GRN' }, { key: 'productdata', label: 'Product Master (incl. BOM)' },
  { key: 'adminhub', label: 'Admin Hub' }, { key: 'history', label: 'Sale Order / Inspection History' }, { key: 'failinsights', label: 'Failure Insights' },
];
const ROLE_ORDER = ['admin', 'prodmgr', 'ppc', 'store', 'purchase', 'qi', 'dispatch', 'staff'];

// Roles & Permissions — same grid as the original ERP page.
export function RolesPermissions() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['permissions'], queryFn: () => api<Grid>('/permissions') });
  const [g, setG] = useState<Grid | null>(null);
  useEffect(() => { if (q.data) setG(structuredClone(q.data)); }, [q.data]);
  const save = useMutation({
    mutationFn: (body: Grid) => api('/permissions', { method: 'PUT', body }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['permissions'] }); toast('Roles & permissions saved. Each person sees the change at their next login.'); },
    onError: (e) => toast('Could not save permissions: ' + (e as Error).message, 'warn'),
  });
  if (q.error) return <div className="serr show" role="alert">{(q.error as Error).message}</div>;
  if (!g) return <div className="empty">Loading…</div>;
  const dirty = JSON.stringify(g) !== JSON.stringify(q.data);
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 700 }}>Roles &amp; Permissions</div>
          <div style={{ fontSize: 12, color: '#888', marginTop: 2 }}>Control which function areas each role can access across the ERP</div>
        </div>
        <button className="btn primary sm" disabled={save.isPending || !dirty} onClick={() => save.mutate(g)}><i className="ti ti-device-floppy" /> Save Changes</button>
      </div>
      <div className="panel" style={{ overflowX: 'auto', marginTop: 14 }}>
        <table className="tbl rp-table" style={{ fontSize: 12.5, tableLayout: "auto" }}>
          <thead><tr><th style={{ textAlign: 'left' }}>Role</th>{PERM_AREAS.map((a) => <th key={a.key} style={{ textAlign: 'center', fontSize: 10.5 }}>{a.label}</th>)}</tr></thead>
          <tbody>
            {ROLE_ORDER.map((role) => {
              const isAdmin = role === 'admin';
              return (
                <tr key={role} style={isAdmin ? { background: '#FFF8E6' } : undefined}>
                  <td style={{ fontWeight: 700 }}>{ROLE_LABEL[role] ?? role}{isAdmin && <div style={{ fontWeight: 400, color: '#888', fontSize: 10.5 }}>Full access — locked</div>}</td>
                  {PERM_AREAS.map((a) => (
                    <td key={a.key} style={{ textAlign: 'center' }}>
                      <input type="checkbox" aria-label={`${ROLE_LABEL[role] ?? role} — ${a.label}`} disabled={isAdmin} checked={isAdmin || !!g[role]?.[a.key]}
                        onChange={(e) => setG({ ...g, [role]: { ...g[role], [a.key]: e.target.checked } })} />
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div style={{ fontSize: 11, color: '#888', marginTop: 10 }}>Admin always has full access and cannot be edited here.</div>
    </div>
  );
}
