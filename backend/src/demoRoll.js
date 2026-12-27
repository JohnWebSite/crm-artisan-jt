/**
 * Garde les données de démonstration « actuelles » : à lancer chaque jour (cron).
 *
 *   node src/demoRoll.js            applique
 *   node src/demoRoll.js --dry-run  affiche ce qui serait fait
 *
 * Chaque fois qu'une semaine entière s'est écoulée depuis le lundi de référence, toutes les dates
 * métier avancent d'autant de semaines (les jours de la semaine sont donc conservés). Les
 * rendez-vous couvrant la semaine en cours et le début de la suivante, il en reste toujours dans
 * les sept prochains jours. Les numéros de devis et de factures suivent l'année de leur date.
 *
 * Ne s'exécute que sur une instance de démonstration (DEMO_EMAIL renseigné) : sur un CRM réel,
 * décaler des dates et renuméroter des factures serait une faute.
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const db = require('./db');

const DRY = process.argv.includes('--dry-run');
const ANCHOR_FILE = path.join(config.storageDir, 'demo-anchor.json');

// Tables dont les dates avancent. Le journal, les sessions et les tentatives de connexion
// décrivent une activité réelle : on n'y touche pas.
const TABLES = ['appointments', 'comments', 'contacts', 'documents', 'emails', 'enrollments', 'invoices', 'payments', 'quotes', 'training_sessions', 'status_history'];
// Seules ces colonnes ont le droit d'être dans le futur ; les autres sont plafonnées à maintenant,
// pour qu'une fiche créée à la main après l'installation ne se retrouve pas datée de demain.
const FUTURE_OK = new Set([
  'appointments.starts_at', 'appointments.ends_at', 'comments.remind_at', 'invoices.due_date',
  'invoices.retention_due', 'quotes.valid_until', 'training_sessions.starts_on', 'training_sessions.ends_on',
]);

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Lundi (à minuit, heure du serveur) de la semaine qui contient `d`. */
function mondayOf(d) {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
  return m;
}
/** Nombre de semaines entières entre deux lundis (insensible au changement d'heure). */
const weeksBetween = (from, to) => Math.round((to - from) / (7 * 86400000));
const parseDay = (s) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };

async function readAnchor() {
  if (fs.existsSync(ANCHOR_FILE)) return parseDay(JSON.parse(fs.readFileSync(ANCHOR_FILE, 'utf8')).monday);
  // Premier lancement : les rendez-vous du jeu d'essai commencent le samedi précédant leur lundi de référence.
  const first = await db.one('SELECT MIN(starts_at) AS d FROM appointments WHERE deleted_at IS NULL');
  if (!first || !first.d) return mondayOf(new Date());
  const d = parseDay(first.d);
  d.setDate(d.getDate() + 2);
  return mondayOf(d);
}

async function shiftDates(conn, days) {
  const cols = await db.q(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c, DATA_TYPE AS type FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (?) AND DATA_TYPE IN ('date', 'datetime', 'timestamp')
      ORDER BY TABLE_NAME, ORDINAL_POSITION`,
    [TABLES], conn
  );
  const byTable = new Map();
  for (const { t, c, type } of cols) {
    const moved = `\`${c}\` + INTERVAL ${days} DAY`;
    const value = FUTURE_OK.has(`${t}.${c}`) ? moved : `LEAST(${moved}, ${type === 'date' ? 'CURDATE()' : 'NOW()'})`;
    if (!byTable.has(t)) byTable.set(t, []);
    // Toutes les colonnes sont affectées explicitement : updated_at ne prend donc pas l'heure du lancement.
    byTable.get(t).push(`\`${c}\` = ${value}`);
  }
  const done = {};
  for (const [t, sets] of byTable) {
    const res = await db.q(`UPDATE \`${t}\` SET ${sets.join(', ')}`, [], conn);
    done[t] = res.affectedRows;
  }
  return done;
}

/** Les rendez-vous passés sont « réalisés », ceux à venir « confirmés » : le planning reste crédible. */
async function refreshAppointments(conn) {
  const st = Object.fromEntries(
    (await db.q("SELECT s.code, s.id FROM statuses s JOIN status_axes a ON a.id = s.axis_id WHERE a.code = 'rdv'", [], conn)).map((s) => [s.code, s.id])
  );
  if (!st.realise || !st.confirme) return { passes: 0, futurs: 0 };
  const past = await db.q(
    'UPDATE appointments SET status_rdv_id = ?, updated_at = updated_at WHERE deleted_at IS NULL AND ends_at < NOW() AND status_rdv_id IN (?)',
    [st.realise, [st.confirme, st.a_confirmer].filter(Boolean)], conn
  );
  const future = await db.q(
    'UPDATE appointments SET status_rdv_id = ?, updated_at = updated_at WHERE deleted_at IS NULL AND starts_at > NOW() AND status_rdv_id IN (?)',
    [st.confirme, [st.realise, st.absent].filter(Boolean)], conn
  );
  return { passes: past.affectedRows, futurs: future.affectedRows };
}

/**
 * Remet les numéros en accord avec l'année de la date d'émission (DEV-2026-0012 daté de 2027
 * n'aurait pas de sens). Chaque suite est renumérotée par année, dans l'ordre chronologique.
 */
async function renumber(conn) {
  const suites = [
    { seq: 'quote', table: 'quotes', where: 'parent_id IS NULL' },
    { seq: 'invoice', table: 'invoices', where: "kind <> 'credit'" },
    { seq: 'credit', table: 'invoices', where: "kind = 'credit'" },
  ];
  let changed = 0;
  for (const s of suites) {
    const rows = await db.q(
      `SELECT id, number, issue_date FROM \`${s.table}\` WHERE number IS NOT NULL AND issue_date IS NOT NULL AND ${s.where} ORDER BY issue_date, number, id`,
      [], conn
    );
    const parsed = rows.map((r) => ({ ...r, m: /^([A-Z]+)-(\d{4})-(\d{4})$/.exec(r.number) })).filter((r) => r.m);
    if (!parsed.some((r) => r.m[2] !== r.issue_date.slice(0, 4))) continue; // tout est déjà cohérent
    const counters = {};
    const plan = parsed.map((r) => {
      const year = r.issue_date.slice(0, 4);
      counters[year] = (counters[year] || 0) + 1;
      return { id: r.id, from: r.number, to: `${r.m[1]}-${year}-${String(counters[year]).padStart(4, '0')}` };
    }).filter((p) => p.from !== p.to);
    // Deux passes, car la colonne est unique : d'abord des numéros provisoires, puis les définitifs.
    for (const p of plan) await db.q(`UPDATE \`${s.table}\` SET number = ?, updated_at = updated_at WHERE id = ?`, [`~${p.id}`, p.id], conn);
    for (const p of plan) await db.q(`UPDATE \`${s.table}\` SET number = ?, updated_at = updated_at WHERE id = ?`, [p.to, p.id], conn);
    await db.q('UPDATE number_sequences SET last = 0 WHERE kind = ?', [s.seq], conn);
    for (const [year, last] of Object.entries(counters)) {
      await db.q('INSERT INTO number_sequences (kind, year, last) VALUES (?,?,?) ON DUPLICATE KEY UPDATE last = VALUES(last)', [s.seq, Number(year), last], conn);
    }
    changed += plan.length;
  }
  // Un avenant porte le numéro de son devis d'origine suivi de -A<n>.
  const amend = await db.q(
    `UPDATE quotes a JOIN quotes p ON p.id = a.parent_id
        SET a.number = CONCAT(p.number, '-A', a.amendment_no), a.updated_at = a.updated_at
      WHERE a.amendment_no IS NOT NULL AND a.number <> CONCAT(p.number, '-A', a.amendment_no)`,
    [], conn
  );
  return changed + amend.affectedRows;
}

async function main() {
  if (!config.demoEmail) throw new Error('Refus : cette instance n’est pas une démonstration (DEMO_EMAIL vide).');
  const anchor = await readAnchor();
  const monday = mondayOf(new Date());
  const weeks = weeksBetween(anchor, monday);
  const report = { profil: config.profile, reference: iso(anchor), lundi: iso(monday), semaines: weeks, essai: DRY };
  if (DRY) {
    console.log(JSON.stringify(report));
    return;
  }
  await db.tx(async (conn) => {
    if (weeks > 0) {
      report.lignes = await shiftDates(conn, weeks * 7);
      report.renumerotes = await renumber(conn);
    }
    report.rendezVous = await refreshAppointments(conn);
  });
  fs.mkdirSync(config.storageDir, { recursive: true });
  fs.writeFileSync(ANCHOR_FILE, JSON.stringify({ monday: iso(weeks > 0 ? monday : anchor) }));
  console.log(`${new Date().toISOString()} ${JSON.stringify(report)}`);
}

if (require.main === module) {
  main().then(() => db.pool.end(), (e) => { console.error(`${new Date().toISOString()} ÉCHEC ${e.message}`); db.pool.end(); process.exitCode = 1; });
}

module.exports = { mondayOf, weeksBetween, parseDay };
