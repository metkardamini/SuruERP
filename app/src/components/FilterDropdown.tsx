import { useEffect, useRef, useState, type ReactNode } from 'react';

// Excel-style column filter (31 Dec 2026): a dropdown that lists only the values present in the rows, each with a tick box.
// `selected` null means "all". Values can be narrowed with the search box, but only values in the list can be chosen.
export type FilterOption = { value: string; label: string; count: number };

export function FilterDropdown({ label, options, selected, onChange, extra, active, compact, extraFirst }: {
  label: string; options: FilterOption[]; selected: string[] | null; onChange: (v: string[] | null) => void; extra?: ReactNode; active?: boolean;
  /** a small ▾ button for a column header (Excel-style) instead of a labelled button */
  compact?: boolean;
  /** show `extra` (e.g. a custom date range) above the list instead of below */
  extraFirst?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ top: number; left: number }>({ top: 0, left: 0 });
  const btn = useRef<HTMLButtonElement>(null);
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const away = () => setOpen(false);
    document.addEventListener('mousedown', close); window.addEventListener('resize', away);
    return () => { document.removeEventListener('mousedown', close); window.removeEventListener('resize', away); };
  }, [open]);
  const sel = new Set(selected ?? options.map((o) => o.value));
  const list = options.filter((o) => !q.trim() || o.label.toLowerCase().includes(q.trim().toLowerCase()));
  const set = (next: Set<string>) => onChange(next.size === options.length && options.every((o) => next.has(o.value)) ? null : [...next]);
  const toggle = (v: string) => { const n = new Set(sel); if (n.has(v)) n.delete(v); else n.add(v); set(n); };
  const on = active || selected !== null;
  // the list opens below the button and is placed on the page, so a scrolling table cannot cut it off
  const toggleOpen = () => {
    const r = btn.current?.getBoundingClientRect();
    if (r) setAt({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 300)) });
    setOpen(!open);
  };
  const summary = selected === null ? (active ? 'Custom' : 'All') : selected.length === 1 ? (options.find((o) => o.value === selected[0])?.label ?? '1 selected') : `${selected.length} selected`;
  return (
    <div ref={ref} style={{ position: 'relative', display: compact ? 'inline-block' : undefined }}>
      {compact
        ? <button ref={btn} type="button" aria-label={`Filter ${label}`} aria-expanded={open} title={on ? `${label}: ${summary}` : `Filter ${label}`} onClick={toggleOpen}
            style={{ border: '1px solid ' + (on ? 'var(--accent-ink, #854F0B)' : '#ccc'), background: on ? 'var(--accent-soft, #FFF3E0)' : '#fff', borderRadius: 4, padding: '0 3px', marginLeft: 5,
              lineHeight: '16px', fontSize: 11, cursor: 'pointer', color: on ? 'var(--accent-ink, #854F0B)' : '#666', verticalAlign: 'middle' }}>
            <i className={on ? 'ti ti-filter' : 'ti ti-chevron-down'} /></button>
        : <button ref={btn} type="button" aria-label={`Filter ${label}`} aria-expanded={open} className={'btn sm' + (on ? ' dark' : '')} onClick={toggleOpen}
            style={{ display: 'flex', alignItems: 'center', gap: 6, maxWidth: 260 }}>
            <i className="ti ti-filter" /> <span>{label}:</span> <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summary}</span> <i className="ti ti-chevron-down" />
          </button>}
      {open && <div role="dialog" aria-label={`${label} filter`} style={{ position: 'fixed', zIndex: 60, top: at.top, left: at.left, background: '#fff', textTransform: 'none', letterSpacing: 'normal', fontWeight: 400, color: '#222', border: '1px solid #ddd', borderRadius: 8,
        boxShadow: '0 6px 18px rgba(0,0,0,.12)', padding: 8, width: 290, fontSize: 12 }}>
        {extra && extraFirst && <div style={{ borderBottom: '1px solid #eee', marginBottom: 6, paddingBottom: 6 }}>{extra}</div>}
        {options.length > 8 && <input aria-label={`Search ${label}`} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search in the list" style={{ width: '100%', marginBottom: 6 }} />}
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '3px 2px', borderBottom: '1px solid #eee', fontWeight: 600 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={options.every((o) => sel.has(o.value))} onChange={(e) => onChange(e.target.checked ? null : [])} /> (Select all)
        </label>
        <div style={{ maxHeight: 240, overflowY: 'auto' }}>
          {list.map((o) => <label key={o.value} style={{ display: 'flex', gap: 6, alignItems: 'center', padding: '3px 2px', cursor: 'pointer' }}>
            <input type="checkbox" style={{ width: 'auto' }} aria-label={o.label} checked={sel.has(o.value)} onChange={() => toggle(o.value)} />
            <span style={{ flex: 1 }}>{o.label}</span><span style={{ color: '#999' }}>{o.count}</span></label>)}
          {!list.length && <div style={{ color: '#888', padding: 4 }}>Nothing matches.</div>}
        </div>
        {extra && !extraFirst && <div style={{ borderTop: '1px solid #eee', marginTop: 6, paddingTop: 6 }}>{extra}</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}><button type="button" className="btn sm" onClick={() => setOpen(false)}>Done</button></div>
      </div>}
    </div>
  );
}
