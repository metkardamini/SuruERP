// Brand colour → the four accent shades, exactly as the original ERP derives them (deriveAccentShades).
const hexToRgb = (h: string) => { const n = parseInt(h.replace('#', ''), 16); return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }; };
const rgbToHex = (r: number, g: number, b: number) => '#' + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
function rgbToHsl(r: number, g: number, b: number) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b); let h = 0, s = 0; const l = (max + min) / 2;
  if (max !== min) {
    const d = max - min; s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6;
  }
  return { h, s, l };
}
function hslToRgb(h: number, s: number, l: number) {
  if (s === 0) return { r: l * 255, g: l * 255, b: l * 255 };
  const hue = (p: number, q: number, t: number) => { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  return { r: hue(p, q, h + 1 / 3) * 255, g: hue(p, q, h) * 255, b: hue(p, q, h - 1 / 3) * 255 };
}
export const DAIVO_BRAND = '#0C9488';
export function applyAccentColor(base?: string | null) {
  const hex = /^#[0-9a-fA-F]{6}$/.test(base ?? '') ? base! : DAIVO_BRAND;
  const { h, s, l } = rgbToHsl(...(Object.values(hexToRgb(hex)) as [number, number, number]));
  const dark = hslToRgb(h, s, Math.max(0.12, l - 0.15));
  const ink = hslToRgb(h, Math.min(1, s + 0.1), Math.max(0.08, l - 0.32));
  const soft = hslToRgb(h, Math.min(1, s * 0.7), 0.94);
  const root = document.documentElement.style;
  root.setProperty('--accent', hex);
  root.setProperty('--accent-dark', rgbToHex(dark.r, dark.g, dark.b));
  root.setProperty('--accent-ink', rgbToHex(ink.r, ink.g, ink.b));
  root.setProperty('--accent-soft', rgbToHex(soft.r, soft.g, soft.b));
}
export type Branding = { name: string; shortName: string; tagline: string; brandColor: string };
