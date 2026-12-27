// Devis, factures et avoirs.
// Le socle générique fournit les listes, l'export et la suppression ; ce module porte ce qui est propre à la vente :
// les lignes, les totaux (core/money.js), la numérotation et les changements d'état.
//
// Règles tenues ici, et nulle part ailleurs :
//  - un devis se modifie tant qu'il est en brouillon ; une facture tant qu'elle n'est pas émise ;
//  - une facture reçoit son numéro À L'ÉMISSION, dans une suite continue par année, sans trou ;
//  - une facture émise ne se modifie plus et ne se supprime plus : elle se corrige par un avoir ;
//  - à l'envoi (devis) ou à l'émission (facture), le vendeur et le client sont figés dans le document ;
//  - un acompte est une facture à part entière ; la facture finale du devis le déduit par des lignes négatives
//    que le serveur génère lui-même (une par taux de TVA), si bien que ses totaux HT / TVA / TTC sont nets ;
//  - une facture de situation facture l'avancement d'un devis : on saisit l'avancement CUMULÉ de chaque ligne,
//    et la facture porte la différence avec ce que les situations précédentes ont déjà facturé. Les montants
//    cumulés sont arrondis, puis soustraits : à 100 %, le total des situations est exactement le HT du devis.
//    Les acomptes y sont déduits au prorata de l'avancement, selon le même principe ;
//  - un avenant est un devis rattaché à un devis accepté ; accepté à son tour, ses lignes rejoignent le marché
//    (marketLines) : elles entrent dans les situations, la facture finale et la base des acomptes du devis d'origine ;
//  - la retenue de garantie (5 % au plus) ne diminue pas la facture : elle en isole une part, exigible plus tard ;
//  - chaque règlement est une ligne de `payments` ; le reste dû et le statut se recalculent en un seul endroit
//    (refreshBalance) après un règlement, sa suppression ou l'émission d'un avoir.
const express = require('express');
const db = require('../db');
const rbac = require('../core/rbac');
const entities = require('../core/entities');
const engine = require('../core/listEngine');
const statuses = require('../core/statuses');
const settings = require('../core/settings');
const journal = require('../core/journal');
const money = require('../core/money');
const { HttpError } = require('../core/http');
const pdf = require('./salesPdf');

const KINDS = {
  quotes: { name: 'quotes', lines: 'quote_lines', fk: 'quote_id', axis: 'devis', statusCol: 'status_devis_id', write: 'quotes.write' },
  invoices: { name: 'invoices', lines: 'invoice_lines', fk: 'invoice_id', axis: 'facture', statusCol: 'status_facture_id', write: 'invoices.write' },
};
const LINE_COLS = ['position', 'product_id', 'label', 'description', 'quantity', 'unit', 'unit_price_cents', 'discount_pct', 'vat_rate', 'total_ht_cents'];
const colsOf = (k) => (k.name === 'invoices' ? [...LINE_COLS, 'deposit_of_id', 'quote_line_id', 'progress_pct'] : LINE_COLS);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const METHODS = { virement: 'virement', cheque: 'chèque', especes: 'espèces', carte: 'carte bancaire', prelevement: 'prélèvement', autre: 'autre' };
const frDay = (d) => String(d).slice(0, 10).split('-').reverse().join('/');

const kindOf = (req) => {
  const k = KINDS[req.params.kind];
  if (!k) throw new HttpError(404, 'Route inconnue.');
  return k;
};
const idOf = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Document introuvable.');
  return id;
};
const need = (user, perm) => {
  if (!rbac.can(user, perm)) throw new HttpError(403, 'Action non autorisée.');
};

const today = async (conn) => (await db.one('SELECT CURDATE() AS d', [], conn)).d;
function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function dayOrNull(v, label) {
  if (v == null || v === '') return null;
  if (!DAY.test(String(v)) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new HttpError(422, `${label} : date invalide.`);
  return String(v);
}
function pctOrZero(v, label, max) {
  if (v == null || v === '') return 0;
  const n = Math.round(Number(String(v).replace(',', '.')) * 100) / 100;
  if (!Number.isFinite(n) || n < 0 || n > max) throw new HttpError(422, `${label} : valeur attendue entre 0 et ${max} %.`);
  return n;
}
/** Même jour, un an plus tard (le 29 février devient le 28). */
const addYear = (day) => `${Number(day.slice(0, 4)) + 1}${day.slice(4) === '-02-29' ? '-02-28' : day.slice(4)}`;
const RETENTION_MAX = 5; // plafond légal de la retenue de garantie (loi du 16 juillet 1971)
function text(v, max, label) {
  const s = String(v ?? '').trim();
  if (s.length > max) throw new HttpError(422, `${label} : ${max} caractères maximum.`);
  return s || null;
}

/** Nom de document lisible dans les messages et le journal. */
function docName(k, doc) {
  if (k.name === 'quotes') return `${doc.parent_id ? 'Avenant' : 'Devis'} ${doc.number || `n° ${doc.id}`}`;
  const what = doc.kind === 'credit' ? 'Avoir' : doc.is_deposit ? 'Facture d’acompte' : doc.situation_no ? 'Facture de situation' : 'Facture';
  return doc.number ? `${what} ${doc.number}` : `${what} (brouillon n° ${doc.id})`;
}

// ───────────────────────────── Statuts ─────────────────────────────
async function axisOf(k, conn) {
  return statuses.axisByCode(k.axis, conn);
}
async function codeOf(k, doc, conn) {
  const axis = await axisOf(k, conn);
  return axis.statuses.find((s) => s.id === doc[k.statusCol])?.code || null;
}
async function setStatus(conn, k, doc, code, user) {
  const axis = await axisOf(k, conn);
  const target = axis.statuses.find((s) => s.code === code);
  if (!target) throw new HttpError(500, `Statut « ${code} » absent de l’axe « ${axis.label} » : relancez « npm run seed ».`);
  await db.q(`UPDATE \`${k.name}\` SET \`${k.statusCol}\` = ? WHERE id = ?`, [target.id, doc.id], conn);
  await entities.logStatus(conn, k.name, doc.id, axis.id, doc[k.statusCol], target.id, user.id);
  return target;
}

// ───────────────────────────── Numérotation ─────────────────────────────
/**
 * Numéro suivant d'une suite annuelle. À appeler DANS la transaction qui crée ou émet le document :
 * la ligne de compteur reste verrouillée jusqu'au commit, et un échec annule aussi l'incrément (aucun trou).
 */
async function nextNumber(conn, seq, prefix, day) {
  const year = Number(day.slice(0, 4));
  await db.q('INSERT INTO number_sequences (kind, year, last) VALUES (?,?,1) ON DUPLICATE KEY UPDATE last = last + 1', [seq, year], conn);
  const row = await db.one('SELECT last FROM number_sequences WHERE kind = ? AND year = ?', [seq, year], conn);
  return `${prefix}-${year}-${String(row.last).padStart(4, '0')}`;
}

// ───────────────────────────── Lignes ─────────────────────────────
async function parseLines(raw, conn) {
  if (!Array.isArray(raw)) throw new HttpError(422, 'Lignes manquantes.');
  if (raw.length > 200) throw new HttpError(422, '200 lignes maximum par document.');
  const exempt = await settings.flag('sales.vat_exempt');
  const productIds = [...new Set(raw.filter(Boolean).map((l) => Number(l && l.product_id)).filter((n) => Number.isInteger(n) && n > 0))];
  const known = new Set(
    productIds.length ? (await db.q('SELECT id FROM products WHERE id IN (?) AND deleted_at IS NULL', [productIds], conn)).map((p) => p.id) : []
  );
  return raw.filter((l) => !(l && l.deposit_of_id)).map((l, i) => {
    const n = `Ligne ${i + 1}`;
    if (!l || typeof l !== 'object') throw new HttpError(422, `${n} invalide.`);
    const label = text(l.label, 255, `${n}, désignation`);
    if (!label) throw new HttpError(422, `${n} : la désignation est obligatoire.`);
    const quantity = Math.round(Number(l.quantity) * 100) / 100;
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 999999) throw new HttpError(422, `${n} : quantité invalide.`);
    const price = Number(l.unit_price_cents);
    if (!Number.isInteger(price) || Math.abs(price) > 99999999) throw new HttpError(422, `${n} : prix unitaire invalide.`);
    const discount = Math.round(Number(l.discount_pct || 0) * 100) / 100;
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) throw new HttpError(422, `${n} : remise invalide (0 à 100 %).`);
    const vat = exempt ? 0 : Number(l.vat_rate);
    if (!money.VAT_RATES.includes(vat)) throw new HttpError(422, `${n} : taux de TVA invalide.`);
    const unit = l.unit ? String(l.unit) : null;
    if (unit && !entities.UNITS.includes(unit)) throw new HttpError(422, `${n} : unité inconnue.`);
    const productId = Number(l.product_id);
    const line = {
      position: i,
      product_id: known.has(productId) ? productId : null,
      label,
      description: text(l.description, 2000, `${n}, description`),
      quantity,
      unit,
      unit_price_cents: price,
      discount_pct: discount,
      vat_rate: vat,
    };
    line.total_ht_cents = money.lineTotal(line);
    return line;
  });
}

async function writeLines(conn, k, id, lines) {
  const cols = colsOf(k);
  await db.q(`DELETE FROM \`${k.lines}\` WHERE \`${k.fk}\` = ?`, [id], conn);
  if (lines.length) {
    await db.q(`INSERT INTO \`${k.lines}\` (\`${k.fk}\`, ${cols.map((c) => `\`${c}\``).join(', ')}) VALUES ?`, [
      lines.map((l) => [id, ...cols.map((c) => l[c] ?? null)]),
    ], conn);
  }
  return (await retotal(conn, k, id)).totals;
}

/** Bases HT par taux d'une facture émise, nettes de ses avoirs émis. */
async function netByRate(conn, invoiceId) {
  const rows = await db.q(
    `SELECT l.vat_rate, SUM(IF(i.kind = 'credit', -1, 1) * l.total_ht_cents) AS base
       FROM invoices i JOIN invoice_lines l ON l.invoice_id = i.id
      WHERE (i.id = ? OR (i.credit_of_id = ? AND i.kind = 'credit' AND i.number IS NOT NULL)) AND i.deleted_at IS NULL
      GROUP BY l.vat_rate ORDER BY l.vat_rate`,
    [invoiceId, invoiceId], conn
  );
  return rows.map((r) => ({ rate: r.vat_rate, base: Number(r.base) })).filter((r) => r.base > 0);
}

/**
 * Lignes de déduction de la facture finale d'un devis : une ligne négative par acompte émis et par taux de TVA.
 * Elles sont toujours reconstruites à partir des acomptes (jamais reprises de ce qu'envoie l'interface).
 */
async function syncDeductions(conn, invoiceId) {
  const inv = await db.one('SELECT id, kind, is_deposit, situation_no, quote_id, number FROM invoices WHERE id = ?', [invoiceId], conn);
  if (!inv || inv.number || inv.kind !== 'invoice' || inv.is_deposit || inv.situation_no || !inv.quote_id) return; // une situation porte ses propres déductions
  await db.q('DELETE FROM invoice_lines WHERE invoice_id = ? AND deposit_of_id IS NOT NULL', [inv.id], conn);
  const deposits = await db.q(
    `SELECT i.id, i.number, i.issue_date FROM invoices i JOIN statuses s ON s.id = i.status_facture_id
      WHERE i.quote_id = ? AND i.is_deposit = 1 AND i.kind = 'invoice' AND i.number IS NOT NULL AND i.deleted_at IS NULL AND s.code <> 'annulee'
      ORDER BY i.id`,
    [inv.quote_id], conn
  );
  const rows = [];
  for (const d of deposits) {
    for (const r of await netByRate(conn, d.id)) {
      rows.push([inv.id, 1000 + rows.length, `Acompte déjà facturé — facture ${d.number} du ${frDay(d.issue_date)}`, 1, -r.base, 0, r.rate, -r.base, d.id]);
    }
  }
  if (rows.length) {
    await db.q('INSERT INTO invoice_lines (invoice_id, position, label, quantity, unit_price_cents, discount_pct, vat_rate, total_ht_cents, deposit_of_id) VALUES ?', [rows], conn);
  }
}

/** Lignes du marché : celles du devis, puis celles de ses avenants acceptés (chacune porte alors `amendment_no`). */
async function marketLines(conn, quoteId) {
  const own = await readLines(KINDS.quotes, quoteId, conn);
  const more = await db.q(
    `SELECT l.id, ${LINE_COLS.map((c) => `l.\`${c}\``).join(', ')}, q.amendment_no
       FROM quote_lines l JOIN quotes q ON q.id = l.quote_id JOIN statuses s ON s.id = q.status_devis_id
      WHERE q.parent_id = ? AND q.deleted_at IS NULL AND s.code = 'accepte' ORDER BY q.amendment_no, l.position, l.id`,
    [quoteId], conn
  );
  return [...own, ...more.map((l) => ({ ...l, quantity: Number(l.quantity), discount_pct: Number(l.discount_pct), total_ht_cents: Number(l.total_ht_cents) }))];
}
/** Y a-t-il une facture « classique » (ni acompte ni situation) en cours sur ce devis ? Brouillons compris. */
const classicInvoice = (conn, quoteId) =>
  db.one(
    `SELECT i.id FROM invoices i LEFT JOIN statuses s ON s.id = i.status_facture_id
      WHERE i.quote_id = ? AND i.kind = 'invoice' AND i.is_deposit = 0 AND i.situation_no IS NULL AND i.deleted_at IS NULL AND (s.code IS NULL OR s.code <> 'annulee') LIMIT 1`,
    [quoteId], conn
  );

/** Remet d'aplomb les déductions d'acompte, les totaux du document et le montant de sa retenue de garantie. */
async function retotal(conn, k, id) {
  if (k.name === 'invoices') await syncDeductions(conn, id);
  const lines = await readLines(k, id, conn);
  const totals = money.totals(lines);
  await db.q(`UPDATE \`${k.name}\` SET total_ht_cents = ?, total_vat_cents = ?, total_ttc_cents = ? WHERE id = ?`, [totals.ht, totals.vat, totals.ttc, id], conn);
  if (k.name === 'invoices') {
    const inv = await db.one('SELECT kind, is_deposit, retention_pct FROM invoices WHERE id = ?', [id], conn);
    const applies = inv.kind === 'invoice' && !inv.is_deposit && totals.ttc > 0;
    const retention = applies ? Number(money.roundDiv(BigInt(totals.ttc) * BigInt(Math.round(Number(inv.retention_pct) * 100)), 10000n)) : 0;
    await db.q('UPDATE invoices SET retention_cents = ? WHERE id = ?', [retention, id], conn);
  }
  return { lines, totals };
}

const ACTIVE_SITUATIONS = `FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id JOIN statuses s ON s.id = i.status_facture_id
      WHERE i.quote_id = ? AND i.situation_no IS NOT NULL AND i.kind = 'invoice' AND i.number IS NOT NULL AND i.deleted_at IS NULL AND s.code <> 'annulee'`;

/** Avancement déjà facturé d'un devis, par ligne : `Map(id de ligne du devis → { pct, ht })`. Les situations annulées ne comptent pas. */
async function progressOf(conn, quoteId, uptoNo) {
  const rows = await db.q(
    `SELECT l.quote_line_id AS id, MAX(l.progress_pct) AS pct, SUM(l.total_ht_cents) AS ht ${ACTIVE_SITUATIONS}
        AND l.quote_line_id IS NOT NULL ${uptoNo ? 'AND i.situation_no <= ?' : ''} GROUP BY l.quote_line_id`,
    uptoNo ? [quoteId, uptoNo] : [quoteId], conn
  );
  return new Map(rows.map((r) => [r.id, { pct: Number(r.pct), ht: Number(r.ht) }]));
}

/**
 * Recalcule ce qui a été réglé, le reste dû et le statut d'une facture émise.
 * Reste dû = total − avoirs émis − règlements. Renvoie le code du statut obtenu.
 */
async function refreshBalance(conn, invoiceId, user) {
  const k = KINDS.invoices;
  const inv = await db.one('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [invoiceId], conn);
  if (!inv || inv.kind !== 'invoice' || !inv.number) return null;
  const ttc = Number(inv.total_ttc_cents);
  const credited = Number((await db.one(
    "SELECT COALESCE(SUM(total_ttc_cents), 0) AS s FROM invoices WHERE credit_of_id = ? AND kind = 'credit' AND number IS NOT NULL AND deleted_at IS NULL",
    [inv.id], conn
  )).s);
  const pay = await db.one('SELECT COALESCE(SUM(amount_cents), 0) AS s, MAX(paid_on) AS last FROM payments WHERE invoice_id = ?', [inv.id], conn);
  const paid = Number(pay.s);
  const balance = ttc - credited - paid;
  // « retenue » : il ne reste à encaisser que la retenue de garantie (ou moins).
  const retention = Number(inv.retention_cents);
  const code = credited >= ttc ? 'annulee' : balance <= 0 ? 'payee' : retention > 0 && balance <= retention ? 'retenue' : paid > 0 ? 'partielle' : 'emise';
  await db.q('UPDATE invoices SET paid_cents = ?, balance_cents = ?, paid_at = ? WHERE id = ?', [paid, balance, code === 'payee' ? pay.last : null, inv.id], conn);
  if ((await codeOf(k, inv, conn)) !== code) await setStatus(conn, k, inv, code, user);
  return code;
}

async function readLines(k, id, conn) {
  const rows = await db.q(`SELECT id, ${colsOf(k).map((c) => `\`${c}\``).join(', ')} FROM \`${k.lines}\` WHERE \`${k.fk}\` = ? ORDER BY position, id`, [id], conn);
  return rows.map((l) => ({
    ...l, quantity: Number(l.quantity), discount_pct: Number(l.discount_pct), total_ht_cents: Number(l.total_ht_cents),
    ...(l.progress_pct != null ? { progress_pct: Number(l.progress_pct) } : {}),
  }));
}

// ───────────────────────────── Vendeur et client ─────────────────────────────
async function seller() {
  const s = await settings.all();
  return {
    name: s['company.name'], address: s['company.address'], siret: s['company.siret'], vat_number: s['company.vat_number'],
    phone: s['company.phone'], email: s['company.email'], legal: s['company.legal'],
  };
}
async function client(contactId, conn) {
  const c = await db.one('SELECT civility, first_name, last_name, company, address, zip, city, email, phone FROM contacts WHERE id = ?', [contactId], conn);
  const person = [c.civility !== 'Société' ? c.civility : null, c.first_name, c.last_name].filter(Boolean).join(' ');
  return { name: c.company || person, attention: c.company && person !== c.company ? person : null, address: c.address, zip: c.zip, city: c.city, email: c.email, phone: c.phone };
}
/** Ce qui est figé dans le document au moment où il engage l'entreprise. */
async function freeze(k, doc, conn) {
  const snap = { seller: await seller(), client: await client(doc.contact_id, conn), vat_exempt: await settings.flag('sales.vat_exempt') };
  if (k.name === 'invoices') snap.terms = await settings.get('sales.invoice_terms');
  return snap;
}
const parseSnapshot = (v) => (v == null ? null : typeof v === 'string' ? JSON.parse(v) : v);

// ───────────────────────────── Lecture ─────────────────────────────
/** Le document brut si l'utilisateur y a accès (mêmes règles de périmètre que les listes), sinon 404. */
async function load(k, user, id, conn, lock = false) {
  need(user, 'sales.read');
  const doc = await engine.getRaw(entities.get(k.name), user, id, conn, { lock });
  if (!doc) throw new HttpError(404, 'Document introuvable.');
  for (const c of ['total_ht_cents', 'total_vat_cents', 'total_ttc_cents', 'paid_cents', 'retention_pct', 'retention_cents']) if (c in doc) doc[c] = Number(doc[c]);
  if (doc.balance_cents != null) doc.balance_cents = Number(doc.balance_cents);
  doc.snapshot = parseSnapshot(doc.snapshot);
  return doc;
}

const isDraft = async (k, doc, conn) => (k.name === 'quotes' ? (await codeOf(k, doc, conn)) === 'brouillon' : !doc.number);

/** Actions proposées à cet utilisateur dans l'état actuel du document. L'interface n'a rien à deviner. */
async function actionsFor(k, user, doc, code, links, extra = {}) {
  const can = (p) => rbac.can(user, p);
  const out = [];
  // E-mail : un document qui engage (devis envoyé ou accepté, facture ou avoir émis). Un devis en brouillon peut
  // partir d'un seul geste : l'interface le marque d'abord comme envoyé (`first`), puis ouvre le message.
  if (can('sales.send')) {
    if (k.name === 'quotes' && ['envoye', 'accepte'].includes(code)) out.push({ code: 'email', label: 'Envoyer par e-mail', input: 'email' });
    if (k.name === 'quotes' && code === 'brouillon' && can('quotes.write')) {
      out.push({ code: 'email', label: 'Envoyer par e-mail', input: 'email', first: 'send', confirm: 'Le document sera marqué comme envoyé et figé, puis le message s’ouvrira pour relecture avant de partir.' });
    }
    if (k.name === 'invoices' && doc.number) out.push({ code: 'email', label: code && ['emise', 'partielle'].includes(code) && extra.overdue ? 'Relancer par e-mail' : 'Envoyer par e-mail', input: 'email' });
  }
  if (k.name === 'quotes' && doc.parent_id) {
    // Un avenant suit le cycle d'un devis, mais se facture avec son devis d'origine.
    if (can('quotes.write')) {
      if (code === 'brouillon') out.push({ code: 'send', label: 'Marquer comme envoyé', style: 'primary', confirm: 'L’avenant sera figé : il ne pourra plus être modifié sans être rouvert.' });
      if (code === 'envoye') out.push({ code: 'accept', label: 'Accepté par le client', style: 'primary', confirm: 'Ses lignes s’ajouteront au marché : elles entreront dans les prochaines factures du devis d’origine.' }, { code: 'refuse', label: 'Refusé' });
      if (['envoye', 'refuse', 'accepte'].includes(code)) out.push({ code: 'reopen', label: 'Rouvrir pour modifier', confirm: 'L’avenant repasse en brouillon.' });
    }
  } else if (k.name === 'quotes') {
    if (can('quotes.write')) {
      if (code === 'brouillon') out.push({ code: 'send', label: 'Marquer comme envoyé', style: 'primary', confirm: 'Le devis sera figé : il ne pourra plus être modifié sans être rouvert.' });
      if (code === 'envoye') out.push({ code: 'accept', label: 'Accepté par le client', style: 'primary' }, { code: 'refuse', label: 'Refusé' });
      if (['envoye', 'refuse', 'accepte'].includes(code)) out.push({ code: 'reopen', label: 'Rouvrir pour modifier', confirm: 'Le devis repasse en brouillon.' });
      out.push({ code: 'duplicate', label: 'Dupliquer' });
    }
    const invoices = (links.invoices || []).filter((i) => i.kind === 'invoice' && i.status_code !== 'annulee');
    if (can('quotes.write') && code === 'accepte' && !invoices.some((i) => !i.is_deposit && !i.situation_no)) out.push({ code: 'amend', label: 'Créer un avenant' });
    if (can('invoices.write') && code === 'accepte' && !invoices.some((i) => !i.is_deposit && !i.situation_no)) {
      const deposits = invoices.some((i) => i.is_deposit);
      const situations = invoices.some((i) => i.situation_no);
      // Une fois la première situation créée, le devis se facture uniquement à l'avancement, jusqu'à 100 %.
      if (!situations) out.push({ code: 'deposit', label: 'Facture d’acompte', input: 'deposit' });
      if (!extra.progress?.done) out.push({ code: 'situation', label: 'Facture de situation', input: 'situation', style: situations ? 'primary' : undefined });
      if (!situations) out.push({ code: 'invoice', label: deposits ? 'Créer la facture de solde' : 'Créer la facture', style: 'primary' });
    }
  } else if (!doc.number) {
    if (can('invoices.emit')) {
      out.push({
        code: 'emit', label: doc.kind === 'credit' ? 'Émettre l’avoir' : 'Émettre la facture', style: 'primary',
        confirm: 'Le document reçoit son numéro définitif. Il ne pourra plus être modifié ni supprimé.',
      });
    }
  } else if (doc.kind === 'invoice') {
    if (can('invoices.emit') && ['emise', 'partielle', 'retenue'].includes(code)) out.push({ code: 'pay', label: 'Enregistrer un règlement', style: 'primary', input: 'payment' });
    if (can('invoices.write') && ['emise', 'partielle', 'retenue', 'payee'].includes(code)) out.push({ code: 'credit', label: 'Créer un avoir' });
    if (can('invoices.emit') && doc.retention_cents > 0 && ['emise', 'partielle', 'retenue'].includes(code)) out.push({ code: 'retention_date', label: 'Date de la retenue', input: 'retention' });
  }
  return out;
}

async function detail(k, user, id) {
  const doc = await load(k, user, id);
  const axis = await axisOf(k);
  const status = axis.statuses.find((s) => s.id === doc[k.statusCol]) || null;
  const lines = await readLines(k, id);
  const draft = await isDraft(k, doc);
  const contactDef = entities.get('contacts');
  const contact = await db.one(`SELECT c.id, ${contactDef.labelSql('c')} AS label, c.company, c.city FROM contacts c WHERE c.id = ?`, [doc.contact_id]);
  const owner = doc.owner_id ? await db.one('SELECT name FROM users WHERE id = ?', [doc.owner_id]) : null;

  const links = {};
  const withStatus = `SELECT i.id, i.kind, i.is_deposit, i.situation_no, i.number, i.total_ttc_cents, i.balance_cents, i.issue_date, s.code AS status_code, s.label AS status_label, s.color AS status_color
                        FROM invoices i LEFT JOIN statuses s ON s.id = i.status_facture_id WHERE i.deleted_at IS NULL AND`;
  if (k.name === 'quotes') {
    links.invoices = await db.q(`${withStatus} i.quote_id = ? ORDER BY i.id`, [id]);
    if (doc.parent_id) links.parent = await db.one('SELECT id, number, total_ht_cents FROM quotes WHERE id = ?', [doc.parent_id]);
    else {
      links.amendments = await db.q(
        `SELECT q.id, q.number, q.amendment_no, q.title, q.total_ht_cents, q.total_ttc_cents, s.code AS status_code, s.label AS status_label, s.color AS status_color
           FROM quotes q LEFT JOIN statuses s ON s.id = q.status_devis_id WHERE q.parent_id = ? AND q.deleted_at IS NULL ORDER BY q.amendment_no`,
        [id]
      );
    }
  }
  else {
    if (doc.quote_id) links.quote = await db.one('SELECT id, number FROM quotes WHERE id = ? AND deleted_at IS NULL', [doc.quote_id]);
    if (doc.credit_of_id) links.credit_of = await db.one('SELECT id, number FROM invoices WHERE id = ?', [doc.credit_of_id]);
    if (doc.kind === 'invoice') links.credits = await db.q(`${withStatus} i.credit_of_id = ? ORDER BY i.id`, [id]);
  }

  const extra = {};
  if (k.name === 'quotes' && doc.parent_id) {
    // Montant du marché avant et après cet avenant (devis d'origine + avenants acceptés de rang inférieur).
    const prior = await db.one(
      `SELECT COALESCE(SUM(q.total_ht_cents), 0) AS ht FROM quotes q JOIN statuses s ON s.id = q.status_devis_id
        WHERE q.parent_id = ? AND q.deleted_at IS NULL AND s.code = 'accepte' AND q.amendment_no < ?`,
      [doc.parent_id, doc.amendment_no]
    );
    const before = Number(links.parent.total_ht_cents) + Number(prior.ht);
    extra.amendment = { no: doc.amendment_no, parent_number: links.parent.number, before_ht: before, after_ht: before + doc.total_ht_cents };
  } else if (k.name === 'quotes') {
    const market = await marketLines(undefined, id);
    const mt = money.totals(market);
    if (market.length > lines.length) extra.market = { base_ht: doc.total_ht_cents, base_ttc: doc.total_ttc_cents, total_ht: mt.ht, total_ttc: mt.ttc };
    // Ce qui reste à facturer en acompte : le total du devis moins les acomptes en cours (brouillons compris).
    const taken = links.invoices.filter((i) => i.is_deposit && i.status_code !== 'annulee').reduce((s, i) => s + Number(i.total_ttc_cents), 0);
    extra.deposits = { taken, room: mt.ttc - taken, total: mt.ttc };
    // Avancement déjà facturé, ligne par ligne (sert à préparer la situation suivante).
    const done = await progressOf(undefined, id);
    const billed = [...done.values()].reduce((s, p) => s + p.ht, 0);
    extra.progress = {
      lines: market.map((l) => ({ id: l.id, label: l.label, total_ht_cents: l.total_ht_cents, pct: done.get(l.id)?.pct || 0, amendment_no: l.amendment_no || null })),
      billed_ht: billed, total_ht: mt.ht,
      done: market.length > 0 && market.every((l) => (done.get(l.id)?.pct || 0) >= 100),
    };
  } else if (doc.situation_no && doc.quote_id) {
    const upto = await progressOf(undefined, doc.quote_id, doc.situation_no);
    const mine = lines.filter((l) => l.quote_line_id).reduce((s, l) => s + l.total_ht_cents, 0);
    const quote = { total_ht_cents: money.totals(await marketLines(undefined, doc.quote_id)).ht }; // avenants acceptés compris
    // Brouillon : les situations émises avant lui, plus lui-même. Émis : tout ce qui est émis jusqu'à son rang.
    extra.situation = { no: doc.situation_no, quote_ht: Number(quote.total_ht_cents), cumul_ht: [...upto.values()].reduce((s, p) => s + p.ht, 0) + (doc.number ? 0 : mine), this_ht: mine };
    extra.lines_locked = true;
  }
  if (k.name === 'invoices' && doc.kind === 'invoice' && doc.retention_cents > 0) {
    // La part retenue reste due, mais plus tard : on distingue ce qui est à payer maintenant.
    const due = doc.balance_cents ?? doc.total_ttc_cents;
    const held = Math.min(doc.retention_cents, Math.max(due, 0));
    extra.retention = { pct: doc.retention_pct, cents: doc.retention_cents, due: doc.retention_due, held, payable_now: Math.max(0, due - held) };
  }
  if (k.name === 'invoices' && doc.kind === 'invoice' && doc.number) {
    extra.payments = await db.q(
      'SELECT p.id, p.paid_on, p.amount_cents, p.method, p.reference, u.name AS author FROM payments p LEFT JOIN users u ON u.id = p.created_by WHERE p.invoice_id = ? ORDER BY p.paid_on, p.id',
      [id]
    );
    extra.payments.forEach((p) => { p.amount_cents = Number(p.amount_cents); p.method_label = METHODS[p.method] || p.method; });
    extra.credited = (links.credits || []).filter((c) => c.number).reduce((s, c) => s + Number(c.total_ttc_cents), 0);
    extra.can_unpay = rbac.can(user, 'invoices.emit');
    // Échue : l'échéance est passée et il reste quelque chose à payer maintenant (hors retenue de garantie).
    const payable = extra.retention ? extra.retention.payable_now : Math.max(0, doc.balance_cents ?? 0);
    extra.overdue = ['emise', 'partielle'].includes(status?.code) && payable > 0 && !!doc.due_date && String(doc.due_date).slice(0, 10) < String(await today()).slice(0, 10);
    extra.methods = Object.entries(METHODS).map(([value, label]) => ({ value, label }));
  }
  const snapshot = doc.snapshot;
  delete doc.snapshot;
  // Espace client : le lien n'est montré qu'à ceux qui peuvent agir sur le devis ; le tracé sort à part.
  let portal;
  if (k.name === 'quotes') {
    const sig = doc.signature == null ? null : typeof doc.signature === 'string' ? JSON.parse(doc.signature) : doc.signature;
    portal = {
      enabled: await settings.flag('portal.enabled'),
      token: rbac.can(user, 'quotes.write') || rbac.can(user, 'sales.send') ? doc.public_token : null,
      signed: doc.signed_at ? { at: doc.signed_at, name: doc.signed_name, strokes: sig } : null,
    };
    for (const c of ['public_token', 'signature', 'signed_at', 'signed_name', 'signed_ip']) delete doc[c];
  }
  return {
    kind: k.name,
    doc: { ...doc, owner_name: owner ? owner.name : null },
    status: status && { code: status.code, label: status.label, color: status.color },
    lines,
    totals: money.totals(lines),
    contact,
    // Brouillon : coordonnées actuelles. Document figé : celles du jour où il a été envoyé ou émis.
    parties: snapshot || { seller: await seller(), client: await client(doc.contact_id), vat_exempt: await settings.flag('sales.vat_exempt') },
    frozen: !!snapshot,
    links,
    editable: draft && rbac.can(user, k.write),
    deletable: draft && rbac.can(user, k.write),
    actions: await actionsFor(k, user, doc, status ? status.code : null, links, extra),
    ...(portal ? { portal } : {}),
    ...extra,
  };
}

// ───────────────────────────── Écriture ─────────────────────────────
function header(k, body) {
  const h = { title: text(body.title, 190, 'Objet'), notes: text(body.notes, 5000, 'Notes') };
  if (k.name === 'quotes') {
    h.issue_date = dayOrNull(body.issue_date, 'Date du devis');
    h.valid_until = dayOrNull(body.valid_until, 'Fin de validité');
    if (h.issue_date && h.valid_until && h.valid_until < h.issue_date) throw new HttpError(422, 'La fin de validité précède la date du devis.');
    h.retention_pct = pctOrZero(body.retention_pct, 'Retenue de garantie', RETENTION_MAX);
  } else {
    h.due_date = dayOrNull(body.due_date, 'Échéance');
    h.retention_pct = pctOrZero(body.retention_pct, 'Retenue de garantie', RETENTION_MAX);
    h.retention_due = h.retention_pct > 0 ? dayOrNull(body.retention_due, 'Date d’exigibilité de la retenue') : null;
  }
  return h;
}

/** Insère un document brouillon et ses lignes. Utilisé par la création, la duplication, la facturation d'un devis et l'avoir. */
async function insertDoc(conn, k, user, contactId, fields, lines) {
  const contact = await db.one('SELECT id, team_id FROM contacts WHERE id = ? AND deleted_at IS NULL', [contactId], conn);
  if (!contact) throw new HttpError(422, 'Fiche client introuvable.');
  const axis = await axisOf(k, conn);
  const row = {
    contact_id: contactId, ...fields, [k.statusCol]: statuses.initialOf(axis),
    owner_id: user.id, team_id: contact.team_id || user.team_id || null, created_by: user.id,
  };
  if (k.name === 'quotes') {
    const day = await today(conn);
    row.issue_date = row.issue_date || day;
    row.valid_until = row.valid_until || addDays(row.issue_date, Number(await settings.get('sales.quote_validity_days')) || 30);
    if (!row.number) row.number = await nextNumber(conn, 'quote', 'DEV', day); // un avenant arrive avec son numéro
  }
  const res = await db.q(`INSERT INTO \`${k.name}\` SET ?`, [row], conn);
  await entities.logStatus(conn, k.name, res.insertId, axis.id, null, row[k.statusCol], user.id);
  await writeLines(conn, k, res.insertId, lines.map((l, i) => ({ ...l, position: i })));
  return res.insertId;
}

/** Copie de lignes vers un nouveau document ; une ligne de déduction d'acompte redevient une ligne ordinaire. */
const copyLines = (lines) => lines.map(({ id, deposit_of_id, quote_line_id, progress_pct, ...l }) => l);

// ───────────────────────────── Actions ─────────────────────────────
const wrongState = (what) => new HttpError(409, `Action impossible : ${what}.`);

const QUOTE_ACTIONS = {
  async send({ conn, k, doc, code, user, ctx }) {
    need(user, 'quotes.write');
    if (code !== 'brouillon') throw wrongState('le devis n’est pas en brouillon');
    const lines = await readLines(k, doc.id, conn);
    if (!lines.length) throw new HttpError(422, 'Ajoutez au moins une ligne avant d’envoyer le devis.');
    const issue = doc.issue_date || (await today(conn));
    const until = doc.valid_until || addDays(issue, Number(await settings.get('sales.quote_validity_days')) || 30);
    await db.q('UPDATE quotes SET snapshot = ?, issue_date = ?, valid_until = ? WHERE id = ?', [JSON.stringify(await freeze(k, doc, conn)), issue, until, doc.id], conn);
    await setStatus(conn, k, doc, 'envoye', user);
    if (await settings.flag('sales.auto_etape')) await entities.moveContactStatus(conn, ctx, doc.contact_id, 'etape', 'devis', ['prospect'], 'devis envoyé');
    return { summary: `${docName(k, doc)} marqué comme envoyé` };
  },
  async accept({ conn, k, doc, code, user }) {
    need(user, 'quotes.write');
    if (code !== 'envoye') throw wrongState('le devis n’est pas « envoyé »');
    if (doc.parent_id) {
      const parent = await db.one('SELECT q.id, s.code FROM quotes q JOIN statuses s ON s.id = q.status_devis_id WHERE q.id = ? AND q.deleted_at IS NULL FOR UPDATE', [doc.parent_id], conn);
      if (!parent || parent.code !== 'accepte') throw new HttpError(409, 'Le devis d’origine n’est plus « accepté » : l’avenant ne peut pas s’y ajouter.');
      if (await classicInvoice(conn, parent.id)) throw new HttpError(409, 'Le devis d’origine a déjà sa facture : supprimez-la si elle est en brouillon, ou établissez un nouveau devis pour ces travaux.');
    }
    await db.q('UPDATE quotes SET accepted_at = NOW() WHERE id = ?', [doc.id], conn);
    await setStatus(conn, k, doc, 'accepte', user);
    return { summary: `${docName(k, doc)} accepté par le client` };
  },
  async refuse({ conn, k, doc, code, user }) {
    need(user, 'quotes.write');
    if (code !== 'envoye') throw wrongState('le devis n’est pas « envoyé »');
    await setStatus(conn, k, doc, 'refuse', user);
    return { summary: `${docName(k, doc)} refusé par le client` };
  },
  async reopen({ conn, k, doc, code, user }) {
    need(user, 'quotes.write');
    if (!['envoye', 'refuse', 'accepte'].includes(code)) throw wrongState('le devis est déjà en brouillon');
    const used = await db.one('SELECT COUNT(*) AS n FROM invoices WHERE quote_id = ? AND deleted_at IS NULL', [doc.id], conn);
    if (used.n) throw new HttpError(409, 'Ce devis a déjà donné lieu à une facture : dupliquez-le pour en faire une nouvelle version.');
    if (doc.parent_id && code === 'accepte') {
      const billed = await db.one(
        'SELECT COUNT(*) AS n FROM invoice_lines il JOIN quote_lines ql ON ql.id = il.quote_line_id JOIN invoices i ON i.id = il.invoice_id WHERE ql.quote_id = ? AND i.deleted_at IS NULL',
        [doc.id], conn
      );
      if (billed.n || (await classicInvoice(conn, doc.parent_id))) throw new HttpError(409, 'Cet avenant est déjà entré dans une facture : corrigez-le par un nouvel avenant.');
    }
    if (!doc.parent_id) {
      const kids = await db.one('SELECT COUNT(*) AS n FROM quotes WHERE parent_id = ? AND deleted_at IS NULL', [doc.id], conn);
      if (kids.n) throw new HttpError(409, 'Ce devis a des avenants : supprimez-les d’abord, ou modifiez le marché par un nouvel avenant.');
    }
    await db.q('UPDATE quotes SET snapshot = NULL, accepted_at = NULL, signed_at = NULL, signed_name = NULL, signed_ip = NULL, signature = NULL WHERE id = ?', [doc.id], conn);
    await setStatus(conn, k, doc, 'brouillon', user);
    return { summary: `${docName(k, doc)} rouvert (retour en brouillon)` };
  },
  async duplicate({ conn, k, doc, user }) {
    need(user, 'quotes.write');
    const id = await insertDoc(conn, k, user, doc.contact_id, { title: doc.title, notes: doc.notes }, copyLines(await readLines(k, doc.id, conn)));
    return { summary: `${docName(k, doc)} dupliqué`, goto: { kind: 'quotes', id } };
  },
  async invoice({ conn, k, doc, code, user }) {
    need(user, 'invoices.write');
    if (code !== 'accepte') throw wrongState('seul un devis accepté se facture');
    const existing = await db.one(
      `SELECT i.id, i.situation_no FROM invoices i LEFT JOIN statuses s ON s.id = i.status_facture_id
        WHERE i.quote_id = ? AND i.kind = 'invoice' AND i.is_deposit = 0 AND i.deleted_at IS NULL AND (s.code IS NULL OR s.code <> 'annulee') ORDER BY i.situation_no IS NULL DESC LIMIT 1`,
      [doc.id], conn
    );
    if (existing) throw new HttpError(409, existing.situation_no ? 'Ce devis est facturé à l’avancement : continuez avec une facture de situation, jusqu’à 100 %.' : 'Ce devis a déjà une facture.', { goto: { kind: 'invoices', id: existing.id } });
    const pending = await db.one("SELECT id FROM invoices WHERE quote_id = ? AND is_deposit = 1 AND number IS NULL AND deleted_at IS NULL LIMIT 1", [doc.id], conn);
    if (pending) {
      throw new HttpError(409, 'Une facture d’acompte est encore en brouillon : émettez-la ou supprimez-la avant de créer la facture de solde.', { goto: { kind: 'invoices', id: pending.id } });
    }
    // La facture reprend tout le marché : le devis et ses avenants acceptés.
    const market = (await marketLines(conn, doc.id)).map(({ amendment_no, ...l }) => (amendment_no ? { ...l, description: [`Avenant n° ${amendment_no}`, l.description].filter(Boolean).join(' — ') } : l));
    const id = await insertDoc(conn, KINDS.invoices, user, doc.contact_id, { kind: 'invoice', quote_id: doc.id, title: doc.title, retention_pct: doc.retention_pct }, copyLines(market));
    return { summary: `Facture préparée à partir du devis ${doc.number}`, goto: { kind: 'invoices', id } };
  },
};

/** Avenant : un devis complémentaire (plus-value ou moins-value) rattaché à un devis accepté. */
QUOTE_ACTIONS.amend = async ({ conn, k, doc, code, user }) => {
  need(user, 'quotes.write');
  if (code !== 'accepte') throw wrongState('un avenant se crée sur un devis accepté');
  if (await classicInvoice(conn, doc.id)) throw new HttpError(409, 'Ce devis a déjà sa facture : établissez un nouveau devis pour les travaux supplémentaires.');
  const last = await db.one('SELECT COALESCE(MAX(amendment_no), 0) AS n FROM quotes WHERE parent_id = ?', [doc.id], conn); // supprimés compris : un numéro ne resert pas
  const no = last.n + 1;
  const id = await insertDoc(conn, k, user, doc.contact_id, {
    parent_id: doc.id, amendment_no: no, number: `${doc.number}-A${no}`, title: `Avenant n° ${no}${doc.title ? ` — ${doc.title}` : ''}`.slice(0, 190),
  }, []);
  return { summary: `Avenant n° ${no} préparé sur le devis ${doc.number}`, goto: { kind: 'quotes', id } };
};

/** Facture d'acompte sur un devis accepté : un pourcentage du devis, ou un montant TTC. */
QUOTE_ACTIONS.deposit = async ({ conn, k, doc, code, user, body }) => {
  need(user, 'invoices.write');
  if (code !== 'accepte') throw wrongState('un acompte se facture sur un devis accepté');
  const active = await db.q(
    `SELECT i.id, i.is_deposit, i.situation_no, i.total_ttc_cents FROM invoices i LEFT JOIN statuses s ON s.id = i.status_facture_id
      WHERE i.quote_id = ? AND i.kind = 'invoice' AND i.deleted_at IS NULL AND (s.code IS NULL OR s.code <> 'annulee') FOR UPDATE`,
    [doc.id], conn
  );
  const final = active.find((i) => !i.is_deposit);
  if (final) throw new HttpError(409, final.situation_no ? 'Ce devis est déjà facturé à l’avancement : il n’est plus possible d’y ajouter un acompte.' : 'La facture de ce devis existe déjà : il n’est plus possible d’y ajouter un acompte.', { goto: { kind: 'invoices', id: final.id } });
  const market = money.totals(await marketLines(conn, doc.id)); // l'acompte porte sur le marché, avenants acceptés compris
  const room = market.ttc - active.reduce((s, i) => s + Number(i.total_ttc_cents), 0);

  const byAmount = body.amount_cents != null && body.amount_cents !== '';
  const percent = Math.round(Number(body.percent) * 100) / 100;
  const amount = Number(body.amount_cents);
  if (byAmount ? !Number.isInteger(amount) || amount <= 0 : !Number.isFinite(percent) || percent <= 0 || percent >= 100) {
    throw new HttpError(422, byAmount ? 'Montant de l’acompte invalide.' : 'Pourcentage de l’acompte invalide (entre 0 et 100).');
  }
  const dep = money.depositLines(market, byAmount ? { amount } : { percent });
  if (!dep.rows.length || dep.ttc <= 0) throw new HttpError(422, 'Acompte trop faible : son montant serait nul.');
  if (dep.ttc >= room) {
    throw new HttpError(422, `L’acompte (${money.fmtEuro(dep.ttc)}) doit rester inférieur à ce qui reste à facturer sur ce devis (${money.fmtEuro(room)}).`);
  }
  const what = byAmount ? `Acompte sur le devis ${doc.number}` : `Acompte de ${String(percent).replace('.', ',')} % sur le devis ${doc.number}`;
  const id = await insertDoc(
    conn, KINDS.invoices, user, doc.contact_id,
    { kind: 'invoice', is_deposit: 1, quote_id: doc.id, title: what },
    dep.rows.map((r) => ({
      product_id: null, label: what, description: doc.title || null, quantity: 1, unit: null,
      unit_price_cents: r.base, discount_pct: 0, vat_rate: r.rate, total_ht_cents: r.base,
    }))
  );
  return { summary: `Facture d’acompte préparée sur le devis ${doc.number} (${money.fmtEuro(dep.ttc)} TTC)`, goto: { kind: 'invoices', id } };
};

/**
 * Facture de situation : `body.progress` donne l'avancement cumulé voulu par ligne du devis ({ idLigne: pourcentage }).
 * Une ligne absente garde son avancement. On facture, pour chaque ligne, cumul arrondi − déjà facturé.
 */
QUOTE_ACTIONS.situation = async ({ conn, k, doc, code, user, body }) => {
  need(user, 'invoices.write');
  if (code !== 'accepte') throw wrongState('une situation se facture sur un devis accepté');
  const active = await db.q(
    `SELECT i.id, i.number, i.is_deposit, i.situation_no FROM invoices i LEFT JOIN statuses s ON s.id = i.status_facture_id
      WHERE i.quote_id = ? AND i.kind = 'invoice' AND i.deleted_at IS NULL AND (s.code IS NULL OR s.code <> 'annulee') FOR UPDATE`,
    [doc.id], conn
  );
  const final = active.find((i) => !i.is_deposit && !i.situation_no);
  if (final) throw new HttpError(409, 'La facture de ce devis existe déjà.', { goto: { kind: 'invoices', id: final.id } });
  const draft = active.find((i) => !i.number);
  if (draft) {
    throw new HttpError(409, `Une facture ${draft.is_deposit ? 'd’acompte' : 'de situation'} est encore en brouillon sur ce devis : émettez-la ou supprimez-la d’abord.`, { goto: { kind: 'invoices', id: draft.id } });
  }

  const qlines = await marketLines(conn, doc.id); // le devis et ses avenants acceptés
  const prev = await progressOf(conn, doc.id);
  const asked = body.progress && typeof body.progress === 'object' ? body.progress : {};
  const rows = [];
  const quoteBase = new Map(); // base HT du devis par taux
  const cumulBase = new Map(); // base HT facturée en cumulé, après cette situation, par taux
  for (const l of qlines) {
    const before = prev.get(l.id) || { pct: 0, ht: 0 };
    const raw = asked[l.id];
    const pct = raw == null || raw === '' ? before.pct : Math.round(Number(raw) * 100) / 100;
    if (!Number.isFinite(pct) || pct < before.pct || pct > 100) {
      throw new HttpError(422, `« ${l.label} » : l’avancement doit être compris entre ${String(before.pct).replace('.', ',')} % (déjà facturé) et 100 %.`);
    }
    const cumul = Number(money.roundDiv(BigInt(l.total_ht_cents) * BigInt(Math.round(pct * 100)), 10000n));
    quoteBase.set(l.vat_rate, (quoteBase.get(l.vat_rate) || 0) + l.total_ht_cents);
    cumulBase.set(l.vat_rate, (cumulBase.get(l.vat_rate) || 0) + cumul);
    if (pct > before.pct) {
      const fr = (n) => String(n).replace('.', ',');
      rows.push({
        product_id: l.product_id, label: l.label, quantity: 1, unit: null, discount_pct: 0, vat_rate: l.vat_rate,
        description: `${l.amendment_no ? `Avenant n° ${l.amendment_no} — ` : ''}Avancement cumulé : ${fr(pct)} % de ${money.fmtEuro(l.total_ht_cents)} HT${before.pct ? ` (situation précédente : ${fr(before.pct)} %)` : ''}`,
        unit_price_cents: cumul - before.ht, total_ht_cents: cumul - before.ht, quote_line_id: l.id, progress_pct: pct,
      });
    }
  }
  if (!rows.length) throw new HttpError(422, 'Indiquez, sur au moins une ligne, un avancement supérieur à celui déjà facturé.');

  // Acomptes : déduits au prorata de l'avancement, par acompte et par taux (cumul arrondi − déjà déduit).
  for (const d of active.filter((i) => i.is_deposit)) {
    for (const r of await netByRate(conn, d.id)) {
      const base = quoteBase.get(r.rate) || 0;
      if (base <= 0) continue;
      const cumul = Number(money.roundDiv(BigInt(r.base) * BigInt(cumulBase.get(r.rate) || 0), BigInt(base)));
      const already = await db.one(`SELECT COALESCE(SUM(-l.total_ht_cents), 0) AS s ${ACTIVE_SITUATIONS} AND l.deposit_of_id = ? AND l.vat_rate = ?`, [doc.id, d.id, r.rate], conn);
      const delta = Math.min(cumul, r.base) - Number(already.s);
      if (delta > 0) {
        rows.push({
          product_id: null, label: `Acompte déjà facturé (facture ${d.number}), déduit au prorata de l’avancement`, description: null, quantity: 1, unit: null,
          discount_pct: 0, vat_rate: r.rate, unit_price_cents: -delta, total_ht_cents: -delta, deposit_of_id: d.id,
        });
      }
    }
  }

  const last = await db.one('SELECT COALESCE(MAX(situation_no), 0) AS n FROM invoices WHERE quote_id = ? AND number IS NOT NULL', [doc.id], conn);
  const no = last.n + 1;
  const id = await insertDoc(conn, KINDS.invoices, user, doc.contact_id, { kind: 'invoice', situation_no: no, quote_id: doc.id, retention_pct: doc.retention_pct, title: `Situation n° ${no} — ${doc.title || `devis ${doc.number}`}`.slice(0, 190) }, rows);
  return { summary: `Facture de situation n° ${no} préparée sur le devis ${doc.number}`, goto: { kind: 'invoices', id } };
};

const INVOICE_ACTIONS = {
  async emit({ conn, k, doc, user, ctx }) {
    need(user, 'invoices.emit');
    if (doc.number) throw wrongState('ce document est déjà émis');
    const { lines, totals } = await retotal(conn, k, doc.id); // les acomptes déduits sont ceux du moment de l'émission
    if (!lines.some((l) => !l.deposit_of_id)) throw new HttpError(422, 'Ajoutez au moins une ligne avant d’émettre.');
    if (totals.ttc <= 0) throw new HttpError(422, 'Le total doit être supérieur à zéro.');
    doc.total_ttc_cents = totals.ttc;
    const snap = await freeze(k, doc, conn);
    if (!snap.seller.name || !snap.seller.address) {
      throw new HttpError(422, 'Renseignez d’abord la raison sociale et l’adresse de l’entreprise (Administration → Réglages) : elles sont obligatoires sur une facture.');
    }
    const credit = doc.kind === 'credit';
    let origin = null;
    if (credit) {
      // On verrouille la facture d'origine : deux avoirs émis en même temps ne peuvent pas la dépasser à eux deux.
      origin = await db.one('SELECT * FROM invoices WHERE id = ? FOR UPDATE', [doc.credit_of_id], conn);
      const done = await db.one(
        "SELECT COALESCE(SUM(total_ttc_cents), 0) AS s FROM invoices WHERE credit_of_id = ? AND kind = 'credit' AND number IS NOT NULL AND deleted_at IS NULL",
        [origin.id], conn
      );
      const after = Number(done.s) + doc.total_ttc_cents;
      if (after > Number(origin.total_ttc_cents)) {
        throw new HttpError(422, `Le total des avoirs (${money.fmtEuro(after)}) dépasserait le montant de la facture ${origin.number} (${money.fmtEuro(origin.total_ttc_cents)}).`);
      }
    }
    const day = await today(conn);
    const number = await nextNumber(conn, credit ? 'credit' : 'invoice', credit ? 'AVO' : 'FAC', day);
    const terms = Number(await settings.get('sales.payment_terms_days')) || 0;
    const due = credit ? null : doc.due_date && doc.due_date >= day ? doc.due_date : addDays(day, terms);
    // Retenue de garantie : exigible à la date saisie, sinon un an après l'émission (à ajuster à la réception des travaux).
    const held = Number((await db.one('SELECT retention_cents FROM invoices WHERE id = ?', [doc.id], conn)).retention_cents);
    const retentionDue = held > 0 ? (doc.retention_due && doc.retention_due > day ? doc.retention_due : addYear(day)) : null;
    await db.q('UPDATE invoices SET number = ?, issue_date = ?, due_date = ?, retention_due = ?, snapshot = ? WHERE id = ?', [number, day, due, retentionDue, JSON.stringify(snap), doc.id], conn);
    await setStatus(conn, k, doc, credit ? 'avoir' : 'emise', user); // un avoir n'est pas « à payer »
    const state = await refreshBalance(conn, credit ? origin.id : doc.id, user);
    if (!credit && !doc.is_deposit && (await settings.flag('sales.auto_etape'))) {
      await entities.moveContactStatus(conn, ctx, doc.contact_id, 'etape', 'facture', ['prospect', 'devis'], 'facture émise');
    }
    const tail = { annulee: ' — facture annulée', payee: ' — facture soldée' }[state] || '';
    return {
      summary: credit
        ? `Avoir ${number} émis sur la facture ${origin.number} (${money.fmtEuro(doc.total_ttc_cents)} TTC)${tail}`
        : `${doc.is_deposit ? 'Facture d’acompte' : doc.situation_no ? `Facture de situation n° ${doc.situation_no}` : 'Facture'} ${number} émise (${money.fmtEuro(doc.total_ttc_cents)} TTC)`,
    };
  },
  async pay({ conn, k, doc, code, user, body }) {
    need(user, 'invoices.emit');
    if (doc.kind !== 'invoice' || !['emise', 'partielle', 'retenue'].includes(code)) throw wrongState('cette facture n’attend pas de règlement');
    const amount = Number(body.amount_cents);
    if (!Number.isInteger(amount) || amount <= 0) throw new HttpError(422, 'Montant du règlement invalide.');
    if (amount > doc.balance_cents) throw new HttpError(422, `Le règlement (${money.fmtEuro(amount)}) dépasse le reste dû (${money.fmtEuro(doc.balance_cents)}).`);
    const day = await today(conn);
    const date = dayOrNull(body.date, 'Date du règlement') || day;
    if (date > day) throw new HttpError(422, 'La date du règlement ne peut pas être dans le futur.');
    if (date < doc.issue_date) throw new HttpError(422, 'La date du règlement précède la date de la facture.');
    const method = String(body.method || 'virement');
    if (!Object.hasOwn(METHODS, method)) throw new HttpError(422, 'Mode de règlement inconnu.');
    await db.q('INSERT INTO payments (invoice_id, paid_on, amount_cents, method, reference, created_by) VALUES (?,?,?,?,?,?)', [
      doc.id, date, amount, method, text(body.reference, 120, 'Référence'), user.id,
    ], conn);
    const state = await refreshBalance(conn, doc.id, user);
    return {
      summary: `Règlement de ${money.fmtEuro(amount)} (${METHODS[method]}, ${frDay(date)}) — ${docName(k, doc)}${state === 'payee' ? ' : soldée' : `, reste dû ${money.fmtEuro(doc.balance_cents - amount)}`}`,
    };
  },
  /** Date d'exigibilité de la retenue de garantie (en principe un an après la réception des travaux). */
  async retention_date({ conn, k, doc, code, user, body }) {
    need(user, 'invoices.emit');
    if (!doc.number || !(doc.retention_cents > 0) || !['emise', 'partielle', 'retenue'].includes(code)) throw wrongState('cette facture n’a pas de retenue de garantie en attente');
    const date = dayOrNull(body.date, 'Date d’exigibilité de la retenue');
    if (!date) throw new HttpError(422, 'Indiquez la date d’exigibilité de la retenue.');
    if (date < doc.issue_date) throw new HttpError(422, 'Cette date précède la date de la facture.');
    await db.q('UPDATE invoices SET retention_due = ? WHERE id = ?', [date, doc.id], conn);
    return { summary: `Retenue de garantie de ${money.fmtEuro(doc.retention_cents)} exigible le ${frDay(date)} — ${docName(k, doc)}` };
  },
  async unpay({ conn, k, doc, user, body }) {
    need(user, 'invoices.emit');
    const payment = await db.one('SELECT id, amount_cents, paid_on FROM payments WHERE id = ? AND invoice_id = ?', [Number(body.payment_id) || 0, doc.id], conn);
    if (!payment) throw new HttpError(404, 'Règlement introuvable.');
    await db.q('DELETE FROM payments WHERE id = ?', [payment.id], conn);
    await refreshBalance(conn, doc.id, user);
    return { summary: `Règlement de ${money.fmtEuro(payment.amount_cents)} du ${frDay(payment.paid_on)} supprimé — ${docName(k, doc)}` };
  },
  async credit({ conn, k, doc, code, user }) {
    need(user, 'invoices.write');
    if (doc.kind !== 'invoice' || !['emise', 'partielle', 'retenue', 'payee'].includes(code)) throw wrongState('un avoir se crée sur une facture émise');
    const draft = await db.one("SELECT id FROM invoices WHERE credit_of_id = ? AND kind = 'credit' AND number IS NULL AND deleted_at IS NULL LIMIT 1", [doc.id], conn);
    if (draft) throw new HttpError(409, 'Un avoir est déjà en préparation pour cette facture.', { goto: { kind: 'invoices', id: draft.id } });
    const id = await insertDoc(
      conn, k, user, doc.contact_id,
      { kind: 'credit', credit_of_id: doc.id, quote_id: doc.quote_id, title: `Avoir sur la facture ${doc.number}` },
      copyLines(await readLines(k, doc.id, conn))
    );
    return { summary: `Avoir préparé sur la facture ${doc.number}`, goto: { kind: 'invoices', id } };
  },
};

// ───────────────────────────── Synthèses ─────────────────────────────
/** Chiffres du tableau de bord, dans le périmètre de l'utilisateur. */
async function summary(user) {
  if (!rbac.can(user, 'sales.read')) return null;
  const wq = engine.buildWhere(entities.get('quotes'), user);
  const wi = engine.buildWhere(entities.get('invoices'), user);
  const [quotes, unpaid, retention, month] = await Promise.all([
    db.one(
      `SELECT COUNT(*) AS n, COALESCE(SUM(t.total_ttc_cents), 0) AS ttc FROM quotes t JOIN statuses s ON s.id = t.status_devis_id AND s.code = 'envoye' ${wq.sql}`,
      wq.args
    ),
    db.one(
      `SELECT COUNT(*) AS n, COALESCE(SUM(t.balance_cents - LEAST(t.retention_cents, t.balance_cents)), 0) AS ttc, COALESCE(SUM(t.due_date < CURDATE()), 0) AS late
         FROM invoices t JOIN statuses s ON s.id = t.status_facture_id AND s.code IN ('emise', 'partielle') ${wi.sql} AND t.kind = 'invoice'`,
      wi.args
    ),
    // Retenues de garantie encore à encaisser, suivies à part : elles ne sont pas « en retard » avant leur date.
    db.one(
      `SELECT COUNT(*) AS n, COALESCE(SUM(LEAST(t.retention_cents, t.balance_cents)), 0) AS ttc, COALESCE(SUM(t.retention_due <= CURDATE()), 0) AS due
         FROM invoices t JOIN statuses s ON s.id = t.status_facture_id AND s.code IN ('emise', 'partielle', 'retenue') ${wi.sql}
          AND t.kind = 'invoice' AND t.retention_cents > 0 AND t.balance_cents > 0`,
      wi.args
    ),
    db.one(
      `SELECT COALESCE(SUM(IF(t.kind = 'credit', -1, 1) * t.total_ht_cents), 0) AS ht FROM invoices t ${wi.sql}
          AND t.number IS NOT NULL AND t.issue_date >= DATE_FORMAT(CURDATE(), '%Y-%m-01')`,
      wi.args
    ),
  ]);
  return {
    quotes: { n: quotes.n, ttc: Number(quotes.ttc) },
    unpaid: { n: unpaid.n, ttc: Number(unpaid.ttc), late: Number(unpaid.late) },
    retention: { n: retention.n, ttc: Number(retention.ttc), due: Number(retention.due) },
    month_ht: Number(month.ht),
  };
}

/** Devis et factures d'une fiche (onglet de la fiche). */
async function forContact(user, contactId) {
  const run = (k, extraCols) => {
    const w = engine.buildWhere(entities.get(k.name), user);
    return db.q(
      `SELECT t.id, t.number, t.title, t.issue_date, t.total_ht_cents, t.total_ttc_cents${extraCols},
              s.code AS status_code, s.label AS status_label, s.color AS status_color
         FROM \`${k.name}\` t LEFT JOIN statuses s ON s.id = t.\`${k.statusCol}\` ${w.sql} AND t.contact_id = ? ORDER BY t.id DESC LIMIT 200`,
      [...w.args, contactId]
    );
  };
  const [quotes, invoices] = await Promise.all([run(KINDS.quotes, ', t.valid_until, t.parent_id, t.amendment_no'), run(KINDS.invoices, ', t.kind, t.is_deposit, t.situation_no, t.balance_cents, t.retention_cents, t.due_date, t.paid_at')]);
  return { quotes, invoices };
}

// ───────────────────────────── Routes ─────────────────────────────
function router() {
  const r = express.Router();

  r.get('/sales/contact/:id', rbac.requirePerm('sales.read'), async (req, res) => {
    const id = idOf(req);
    if (!rbac.can(req.user, 'contacts.read') || !(await engine.getOne(entities.get('contacts'), req.user, id))) throw new HttpError(404, 'Fiche introuvable.');
    res.json(await forContact(req.user, id));
  });

  r.get('/sales/:kind/:id', async (req, res) => {
    res.json(await detail(kindOf(req), req.user, idOf(req)));
  });

  r.get('/sales/:kind/:id/pdf', async (req, res) => {
    const k = kindOf(req);
    const d = await detail(k, req.user, idOf(req));
    const name = `${(d.doc.number || `${k.name === 'quotes' ? 'devis' : d.doc.kind === 'credit' ? 'avoir' : d.doc.is_deposit ? 'acompte' : d.doc.situation_no ? 'situation' : 'facture'}-brouillon-${d.doc.id}`).replace(/[^\w-]/g, '_')}.pdf`;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${name}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    pdf.render(d, res);
  });

  // Création : un devis, ou une facture directe (sans devis).
  r.post('/sales/:kind', async (req, res) => {
    const k = kindOf(req);
    need(req.user, 'sales.read');
    need(req.user, k.write);
    const contactId = Number(req.body.contact_id);
    if (!rbac.can(req.user, 'contacts.read') || !Number.isInteger(contactId) || !(await engine.getOne(entities.get('contacts'), req.user, contactId))) {
      throw new HttpError(422, 'Choisissez la fiche du client.');
    }
    const fields = header(k, req.body);
    if (k.name === 'invoices') fields.kind = 'invoice';
    const id = await db.tx(async (conn) => insertDoc(conn, k, req.user, contactId, fields, await parseLines(req.body.lines || [], conn)));
    const d = await detail(k, req.user, id);
    await journal.log({ req, action: 'create', entity: k.name, entityId: id, summary: `Création — ${docName(k, d.doc)} pour ${d.contact.label}` });
    res.status(201).json(d);
  });

  // Modification : en-tête et lignes sont remplacés ensemble, dans une seule transaction.
  r.put('/sales/:kind/:id', async (req, res) => {
    const k = kindOf(req);
    const id = idOf(req);
    need(req.user, k.write);
    const out = await db.tx(async (conn) => {
      const doc = await load(k, req.user, id, conn, true);
      if (!(await isDraft(k, doc, conn))) {
        throw new HttpError(409, k.name === 'quotes' ? 'Ce devis n’est plus en brouillon : rouvrez-le pour le modifier.' : 'Un document émis ne se modifie plus : corrigez-le par un avoir.');
      }
      const fields = header(k, req.body);
      if (k.name === 'quotes' && !fields.issue_date) fields.issue_date = doc.issue_date;
      // La retenue se règle sur le devis d'origine ; elle ne s'applique ni à un avenant, ni à un acompte, ni à un avoir.
      if (doc.parent_id || doc.is_deposit || doc.kind === 'credit') Object.assign(fields, { retention_pct: 0 }, k.name === 'invoices' ? { retention_due: null } : {});
      await db.q(`UPDATE \`${k.name}\` SET ? WHERE id = ?`, [fields, id], conn);
      // Les lignes d'une situation découlent de l'avancement saisi : seul l'en-tête se modifie.
      const totals = doc.situation_no ? (await retotal(conn, k, id)).totals : await writeLines(conn, k, id, await parseLines(req.body.lines, conn));
      return { doc, totals };
    });
    await journal.log({
      req, action: 'update', entity: k.name, entityId: id,
      summary: `Modification — ${docName(k, out.doc)} (total ${money.fmtEuro(out.totals.ttc)} TTC)`,
      diff: out.doc.total_ttc_cents !== out.totals.ttc
        ? [{ field: 'total_ttc_cents', label: 'Total TTC', from: money.fmtEuro(out.doc.total_ttc_cents), to: money.fmtEuro(out.totals.ttc) }]
        : null,
    });
    res.json(await detail(k, req.user, id));
  });

  r.post('/sales/:kind/:id/action', async (req, res) => {
    const k = kindOf(req);
    const id = idOf(req);
    const table = k.name === 'quotes' ? QUOTE_ACTIONS : INVOICE_ACTIONS;
    const name = String(req.body.action || '');
    if (!Object.hasOwn(table, name)) throw new HttpError(400, 'Action inconnue.');
    const ctx = { user: req.user, req, afterCommit: [] };
    const out = await db.tx(async (conn) => {
      const doc = await load(k, req.user, id, conn, true);
      if (doc.parent_id && ['invoice', 'deposit', 'situation', 'amend'].includes(name)) {
        throw new HttpError(409, 'Un avenant se facture avec son devis d’origine : ouvrez ce devis.', { goto: { kind: 'quotes', id: doc.parent_id } });
      }
      return table[name]({ conn, k, doc, code: await codeOf(k, doc, conn), user: req.user, body: req.body, ctx });
    });
    for (const fn of ctx.afterCommit) await fn();
    await journal.log({ req, action: 'update', entity: k.name, entityId: id, summary: out.summary });
    const target = out.goto || { kind: k.name, id };
    res.json({ goto: out.goto || null, ...(await detail(KINDS[target.kind], req.user, target.id)) });
  });

  return r;
}

module.exports = { router, summary, forContact, detail, docName, KINDS, METHODS, QUOTE_ACTIONS, load, codeOf, freeze, nextNumber, addDays };
