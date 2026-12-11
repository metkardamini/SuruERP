import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../../lib/api';
import { useAuth } from '../../auth/AuthContext';

type Counted = { active: boolean }[];

// Admin hub — the same tiles as the original ERP's Admin page.
export function AdminHub() {
  const go = useNavigate();
  const { me } = useAuth();
  const cus = useQuery({ queryKey: ['customers'], queryFn: () => api<Counted>('/customers') });
  const sup = useQuery({ queryKey: ['suppliers'], queryFn: () => api<Counted>('/suppliers') });
  const stf = useQuery({ queryKey: ['staff'], queryFn: () => api<Counted>('/staff') });
  const tiles = [
    { icon: 'ti-users', title: 'Customer master', sub: `${cus.data?.length ?? 0} customers`, to: '/customers' },
    { icon: 'ti-building-factory-2', title: 'Vendor management', sub: `${sup.data?.filter((s) => s.active).length ?? 0} vendors`, to: '/vendors' },
    { icon: 'ti-file-description', title: 'Drawing register', sub: 'Drawings and revisions', to: '/drawings' },
    { icon: 'ti-id-badge-2', title: 'Staff Master', sub: `${stf.data?.filter((s) => s.active).length ?? 0} staff members`, to: '/staff' },
    { icon: 'ti-building', title: 'Organization Profile', sub: 'Name, logo colour, address & legal', to: '/organization' },
    { icon: 'ti-list-check', title: 'Operation Master', sub: 'Stages used in routing and orders', to: '/operations' },
    // Roles & Permissions: Admin only (someone given the Admin hub must not be able to widen their own access).
    ...(me?.staff.role === 'admin' ? [{ icon: 'ti-shield-lock', title: 'Roles & Permissions', sub: 'Control what each role can access', to: '/roles' }] : []),
  ];
  return (
    <div>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 14 }}>Admin</div>
      <div className="g3" style={{ marginBottom: 14 }}>
        {tiles.map((t) => (
          <div key={t.title} className="panel" role="link" aria-label={t.title} style={{ padding: '1.25rem', cursor: t.to ? 'pointer' : 'default', opacity: t.to ? 1 : 0.55 }} onClick={() => t.to && go(t.to)}>
            <i className={`ti ${t.icon}`} style={{ fontSize: 24, color: 'var(--accent)' }} />
            <div style={{ fontSize: 14, fontWeight: 700, marginTop: 10 }}>{t.title}</div>
            <div style={{ fontSize: 11, color: '#888', marginTop: 3 }}>{t.sub}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
