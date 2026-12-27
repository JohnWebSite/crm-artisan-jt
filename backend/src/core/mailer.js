// Envoi d'e-mails. Un seul point de sortie, avec deux garde-fous :
//  - MODE TEST (par défaut) : tout message part vers l'adresse d'essai des réglages, jamais vers le vrai destinataire ;
//  - sans serveur d'envoi configuré, ou en mode test sans adresse d'essai, rien ne part et l'erreur le dit clairement.
const nodemailer = require('nodemailer');
const settings = require('./settings');
const { HttpError } = require('./http');

const ADDRESS = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']{2,}$/;

/** « a@x.fr, b@y.fr » → ['a@x.fr', 'b@y.fr'] ; lève une erreur lisible si une adresse est invalide. */
function parseAddresses(value, label, { max = 5, required = false } = {}) {
  const list = String(value || '').split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
  if (required && !list.length) throw new HttpError(422, `${label} : indiquez au moins une adresse.`);
  if (list.length > max) throw new HttpError(422, `${label} : ${max} adresses au maximum.`);
  for (const a of list) if (a.length > 190 || !ADDRESS.test(a)) throw new HttpError(422, `${label} : « ${a} » n’est pas une adresse e-mail valide.`);
  return [...new Set(list.map((a) => a.toLowerCase()))];
}

async function config() {
  const s = await settings.all();
  return {
    mode: s['mail.mode'] === 'live' ? 'live' : 'test',
    testRecipient: s['mail.test_recipient'],
    host: s['mail.smtp_host'], port: Number(s['mail.smtp_port']) || 587, security: s['mail.smtp_secure'],
    user: s['mail.smtp_user'], pass: s['mail.smtp_pass'],
    from: s['mail.from'], fromName: s['mail.from_name'] || s['company.name'] || '',
    replyTo: s['mail.reply_to'], bcc: s['mail.bcc'],
  };
}

/** Ce que l'interface a besoin de savoir avant de proposer un envoi (jamais le mot de passe). */
async function status() {
  const c = await config();
  const problem = !c.host || !c.from
    ? 'L’envoi d’e-mails n’est pas configuré : renseignez le serveur d’envoi et l’adresse d’expédition dans Administration → Réglages.'
    : c.mode === 'test' && !c.testRecipient
      ? 'Le mode test est actif mais aucune adresse d’essai n’est renseignée (Administration → Réglages).'
      : null;
  return { mode: c.mode, test_recipient: c.testRecipient || null, from: c.from || null, from_name: c.fromName, ready: !problem, problem };
}

function transportOptions(c) {
  return {
    host: c.host, port: c.port,
    secure: c.security === 'ssl',
    requireTLS: c.security === 'starttls',
    ignoreTLS: c.security === 'none',
    auth: c.user ? { user: c.user, pass: c.pass } : undefined,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000,
  };
}

const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

/**
 * Envoie un message. `to` et `cc` sont des listes déjà validées.
 * Renvoie `{ status: 'sent' | 'test', sentTo, messageId }` ; lève une HttpError lisible sinon.
 */
async function send({ to, cc = [], subject, text, attachments = [], direct = false }) {
  const c = await config();
  const st = await status();
  // `direct` : essai de configuration, déjà adressé à l'adresse d'essai — rien à rediriger, pas de copie cachée.
  if (!c.host || !c.from || !direct) { if (!st.ready) throw new HttpError(422, st.problem); }
  const test = !direct && c.mode === 'test';
  const message = {
    from: c.fromName ? { name: c.fromName, address: c.from } : c.from,
    to: test ? [c.testRecipient] : to,
    cc: test ? [] : cc,
    bcc: test || direct || !c.bcc ? [] : [c.bcc],
    replyTo: c.replyTo || undefined,
    subject: (test ? `[TEST — destinataire réel : ${to.join(', ')}] ${subject}` : subject).replace(/[\r\n]+/g, ' ').slice(0, 250),
    text,
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1b2430">${escapeHtml(text).replace(/\n/g, '<br>')}</div>`,
    attachments,
  };
  try {
    const info = await nodemailer.createTransport(transportOptions(c)).sendMail(message);
    return { status: test || direct ? 'test' : 'sent', sentTo: message.to, messageId: info.messageId || null };
  } catch (e) {
    // Message d'erreur du serveur d'envoi, sans rien qui ressemble à un identifiant.
    const why = { EAUTH: 'identifiant ou mot de passe refusé', ECONNECTION: 'serveur injoignable', ETIMEDOUT: 'délai dépassé', ESOCKET: 'connexion interrompue (vérifiez le port et la sécurité)', EENVELOPE: 'adresse refusée par le serveur', EDNS: 'nom du serveur introuvable' }[e.code];
    const err = new HttpError(502, `L’e-mail n’est pas parti : ${why || 'le serveur d’envoi a répondu par une erreur'}.`);
    err.detail = String(e.message || e).slice(0, 480);
    throw err;
  }
}

/**
 * Remplit un modèle : `{nom}` est remplacé par sa valeur. Une ligne dont une variable est vide disparaît
 * (pas de « Objet : » orphelin), et les lignes vides consécutives sont réduites à une seule.
 */
function fill(template, vars) {
  return String(template || '')
    .split('\n')
    .map((line) => {
      let empty = false;
      const out = line.replace(/\{([a-z_]+)\}/g, (m, name) => {
        if (!(name in vars)) return m;
        if (vars[name] == null || vars[name] === '') empty = true;
        return vars[name] ?? '';
      });
      return empty ? null : out;
    })
    .filter((l) => l !== null)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

module.exports = { parseAddresses, config, status, send, fill, transportOptions };
