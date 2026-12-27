// Montants : mêmes formules que le serveur (backend/src/core/money.js), pour l'affichage en cours de saisie.
// Le serveur recalcule tout à l'enregistrement : c'est lui qui fait foi.
const roundDiv = (n, d) => {
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const q = (abs * 2n + d) / (2n * d);
  return neg ? -q : q;
};

/** Nombre saisi à la française (« 2,5 », « 1 234,50 ») → nombre, ou NaN. */
export function num(v) {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').replace(/[\s\u00a0\u202f€]/g, '').replace(',', '.');
  return s === '' || !/^-?\d*\.?\d*$/.test(s) ? NaN : parseFloat(s);
}

/** Montant saisi en euros → centimes entiers, ou null si illisible. */
export function parseEuro(v) {
  const n = num(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

export function lineTotal(line) {
  const qty = num(line.quantity);
  const price = Number(line.unit_price_cents);
  const disc = num(line.discount_pct || 0);
  if (![qty, price, disc].every(Number.isFinite) || !Number.isInteger(price)) return 0;
  return Number(roundDiv(BigInt(Math.round(qty * 100)) * BigInt(price) * (10000n - BigInt(Math.round(disc * 100))), 1000000n));
}

export function totals(lines) {
  const bases = new Map();
  for (const l of lines) bases.set(Number(l.vat_rate), (bases.get(Number(l.vat_rate)) || 0) + lineTotal(l));
  const byRate = [...bases.entries()].sort((a, b) => a[0] - b[0]).map(([rate, base]) => ({ rate, base, vat: Number(roundDiv(BigInt(base) * BigInt(rate), 10000n)) }));
  const ht = byRate.reduce((s, r) => s + r.base, 0);
  const vat = byRate.reduce((s, r) => s + r.vat, 0);
  return { ht, vat, ttc: ht + vat, byRate };
}

export function fmtEuro(cents, { symbol = true } = {}) {
  const n = Math.round(Number(cents) || 0);
  const abs = Math.abs(n);
  const euros = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202f');
  return `${n < 0 ? '−' : ''}${euros},${String(abs % 100).padStart(2, '0')}${symbol ? '\u00a0€' : ''}`;
}

export const fmtRate = (rate) => `${String(rate / 100).replace('.', ',')}\u00a0%`;
export const fmtQty = (q) => String(Number(q)).replace('.', ',');
export const VAT_RATES = [0, 210, 550, 1000, 2000];
export const UNITS = ['u', 'h', 'jour', 'forfait', 'm', 'm²', 'm³', 'kg', 'lot'];
