// Envoi d'un devis ou d'une facture par e-mail, PDF en pièce jointe.
//
// Le message est toujours relu par l'utilisateur avant de partir : GET prépare un brouillon (destinataire, objet,
// texte), POST l'envoie. Chaque tentative laisse une ligne dans `emails` (partie, en mode test, ou en échec).
// Le mode test et la configuration du serveur d'envoi sont dans core/mailer.js.
const express = require('express');
const { PassThrough } = require('stream');
const db = require('../db');
const rbac = require('../core/rbac');
const journal = require('../core/journal');
const money = require('../core/money');
const mailer = require('../core/mailer');
const settings = require('../core/settings');
const { HttpError } = require('../core/http');
const sales = require('./sales');
const pdf = require('./salesPdf');

const HOURLY_LIMIT = 30; // envois par utilisateur et par heure : un garde-fou, pas un outil de publipostage
const frDay = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');

const kindOf = (req) => {
  const k = sales.KINDS[req.params.kind];
  if (!k) throw new HttpError(404, 'Route inconnue.');
  return k;
};
const idOf = (req) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Document introuvable.');
  return id;
};

/** Un document n'est envoyé que s'il engage : devis envoyé ou accepté, facture ou avoir émis (non annulé). */
function sendable(d) {
  const code = d.status ? d.status.code : null;
  if (d.kind === 'quotes') {
    if (code === 'brouillon') return 'Ce devis est encore en brouillon : marquez-le d’abord comme envoyé.';
    if (!['envoye', 'accepte'].includes(code)) return 'Ce devis n’est plus en cours : il ne peut pas être envoyé.';
    return null;
  }
  if (!d.doc.number) return 'Cette facture est encore en brouillon : émettez-la d’abord.';
  return null;
}

function pdfBuffer(d) {
  return new Promise((resolve, reject) => {
    const out = new PassThrough();
    const chunks = [];
    out.on('data', (c) => chunks.push(c));
    out.on('end', () => resolve(Buffer.concat(chunks)));
    out.on('error', reject);
    try { pdf.render(d, out); } catch (e) { reject(e); }
  });
}

/** Brouillon du message : destinataire, objet et texte proposés d'après les modèles des réglages. */
async function draft(k, d, user) {
  const s = await settings.all();
  const h = d.doc;
  const name = sales.docName(k, h);                 // « Facture d’acompte FAC-2026-0004 »
  const type = h.number ? name.slice(0, name.length - h.number.length).trim() : name;
  const reminder = !!d.overdue;
  const model = k.name === 'quotes' ? 'quote' : reminder ? 'reminder' : 'invoice';
  const isInvoice = k.name === 'invoices' && h.kind === 'invoice';
  const payable = isInvoice ? (d.retention ? d.retention.payable_now : Math.max(0, h.balance_cents ?? 0)) : 0;
  const vars = {
    type, type_min: type.charAt(0).toLowerCase() + type.slice(1), numero: h.number || '',
    objet: h.title || '', date: frDay(h.issue_date),
    total_ttc: money.fmtEuro(Math.abs(h.total_ttc_cents)),
    reste_du: payable > 0 ? money.fmtEuro(payable) : '',
    echeance: payable > 0 ? frDay(h.due_date) : '',
    validite: k.name === 'quotes' && d.status.code === 'envoye' ? frDay(h.valid_until) : '',
    entreprise: d.parties.seller.name || '', expediteur: user.name || '',
    client: d.parties.client.name || '',
  };
  // Le client figé dans le document peut avoir changé d'adresse depuis : la fiche actuelle fait foi.
  const current = await db.one('SELECT email FROM contacts WHERE id = ?', [h.contact_id]);
  return {
    to: (current && current.email) || d.parties.client.email || '',
    cc: '',
    subject: mailer.fill(s[`mail.${model}_subject`], vars).replace(/\s+/g, ' '),
    body: mailer.fill(s[`mail.${model}_body`], vars),
    reminder,
    attachment: attachmentName(d),
  };
}
const attachmentName = (d) => `${String(d.doc.number).replace(/[^\w-]/g, '_')}.pdf`;

async function history(k, id) {
  return db.q(
    `SELECT e.id, e.to_addr, e.sent_to, e.cc, e.subject, e.status, e.error, e.created_at, u.name AS author
       FROM emails e LEFT JOIN users u ON u.id = e.sent_by WHERE e.entity = ? AND e.entity_id = ? ORDER BY e.id DESC LIMIT 50`,
    [k.name, id]
  );
}

async function record(row) {
  const r = await db.q(
    'INSERT INTO emails (entity, entity_id, contact_id, to_addr, sent_to, cc, subject, body, attachment, status, error, message_id, sent_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [row.entity, row.entityId, row.contactId, row.to.join(', '), row.sentTo ? row.sentTo.join(', ') : null, row.cc.join(', ') || null,
      row.subject, row.body, row.attachment, row.status, row.error || null, row.messageId || null, row.userId]
  );
  return r.insertId;
}

async function throttle(user) {
  const { n } = await db.one("SELECT COUNT(*) AS n FROM emails WHERE sent_by = ? AND created_at > NOW() - INTERVAL 1 HOUR", [user.id]);
  if (n >= HOURLY_LIMIT) throw new HttpError(429, `Limite atteinte : ${HOURLY_LIMIT} e-mails par heure. Réessayez un peu plus tard.`);
}

function router() {
  const r = express.Router();

  // Brouillon du message + état de la configuration + historique des envois de ce document.
  r.get('/sales/:kind/:id/email', async (req, res) => {
    const k = kindOf(req);
    const id = idOf(req);
    const d = await sales.detail(k, req.user, id);
    const can = rbac.can(req.user, 'sales.send');
    const blocked = sendable(d);
    res.json({
      can_send: can && !blocked,
      blocked: blocked || null,
      mail: can ? await mailer.status() : null,
      draft: can && !blocked ? await draft(k, d, req.user) : null,
      history: await history(k, id),
    });
  });

  r.post('/sales/:kind/:id/email', rbac.requirePerm('sales.send'), async (req, res) => {
    const k = kindOf(req);
    const id = idOf(req);
    const d = await sales.detail(k, req.user, id);
    const blocked = sendable(d);
    if (blocked) throw new HttpError(409, blocked);

    const b = req.body || {};
    const to = mailer.parseAddresses(b.to, 'Destinataire', { required: true });
    const cc = mailer.parseAddresses(b.cc, 'Copie');
    const subject = String(b.subject ?? '').replace(/[\r\n]+/g, ' ').trim();
    const body = String(b.body ?? '').replace(/\r\n/g, '\n').trim();
    if (!subject) throw new HttpError(422, 'L’objet du message est obligatoire.');
    if (subject.length > 200) throw new HttpError(422, 'Objet : 200 caractères maximum.');
    if (!body) throw new HttpError(422, 'Le texte du message est obligatoire.');
    if (body.length > 10000) throw new HttpError(422, 'Texte : 10 000 caractères maximum.');
    await throttle(req.user);

    const name = sales.docName(k, d.doc);
    const attachment = attachmentName(d);
    const base = { entity: k.name, entityId: id, contactId: d.doc.contact_id, to, cc, subject, body, attachment, userId: req.user.id };
    let out;
    try {
      out = await mailer.send({ to, cc, subject, text: body, attachments: [{ filename: attachment, content: await pdfBuffer(d), contentType: 'application/pdf' }] });
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 502) throw e; // non configuré, etc. : rien n'a été tenté
      await record({ ...base, status: 'failed', error: e.detail || e.message });
      await journal.log({ req, action: 'email', entity: k.name, entityId: id, result: 'error', summary: `Échec d’envoi par e-mail — ${name} à ${to.join(', ')}` });
      throw e;
    }
    await record({ ...base, status: out.status, sentTo: out.sentTo, messageId: out.messageId });
    const test = out.status === 'test';
    await journal.log({
      req, action: 'email', entity: k.name, entityId: id,
      summary: test ? `E-mail d’essai — ${name} envoyé à ${out.sentTo.join(', ')} (mode test, destinataire prévu : ${to.join(', ')})` : `${name} envoyé par e-mail à ${to.join(', ')}`,
    });
    res.json({
      ok: true, status: out.status, sent_to: out.sentTo,
      message: test ? `Mode test : le message est parti vers ${out.sentTo.join(', ')}, pas vers le client.` : `Message envoyé à ${to.join(', ')}.`,
      history: await history(k, id),
    });
  });

  // Vérifie la configuration : un message simple vers l'adresse d'essai (ou vers celle de l'administrateur).
  r.post('/mail/test', rbac.requirePerm('settings.manage'), async (req, res) => {
    const c = await mailer.config();
    const target = c.testRecipient || req.user.email;
    const to = mailer.parseAddresses(target, 'Adresse d’essai', { required: true, max: 1 });
    await throttle(req.user);
    const subject = 'Essai d’envoi depuis le CRM';
    const body = `Bonjour,\n\nCe message confirme que l’envoi d’e-mails du CRM fonctionne.\nMode actuel : ${c.mode === 'live' ? 'réel' : 'test'}.\n\n${c.fromName || ''}`.trim();
    const base = { entity: 'settings', entityId: 0, contactId: null, to, cc: [], subject, body, attachment: null, userId: req.user.id };
    try {
      // Envoi direct à l'adresse d'essai dans les deux modes (pas de préfixe « destinataire réel »).
      const out = await mailer.send({ to, subject, text: body, direct: true });
      await record({ ...base, status: 'test', sentTo: out.sentTo, messageId: out.messageId });
      await journal.log({ req, action: 'email', entity: 'settings', summary: `E-mail d’essai envoyé à ${to[0]}` });
      res.json({ ok: true, message: `Message d’essai envoyé à ${to[0]}.` });
    } catch (e) {
      if (e instanceof HttpError && e.status === 502) {
        await record({ ...base, status: 'failed', error: e.detail || e.message });
        throw new HttpError(502, e.message, { detail: e.detail });
      }
      throw e;
    }
  });

  return r;
}

module.exports = { router, sendable };
