// Field rules from BR-VAL-001 (same patterns the original ERP used).
export const isValidEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());
export const isValidPhone = (v: string) => { const d = v.replace(/[^0-9]/g, ''); return d.length >= 10 && d.length <= 13; };
export const isValidGST = (v: string) => /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v.trim().toUpperCase());
export const isValidPAN = (v: string) => /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(v.trim().toUpperCase());
export const isValidIFSC = (v: string) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(v.trim().toUpperCase());
/** Product Code key: must match public.norm_code() in the database and normCode() in the old ERP. */
export const normCode = (x: unknown) => {
  if (x == null || x === '') return '';
  return String(x).trim().toLowerCase().replace(/[\s\-_]+/g, '').replace(/^0+/, '') || '0';
};
