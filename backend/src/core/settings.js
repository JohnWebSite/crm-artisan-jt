// Réglages clé/valeur. Les valeurs par défaut sont ici, la base prime.
// Seules les clés de ce registre sont lisibles et modifiables (liste blanche).
// Interrupteur (type 'flag') : seule la valeur '1' l'allume.
// Secret (type 'secret', ex. mot de passe du serveur d'envoi) : chiffré en base, jamais renvoyé à l'interface ;
// l'enregistrer vide le laisse inchangé.
const crypto = require('crypto');
const db = require('../db');
const config = require('../config');

const secretKey = () => crypto.createHash('sha256').update(`settings:${config.sessionSecret}`).digest();
function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return `enc:v1:${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64')}`;
}
function decrypt(stored) {
  if (!String(stored || '').startsWith('enc:v1:')) return '';
  try {
    const raw = Buffer.from(String(stored).slice(7), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return ''; // clé changée (SESSION_SECRET) : le secret est à ressaisir
  }
}

const REGISTRY = {
  'app.name': { type: 'text', label: 'Nom affiché de l’application', group: 'Général', default: require('../profile').appName, public: true },
  'company.name': { type: 'text', label: 'Raison sociale', group: 'Entreprise (devis et factures)', default: '' },
  'company.address': { type: 'textarea', label: 'Adresse complète', group: 'Entreprise (devis et factures)', default: '' },
  'company.siret': { type: 'text', label: 'SIRET', group: 'Entreprise (devis et factures)', default: '' },
  'company.vat_number': { type: 'text', label: 'N° de TVA intracommunautaire', group: 'Entreprise (devis et factures)', default: '' },
  'company.phone': { type: 'text', label: 'Téléphone', group: 'Entreprise (devis et factures)', default: '' },
  'company.email': { type: 'text', label: 'E-mail', group: 'Entreprise (devis et factures)', default: '' },
  'company.legal': { type: 'textarea', label: 'Mentions de pied de page (forme juridique, capital, RCS, assurance décennale…)', group: 'Entreprise (devis et factures)', default: '' },
  'sales.vat_exempt': { public: true, type: 'flag', label: 'Franchise en base de TVA (aucune TVA facturée)', group: 'Devis et factures', default: '0' },
  'sales.vat_default': {
    public: true, type: 'choice', label: 'Taux de TVA proposé par défaut', group: 'Devis et factures', default: '2000',
    options: [['0', '0 %'], ['550', '5,5 %'], ['1000', '10 %'], ['2000', '20 %']],
  },
  'sales.quote_validity_days': { type: 'int', label: 'Durée de validité d’un devis (jours)', group: 'Devis et factures', default: '30', min: 1, max: 365 },
  'sales.payment_terms_days': { type: 'int', label: 'Délai de paiement d’une facture (jours)', group: 'Devis et factures', default: '30', min: 0, max: 120 },
  'sales.invoice_terms': {
    type: 'textarea', label: 'Conditions de règlement imprimées sur les factures', group: 'Devis et factures',
    default: 'En cas de retard de paiement, des pénalités au taux de trois fois le taux d’intérêt légal sont exigibles, ainsi qu’une indemnité forfaitaire de 40 € pour frais de recouvrement pour les clients professionnels. Pas d’escompte pour paiement anticipé.',
  },
  'mail.mode': {
    type: 'choice', label: 'Mode d’envoi', group: 'E-mail', default: 'test',
    options: [['test', 'Test — tout part vers l’adresse d’essai, jamais vers les clients'], ['live', 'Réel — les messages partent vers les clients']],
  },
  'mail.test_recipient': { type: 'text', format: 'email', label: 'Adresse d’essai (reçoit tous les messages en mode test)', group: 'E-mail', default: '' },
  'mail.from': { type: 'text', format: 'email', label: 'Adresse d’expédition', group: 'E-mail', default: '' },
  'mail.from_name': { type: 'text', label: 'Nom d’expéditeur (vide : la raison sociale)', group: 'E-mail', default: '' },
  'mail.reply_to': { type: 'text', format: 'email', label: 'Adresse de réponse (facultative)', group: 'E-mail', default: '' },
  'mail.bcc': { type: 'text', format: 'email', label: 'Copie cachée de chaque envoi à (facultatif)', group: 'E-mail', default: '' },
  'mail.smtp_host': { type: 'text', label: 'Serveur d’envoi (SMTP)', group: 'E-mail', default: '' },
  'mail.smtp_port': { type: 'int', label: 'Port', group: 'E-mail', default: '587', min: 1, max: 65535 },
  'mail.smtp_secure': {
    type: 'choice', label: 'Sécurité de la connexion', group: 'E-mail', default: 'starttls',
    options: [['starttls', 'STARTTLS (port 587, le plus courant)'], ['ssl', 'SSL/TLS (port 465)'], ['none', 'Aucune (serveur local uniquement)']],
  },
  'mail.smtp_user': { type: 'text', label: 'Identifiant', group: 'E-mail', default: '' },
  'mail.smtp_pass': { type: 'secret', label: 'Mot de passe', group: 'E-mail', default: '' },
  'mail.quote_subject': { type: 'text', label: 'Devis — objet du message', group: 'Modèles d’e-mail', default: '{type} {numero} — {entreprise}' },
  'mail.quote_body': {
    type: 'textarea', label: 'Devis — texte', group: 'Modèles d’e-mail',
    default: 'Bonjour,\n\nVeuillez trouver ci-joint notre {type_min} {numero}, d’un montant de {total_ttc} TTC.\nObjet : {objet}\nCette offre est valable jusqu’au {validite}.\n\nNous restons à votre disposition pour toute question.\n\nCordialement,\n{expediteur}\n{entreprise}',
  },
  'mail.invoice_subject': { type: 'text', label: 'Facture — objet du message', group: 'Modèles d’e-mail', default: '{type} {numero} — {entreprise}' },
  'mail.invoice_body': {
    type: 'textarea', label: 'Facture — texte', group: 'Modèles d’e-mail',
    default: 'Bonjour,\n\nVeuillez trouver ci-joint notre {type_min} {numero}, d’un montant de {total_ttc} TTC.\nObjet : {objet}\nReste à régler : {reste_du}, avant le {echeance}.\n\nCordialement,\n{expediteur}\n{entreprise}',
  },
  'mail.reminder_subject': { type: 'text', label: 'Relance d’impayé — objet du message', group: 'Modèles d’e-mail', default: 'Rappel — {type_min} {numero} en attente de règlement' },
  'mail.reminder_body': {
    type: 'textarea', label: 'Relance d’impayé — texte', group: 'Modèles d’e-mail',
    default: 'Bonjour,\n\nSauf erreur de notre part, notre {type_min} {numero} du {date}, d’un montant de {total_ttc} TTC, n’est pas soldée : {reste_du} étaient attendus pour le {echeance}.\n\nVous la trouverez en pièce jointe. Si votre règlement a été envoyé entre-temps, merci de ne pas tenir compte de ce message.\n\nCordialement,\n{expediteur}\n{entreprise}',
  },
  'sales.auto_etape': { type: 'flag', label: 'Faire avancer l’étape de la fiche (devis envoyé → « Devis », facture émise → « Facture »)', group: 'Devis et factures', default: '1' },
  'session.days': { type: 'int', label: 'Durée d’une session (jours)', group: 'Sécurité', default: '7', min: 1, max: 90 },
  'portal.enabled': { type: 'flag', label: 'Activer l’espace client (lien de consultation et de signature des devis)', group: 'Espace client', default: '1' },
  'portal.deposit_pct': { type: 'int', label: 'Acompte demandé à la signature (% du TTC, 0 = aucun)', group: 'Espace client', default: '30', min: 0, max: 100 },
  'portal.payment_info': { type: 'textarea', label: 'Comment régler l’acompte (IBAN, ordre du chèque…)', group: 'Espace client', default: '' },
  'contacts.uppercase_lastname': { type: 'flag', label: 'Mettre le nom de famille en majuscules', group: 'Fiches', default: '1' },
  'contacts.duplicate_check': { type: 'flag', label: 'Alerter si le téléphone ou l’e-mail existe déjà', group: 'Fiches', default: '1' },
  'appointments.auto_rdv_pris': { type: 'flag', label: 'À la création d’un rendez-vous, passer le suivi de la fiche à « RDV pris »', group: 'Rendez-vous', default: '1' },
  'appointments.conflict_check': { type: 'flag', label: 'Alerter si l’intervenant a déjà un rendez-vous sur le créneau', group: 'Rendez-vous', default: '1' },
};

async function all() {
  const rows = await db.q('SELECT `key`, value FROM settings');
  const stored = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const out = {};
  for (const [key, def] of Object.entries(REGISTRY)) {
    out[key] = key in stored ? (def.type === 'secret' ? decrypt(stored[key]) : stored[key]) : def.default;
  }
  return out;
}

async function get(key) {
  return (await all())[key];
}

async function flag(key) {
  return (await get(key)) === '1';
}

function normalize(key, value) {
  const def = REGISTRY[key];
  if (!def) throw new Error(`Réglage inconnu : ${key}`);
  if (def.type === 'flag') return value === true || value === '1' || value === 1 ? '1' : '0';
  if (def.type === 'int') {
    const n = Number(value);
    if (!Number.isInteger(n) || n < (def.min ?? -Infinity) || n > (def.max ?? Infinity)) {
      throw new Error(`${def.label} : valeur entière attendue entre ${def.min} et ${def.max}.`);
    }
    return String(n);
  }
  if (def.type === 'secret') return String(value ?? '').slice(0, 500); // sans trim : un mot de passe peut contenir des espaces
  if (def.type === 'choice') {
    if (!def.options.some(([v]) => v === String(value))) throw new Error(`${def.label} : valeur hors liste.`);
    return String(value);
  }
  const text = String(value ?? '').trim().slice(0, 2000);
  if (def.format === 'email' && text && (text.length > 190 || !/^[^\s@<>,;"']+@[^\s@<>,;"']+\.[^\s@<>,;"']{2,}$/.test(text))) {
    throw new Error(`${def.label} : une seule adresse e-mail, de la forme nom@domaine.fr.`);
  }
  return def.format === 'email' ? text.toLowerCase() : text;
}

async function set(key, value, userId) {
  const v = normalize(key, value);
  await db.q(
    'INSERT INTO settings (`key`, value, updated_by) VALUES (?,?,?) ON DUPLICATE KEY UPDATE value = VALUES(value), updated_by = VALUES(updated_by)',
    [key, REGISTRY[key].type === 'secret' ? encrypt(v) : v, userId || null]
  );
  return v;
}

module.exports = { REGISTRY, all, get, flag, set, normalize };
