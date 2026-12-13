import type { ReactElement } from 'react';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthContext';
import { AppShell } from './layout/AppShell';
import { HUB_PAGES, NAV, allowed } from './layout/nav';
import { Login } from './pages/Login';
import { Home } from './pages/Home';
import { Customers } from './pages/Customers';
import { ComingSoon } from './pages/ComingSoon';
import { AdminHub } from './pages/admin/AdminHub';
import { StaffMaster } from './pages/admin/StaffMaster';
import { Vendors } from './pages/admin/Vendors';
import { OperationMaster } from './pages/admin/OperationMaster';
import { OrganizationProfile } from './pages/admin/OrganizationProfile';
import { RolesPermissions } from './pages/admin/RolesPermissions';
import { ProductMaster } from './pages/products/ProductMaster';
import { SaleOrders } from './pages/sales/SaleOrders';
import { PoDetail } from './pages/sales/PoDetail';
import { ProductionDashboard } from './pages/production/ProductionDashboard';
import { ProductionQueue } from './pages/production/ProductionQueue';
import { QcDashboard } from './pages/qc/QcDashboard';
import { Rework } from './pages/qc/Rework';
import { RawMaterial } from './pages/rm/RawMaterial';
import { Procurement } from './pages/rm/Procurement';
import { Inward } from './pages/rm/Inward';
import { FinishedGoods } from './pages/fg/FinishedGoods';
import { Tools } from './pages/fg/Tools';
import { SaleOrderHistory } from './pages/history/SaleOrderHistory';
import { InspectionHistory } from './pages/history/InspectionHistory';
import { FailureInsights } from './pages/history/FailureInsights';
import { DrawingRegister } from './pages/drawings/Drawings';
import { Dispatch } from './pages/fg/Dispatch';

const READY: Record<string, ReactElement> = {
  '/': <Home />, '/customers': <Customers />, '/admin': <AdminHub />, '/staff': <StaffMaster />, '/vendors': <Vendors />,
  '/organization': <OrganizationProfile />, '/operations': <OperationMaster />, '/roles': <RolesPermissions />, '/products': <ProductMaster />, '/sale-orders': <SaleOrders />, '/production': <ProductionDashboard />, '/production-queue': <ProductionQueue />, '/qc': <QcDashboard />, '/rework': <Rework />, '/raw-material': <RawMaterial />, '/procurement': <Procurement />, '/inward': <Inward />, '/finished-goods': <FinishedGoods />, '/dispatch': <Dispatch />, '/tools': <Tools />, '/history': <SaleOrderHistory />, '/inspection-history': <InspectionHistory />, '/failure-insights': <FailureInsights />, '/drawings': <DrawingRegister />,
};

export function App() {
  const { me, loading, can } = useAuth();
  if (loading) return <div className="splash">Loading…</div>;
  if (!me) return <Login />;
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          {/* One route per address; a hub page's entry (who may open it) wins over its sidebar copy. */}
          {[...HUB_PAGES, ...NAV.flatMap((g) => g.items)].filter((i, n, all) => all.findIndex((x) => x.path === i.path) === n).map((i) => (
            <Route key={i.path} path={i.path} element={!allowed(i, can, me?.staff.role ?? '') ? <ComingSoon title="Not available for your role" /> : READY[i.path] ?? <ComingSoon title={i.label} />} />
          ))}
          {/* PO detail: same access as the PO inbox. */}
          {NAV.flatMap((g) => g.items).filter((i) => i.path === '/sale-orders').slice(0, 1).map((i) => (
            <Route key="po-detail" path="/sale-orders/:poId" element={allowed(i, can, me?.staff.role ?? '') ? <PoDetail /> : <ComingSoon title="Not available for your role" />} />
          ))}
          <Route path="*" element={<ComingSoon title="Page not found" />} />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}
