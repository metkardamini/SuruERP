import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { type Product } from './types';

const tick = <span style={{ color: '#3B6D11', fontSize: 13 }}>&#10003;</span>;
import { ProductHub, type HubTab } from './ProductHub';

// Product master — central product register (same layout as the original ERP page).
export function ProductMaster() {
  const list = useQuery({ queryKey: ['products'], queryFn: () => api<Product[]>('/products') });
  const [q, setQ] = useState('');
  const [type, setType] = useState<'all' | 'single' | 'assembly'>('all');
  const [hub, setHub] = useState<{ id: string | null; tab: HubTab } | null>(null);
  const all = list.data ?? [];
  const ql = q.trim().toLowerCase();
  const rows = all.filter((p) => (type === 'all' || p.type === type) && (!ql || [p.code, p.name, p.material, ...p.aliases.map((a) => a.aliasName)].some((x) => (x ?? '').toLowerCase().includes(ql))));
  const missingDwg = all.filter((p) => !p.customerDrawingNo && !p.suruDrawingNo).length;
  const add = (p: Product, tab: HubTab, label: string) => (
    <button className="btn sm" onClick={(e) => { e.stopPropagation(); setHub({ id: p.id, tab }); }} style={{ fontSize: 10, padding: '2px 8px', whiteSpace: 'nowrap' }}>{label}</button>
  );
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 700 }}>Product master</div>
          <div style={{ fontSize: 11, color: '#888', marginTop: 2 }}>Central product register — links BOM, routing, drawings and orders by product code</div>
        </div>
        <button className="btn primary sm" onClick={() => setHub({ id: null, tab: 'details' })}><i className="ti ti-plus" /> Add product</button>
      </div>
      <div className="g4" style={{ marginBottom: 14 }}>
        <div className="tile yellow" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Total products</div><div className="tv" style={{ fontSize: 22 }}>{all.length}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Single parts</div><div className="tv" style={{ fontSize: 22 }}>{all.filter((p) => p.type !== 'assembly').length}</div></div>
        <div className="tile" style={{ padding: '12px 14px' }}><div className="tl" style={{ fontSize: 9 }}>Assemblies</div><div className="tv" style={{ fontSize: 22 }}>{all.filter((p) => p.type === 'assembly').length}</div></div>
        <div className="tile" style={{ padding: '12px 14px', borderLeft: '3px solid #E24B4A' }}><div className="tl" style={{ fontSize: 9 }}>Missing drawing</div><div className="tv" style={{ fontSize: 22, color: '#A32D2D' }}>{missingDwg}</div></div>
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 12, flexWrap: 'wrap' }}>
        <input placeholder="Search product code, name, material, customer alias..." value={q} onChange={(e) => setQ(e.target.value)}
          style={{ padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 8, fontSize: 12, width: 300, fontFamily: 'inherit' }} />
        <select aria-label="Type filter" value={type} onChange={(e) => setType(e.target.value as typeof type)} style={{ padding: '8px 12px', border: '1px solid #D8D8D8', borderRadius: 8, fontSize: 12, fontFamily: 'inherit', background: '#fff' }}>
          <option value="all">All types</option><option value="single">Single part</option><option value="assembly">Assembly</option>
        </select>
      </div>
      {list.error && <div className="serr show" role="alert">{(list.error as Error).message}</div>}
      <div className="panel">
        <table className="tbl" style={{ tableLayout: 'fixed' }} id="pm-table">
          <colgroup><col style={{ width: 130 }} /><col /><col style={{ width: 90 }} /><col style={{ width: 92 }} /><col style={{ width: 96 }} /><col style={{ width: 95 }} /><col style={{ width: 95 }} /><col style={{ width: 70 }} /><col style={{ width: 95 }} /><col style={{ width: 42 }} /></colgroup>
          <thead><tr><th>Product code</th><th>Product name</th><th>Type</th><th>HSN</th><th>Customers</th><th>Cust. drawing</th><th>Suru drawing</th><th>BOM</th><th>Routing</th><th /></tr></thead>
          <tbody>
            {list.isLoading && <tr><td colSpan={10} className="empty">Loading…</td></tr>}
            {!list.isLoading && !rows.length && <tr><td colSpan={10} className="empty">{all.length ? 'No products match your search.' : 'No products registered.'}</td></tr>}
            {rows.map((p) => (
              <tr key={p.id} style={{ cursor: 'pointer' }} onClick={() => setHub({ id: p.id, tab: 'details' })}>
                <td className="mono" style={{ fontWeight: 600, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.code}</td>
                <td style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</td>
                <td>{p.type === 'assembly'
                  ? <span className="badge" style={{ background: '#EEEDFE', color: '#534AB7', fontSize: 10 }}>Assembly</span>
                  : <span className="badge" style={{ background: '#E1F5EE', color: '#0F6E56', fontSize: 10 }}>Single part</span>}</td>
                <td style={{ textAlign: 'center' }}>{p.hsn ? <span className="mono" style={{ fontSize: 11 }}>{p.hsn}</span> : <span style={{ color: '#AEAEB2', fontSize: 11 }}>—</span>}</td>
                <td style={{ fontSize: 12, color: '#888', textAlign: 'center' }}>{p.aliases.length || '—'}</td>
                <td style={{ textAlign: 'center', padding: '6px 8px' }}>{p.customerDrawingNo ? tick : add(p, 'drawings', '+ Add')}</td>
                <td style={{ textAlign: 'center', padding: '6px 8px' }}>{p.suruDrawingNo ? tick : add(p, 'drawings', '+ Add')}</td>
                <td style={{ textAlign: 'center', padding: '6px 8px' }}>{p.hasBom ? tick : add(p, 'bom', '+ BOM')}</td>
                <td style={{ textAlign: 'center', padding: '6px 8px' }}>{p.hasRouting ? tick : add(p, 'routing', '+ Routing')}</td>
                <td style={{ padding: '6px 6px' }}><button className="btn sm" aria-label={`Edit ${p.code}`} title="Edit" style={{ padding: '3px 8px' }} onClick={(e) => { e.stopPropagation(); setHub({ id: p.id, tab: 'details' }); }}><i className="ti ti-edit" /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hub && <ProductHub productId={hub.id} initialTab={hub.tab} onClose={() => setHub(null)} onCreated={(id) => setHub({ id, tab: 'details' })} />}
    </div>
  );
}
