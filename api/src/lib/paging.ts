// Supabase returns at most 1,000 rows per request and says nothing when it stops there. Every list in the API is read
// through this fetch, which keeps asking until it has all the rows, so no PO, order or movement can silently go missing.
const PAGE = 1000;
// What makes a row unique, for tables and views without an `id` column (pages need a fixed order).
const KEY: Record<string, string> = {
  role_permissions: 'role,area', supplier_bank_details: 'supplier_id', product_process_history: 'code_norm', designation_role_map: 'designation',
  rm_stock_balance: 'rm_stock_id', rm_lot_balance: 'rm_lot_id', fg_stock_balance: 'fg_item_id', order_progress: 'order_id', tool_balance: 'tool_id',
};

export function pagingFetch(base: typeof fetch = fetch): typeof fetch {
  return async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(href);
    const table = /\/rest\/v1\/([a-z_]+)$/.exec(url.pathname)?.[1];
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const q = url.searchParams;
    // only plain list reads: not writes, function calls, single records or reads that already ask for a page
    if (!table || method !== 'GET' || q.has('limit') || q.has('offset') || (q.get('id') ?? '').startsWith('eq.')) return base(input, init);

    const key = KEY[table] ?? 'id';
    const order = q.get('order');
    q.set('order', order ? `${order},${key}` : key);
    const headers = new Headers(init?.headers);
    headers.set('Prefer', [headers.get('Prefer'), 'count=exact'].filter(Boolean).join(','));
    const page = (offset: number) => { q.set('limit', String(PAGE)); q.set('offset', String(offset)); return base(url.href, { ...init, headers }); };

    const first = await page(0);
    if (!first.ok) return first;
    const total = Number(first.headers.get('content-range')?.split('/')[1]);
    const rows = (await first.json()) as unknown[];
    while (Number.isFinite(total) && rows.length < total) {
      const next = await page(rows.length);
      if (!next.ok) return next;
      const more = (await next.json()) as unknown[];
      if (!more.length) break; // rows were deleted meanwhile
      rows.push(...more);
    }
    return new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } });
  };
}
