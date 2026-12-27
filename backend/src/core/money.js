// Calcul des montants : UN SEUL module, en centimes entiers, utilisé pour les devis, les factures et les avoirs.
// (La même formule existe côté interface pour l'affichage en cours de saisie ; le serveur fait foi.)

/** Division entière arrondie au plus proche (0,5 s'éloigne de zéro), sur des BigInt. */
function roundDiv(n, d) {
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const q = (abs * 2n + d) / (2n * d);
  return neg ? -q : q;
}

/** Total HT d'une ligne en centimes : quantité × prix unitaire × (1 − remise). */
function lineTotal(line) {
  const qty = BigInt(Math.round(Number(line.quantity) * 100)); // centièmes d'unité
  const price = BigInt(line.unit_price_cents);
  const keep = 10000n - BigInt(Math.round(Number(line.discount_pct || 0) * 100)); // part conservée, en dix-millièmes
  return Number(roundDiv(qty * price * keep, 1000000n));
}

/**
 * Totaux d'un document. La TVA est calculée par taux sur la base HT cumulée (et non ligne à ligne),
 * ce qui évite les écarts d'arrondi entre le pied de facture et le détail par taux.
 */
function totals(lines) {
  const bases = new Map();
  for (const l of lines) bases.set(l.vat_rate, (bases.get(l.vat_rate) || 0) + lineTotal(l));
  const byRate = [...bases.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([rate, base]) => ({ rate, base, vat: Number(roundDiv(BigInt(base) * BigInt(rate), 10000n)) }));
  const ht = byRate.reduce((s, r) => s + r.base, 0);
  const vat = byRate.reduce((s, r) => s + r.vat, 0);
  return { ht, vat, ttc: ht + vat, byRate };
}

/**
 * Répartit un acompte sur les taux de TVA du devis, au prorata des bases HT.
 * `percent` (ex. 30) ou `amount` (TTC voulu, en centimes) ; dans ce second cas, la plus grosse base est ajustée
 * de quelques centimes pour que le TTC tombe juste. Renvoie `{ rows: [{ rate, base }], ttc }`.
 */
function depositLines(totals, { percent, amount }) {
  const [num, den] = amount != null ? [BigInt(amount), BigInt(totals.ttc)] : [BigInt(Math.round(Number(percent) * 100)), 10000n];
  const ttcOf = (rows) => rows.reduce((s, r) => s + r.base + Number(roundDiv(BigInt(r.base) * BigInt(r.rate), 10000n)), 0);
  let rows = den > 0n ? totals.byRate.filter((r) => r.base > 0).map((r) => ({ rate: r.rate, base: Number(roundDiv(BigInt(r.base) * num, den)) })) : [];
  if (amount != null && rows.length) {
    const i = rows.reduce((best, r, j) => (r.base > rows[best].base ? j : best), 0);
    for (const d of [0, 1, -1, 2, -2, 3, -3]) {
      const tried = rows.map((r, j) => (j === i ? { ...r, base: r.base + d } : r));
      if (ttcOf(tried) === amount) {
        rows = tried;
        break;
      }
    }
  }
  rows = rows.filter((r) => r.base > 0);
  return { rows, ttc: ttcOf(rows) };
}

/** « 1 234,50 € » — avec des espaces ordinaires (compatibles avec les polices standard d'un PDF). */
function fmtEuro(cents, { symbol = true } = {}) {
  const n = Math.round(Number(cents) || 0);
  const abs = Math.abs(n);
  const euros = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${n < 0 ? '-' : ''}${euros},${String(abs % 100).padStart(2, '0')}${symbol ? ' €' : ''}`;
}

/** « 20 % », « 5,5 % » à partir d'un taux en centièmes de pour cent. */
const fmtRate = (rate) => `${String(rate / 100).replace('.', ',')} %`;

const VAT_RATES = [0, 210, 550, 1000, 2000];

module.exports = { roundDiv, lineTotal, totals, depositLines, fmtEuro, fmtRate, VAT_RATES };
