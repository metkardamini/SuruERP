// The menu, exactly as the original ERP sidebar: groups, icons (Tabler), and the permission area that opens each item.
export type NavItem = { path: string; label: string; icon: string; area?: string; roles?: string[]; ready?: boolean };
/** Whether a menu item opens for this person: by permission area, or by role for role-only screens (Dispatch). */
export const allowed = (i: NavItem, can: (a: string) => boolean, role: string) => (!i.area && !i.roles) || (!!i.area && can(i.area)) || (!!i.roles && i.roles.includes(role));
export type NavGroup = { key: string; title?: string; items: NavItem[] };

export const NAV: NavGroup[] = [
  { key: 'overview', title: 'Overview', items: [
    { path: '/', label: 'Home', icon: 'ti-home', ready: true },
    { path: '/sale-orders', label: 'Sale Order Management', icon: 'ti-inbox', area: 'poinbox', ready: true },
  ] },
  { key: 'orders', title: 'Production Management', items: [
    { path: '/production', label: 'Production dashboard', icon: 'ti-clipboard-list', area: 'proddash', ready: true },
    { path: '/production-queue', label: 'Production queue', icon: 'ti-list-numbers', area: 'prodqueue', ready: true },
    { path: '/dispatch', label: 'Dispatch', icon: 'ti-truck', roles: ['admin', 'dispatch', 'prodmgr', 'ppc'], ready: true },
  ] },
  { key: 'procurement', title: 'Procurement Management', items: [
    { path: '/procurement', label: 'Procurement', icon: 'ti-shopping-cart', area: 'procurement', ready: true },
    { path: '/inward', label: 'Inward & GRN', icon: 'ti-truck-delivery', area: 'inward', ready: true },
  ] },
  { key: 'masters', title: 'Masters', items: [
    { path: '/customers', label: 'Customer master', icon: 'ti-users', area: 'poinbox', ready: true },
    { path: '/products', label: 'Product master', icon: 'ti-box', area: 'productdata', ready: true },
    { path: '/drawings', label: 'Drawing register', icon: 'ti-file-type-pdf', area: 'productdata', ready: true },
    // Purchase keeps vendors (and their bank details) up to date; Admin opens Vendors from the Admin hub as in the original.
    { path: '/vendors', label: 'Vendor management', icon: 'ti-building-factory-2', roles: ['purchase'], ready: true },
  ] },
  { key: 'inventory', title: 'Inventory', items: [
    { path: '/finished-goods', label: 'Finished Goods', icon: 'ti-box', area: 'fgtools', ready: true },
    { path: '/raw-material', label: 'Raw Material Inventory', icon: 'ti-package', area: 'rminv', ready: true },
    { path: '/tools', label: 'Tools', icon: 'ti-tools', area: 'fgtools', ready: true },
  ] },
  { key: 'quality', title: 'Quality Management', items: [
    { path: '/qc', label: 'QC Dashboard', icon: 'ti-clipboard-check', area: 'qc', ready: true },
    { path: '/rework', label: 'Rework', icon: 'ti-flask', area: 'qc', ready: true },
  ] },
  { key: 'admin', title: 'Admin', items: [
    { path: '/admin', label: 'Admin', icon: 'ti-layout-grid', area: 'adminhub', ready: true },
    { path: '/organization', label: 'Organization Profile', icon: 'ti-building', area: 'adminhub', ready: true },
    { path: '/operations', label: 'Operation Master', icon: 'ti-list-check', area: 'adminhub', ready: true },
    { path: '/roles', label: 'Roles & Permissions', icon: 'ti-shield-lock', roles: ['admin'], ready: true },
  ] },
  { key: 'history', title: 'History', items: [
    { path: '/history', label: 'Sale Order History', icon: 'ti-history', area: 'history', ready: true },
    { path: '/inspection-history', label: 'Inspection History', icon: 'ti-clipboard-check', area: 'history', ready: true },
    { path: '/failure-insights', label: 'Failure Insights', icon: 'ti-chart-bar', area: 'failinsights', ready: true },
  ] },
];

// Pages opened from the Admin hub tiles (not in the sidebar), with the area that opens them.
export const HUB_PAGES: NavItem[] = [
  { path: '/staff', label: 'Staff Master', icon: 'ti-id-badge-2', area: 'adminhub', ready: true },
  { path: '/vendors', label: 'Vendor management', icon: 'ti-building-factory-2', area: 'adminhub', roles: ['purchase'], ready: true },
];

export const ROLE_LABEL: Record<string, string> = { admin: 'Admin', staff: 'Production', store: 'Store', qi: 'QC Engineer', prodmgr: 'Prod. Manager', ppc: 'PPC', purchase: 'Purchase', dispatch: 'Dispatch' };
