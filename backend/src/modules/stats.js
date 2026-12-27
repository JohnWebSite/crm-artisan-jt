// Pilotage : indicateurs de gestion calculés sur les douze derniers mois, dans le périmètre de l'utilisateur.
const express = require('express');
const db = require('../db');
const entities = require('../core/entities');
const engine = require('../core/listEngine');
const rbac = require('../core/rbac');

/** Les douze derniers mois « AAAA-MM », du plus ancien au mois en cours. */
function lastMonths(currentMonth, count = 12) {
  const [y, m] = currentMonth.split('-').map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (count - 1 - i), 1));
    return d.toISOString().slice(0, 7);
  });
}

async function pilotage(user) {
  const wq = engine.buildWhere(entities.get('quotes'), user);
  const wi = engine.buildWhere(entities.get('invoices'), user);
  const month = (await db.one("SELECT DATE_FORMAT(CURDATE(), '%Y-%m') AS m")).m;
  const months = lastMonths(month);
  const since = `${months[0]}-01`;

  const [billed, cashed, quotes, delay, aging, load] = await Promise.all([
    // Chiffre d'affaires : factures numérotées, avoirs déduits.
    db.q(
      `SELECT DATE_FORMAT(t.issue_date, '%Y-%m') AS m, SUM(IF(t.kind = 'credit', -1, 1) * t.total_ht_cents) AS ht
         FROM invoices t ${wi.sql} AND t.number IS NOT NULL AND t.issue_date >= ? GROUP BY 1`,
      [...wi.args, since]
    ),
    db.q(
      `SELECT DATE_FORMAT(p.paid_on, '%Y-%m') AS m, SUM(p.amount_cents) AS ttc
         FROM payments p JOIN invoices t ON t.id = p.invoice_id ${wi.sql} AND p.paid_on >= ? GROUP BY 1`,
      [...wi.args, since]
    ),
    // Devis d'origine seulement : un avenant n'est pas une nouvelle affaire.
    db.q(
      `SELECT s.code, s.label, s.color, COUNT(*) AS n, COALESCE(SUM(t.total_ht_cents), 0) AS ht
         FROM quotes t JOIN statuses s ON s.id = t.status_devis_id ${wq.sql} AND t.parent_id IS NULL AND t.created_at >= ?
        GROUP BY s.id ORDER BY s.position`,
      [...wq.args, since]
    ),
    db.one(
      `SELECT COUNT(*) AS n, AVG(DATEDIFF(t.paid_at, t.issue_date)) AS days
         FROM invoices t ${wi.sql} AND t.kind = 'invoice' AND t.paid_at IS NOT NULL AND t.issue_date >= ?`,
      [...wi.args, since]
    ),
    // Balance âgée : ce qui reste dû, hors retenue de garantie, selon le retard sur l'échéance.
    db.q(
      `SELECT CASE WHEN t.due_date IS NULL OR t.due_date >= CURDATE() THEN 0
                   WHEN DATEDIFF(CURDATE(), t.due_date) <= 30 THEN 1
                   WHEN DATEDIFF(CURDATE(), t.due_date) <= 60 THEN 2 ELSE 3 END AS bucket,
              COUNT(*) AS n, SUM(t.balance_cents - LEAST(t.retention_cents, t.balance_cents)) AS ttc
         FROM invoices t JOIN statuses s ON s.id = t.status_facture_id AND s.code IN ('emise', 'partielle')
         ${wi.sql} AND t.kind = 'invoice' GROUP BY 1`,
      wi.args
    ),
    rbac.can(user, 'appointments.read')
      ? (() => {
          const wa = engine.buildWhere(entities.get('appointments'), user);
          return db.q(
            `SELECT u.id, u.name, COUNT(*) AS n, SUM(TIMESTAMPDIFF(MINUTE, t.starts_at, t.ends_at)) AS minutes
               FROM appointments t JOIN users u ON u.id = t.assignee_id
               JOIN statuses s ON s.id = t.status_rdv_id AND s.code <> 'annule'
               ${wa.sql} AND t.starts_at >= CURDATE() - INTERVAL 30 DAY AND t.starts_at < CURDATE() + INTERVAL 14 DAY
              GROUP BY u.id ORDER BY minutes DESC`,
            wa.args
          );
        })()
      : null,
  ]);

  const by = (rows, key) => Object.fromEntries(rows.map((r) => [r.m, Number(r[key])]));
  const b = by(billed, 'ht');
  const c = by(cashed, 'ttc');
  const count = (code) => Number(quotes.find((q) => q.code === code)?.n || 0);
  const decided = count('accepte') + count('refuse');
  const accepted = quotes.find((q) => q.code === 'accepte');
  const labels = ['Non échu', '1 à 30 jours', '31 à 60 jours', 'Plus de 60 jours'];
  return {
    months: months.map((m) => ({ month: m, billed_ht: b[m] || 0, cashed_ttc: c[m] || 0 })),
    quotes: quotes.map((q) => ({ code: q.code, label: q.label, color: q.color, n: q.n, ht: Number(q.ht) })),
    // Taux de transformation : devis acceptés parmi ceux qui ont reçu une réponse.
    conversion: { accepted: count('accepte'), decided, waiting: count('envoye'), rate: decided ? count('accepte') / decided : null },
    average_accepted_ht: accepted && accepted.n ? Math.round(Number(accepted.ht) / accepted.n) : null,
    payment_delay: { n: delay.n, days: delay.days == null ? null : Math.round(Number(delay.days)) },
    aging: labels.map((label, i) => {
      const row = aging.find((a) => Number(a.bucket) === i);
      return { label, n: row ? row.n : 0, ttc: row ? Number(row.ttc) : 0 };
    }),
    load: load && load.map((l) => ({ id: l.id, name: l.name, n: l.n, hours: Math.round((Number(l.minutes) / 60) * 10) / 10 })),
  };
}

function router() {
  const r = express.Router();
  r.get('/stats/pilotage', rbac.requirePerm('sales.read'), async (req, res) => res.json(await pilotage(req.user)));
  return r;
}

module.exports = { router, pilotage, lastMonths };
