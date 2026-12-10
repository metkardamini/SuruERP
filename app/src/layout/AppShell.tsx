import { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthContext';
import { api } from '../lib/api';
import { applyAccentColor, type Branding } from '../lib/branding';
import { HUB_PAGES, NAV, ROLE_LABEL, allowed } from './nav';
import { About, ChangePin, MyAccess } from './ProfileDialogs';

const greetWord = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

// Same layout as the original ERP: dark sidebar with collapsible groups, top bar with profile menu,
// greeting bar under it, page content below.
export function AppShell() {
  const { me, can, signOut } = useAuth();
  const loc = useLocation();
  const nav = useNavigate();
  const brandQ = useQuery({ queryKey: ['branding'], queryFn: () => api<Branding>('/public/branding'), staleTime: 5 * 60_000 });
  const brand = brandQ.data ?? null;
  const [menuOpen, setMenuOpen] = useState(false);
  const [dlg, setDlg] = useState<'pin' | 'access' | 'about' | null>(null);
  const [now, setNow] = useState(new Date());
  const role = me?.staff.role ?? '';
  const groups = useMemo(() => NAV.map((g) => ({ ...g, items: g.items.filter((i) => allowed(i, can, role)) })).filter((g) => g.items.length), [can, role]);
  const onHubPage = HUB_PAGES.some((h) => loc.pathname.startsWith(h.path));
  const activeGroup = onHubPage ? 'admin' : groups.find((g) => g.items.some((i) => (i.path === '/' ? loc.pathname === '/' : loc.pathname.startsWith(i.path))))?.key;
  const [open, setOpen] = useState<Record<string, boolean>>({});
  useEffect(() => { if (activeGroup) setOpen((o) => ({ ...o, [activeGroup]: true })); }, [activeGroup]);
  useEffect(() => { if (brand) { applyAccentColor(brand.brandColor); document.title = `${brand.name} ERP`; } }, [brand]);
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60000); return () => clearInterval(t); }, []);
  if (!me) return null;

  const first = me.staff.name.split(' ')[0] || me.staff.name;
  const initials = me.staff.name.split(' ').map((w) => w[0]).join('').toUpperCase().slice(0, 2);
  const planner = ['admin', 'ppc', 'prodmgr'].includes(me.staff.role);
  const focus = `It's ${now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true })}, ${now.toLocaleDateString('en-IN', { weekday: 'long', day: '2-digit', month: 'long' })} — ${planner ? "here's what needs your attention today" : "here's what you need to focus on today"}`;

  return (
    <div id="app">
      <div className="sb">
        <div className="sb-logo">
          <div className="sb-lm">{(brand?.shortName || brand?.name || 'S').charAt(0)}</div>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>{brand?.name ?? 'Suru Industries'}</div>
            <div style={{ fontSize: 10, color: 'var(--ink-faint)' }}>{(brand?.tagline || 'ERP') + ' — Phase 1'}</div>
          </div>
        </div>
        <div className="sb-nav-scroll">
          {groups.map((g) => g.key === 'overview' ? (
            <div key={g.key}>
              <div className="sb-sec">Overview</div>
              {g.items.map((i) => <Item key={i.path} i={i} />)}
            </div>
          ) : (
            <div key={g.key}>
              <div className="sb-grp-h" onClick={() => setOpen((o) => ({ ...o, [g.key]: !o[g.key] }))}>
                <span className="sb-grp-label">{g.title}</span>
                <i className={'ti ti-chevron-down sb-grp-chevron' + (open[g.key] ? '' : ' collapsed')} />
              </div>
              <div className={'sb-grp-items' + (open[g.key] ? '' : ' collapsed')}>
                {g.items.map((i) => <Item key={i.path} i={i} />)}
              </div>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 'auto', padding: '12px 18px', borderTop: '1px solid var(--sidebar-border)', display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: 'var(--sidebar-text)' }}>
          <span>Powered by</span>
          <img src="/daivo-icon.jpg" alt="" style={{ width: 14, height: 14, borderRadius: 3, objectFit: 'cover' }} />
          <span style={{ fontWeight: 700 }}>Daivo Solutions</span>
        </div>
      </div>

      <div className="main">
        <div className="topbar">
          <button onClick={() => nav(-1)} title="Back" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 32, height: 32, borderRadius: 8, border: '1px solid var(--border-strong)', background: 'var(--surface)', flexShrink: 0, cursor: 'pointer' }}>
            <i className="ti ti-arrow-left" style={{ fontSize: 16, color: 'var(--ink)' }} />
          </button>
          <div style={{ flex: 1 }} />
          <div style={{ position: 'relative' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', padding: '4px 6px', borderRadius: 8 }} onClick={() => setMenuOpen((v) => !v)}>
              <div className="tb-av">{initials}</div>
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--ink)' }}>{me.staff.name}</div>
                <div style={{ fontSize: 10, color: 'var(--accent-ink)' }}>{ROLE_LABEL[me.staff.role] ?? me.staff.role}</div>
              </div>
              <i className="ti ti-chevron-down" style={{ color: '#888', fontSize: 13, marginLeft: 2 }} />
            </div>
            {menuOpen && (
              <div style={{ position: 'absolute', top: 'calc(100% + 8px)', right: 0, width: 250, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, boxShadow: '0 8px 28px rgba(0,0,0,.14)', zIndex: 600, overflow: 'hidden' }}>
                <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)' }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--ink)' }}>{me.staff.name}</div>
                  <div style={{ fontSize: 11, color: '#888' }}>{ROLE_LABEL[me.staff.role] ?? me.staff.role}</div>
                </div>
                <div className="tb-pm-item" onClick={() => { setMenuOpen(false); setDlg('access'); }}><i className="ti ti-shield-check" /> My role access</div>
                <div className="tb-pm-item" onClick={() => { setMenuOpen(false); setDlg('pin'); }}><i className="ti ti-key" /> Change my PIN</div>
                <div className="tb-pm-item" onClick={() => { setMenuOpen(false); void signOut(); }}><i className="ti ti-switch-horizontal" /> Switch user</div>
                <div className="tb-pm-item" onClick={() => { setMenuOpen(false); setDlg('about'); }}><i className="ti ti-info-circle" /> About</div>
                <div className="tb-pm-item" style={{ color: 'var(--danger)', borderTop: '1px solid var(--border)' }} onClick={() => { setMenuOpen(false); void signOut(); }}><i className="ti ti-logout" /> Log out</div>
              </div>
            )}
          </div>
        </div>
        <div style={{ padding: '10px 20px', background: '#fff', borderBottom: '1px solid var(--border)' }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>{greetWord()}, {first}</span>
          <span style={{ fontSize: 11.5, color: 'var(--ink-faint)', marginLeft: 8 }}>{focus}</span>
        </div>
        <div className="content-wrap" onClick={() => menuOpen && setMenuOpen(false)}>
          <Outlet />
          {dlg === 'pin' && <ChangePin onClose={() => setDlg(null)} />}{dlg === 'access' && <MyAccess onClose={() => setDlg(null)} />}{dlg === 'about' && <About onClose={() => setDlg(null)} />}
        </div>
      </div>
    </div>
  );
}

function Item({ i }: { i: { path: string; label: string; icon: string; ready?: boolean } }) {
  // Staff Master and Vendors open from the Admin hub, so "Admin" stays highlighted on them.
  const loc = useLocation();
  const viaHub = i.path === '/admin' && HUB_PAGES.some((h) => loc.pathname.startsWith(h.path));
  return (
    <NavLink to={i.path} end={i.path === '/'} className={({ isActive }) => 'nav' + (isActive || viaHub ? ' active' : '')}>
      <i className={'ti ' + i.icon} /> {i.label}{!i.ready && <span className="soon">soon</span>}
    </NavLink>
  );
}
