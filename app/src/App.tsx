import type { ReactElement } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
import { AppShell } from './layout/AppShell';
import { NAV } from './layout/nav';
import { Login } from './pages/Login';
import { Home } from './pages/Home';
import { Customers } from './pages/Customers';
import { ComingSoon } from './pages/ComingSoon';

const READY: Record<string, ReactElement> = { '/': <Home />, '/customers': <Customers /> };

export function App() {
  const { me, loading, can } = useAuth();
  if (loading) return <div className="splash">Loading…</div>;
  if (!me) return <Login />;
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          {NAV.flatMap((g) => g.items).map((i) => (
            <Route key={i.path} path={i.path} element={i.area && !can(i.area) ? <ComingSoon title="Not available for your role" /> : READY[i.path] ?? <ComingSoon title={i.label} />} />
          ))}
          <Route path="*" element={<ComingSoon title="Page not found" />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
