// Tests des briques sans base de données : normalisation, construction du SQL, périmètre, transitions.
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizePhone } = require('../src/core/phone');
const engine = require('../src/core/listEngine');
const rbac = require('../src/core/rbac');
const entities = require('../src/core/entities');
const statuses = require('../src/core/statuses');
const settings = require('../src/core/settings');
const { csvCell } = require('../src/core/crud');
const db = require('../src/db');

test.after(() => db.pool.end());

const user = (scope, perms = ['contacts.read'], extra = {}) => ({ id: 7, team_id: 3, scope, perms: new Set(perms), ...extra });
const contacts = entities.get('contacts');

test('téléphone : formats français ramenés à 10 chiffres et E.164', () => {
  for (const raw of ['06 12 34 56 78', '06.12.34.56.78', '+33 6 12 34 56 78', '0033612345678', '612345678', '+33 (0)6 12 34 56 78']) {
    assert.deepEqual(normalizePhone(raw), { display: '0612345678', e164: '+33612345678' }, raw);
  }
  assert.deepEqual(normalizePhone('+32 470 12 34 56'), { display: '+32470123456', e164: '+32470123456' });
  for (const bad of ['12', '061234567', 'abc', '+33 6 12']) assert.throws(() => normalizePhone(bad), bad);
});

test('périmètre : toutes / équipe / ses fiches', () => {
  assert.equal(rbac.scopeWhere(contacts, user('all')), null);
  const direct = { withExtra: false };
  assert.deepEqual(rbac.scopeWhere(contacts, user('team'), 't', direct), { sql: '(t.`team_id` = ? OR t.`owner_id` = ?)', args: [3, 7] });
  assert.deepEqual(rbac.scopeWhere(contacts, user('own'), 't', direct), { sql: '(t.`owner_id` = ?)', args: [7] });
  // Un rôle « équipe » sans équipe ne voit que ses propres fiches, jamais tout.
  assert.deepEqual(rbac.scopeWhere(contacts, user('team', [], { team_id: null }), 't', direct), { sql: '(t.`owner_id` = ?)', args: [7] });
  assert.equal(rbac.scopeWhere(entities.get('teams'), user('own')), null);
});

test('liste : le périmètre et la suppression logique sont toujours dans le WHERE', () => {
  const w = engine.buildWhere(contacts, user('own'));
  // Ses fiches, plus celles où un rendez-vous lui est affecté.
  assert.equal(
    w.sql,
    'WHERE t.deleted_at IS NULL AND (t.`owner_id` = ? OR EXISTS (SELECT 1 FROM appointments ap WHERE ap.contact_id = t.id AND ap.assignee_id = ? AND ap.deleted_at IS NULL))'
  );
  assert.deepEqual(w.args, [7, 7]);
});

test('rendez-vous : visibles par l’intervenant, l’auteur, l’équipe, ou via le périmètre direct de la fiche', () => {
  const appts = entities.get('appointments');
  assert.equal(rbac.scopeWhere(appts, user('all')), null);
  const own = rbac.scopeWhere(appts, user('own'));
  assert.equal(
    own.sql,
    '(t.`assignee_id` = ? OR t.`created_by` = ? OR EXISTS (SELECT 1 FROM contacts pc WHERE pc.id = t.contact_id AND pc.deleted_at IS NULL AND (pc.`owner_id` = ?)))'
  );
  assert.deepEqual(own.args, [7, 7, 7]);
  const team = rbac.scopeWhere(appts, user('team'));
  assert.ok(team.sql.startsWith('(t.`team_id` = ? OR t.`assignee_id` = ?'));
  assert.deepEqual(team.args, [3, 7, 7, 3, 7]);
});

test('rendez-vous : calcul des durées sans fuseau horaire', () => {
  assert.equal(entities.addMinutes('2026-12-31 23:30:00', 45), '2027-01-01 00:15:00');
  assert.equal(entities.addMinutes('2026-03-29 01:30:00', 60).slice(0, 10), '2026-03-29');
  assert.equal(entities.minutesBetween('2026-12-16 09:00:00', '2026-12-16 10:30:00'), 90);
});

test('liste : filtres paramétrés, jamais concaténés', () => {
  const w = engine.buildWhere(contacts, user('all'), {
    filters: [
      { field: 'city', op: 'contains', value: "L'Isle%_" },
      { field: 'status_etape_id', op: 'in', value: [1, 2] },
      { field: 'created_at', op: 'between', value: ['2026-01-01', '2026-01-31'] },
      { field: 'email', op: 'empty' },
    ],
  });
  assert.equal(
    w.sql,
    "WHERE t.deleted_at IS NULL AND t.`city` LIKE ? AND t.`status_etape_id` IN (?) AND t.`created_at` BETWEEN ? AND ? AND (t.`email` IS NULL OR t.`email` = '')"
  );
  assert.deepEqual(w.args, ["%L'Isle\\%\\_%", [1, 2], '2026-01-01 00:00:00', '2026-01-31 23:59:59']);
});

test('liste : champ inconnu ou opérateur inadapté refusés', () => {
  const u = user('all');
  assert.throws(() => engine.buildWhere(contacts, u, { filters: [{ field: 'id` OR 1=1 --', op: 'eq', value: 1 }] }), /champ inconnu/);
  assert.throws(() => engine.buildWhere(contacts, u, { filters: [{ field: 'public_key', op: 'eq', value: 'x' }] }), /champ inconnu/);
  assert.throws(() => engine.buildWhere(contacts, u, { filters: [{ field: 'city', op: 'gt', value: 'x' }] }), /non pris en charge/);
});

test('liste : tri limité aux champs déclarés, repli sur le tri par défaut', () => {
  const u = user('all');
  assert.equal(engine.buildOrder(contacts, u, 'city', 'asc'), 'ORDER BY t.`city` ASC, t.id ASC');
  assert.equal(engine.buildOrder(contacts, u, 'owner_id', 'desc'), 'ORDER BY `owner_id__label` DESC, t.id DESC');
  assert.equal(engine.buildOrder(contacts, u, 'id; DROP TABLE contacts', 'asc'), 'ORDER BY t.`id` DESC, t.id DESC');
});

test('liste : un champ protégé par un droit est invisible sans ce droit', () => {
  const def = { ...contacts, fields: [...contacts.fields, { name: 'marge', label: 'Marge', type: 'int', perm: 'finance.read' }] };
  assert.ok(!engine.visibleFields(def, user('all')).some((f) => f.name === 'marge'));
  assert.ok(engine.visibleFields(def, user('all', ['finance.read'])).some((f) => f.name === 'marge'));
  assert.throws(() => engine.buildWhere(def, user('all'), { filters: [{ field: 'marge', op: 'gt', value: 1 }] }), /champ inconnu/);
});

test('le mot de passe n’est jamais lu ni filtrable', () => {
  const users = entities.get('users');
  const u = user('all', ['users.manage']);
  assert.ok(!engine.buildSelect(users, u).cols.includes('password'));
  assert.throws(() => engine.buildWhere(users, u, { filters: [{ field: 'password', op: 'eq', value: 'x' }] }), /champ inconnu/);
});

test('statuts : axe libre ou verrouillé', () => {
  const axis = {
    label: 'Suivi', strict: 0,
    statuses: [{ id: 1, label: 'A', active: 1 }, { id: 2, label: 'B', active: 1 }, { id: 3, label: 'C', active: 0 }],
    transitions: [[1, 2]],
  };
  statuses.assertTransition(axis, 2, 1); // libre : tout passage vers un statut actif est permis
  assert.throws(() => statuses.assertTransition(axis, 1, 3), /désactivé/);
  assert.throws(() => statuses.assertTransition(axis, 1, 99), /inconnu/);
  assert.throws(() => statuses.assertTransition(axis, 1, null), /obligatoire/);
  const strict = { ...axis, strict: 1 };
  statuses.assertTransition(strict, 1, 2);
  statuses.assertTransition(strict, null, 2); // premier statut d'une fiche
  assert.throws(() => statuses.assertTransition(strict, 2, 1), /non autorisé/);
  assert.equal(statuses.initialOf({ statuses: [{ id: 5, active: 1 }, { id: 6, active: 1, is_initial: 1 }] }), 6);
});

test('réglages : liste blanche et interrupteurs stricts', () => {
  assert.equal(settings.normalize('contacts.duplicate_check', true), '1');
  assert.equal(settings.normalize('contacts.duplicate_check', 'oui'), '0');
  assert.equal(settings.normalize('session.days', '30'), '30');
  assert.throws(() => settings.normalize('session.days', '0'));
  assert.throws(() => settings.normalize('cle.inconnue', 'x'), /inconnu/);
});

test('export CSV : séparateurs échappés et formules neutralisées', () => {
  assert.equal(csvCell('a;b'), '"a;b"');
  assert.equal(csvCell('dit "oui"'), '"dit ""oui"""');
  assert.equal(csvCell('=HYPERLINK("http://x")'), '"\'=HYPERLINK(""http://x"")"');
  assert.equal(csvCell('+33612345678'), "'+33612345678");
  assert.equal(csvCell(null), '');
});

// ───────────────────────────── Montants ─────────────────────────────
const money = require('../src/core/money');

test('montants : total de ligne arrondi au centime, remise comprise', () => {
  assert.equal(money.lineTotal({ quantity: 2.5, unit_price_cents: 5500, discount_pct: 10 }), 12375);
  assert.equal(money.lineTotal({ quantity: 3.33, unit_price_cents: 4599 }), 15315); // 153,1467 → 153,15
  assert.equal(money.lineTotal({ quantity: 1, unit_price_cents: 1, discount_pct: 50 }), 1); // 0,5 centime s'arrondit vers le haut
  assert.equal(money.lineTotal({ quantity: 1, unit_price_cents: -1000 }), -1000); // ligne de remise
  assert.equal(money.lineTotal({ quantity: 999999, unit_price_cents: 99999999 }), 99999899000001); // pas de dépassement
});

test('montants : la TVA se calcule par taux sur la base cumulée', () => {
  // Trois lignes à 0,33 € : ligne à ligne la TVA ferait 3 × 7 = 21 centimes ; sur la base (0,99 €) elle fait 20.
  const lines = [1, 2, 3].map(() => ({ quantity: 1, unit_price_cents: 33, vat_rate: 2000 }));
  const t = money.totals(lines);
  assert.deepEqual([t.ht, t.vat, t.ttc], [99, 20, 119]);
  const mixed = money.totals([{ quantity: 1, unit_price_cents: 10000, vat_rate: 1000 }, { quantity: 1, unit_price_cents: 10000, vat_rate: 2000 }, { quantity: 1, unit_price_cents: 5000, vat_rate: 1000 }]);
  assert.deepEqual(mixed.byRate, [{ rate: 1000, base: 15000, vat: 1500 }, { rate: 2000, base: 10000, vat: 2000 }]);
  assert.equal(mixed.ttc, 28500);
  assert.deepEqual(money.totals([]), { ht: 0, vat: 0, ttc: 0, byRate: [] });
});

test('montants : affichage', () => {
  assert.equal(money.fmtEuro(123456), '1 234,56 €');
  assert.equal(money.fmtEuro(-5), '-0,05 €');
  assert.equal(money.fmtEuro(100000000, { symbol: false }), '1 000 000,00');
  assert.equal(money.fmtRate(550), '5,5 %');
});

test('PDF : les caractères hors du jeu des polices standard sont remplacés', () => {
  const { safe } = require('../src/modules/salesPdf');
  assert.equal(safe('Été — 12 m² à 5 € l’unité'), 'Été — 12 m² à 5 € l’unité');
  assert.equal(safe('1 234 € ✓'), '1 234 € ?');
});

test('acompte : réparti par taux, au pourcentage ou au montant TTC exact', () => {
  const t = money.totals([{ quantity: 1, unit_price_cents: 89000, vat_rate: 1000 }, { quantity: 10, unit_price_cents: 4500, vat_rate: 2000 }]); // 1 519,00 TTC
  assert.deepEqual(money.depositLines(t, { percent: 30 }), { rows: [{ rate: 1000, base: 26700 }, { rate: 2000, base: 13500 }], ttc: 45570 });
  for (const amount of [30000, 10000, 33333, 1, 75001]) assert.equal(money.depositLines(t, { amount }).ttc, amount, `montant ${amount}`);
  // Un taux dont la base est négative ou nulle (ligne de remise seule) ne reçoit pas d'acompte.
  const odd = money.totals([{ quantity: 1, unit_price_cents: 10000, vat_rate: 2000 }, { quantity: 1, unit_price_cents: -500, vat_rate: 1000 }]);
  assert.deepEqual(money.depositLines(odd, { percent: 50 }).rows, [{ rate: 2000, base: 5000 }]);
  assert.deepEqual(money.depositLines(money.totals([]), { percent: 30 }), { rows: [], ttc: 0 });
});

test('e-mail : modèle rempli, lignes à variable vide supprimées', () => {
  const { fill } = require('../src/core/mailer');
  const out = fill('Bonjour,\n\nDevis {numero}.\nObjet : {objet}\nValable jusqu’au {validite}.\n\n\n{inconnue}', { numero: 'DEV-1', objet: '', validite: '01/02/2027' });
  assert.equal(out, 'Bonjour,\n\nDevis DEV-1.\nValable jusqu’au 01/02/2027.\n\n{inconnue}');
});

test('e-mail : adresses validées, dédoublonnées, sans en-tête injecté', () => {
  const { parseAddresses } = require('../src/core/mailer');
  assert.deepEqual(parseAddresses('A@b.fr; a@b.fr, c@d.org', 'Destinataire'), ['a@b.fr', 'c@d.org']);
  assert.deepEqual(parseAddresses('', 'Copie'), []);
  assert.throws(() => parseAddresses('', 'Destinataire', { required: true }), /au moins une adresse/);
  assert.throws(() => parseAddresses('a@b', 'Destinataire'), /valide/);
  assert.throws(() => parseAddresses('a@b.fr\nBcc: x@y.fr', 'Copie'), /valide/);
  assert.throws(() => parseAddresses('a@b.fr b@b.fr c@b.fr', 'Copie', { max: 2 }), /maximum/);
});

test('espace client : tracé de signature contrôlé', () => {
  const { parseStrokes } = require('../src/modules/portal');
  const ok = parseStrokes([[[100, 150], [300.4, 80], [500, 200]], [[10, 10]]]);
  assert.deepEqual(ok, [[[100, 150], [300, 80], [500, 200]]]); // arrondi, trait d'un seul point écarté
  assert.throws(() => parseStrokes([]), /Signez/);
  assert.throws(() => parseStrokes('x'), /Signez/);
  assert.throws(() => parseStrokes([[[0, 0], [1001, 0]]]), /illisible/);
  assert.throws(() => parseStrokes([[[0, 0], ['a', 0]]]), /illisible/);
  assert.throws(() => parseStrokes([[[10, 10], [12, 11]]]), /Signez/); // trop court pour être une signature
  assert.throws(() => parseStrokes([Array.from({ length: 4001 }, (_, i) => [i % 1000, i % 300])]), /trop longue/);
});

test('pilotage : douze derniers mois, année précédente comprise', () => {
  const { lastMonths } = require('../src/modules/stats');
  const m = lastMonths('2026-03');
  assert.equal(m.length, 12);
  assert.equal(m[0], '2025-04');
  assert.equal(m[11], '2026-03');
  assert.deepEqual(lastMonths('2026-01', 3), ['2025-11', '2025-12', '2026-01']);
});

test('profil métier : libellés remplacés, entités ajoutées, erreurs de déclaration signalées', () => {
  const profile = require('../src/profile');
  assert.equal(profile.key, 'artisan');
  assert.equal(require('../src/core/entities').defs.contacts.label, 'Fiches');
  const formation = require('../src/profiles/formation');
  const added = formation.entities({ db: null, HttpError: Error });
  assert.deepEqual(Object.keys(added), ['training_sessions', 'enrollments']);
  for (const def of Object.values(added)) {
    assert.ok(def.table && def.label && def.perms.read && typeof def.labelSql === 'function');
    assert.ok(def.fields.every((f) => f.name && f.label && f.type));
  }
  // Chaque champ que le profil renomme existe bien dans le socle.
  const core = require('../src/core/entities').defs;
  for (const [entity, over] of Object.entries(formation.relabel)) {
    assert.ok(core[entity], entity);
    for (const field of Object.keys(over.fields || {})) assert.ok(core[entity].fieldMap[field], `${entity}.${field}`);
  }
});
