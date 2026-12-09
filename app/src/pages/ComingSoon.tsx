export function ComingSoon({ title }: { title: string }) {
  return (
    <div>
      <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 14 }}>{title}</div>
      <div className="panel" style={{ padding: '18px 20px', fontSize: 12, color: 'var(--ink-soft)' }}>This screen is part of the rebuild and is coming soon.</div>
    </div>
  );
}
