// Droits : les rôles et leurs permissions sont en base. Le code ne teste JAMAIS un identifiant de rôle,
// seulement une permission (`can`) et un périmètre (`scopeWhere`).
const { HttpError } = require('./http');

/** Catalogue des permissions connues du code. Les rôles en cochent un sous-ensemble. */
const CATALOG = [
  { code: 'contacts.read', label: 'Voir les fiches', group: 'Fiches' },
  { code: 'contacts.create', label: 'Créer une fiche', group: 'Fiches' },
  { code: 'contacts.update', label: 'Modifier une fiche', group: 'Fiches' },
  { code: 'contacts.delete', label: 'Supprimer une fiche', group: 'Fiches' },
  { code: 'contacts.export', label: 'Exporter les fiches', group: 'Fiches' },
  { code: 'contacts.assign', label: 'Changer le responsable ou l’équipe', group: 'Fiches' },
  { code: 'comments.write', label: 'Écrire des commentaires et rappels', group: 'Fiches' },
  { code: 'documents.write', label: 'Ajouter des documents', group: 'Fiches' },
  { code: 'documents.delete', label: 'Supprimer des documents', group: 'Fiches' },
  { code: 'appointments.read', label: 'Voir les rendez-vous et le planning', group: 'Rendez-vous' },
  { code: 'appointments.create', label: 'Créer un rendez-vous', group: 'Rendez-vous' },
  { code: 'appointments.update', label: 'Modifier ou déplacer un rendez-vous', group: 'Rendez-vous' },
  { code: 'appointments.delete', label: 'Supprimer un rendez-vous', group: 'Rendez-vous' },
  { code: 'appointments.assign', label: 'Affecter un rendez-vous à un intervenant', group: 'Rendez-vous' },
  { code: 'sales.read', label: 'Voir les devis et les factures', group: 'Devis et factures' },
  { code: 'quotes.write', label: 'Créer et modifier des devis', group: 'Devis et factures' },
  { code: 'invoices.write', label: 'Préparer des factures (brouillons)', group: 'Devis et factures' },
  { code: 'invoices.emit', label: 'Émettre une facture ou un avoir, enregistrer un paiement', group: 'Devis et factures' },
  { code: 'sales.send', label: 'Envoyer devis et factures par e-mail', group: 'Devis et factures' },
  { code: 'products.manage', label: 'Gérer le catalogue', group: 'Devis et factures' },
  { code: 'users.manage', label: 'Gérer les utilisateurs', group: 'Administration' },
  { code: 'roles.manage', label: 'Gérer les rôles et les droits', group: 'Administration' },
  { code: 'refs.manage', label: 'Gérer les listes (équipes, statuts, types)', group: 'Administration' },
  { code: 'settings.manage', label: 'Modifier les réglages', group: 'Administration' },
  { code: 'journal.read', label: 'Consulter le journal', group: 'Administration' },
];
const CODES = new Set(CATALOG.map((p) => p.code));

function can(user, perm) {
  return !perm || user.perms.has(perm);
}

function requirePerm(perm) {
  return (req, res, next) => (can(req.user, perm) ? next() : next(new HttpError(403, 'Action non autorisée.')));
}

/**
 * Politique de périmètre UNIQUE, appliquée aux listes, aux fiches, aux exports et aux pièces liées.
 * Renvoie `null` (pas de restriction) ou `{ sql, args }` à ajouter au WHERE.
 *
 * Une entité se déclare cloisonnée avec `scope: { owner, team, extra }` :
 *  - `owner` : colonne (ou liste de colonnes) désignant un utilisateur à qui la ligne « appartient » ;
 *  - `team`  : colonne de l'équipe, prise en compte pour un rôle au périmètre « équipe » ;
 *  - `extra(user, alias)` : accès supplémentaire propre à l'entité (ex. la fiche d'un rendez-vous qui m'est affecté).
 * Les conditions s'additionnent (OU). `withExtra: false` donne le périmètre direct seul.
 */
function scopeWhere(def, user, alias = 't', { withExtra = true } = {}) {
  if (!def.scope || user.scope === 'all') return null;
  const parts = [];
  const args = [];
  if (user.scope === 'team' && user.team_id && def.scope.team) {
    parts.push(`${alias}.\`${def.scope.team}\` = ?`);
    args.push(user.team_id);
  }
  for (const col of [].concat(def.scope.owner)) {
    parts.push(`${alias}.\`${col}\` = ?`);
    args.push(user.id);
  }
  const extra = withExtra && def.scope.extra ? def.scope.extra(user, alias) : null;
  if (extra) {
    parts.push(extra.sql);
    args.push(...extra.args);
  }
  return { sql: `(${parts.join(' OR ')})`, args };
}

module.exports = { CATALOG, CODES, can, requirePerm, scopeWhere };
