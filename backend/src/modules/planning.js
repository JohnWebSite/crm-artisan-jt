// Planning : les rendez-vous d'une période, enrichis de ce qu'il faut pour les afficher (fiche, ville, type, couleur).
// Le filtrage passe par le moteur de listes : mêmes droits et même périmètre que partout ailleurs.
const express = require('express');
const db = require('../db');
const rbac = require('../core/rbac');
const entities = require('../core/entities');
const engine = require('../core/listEngine');
const { HttpError } = require('../core/http');

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * @param user utilisateur courant
 * @param {{from?, to?, assignee?, upcoming?, limit?}} o  `from`/`to` : jours inclus ; `assignee` : id, liste d'ids ou 'none' ;
 *        `upcoming` : seulement les rendez-vous non annulés qui ne sont pas encore terminés, du plus proche au plus lointain.
 */
async function fetch(user, { from, to, assignee, upcoming, limit = 2000 } = {}) {
  const def = entities.get('appointments');
  const filters = [];
  if (from) filters.push({ field: 'ends_at', op: 'gte', value: from });
  if (to) filters.push({ field: 'starts_at', op: 'lte', value: to });
  if (assignee === 'none') filters.push({ field: 'assignee_id', op: 'empty' });
  else if (assignee && assignee.length) filters.push({ field: 'assignee_id', op: 'in', value: [].concat(assignee) });
  const where = engine.buildWhere(def, user, { filters });
  const more = upcoming ? " AND t.ends_at >= NOW() AND (s.code IS NULL OR s.code <> 'annule')" : '';
  return db.q(
    `SELECT t.id, t.contact_id, t.type_id, t.assignee_id, t.starts_at, t.ends_at, t.status_rdv_id, t.notes,
            ${entities.get('contacts').labelSql('c')} AS contact_label, c.address, c.zip, c.city,
            u.name AS assignee_label, ty.label AS type_label, ty.color AS type_color, s.code AS status_code
       FROM appointments t
       JOIN contacts c ON c.id = t.contact_id
       LEFT JOIN users u ON u.id = t.assignee_id
       LEFT JOIN appointment_types ty ON ty.id = t.type_id
       LEFT JOIN statuses s ON s.id = t.status_rdv_id
      ${where.sql}${more}
      ORDER BY t.starts_at, t.id LIMIT ?`,
    [...where.args, limit]
  );
}

function router() {
  const r = express.Router();
  r.get('/planning', rbac.requirePerm('appointments.read'), async (req, res) => {
    const { from, to } = req.query;
    if (!DAY.test(from || '') || !DAY.test(to || '') || to < from) throw new HttpError(400, 'Période invalide.');
    if ((Date.parse(to) - Date.parse(from)) / 86400000 > 62) throw new HttpError(400, 'Période trop longue (62 jours maximum).');
    let assignee = null;
    if (req.query.assignee === 'none') assignee = 'none';
    else if (req.query.assignee) assignee = String(req.query.assignee).split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
    res.json(await fetch(req.user, { from, to, assignee }));
  });
  return r;
}

module.exports = { router, fetch };
