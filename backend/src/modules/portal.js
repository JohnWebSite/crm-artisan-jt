// Espace client : un lien secret par devis. Le client y lit son devis, le signe (ou le refuse) et suit ses factures.
// Aucune session : le jeton du lien (256 bits aléatoires) tient lieu d'accès, et ne donne accès qu'à ce devis.
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const { HttpError } = require('../core/http');
const journal = require('../core/journal');
const money = require('../core/money');
const rbac = require('../core/rbac');
const settings = require('../core/settings');
const sales = require('./sales');
const pdf = require('./salesPdf');

const K = sales.KINDS.quotes;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const MAX_POINTS = 4000;

/** Acteur technique : lit et accepte le devis au nom de son responsable, sans périmètre. */
const actor = (doc) => ({ id: doc.owner_id || doc.created_by || null, scope: 'all', team_id: null, perms: new Set(['sales.read', 'quotes.write']) });
const READER = { id: null, scope: 'all', team_id: null, perms: new Set(['sales.read']) };

// Limitation simple en mémoire, par adresse : suffisante pour un processus unique.
const hits = new Map();
function limit(name, max, windowMs) {
  return (req, res, next) => {
    const key = `${name}:${req.ip}`;
    const now = Date.now();
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= max) return next(new HttpError(429, 'Trop de demandes. Réessayez dans quelques minutes.'));
    list.push(now);
    hits.set(key, list);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    next();
  };
}

/** Tracé de signature : liste de traits, chacun une liste de points [x, y] entiers (x de 0 à 1000, y de 0 à 300). */
function parseStrokes(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > 200) throw new HttpError(422, 'Signez dans le cadre avant de valider.');
  let points = 0;
  const strokes = raw.map((stroke) => {
    if (!Array.isArray(stroke)) throw new HttpError(422, 'Signature illisible.');
    return stroke.map((p) => {
      const x = Math.round(Number(p && p[0]));
      const y = Math.round(Number(p && p[1]));
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1000 || y < 0 || y > 300) throw new HttpError(422, 'Signature illisible.');
      points++;
      return [x, y];
    });
  }).filter((s) => s.length >= 2);
  if (points > MAX_POINTS) throw new HttpError(422, 'Signature trop longue : effacez et recommencez.');
  // Un simple point ou un trait minuscule n'est pas une signature.
  const length = strokes.reduce((sum, s) => sum + s.slice(1).reduce((d, p, i) => d + Math.hypot(p[0] - s[i][0], p[1] - s[i][1]), 0), 0);
  if (length < 150) throw new HttpError(422, 'Signez dans le cadre avant de valider.');
  return strokes;
}

async function byToken(token, conn, lock = false) {
  if (!TOKEN.test(String(token || '')) || !(await settings.flag('portal.enabled'))) throw new HttpError(404, 'Ce lien n’est pas valable.');
  const row = await db.one(`SELECT id FROM quotes WHERE public_token = ? AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`, [token], conn);
  if (!row) throw new HttpError(404, 'Ce lien n’est pas valable.');
  return row.id;
}

/** Ce que voit le client : rien d'interne (ni responsable, ni notes privées, ni identifiants de fiche). */
async function view(token) {
  const id = await byToken(token);
  const d = await sales.detail(K, READER, id);
  const code = d.status ? d.status.code : null;
  if (code === 'brouillon') throw new HttpError(409, 'Ce devis est en cours de modification. Un nouveau lien vous sera transmis.');
  const today = String((await db.one("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS d")).d);
  const expired = code === 'envoye' && !!d.doc.valid_until && String(d.doc.valid_until).slice(0, 10) < today;
  const pct = Number(await settings.get('portal.deposit_pct')) || 0;
  const invoices = (d.links.invoices || []).filter((i) => i.number && i.status_code !== 'annulee').map((i) => ({
    id: i.id, number: i.number, kind: i.kind, label: i.kind === 'credit' ? 'Avoir' : i.is_deposit ? 'Facture d’acompte' : i.situation_no ? `Situation n° ${i.situation_no}` : 'Facture',
    issue_date: i.issue_date, total_ttc_cents: Number(i.total_ttc_cents), balance_cents: Number(i.balance_cents || 0), status_label: i.status_label, status_color: i.status_color,
  }));
  const s = d.parties.seller;
  const c = d.parties.client;
  return {
    seller: { name: s.name, address: s.address, phone: s.phone, email: s.email },
    client: { name: c.name, attention: c.attention, address: c.address, zip: c.zip, city: c.city },
    doc: { number: d.doc.number, title: d.doc.title, issue_date: d.doc.issue_date, valid_until: d.doc.valid_until, notes: d.doc.notes, amendment: d.amendment || null, retention_pct: Number(d.doc.retention_pct) || 0 },
    status: { code, label: d.status ? d.status.label : '' },
    lines: d.lines.map((l) => ({ label: l.label, description: l.description, quantity: l.quantity, unit: l.unit, unit_price_cents: Number(l.unit_price_cents), discount_pct: l.discount_pct, vat_rate: l.vat_rate, total_ht_cents: l.total_ht_cents })),
    totals: d.totals,
    vat_exempt: !!d.parties.vat_exempt,
    expired,
    can_sign: code === 'envoye' && !expired,
    signed: d.portal.signed,
    accepted_at: d.doc.accepted_at,
    // L'acompte n'est proposé que sur un devis d'origine accepté, tant qu'aucune facture n'a été émise.
    deposit: code === 'accepte' && pct > 0 && !d.doc.parent_id && !invoices.length ? { pct, cents: money.depositLines(d.totals, { percent: pct }).ttc } : null,
    payment_info: await settings.get('portal.payment_info'),
    invoices,
  };
}

function publicRouter() {
  const r = express.Router();
  r.use(limit('portal', 120, 5 * 60000));

  r.get('/quote/:token', async (req, res) => res.json(await view(req.params.token)));

  r.get('/quote/:token/pdf', async (req, res) => {
    const d = await sales.detail(K, READER, await byToken(req.params.token));
    if (d.status?.code === 'brouillon') throw new HttpError(409, 'Ce devis est en cours de modification.');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${String(d.doc.number || 'devis').replace(/[^\w-]/g, '_')}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    pdf.render(d, res);
  });

  // Une facture émise sur ce devis, et seulement celles-là.
  r.get('/quote/:token/invoice/:id/pdf', async (req, res) => {
    const quoteId = await byToken(req.params.token);
    const inv = await db.one('SELECT id FROM invoices WHERE id = ? AND quote_id = ? AND number IS NOT NULL AND deleted_at IS NULL', [Number(req.params.id) || 0, quoteId]);
    if (!inv) throw new HttpError(404, 'Document introuvable.');
    const d = await sales.detail(sales.KINDS.invoices, READER, inv.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${String(d.doc.number).replace(/[^\w-]/g, '_')}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    pdf.render(d, res);
  });

  r.post('/quote/:token/sign', limit('portal-sign', 10, 60 * 60000), async (req, res) => {
    const name = String(req.body.name || '').trim().replace(/\s+/g, ' ').slice(0, 120);
    if (name.length < 3) throw new HttpError(422, 'Indiquez votre nom et votre prénom.');
    if (req.body.agree !== true) throw new HttpError(422, 'Cochez la case « Bon pour accord » pour accepter le devis.');
    const strokes = parseStrokes(req.body.strokes);
    const out = await db.tx(async (conn) => {
      const id = await byToken(req.params.token, conn, true);
      const doc = await sales.load(K, READER, id, conn, true);
      const code = await sales.codeOf(K, doc, conn);
      if (code === 'accepte') throw new HttpError(409, 'Ce devis est déjà accepté.');
      if (code !== 'envoye') throw new HttpError(409, 'Ce devis ne peut plus être signé. Contactez-nous pour en recevoir un nouveau.');
      const late = await db.one('SELECT (valid_until IS NOT NULL AND valid_until < CURDATE()) AS late FROM quotes WHERE id = ?', [id], conn);
      if (Number(late.late)) throw new HttpError(409, 'La validité de ce devis est dépassée. Contactez-nous pour l’actualiser.');
      // Même traitement que le bouton « Accepté par le client » du CRM (contrôles des avenants compris).
      await sales.QUOTE_ACTIONS.accept({ conn, k: K, doc, code, user: actor(doc), body: {}, ctx: { afterCommit: [] } });
      await db.q('UPDATE quotes SET signed_at = NOW(), signed_name = ?, signed_ip = ?, signature = ? WHERE id = ?', [name, req.ip, JSON.stringify(strokes), id], conn);
      return { id, doc };
    });
    await journal.log({ req, user: actor(out.doc), action: 'update', entity: 'quotes', entityId: out.id, summary: `${sales.docName(K, out.doc)} signé en ligne par ${name} (espace client)` });
    res.json(await view(req.params.token));
  });

  r.post('/quote/:token/refuse', limit('portal-sign', 10, 60 * 60000), async (req, res) => {
    const reason = String(req.body.reason || '').trim().slice(0, 300);
    const out = await db.tx(async (conn) => {
      const id = await byToken(req.params.token, conn, true);
      const doc = await sales.load(K, READER, id, conn, true);
      const code = await sales.codeOf(K, doc, conn);
      if (code !== 'envoye') throw new HttpError(409, 'Ce devis ne peut plus être refusé en ligne.');
      await sales.QUOTE_ACTIONS.refuse({ conn, k: K, doc, code, user: actor(doc), body: {}, ctx: { afterCommit: [] } });
      return { id, doc };
    });
    await journal.log({ req, user: actor(out.doc), action: 'update', entity: 'quotes', entityId: out.id, summary: `${sales.docName(K, out.doc)} refusé en ligne (espace client)${reason ? ` : ${reason}` : ''}` });
    res.json(await view(req.params.token));
  });

  return r;
}

/** Côté CRM : créer (ou retrouver) le lien client d'un devis. */
function router() {
  const r = express.Router();
  r.post('/sales/quotes/:id/link', async (req, res) => {
    if (!rbac.can(req.user, 'quotes.write') && !rbac.can(req.user, 'sales.send')) throw new HttpError(403, 'Action non autorisée.');
    if (!(await settings.flag('portal.enabled'))) throw new HttpError(409, 'L’espace client est désactivé dans les réglages.');
    const id = Number(req.params.id) || 0;
    const fresh = await db.tx(async (conn) => {
      const doc = await sales.load(K, req.user, id, conn, true);
      if ((await sales.codeOf(K, doc, conn)) === 'brouillon') throw new HttpError(409, 'Envoyez d’abord le devis : un brouillon n’a pas de lien client.');
      if (doc.public_token && req.body.renew !== true) return null;
      const token = crypto.randomBytes(32).toString('base64url');
      await db.q('UPDATE quotes SET public_token = ? WHERE id = ?', [token, id], conn);
      return { doc, renewed: !!doc.public_token };
    });
    if (fresh) await journal.log({ req, action: 'update', entity: 'quotes', entityId: id, summary: `Lien client ${fresh.renewed ? 'renouvelé' : 'créé'} pour ${sales.docName(K, fresh.doc)}` });
    res.json(await sales.detail(K, req.user, id));
  });
  return r;
}

module.exports = { publicRouter, router, parseStrokes };
