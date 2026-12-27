// Statuts : axes indépendants, codes stables, transitions déclarées.
const db = require('../db');
const { HttpError } = require('./http');

/** Tous les axes avec leurs statuts (non supprimés) et leurs transitions. */
async function axes(conn) {
  const [axisRows, statusRows, transRows] = await Promise.all([
    db.q('SELECT id, code, label, entity, strict, position FROM status_axes ORDER BY position, id', [], conn),
    db.q(
      'SELECT id, axis_id, code, label, color, position, is_initial, active FROM statuses WHERE deleted_at IS NULL ORDER BY position, id',
      [],
      conn
    ),
    db.q('SELECT from_id, to_id FROM status_transitions', [], conn),
  ]);
  return axisRows.map((a) => {
    const statuses = statusRows.filter((s) => s.axis_id === a.id);
    const ids = new Set(statuses.map((s) => s.id));
    return {
      ...a,
      statuses,
      transitions: transRows.filter((t) => ids.has(t.from_id)).map((t) => [t.from_id, t.to_id]),
    };
  });
}

async function axisByCode(code, conn) {
  const axis = (await axes(conn)).find((a) => a.code === code);
  if (!axis) throw new Error(`Axe de statut inconnu : ${code}`);
  return axis;
}

/** Statut de départ d'un axe : celui marqué initial, sinon le premier actif. */
function initialOf(axis) {
  const active = axis.statuses.filter((s) => s.active);
  return (active.find((s) => s.is_initial) || active[0] || null)?.id ?? null;
}

/** Refuse un changement de statut interdit (statut d'un autre axe, inactif, ou transition non déclarée). */
function assertTransition(axis, fromId, toId) {
  if (toId == null) throw new HttpError(422, `${axis.label} : un statut est obligatoire.`);
  const to = axis.statuses.find((s) => s.id === toId);
  if (!to) throw new HttpError(422, `${axis.label} : statut inconnu.`);
  if (!to.active) throw new HttpError(422, `${axis.label} : le statut « ${to.label} » est désactivé.`);
  if (axis.strict && fromId != null && fromId !== toId) {
    const allowed = axis.transitions.some(([f, t]) => f === fromId && t === toId);
    if (!allowed) {
      const from = axis.statuses.find((s) => s.id === fromId);
      throw new HttpError(422, `${axis.label} : passage de « ${from ? from.label : '?'} » à « ${to.label} » non autorisé.`);
    }
  }
}

module.exports = { axes, axisByCode, initialOf, assertTransition };
