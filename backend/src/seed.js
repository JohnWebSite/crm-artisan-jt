// Données de départ : rôles, droits, statuts, types de documents, compte administrateur.
// Rejouable sans risque : ne crée que ce qui manque. `--demo` ajoute des fiches d'exemple inventées.
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const db = require('./db');
const rbac = require('./core/rbac');
const { normalizePhone } = require('./core/phone');
const profile = require('./profile');

// Le profil métier peut remplacer les libellés et les listes de départ ; les codes, eux, ne changent pas
// (les automatismes du socle s'appuient dessus).
const P = profile.seed || {};
const D = P.demo || {};

const ROLES_BASE = [
  { code: 'admin', label: 'Administrateur', scope: 'all', perms: rbac.CATALOG.map((p) => p.code) },
  {
    code: 'manager', label: 'Responsable d’équipe', scope: 'team',
    perms: ['contacts.read', 'contacts.create', 'contacts.update', 'contacts.delete', 'contacts.export', 'contacts.assign', 'comments.write', 'documents.write', 'documents.delete',
      'appointments.read', 'appointments.create', 'appointments.update', 'appointments.delete', 'appointments.assign',
      'sales.read', 'quotes.write', 'invoices.write', 'invoices.emit', 'sales.send', 'products.manage'],
  },
  { code: 'commercial', label: 'Commercial', scope: 'own', perms: ['contacts.read', 'contacts.create', 'contacts.update', 'comments.write', 'documents.write', 'appointments.read', 'appointments.create', 'appointments.update', 'sales.read', 'quotes.write', 'sales.send'] },
  // L'intervenant ne voit que ses rendez-vous et les fiches correspondantes.
  { code: 'technicien', label: 'Intervenant', scope: 'own', perms: ['contacts.read', 'comments.write', 'documents.write', 'appointments.read', 'appointments.update'] },
  { code: 'lecture', label: 'Lecture seule', scope: 'all', perms: ['contacts.read', 'appointments.read', 'sales.read'] },
];

const ROLES = ROLES_BASE.map((r) => ({ ...r, label: (P.roleLabels || {})[r.code] || r.label }));

const AXES_BASE = [
  {
    code: 'etape', label: 'Étape du dossier', entity: 'contacts',
    statuses: [['prospect', 'Prospect', '#64748b', 1], ['devis', 'Devis', '#2563eb'], ['facture', 'Facture', '#15803d'], ['archive', 'Archivé', '#9ca3af']],
  },
  {
    code: 'suivi', label: 'Suivi commercial', entity: 'contacts',
    statuses: [
      ['a_traiter', 'À traiter', '#d97706', 1], ['a_rappeler', 'À rappeler', '#7c3aed'], ['rdv_pris', 'RDV pris', '#0284c7'],
      ['nrp', 'Ne répond pas', '#dc2626'], ['sans_suite', 'Sans suite', '#6b7280'],
    ],
  },
  {
    code: 'rdv', label: 'Statut du rendez-vous', entity: 'appointments',
    statuses: [
      ['a_confirmer', 'À confirmer', '#d97706', 1], ['confirme', 'Confirmé', '#0284c7'], ['realise', 'Réalisé', '#15803d'],
      ['absent', 'Client absent', '#7c3aed'], ['annule', 'Annulé', '#6b7280'],
    ],
  },  {
    code: 'devis', label: 'Statut du devis', entity: 'quotes',
    statuses: [['brouillon', 'Brouillon', '#64748b', 1], ['envoye', 'Envoyé', '#2563eb'], ['accepte', 'Accepté', '#15803d'], ['refuse', 'Refusé', '#dc2626']],
  },
  {
    code: 'facture', label: 'Statut de la facture', entity: 'invoices',
    statuses: [['brouillon', 'Brouillon', '#64748b', 1], ['emise', 'À payer', '#d97706'], ['partielle', 'Payée en partie', '#0284c7'], ['retenue', 'Réglée hors retenue', '#0d9488'], ['payee', 'Payée', '#15803d'], ['annulee', 'Annulée', '#6b7280'], ['avoir', 'Avoir émis', '#7c3aed']],
  },
];

const AXES = AXES_BASE.map((a) => {
  const over = (P.statusLabels || {})[a.code] || {};
  return { ...a, label: over.label || a.label, statuses: a.statuses.map(([code, label, ...rest]) => [code, (over.statuses || {})[code] || label, ...rest]) };
});

const PRODUCTS = P.products || [
  ['MO-H', 'Main-d’œuvre', 'Intervention d’un technicien qualifié.', 'h', 5500, 1000],
  ['DEP', 'Déplacement', 'Forfait déplacement dans un rayon de 30 km.', 'forfait', 3500, 1000],
  ['DIAG', 'Diagnostic et recherche de panne', null, 'forfait', 8000, 1000],
  ['CE-200', 'Chauffe-eau électrique 200 L', 'Fourniture et pose, raccordements compris, reprise de l’ancien appareil.', 'u', 89000, 1000],
  ['ROB-MIT', 'Mitigeur thermostatique', 'Fourniture et pose.', 'u', 18500, 1000],
  ['PEINT', 'Peinture murs et plafonds', 'Deux couches, préparation des supports comprise.', 'm²', 2800, 1000],
  ['CARR', 'Pose de carrelage', 'Hors fourniture du carrelage.', 'm²', 4500, 2000],
  ['ENTR', 'Contrat d’entretien annuel', 'Une visite par an, pièces d’usure comprises.', 'forfait', 14900, 2000],
];

const RDV_TYPES = P.rdvTypes || [['depannage', 'Dépannage', '#dc2626', 60], ['visite', 'Visite technique', '#2563eb', 45], ['chantier', 'Chantier', '#15803d', 240], ['sav', 'SAV', '#7c3aed', 60]];

const DOC_TYPES = P.docTypes || [['devis', 'Devis'], ['devis_signe', 'Devis signé'], ['facture', 'Facture'], ['photo', 'Photo'], ['autre', 'Autre']];

async function seed({ demo }) {
  for (const role of ROLES) {
    let row = await db.one('SELECT id FROM roles WHERE code = ?', [role.code]);
    if (!row) {
      const res = await db.q('INSERT INTO roles (code, label, scope, is_system) VALUES (?,?,?,1)', [role.code, role.label, role.scope]);
      row = { id: res.insertId };
      await db.q('INSERT INTO role_permissions (role_id, permission) VALUES ?', [role.perms.map((p) => [row.id, p])]);
    } else if (role.code === 'admin') {
      // L'administrateur reçoit aussi les droits ajoutés au catalogue depuis.
      await db.q('INSERT IGNORE INTO role_permissions (role_id, permission) VALUES ?', [role.perms.map((p) => [row.id, p])]);
    }
  }

  for (const [i, axis] of AXES.entries()) {
    let row = await db.one('SELECT id FROM status_axes WHERE code = ?', [axis.code]);
    if (!row) {
      const res = await db.q('INSERT INTO status_axes (code, label, entity, position) VALUES (?,?,?,?)', [axis.code, axis.label, axis.entity, i]);
      row = { id: res.insertId };
      for (const [j, [code, label, color, initial]] of axis.statuses.entries()) {
        await db.q('INSERT INTO statuses (axis_id, code, label, color, position, is_initial) VALUES (?,?,?,?,?,?)', [row.id, code, label, color, j, initial ? 1 : 0]);
      }
    } else if (axis.entity !== 'contacts' && axis.entity !== 'appointments') {
      // Axes pilotés par le code (devis, factures) : on complète les statuts qui manqueraient, sans toucher aux existants.
      for (const [j, [code, label, color]] of axis.statuses.entries()) {
        if (!(await db.one('SELECT id FROM statuses WHERE axis_id = ? AND code = ?', [row.id, code]))) {
          await db.q('INSERT INTO statuses (axis_id, code, label, color, position, is_initial) VALUES (?,?,?,?,?,0)', [row.id, code, label, color, j]);
        }
      }
    }
  }

  for (const [code, label] of DOC_TYPES) await db.q('INSERT IGNORE INTO document_types (code, label) VALUES (?,?)', [code, label]);
  for (const [i, [code, label, color, duration]] of RDV_TYPES.entries()) {
    await db.q('INSERT IGNORE INTO appointment_types (code, label, color, duration_min, position) VALUES (?,?,?,?,?)', [code, label, color, duration, i]);
  }

  if (!(await db.one('SELECT id FROM users LIMIT 1'))) {
    const admin = await db.one("SELECT id FROM roles WHERE code = 'admin'");
    const password = crypto.randomBytes(12).toString('base64url');
    await db.q('INSERT INTO users (email, name, password_hash, role_id) VALUES (?,?,?,?)', ['admin@crm.local', 'Administrateur', await bcrypt.hash(password, 12), admin.id]);
    console.log('\nCompte administrateur créé');
    console.log('  e-mail       : admin@crm.local');
    console.log(`  mot de passe : ${password}`);
    console.log('  (affiché une seule fois ; à changer après la première connexion)\n');
  }

  if (!(await db.one('SELECT id FROM products LIMIT 1'))) {
    await db.q('INSERT INTO products (ref, label, description, unit, price_ht_cents, vat_rate) VALUES ?', [PRODUCTS]);
  }

  if (demo) {
    await seedDemo();
    await seedDemoAppointments();
    await seedDemoSales();
    if (P.demoExtra) await P.demoExtra(db);
  }
  console.log('Données de départ en place.');
}

// Fiches d'exemple entièrement inventées, pour essayer les listes et les filtres.
async function seedDemo() {
  if ((await db.one('SELECT COUNT(*) AS n FROM contacts')).n > 0) return console.log('Fiches déjà présentes : démo ignorée.');
  const roleId = async (code) => (await db.one('SELECT id FROM roles WHERE code = ?', [code])).id;
  const teams = [];
  for (const name of D.teams || ['Équipe Nord', 'Équipe Sud']) teams.push((await db.q('INSERT INTO teams (name) VALUES (?)', [name])).insertId);
  const hash = await bcrypt.hash(crypto.randomBytes(18).toString('base64url'), 12); // comptes de démo : mot de passe inconnu, à définir par l'admin
  const users = [];
  for (const [name, email, role, team] of [
    ['Camille Durand', 'camille.durand@exemple.test', 'manager', 0],
    ['Lucas Morel', 'lucas.morel@exemple.test', 'commercial', 0],
    ['Inès Fabre', 'ines.fabre@exemple.test', 'commercial', 1],
  ]) {
    users.push({ id: (await db.q('INSERT INTO users (email, name, password_hash, role_id, team_id) VALUES (?,?,?,?,?)', [email, name, hash, await roleId(role), teams[team]])).insertId, team: teams[team] });
  }
  const statusIds = async (axis) =>
    (await db.q('SELECT s.id FROM statuses s JOIN status_axes a ON a.id = s.axis_id WHERE a.code = ? ORDER BY s.position', [axis])).map((s) => s.id);
  const etapes = await statusIds('etape');
  const suivis = await statusIds('suivi');
  const prenoms = ['Julie', 'Marc', 'Sophie', 'Antoine', 'Nadia', 'Hugo', 'Claire', 'Karim', 'Élodie', 'Paul', 'Léa', 'Bruno'];
  const noms = ['MARTINEAU', 'LEBRUN', 'GARNIER', 'ROUSSEL', 'BENALI', 'PERRIN', 'COLLET', 'HAMON', 'VIDAL', 'TESSIER', 'BARON', 'MEUNIER'];
  const villes = [['Lille', '59000'], ['Roubaix', '59100'], ['Lyon', '69003'], ['Villeurbanne', '69100'], ['Nantes', '44000'], ['Rezé', '44400'], ['Toulouse', '31000'], ['Montpellier', '34000']];
  const sources = D.sources || ['Site web', 'Téléphone', 'Recommandation', 'Publicité', 'Ancien client'];
  const besoins = D.needs || ['Panne sur le tableau électrique', 'Remplacement d’un chauffe-eau', 'Fuite sous l’évier', 'Mise aux normes de l’installation', 'Pose de prises supplémentaires', 'Devis pour une salle de bain'];
  // Générateur déterministe : la démo est identique à chaque exécution.
  let seedN = 42;
  const rnd = (n) => (seedN = (seedN * 1103515245 + 12345) % 2147483648) % n;
  for (let i = 0; i < 48; i++) {
    const owner = users[rnd(users.length)];
    const [city, zip] = villes[rnd(villes.length)];
    const phone = '06' + String(10000000 + ((i * 7919 + 1234567) % 89999999)).padStart(8, '0');
    const first = prenoms[rnd(prenoms.length)];
    const last = noms[rnd(noms.length)];
    await db.q(
      `INSERT INTO contacts (civility, last_name, first_name, phone, phone_e164, email, address, zip, city, source, need,
                             status_etape_id, status_suivi_id, owner_id, team_id, public_key, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, DATE_SUB(NOW(), INTERVAL ? HOUR))`,
      [
        rnd(2) ? 'M.' : 'Mme', last, first, phone, normalizePhone(phone).e164,
        `${first}.${last}${i}@exemple.test`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''),
        `${1 + rnd(120)} rue des Exemples`, zip, city, sources[rnd(sources.length)], besoins[rnd(besoins.length)],
        etapes[rnd(10) < 6 ? 0 : 1 + rnd(etapes.length - 1)], suivis[rnd(suivis.length)], owner.id, owner.team,
        crypto.randomBytes(32).toString('base64url'), (47 - i) * 9 + rnd(8), // la fiche la plus récente porte le plus grand numéro
      ]
    );
  }
  console.log('Démo : 2 équipes, 3 utilisateurs et 48 fiches inventées ajoutés.');
}

// Rendez-vous d'exemple autour de la semaine en cours, pour essayer le planning.
async function seedDemoAppointments() {
  if ((await db.one('SELECT COUNT(*) AS n FROM appointments')).n > 0) return console.log('Rendez-vous déjà présents : démo ignorée.');
  const contacts = await db.q('SELECT id FROM contacts WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 30');
  if (!contacts.length) return;
  const team = await db.one('SELECT id FROM teams WHERE deleted_at IS NULL ORDER BY id LIMIT 1');
  const techRole = await db.one("SELECT id FROM roles WHERE code = 'technicien'");
  const hash = await bcrypt.hash(crypto.randomBytes(18).toString('base64url'), 12);
  const techs = [];
  for (const [name, email] of [['Thomas Petit', 'thomas.petit@exemple.test'], ['Sarah Lemoine', 'sarah.lemoine@exemple.test']]) {
    const existing = await db.one('SELECT id, team_id FROM users WHERE email = ?', [email]);
    techs.push(existing || { id: (await db.q('INSERT INTO users (email, name, password_hash, role_id, team_id) VALUES (?,?,?,?,?)', [email, name, hash, techRole.id, team ? team.id : null])).insertId, team_id: team ? team.id : null });
  }
  const types = await db.q('SELECT id, duration_min FROM appointment_types WHERE deleted_at IS NULL ORDER BY position');
  const st = Object.fromEntries((await db.q("SELECT s.code, s.id FROM statuses s JOIN status_axes a ON a.id = s.axis_id WHERE a.code = 'rdv'")).map((s) => [s.code, s.id]));
  const p = (n) => String(n).padStart(2, '0');
  const fmt = (d) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:00`;
  const monday = new Date();
  monday.setHours(0, 0, 0, 0);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  const now = new Date();
  const slots = [[8, 0], [9, 30], [11, 0], [14, 0], [15, 30], [17, 0]];
  let n = 0;
  for (let day = -2; day < 10; day++) {
    const date = new Date(monday);
    date.setDate(monday.getDate() + day);
    if (date.getDay() === 0) continue; // pas le dimanche
    for (const [ti, tech] of techs.entries()) {
      for (const [si, [h, m]] of slots.entries()) {
        if ((day * 7 + ti * 4 + si * 5) % 3 !== 0) continue; // environ un créneau sur trois, décalé d'un intervenant à l'autre
        const type = types[(n + ti) % types.length];
        const start = new Date(date);
        start.setHours(h, m);
        const end = new Date(start.getTime() + Math.min(type.duration_min, 150) * 60000);
        const status = end < now ? (n % 7 === 0 ? st.absent : st.realise) : n % 5 === 0 ? st.a_confirmer : st.confirme;
        await db.q('INSERT INTO appointments (contact_id, type_id, assignee_id, team_id, starts_at, ends_at, status_rdv_id) VALUES (?,?,?,?,?,?,?)', [
          contacts[n % contacts.length].id, type.id, tech.id, tech.team_id, fmt(start), fmt(end), status,
        ]);
        n++;
      }
    }
  }
  console.log(`Démo : 2 intervenants et ${n} rendez-vous inventés ajoutés.`);
}

// Devis et factures d'exemple, dans tous les états, étalés sur les deux derniers mois.
async function seedDemoSales() {
  if ((await db.one('SELECT COUNT(*) AS n FROM quotes')).n > 0) return console.log('Devis déjà présents : démo ignorée.');
  const contacts = await db.q('SELECT id, owner_id, team_id FROM contacts WHERE deleted_at IS NULL AND owner_id IS NOT NULL ORDER BY id LIMIT 40');
  const products = await db.q('SELECT id, label, description, unit, price_ht_cents, vat_rate FROM products WHERE deleted_at IS NULL AND active = 1');
  if (!contacts.length || !products.length) return;
  const money = require('./core/money');
  const settings = require('./core/settings');
  const sales = require('./modules/sales');

  // Une entreprise fictive, pour que les PDF d'exemple soient complets. À remplacer dans Administration → Réglages.
  if (!(await settings.get('company.name'))) {
    for (const [key, value] of Object.entries(D.company || {
      'company.name': 'Atelier Exemple SARL', 'company.address': '12 rue des Artisans\n69003 Lyon', 'company.siret': '000 000 000 00000',
      'company.vat_number': 'FR00 000000000', 'company.phone': '04 00 00 00 00', 'company.email': 'contact@atelier-exemple.test',
      'company.legal': 'SARL au capital de 10 000 € — RCS Lyon 000 000 000 — Assurance décennale : Exemple Assurances, contrat n° 000000',
    })) await settings.set(key, value, null);
    console.log('Démo : coordonnées d’une entreprise fictive enregistrées (à remplacer dans Réglages).');
  }

  let seed = 7;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n; // pseudo-aléatoire reproductible
  const statusId = async (axis, code) => (await db.one('SELECT s.id FROM statuses s JOIN status_axes a ON a.id = s.axis_id WHERE a.code = ? AND s.code = ?', [axis, code])).id;
  const today = (await db.one('SELECT CURDATE() AS d')).d;
  const TITLES = D.titles || ['Remplacement du chauffe-eau', 'Rénovation de la salle de bain', 'Recherche de fuite', 'Peinture du séjour', 'Pose de carrelage', 'Entretien annuel', 'Dépannage robinetterie'];
  const insertLines = async (conn, table, fk, id, lines) =>
    db.q(`INSERT INTO ${table} (${fk}, position, product_id, label, description, quantity, unit, unit_price_cents, discount_pct, vat_rate, total_ht_cents) VALUES ?`, [
      lines.map((l, i) => [id, i, l.product_id, l.label, l.description, l.quantity, l.unit, l.unit_price_cents, l.discount_pct, l.vat_rate, money.lineTotal(l)]),
    ], conn);

  // Du plus ancien au plus récent, pour que les numéros suivent les dates.
  const plan = [
    [55, 'accepte', 'payee'], [48, 'accepte', 'payee'], [44, 'accepte', 'emise'], [40, 'refuse'], [33, 'accepte', 'payee'], [27, 'envoye'], [21, 'accepte', 'emise'],
    [16, 'refuse'], [12, 'envoye'], [9, 'accepte', 'emise'], [6, 'envoye'], [4, 'accepte', 'brouillon'], [2, 'envoye'], [1, 'brouillon'], [0, 'brouillon'], [0, 'brouillon'],
  ];
  let nQuotes = 0;
  let nInvoices = 0;
  await db.tx(async (conn) => {
    for (const [i, [age, qStatus, iStatus]] of plan.entries()) {
      const contact = contacts[(i * 5 + rnd(3)) % contacts.length];
      const issue = sales.addDays(today, -age);
      const picked = [...products].sort(() => rnd(3) - 1).slice(0, 2 + rnd(3));
      const lines = picked.map((p) => ({
        product_id: p.id, label: p.label, description: p.description, quantity: ['h', 'm²'].includes(p.unit) ? 2 + rnd(12) / 2 : 1,
        unit: p.unit, unit_price_cents: p.price_ht_cents, discount_pct: rnd(6) === 0 ? 5 : 0, vat_rate: p.vat_rate,
      }));
      const t = money.totals(lines);
      const base = { contact_id: contact.id, title: TITLES[i % TITLES.length], total_ht_cents: t.ht, total_vat_cents: t.vat, total_ttc_cents: t.ttc, owner_id: contact.owner_id, team_id: contact.team_id, created_by: contact.owner_id };
      const quote = { ...base, number: await sales.nextNumber(conn, 'quote', 'DEV', issue), issue_date: issue, valid_until: sales.addDays(issue, 30), status_devis_id: await statusId('devis', qStatus), created_at: `${issue} 09:00:00` };
      if (qStatus !== 'brouillon') quote.snapshot = JSON.stringify(await sales.freeze(sales.KINDS.quotes, quote, conn));
      if (qStatus === 'accepte') quote.accepted_at = `${sales.addDays(issue, 2)} 10:00:00`;
      const quoteId = (await db.q('INSERT INTO quotes SET ?', [quote], conn)).insertId;
      await insertLines(conn, 'quote_lines', 'quote_id', quoteId, lines);
      nQuotes++;
      let etape = qStatus === 'brouillon' ? null : 'devis';

      if (iStatus) {
        const emitted = iStatus !== 'brouillon';
        const iIssue = sales.addDays(issue, 3);
        const invoice = { ...base, kind: 'invoice', quote_id: quoteId, status_facture_id: await statusId('facture', iStatus), created_at: `${iIssue} 09:00:00` };
        if (emitted) {
          invoice.number = await sales.nextNumber(conn, 'invoice', 'FAC', iIssue);
          invoice.issue_date = iIssue;
          invoice.due_date = sales.addDays(iIssue, 30);
          invoice.snapshot = JSON.stringify(await sales.freeze(sales.KINDS.invoices, invoice, conn));
          if (iStatus === 'payee') invoice.paid_at = sales.addDays(iIssue, 10 + rnd(15));
          etape = 'facture';
        }
        const invoiceId = (await db.q('INSERT INTO invoices SET ?', [invoice], conn)).insertId;
        await insertLines(conn, 'invoice_lines', 'invoice_id', invoiceId, lines);
        nInvoices++;
      }
      if (etape) {
        await db.q(
          `UPDATE contacts c JOIN statuses cur ON cur.id = c.status_etape_id SET c.status_etape_id = ?
            WHERE c.id = ? AND cur.code IN (${etape === 'devis' ? "'prospect'" : "'prospect','devis'"})`,
          [await statusId('etape', etape), contact.id], conn
        );
      }
    }
  });
  console.log(`Démo : ${nQuotes} devis et ${nInvoices} factures inventés ajoutés.`);
}

seed({ demo: process.argv.includes('--demo') })
  .catch((e) => {
    console.error('Échec :', e);
    process.exitCode = 1;
  })
  .finally(() => db.pool.end());
