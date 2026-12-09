// The menu, exactly as the original ERP sidebar: groups, icons (Tabler), and the permission area that opens each item.
export type NavItem = { path: string; label: string; icon: string; area?: string; ready?: boolean };
export type NavGroup = { key: string; title?: string; items: NavItem[] };

export const NAV: NavGroup[] = [
  { key: 'overview', title: 'Overview', items: [
    { path: '/', label: 'Home', icon: 'ti-home', ready: true },
    { path: '/sale-orders', label: 'Sale Order Management', icon: 'ti-inbox', area: 'poinbox' },
  ] },
  { key: 'orders', title: 'Production Management', items: [
    { path: '/production', label: 'Production dashboard', icon: 'ti-clipboard-list', area: 'proddash' },
    { path: '/production-queue', label: 'Production queue', icon: 'ti-list-numbers', area: 'prodqueue' },
  ] },
  { key: 'procurement', title: 'Procurement Management', items: [
    { path: '/procurement', label: 'Procurement', icon: 'ti-shopping-cart', area: 'procurement' },
    { path: '/inward', label: 'Inward & GRN', icon: 'ti-truck-delivery', area: 'inward' },
  ] },
  { key: 'masters', title: 'Masters', items: [
    { path: '/customers', label: 'Customer master', icon: 'ti-users', area: 'poinbox', ready: true },
    { path: '/products', label: 'Product master', icon: 'ti-box', area: 'productdata' },
  ] },
  { key: 'inventory', title: 'Inventory', items: [
    { path: '/finished-goods', label: 'Finished Goods', icon: 'ti-box', area: 'fgtools' },
    { path: '/raw-material', label: 'Raw Material Inventory', icon: 'ti-package', area: 'rminv' },
    { path: '/tools', label: 'Tools', icon: 'ti-tools', area: 'fgtools' },
  ] },
  { key: 'quality', title: 'Quality Management', items: [
    { path: '/qc', label: 'QC Dashboard', icon: 'ti-clipboard-check', area: 'qc' },
    { path: '/rework', label: 'Rework', icon: 'ti-flask', area: 'qc' },
  ] },
  { key: 'admin', title: 'Admin', items: [
    { path: '/admin', label: 'Admin', icon: 'ti-layout-grid', area: 'adminhub' },
    { path: '/organization', label: 'Organization Profile', icon: 'ti-building', area: 'adminhub' },
    { path: '/operations', label: 'Operation Master', icon: 'ti-list-check', area: 'adminhub' },
    { path: '/roles', label: 'Roles & Permissions', icon: 'ti-shield-lock', area: 'adminhub' },
  ] },
  { key: 'history', title: 'History', items: [
    { path: '/history', label: 'Sale Order History', icon: 'ti-history', area: 'history' },
    { path: '/inspection-history', label: 'Inspection History', icon: 'ti-clipboard-check', area: 'history' },
    { path: '/failure-insights', label: 'Failure Insights', icon: 'ti-chart-bar', area: 'failinsights' },
  ] },
];

export const ROLE_LABEL: Record<string, string> = { admin: 'Admin', staff: 'Production', store: 'Store', qi: 'QC Engineer', prodmgr: 'Prod. Manager', ppc: 'PPC', purchase: 'Purchase', dispatch: 'Dispatch' };
