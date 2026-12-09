// The menu, grouped as in the original ERP. `area` is the permission (Roles & Permissions) that opens it.
export type NavItem = { path: string; label: string; area?: string; ready?: boolean };
export type NavGroup = { title?: string; items: NavItem[] };

export const NAV: NavGroup[] = [
  { items: [{ path: '/', label: 'Home', ready: true }, { path: '/sale-orders', label: 'Sale Order Management', area: 'poinbox' }] },
  { title: 'Production Management', items: [{ path: '/production', label: 'Production dashboard', area: 'proddash' }, { path: '/production-queue', label: 'Production queue', area: 'prodqueue' }] },
  { title: 'Procurement Management', items: [{ path: '/procurement', label: 'Procurement', area: 'procurement' }, { path: '/inward', label: 'Inward & GRN', area: 'inward' }] },
  { title: 'Masters', items: [{ path: '/customers', label: 'Customers', area: 'poinbox', ready: true }, { path: '/products', label: 'Product master', area: 'productdata' }] },
  { title: 'Inventory', items: [{ path: '/finished-goods', label: 'Finished Goods', area: 'fgtools' }, { path: '/raw-material', label: 'Raw Material Inventory', area: 'rminv' }, { path: '/tools', label: 'Tools', area: 'fgtools' }] },
  { title: 'Quality Management', items: [{ path: '/qc', label: 'QC Dashboard', area: 'qc' }, { path: '/rework', label: 'Rework', area: 'qc' }] },
  { title: 'Admin', items: [{ path: '/admin', label: 'Admin', area: 'adminhub' }, { path: '/organization', label: 'Organization Profile', area: 'adminhub' }, { path: '/operations', label: 'Operation Master', area: 'adminhub' }, { path: '/roles', label: 'Roles & Permissions', area: 'adminhub' }] },
  { title: 'History', items: [{ path: '/history', label: 'Sale Order History', area: 'history' }, { path: '/inspection-history', label: 'Inspection History', area: 'history' }, { path: '/failure-insights', label: 'Failure Insights', area: 'failinsights' }] },
];
