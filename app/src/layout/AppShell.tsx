import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { NAV } from './nav';

const ROLE_LABEL: Record<string, string> = { admin: 'Admin', prodmgr: 'Production Manager', ppc: 'Planning Engineer (PPC)', staff: 'Production Staff', store: 'Store Executive', purchase: 'Purchase Executive', qi: 'QC Engineer', dispatch: 'Dispatch Executive' };

export function AppShell() {
  const { me, can, signOut } = useAuth();
  if (!me) return null;
  const initials = me.staff.name.split(' ').map((w) => w[0]).join('').toUpperCase().slice(0, 2);
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">Suru ERP</div>
        <nav>
          {NAV.map((g, gi) => {
            const items = g.items.filter((i) => !i.area || can(i.area));
            if (!items.length) return null;
            return (
              <div key={gi} className="nav-group">
                {g.title && <div className="nav-title">{g.title}</div>}
                {items.map((i) => (
                  <NavLink key={i.path} to={i.path} end={i.path === '/'} className={({ isActive }) => 'nav-item' + (isActive ? ' active' : '')}>
                    {i.label}{!i.ready && <span className="soon">soon</span>}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>
      </aside>
      <div className="main">
        <header className="topbar">
          <div />
          <div className="user">
            <span className="avatar">{initials}</span>
            <span><b>{me.staff.name}</b><br /><small>{ROLE_LABEL[me.staff.role] ?? me.staff.role}</small></span>
            <button className="btn sm" onClick={() => void signOut()}>Sign out</button>
          </div>
        </header>
        <main className="content"><Outlet /></main>
      </div>
    </div>
  );
}
