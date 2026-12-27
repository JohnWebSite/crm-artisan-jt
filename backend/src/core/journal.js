// Journal lisible : qui a fait quoi, quand, avec le détail avant/après.
const db = require('../db');

const SENSITIVE = /pass|token|secret|iban|hash/i;

function maskDiff(diff) {
  if (!Array.isArray(diff)) return diff || null;
  return diff.map((d) => (SENSITIVE.test(d.field) ? { ...d, from: d.from == null ? null : '•••', to: '•••' } : d));
}

/**
 * Écrit une ligne de journal. Ne lève jamais : une trace qui échoue ne doit pas bloquer l'action.
 * @param {{req?, user?, action, entity?, entityId?, summary, diff?, result?}} e
 */
async function log(e) {
  try {
    const req = e.req;
    const user = e.user || (req && req.user) || null;
    await db.q(
      'INSERT INTO journal (user_id, action, entity, entity_id, summary, diff, result, ip, user_agent) VALUES (?,?,?,?,?,?,?,?,?)',
      [
        user ? user.id : null,
        e.action,
        e.entity || null,
        e.entityId || null,
        String(e.summary).slice(0, 500),
        e.diff ? JSON.stringify(maskDiff(e.diff)) : null,
        e.result || 'ok',
        req ? req.ip : null,
        req ? String(req.get('user-agent') || '').slice(0, 255) : null,
      ]
    );
  } catch (err) {
    console.error('[journal] écriture impossible :', err.message);
  }
}

module.exports = { log, maskDiff };
