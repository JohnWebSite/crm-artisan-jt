// Registre des entités : le méta-modèle qui pilote listes, filtres, exports, formulaires et droits.
//
// Ajouter une entité = une migration SQL + une déclaration ici. Le socle fournit alors seul :
// liste paginée/triée/filtrée, recherche, export CSV, fiche, création, modification partielle,
// suppression logique, journal avant/après, contrôle des droits et du périmètre.
//
// Champ : { name, label, type, required, list, form, readonly, readonlyOnUpdate, searchable,
//           options, ref, axis, perm (droit pour le voir), writePerm (droit pour l'écrire), group }
// Types : text, textarea, email, phone, int, bool, date, datetime, select, ref, status, color, password, json
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const db = require('../db');
const rbac = require('./rbac');
const settings = require('./settings');
const statuses = require('./statuses');
const { normalizePhone } = require('./phone');
const { HttpError } = require('./http');

const slug = (s) =>
  String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

const revokeSessions = (userId, conn) =>
  db.q('UPDATE sessions SET revoked_at = NOW() WHERE user_id = ? AND revoked_at IS NULL', [userId], conn);

const defs = {};

// ── Statuts : règles communes à toute entité qui porte des axes (colonnes status_<axe>_id) ──
const axesOf = async (entity, conn) => (await statuses.axes(conn)).filter((a) => a.entity === entity);

const logStatus = (conn, entity, id, axisId, from, to, userId) =>
  db.q('INSERT INTO status_history (entity, entity_id, axis_id, from_status_id, to_status_id, user_id) VALUES (?,?,?,?,?,?)', [
    entity, id, axisId, from ?? null, to ?? null, userId,
  ], conn);

const statusRules = (entity) => ({
  /** À la création : statut de départ de chaque axe, ou contrôle de celui fourni. */
  async onCreate(data, conn) {
    for (const axis of await axesOf(entity, conn)) {
      const col = `status_${axis.code}_id`;
      if (data[col] == null) data[col] = statuses.initialOf(axis);
      else statuses.assertTransition(axis, null, data[col]);
    }
  },
  /** À la modification : le passage demandé doit être permis. */
  async onUpdate(patch, before, conn) {
    for (const axis of await axesOf(entity, conn)) {
      const col = `status_${axis.code}_id`;
      if (col in patch) statuses.assertTransition(axis, before[col], patch[col]);
    }
  },
  /** Trace chaque changement dans l'historique des statuts. */
  async log(id, data, before, userId, conn) {
    for (const axis of await axesOf(entity, conn)) {
      const col = `status_${axis.code}_id`;
      if (col in data && data[col] != null) await logStatus(conn, entity, id, axis.id, before ? before[col] : null, data[col], userId);
    }
  },
});

// ───────────────────────────── Fiches ─────────────────────────────
defs.contacts = {
  table: 'contacts',
  label: 'Fiches',
  labelOne: 'Fiche',
  softDelete: true,
  attachable: true, // accepte commentaires et documents
  detailPath: '/fiches',
  scope: {
    owner: 'owner_id',
    team: 'team_id',
    // Un intervenant voit aussi la fiche des rendez-vous qui lui sont affectés.
    extra: (user, a) => ({
      sql: `EXISTS (SELECT 1 FROM appointments ap WHERE ap.contact_id = ${a}.id AND ap.assignee_id = ? AND ap.deleted_at IS NULL)`,
      args: [user.id],
    }),
  },
  perms: { read: 'contacts.read', create: 'contacts.create', update: 'contacts.update', delete: 'contacts.delete', export: 'contacts.export' },
  labelSql: (a) => `TRIM(CONCAT(COALESCE(${a}.first_name, ''), ' ', ${a}.last_name))`,
  defaultSort: { field: 'id', dir: 'desc' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true, list: true },
    { name: 'civility', label: 'Civilité', type: 'select', group: 'Identité', options: [{ value: 'M.', label: 'M.' }, { value: 'Mme', label: 'Mme' }, { value: 'Société', label: 'Société' }] },
    { name: 'last_name', label: 'Nom', type: 'text', required: true, searchable: true, list: true, max: 120, group: 'Identité' },
    { name: 'first_name', label: 'Prénom', type: 'text', searchable: true, list: true, max: 120, group: 'Identité' },
    { name: 'company', label: 'Société', type: 'text', searchable: true, max: 160, group: 'Identité' },
    { name: 'phone', label: 'Téléphone', type: 'phone', required: true, searchable: true, list: true, group: 'Coordonnées' },
    { name: 'phone2', label: 'Téléphone 2', type: 'phone', searchable: true, group: 'Coordonnées' },
    { name: 'email', label: 'E-mail', type: 'email', searchable: true, group: 'Coordonnées' },
    { name: 'address', label: 'Adresse', type: 'text', group: 'Adresse du chantier' },
    { name: 'zip', label: 'Code postal', type: 'text', max: 10, searchable: true, group: 'Adresse du chantier' },
    { name: 'city', label: 'Ville', type: 'text', max: 120, searchable: true, list: true, group: 'Adresse du chantier' },
    {
      name: 'source', label: 'Origine', type: 'select', list: true, group: 'Demande',
      options: ['Site web', 'Téléphone', 'Recommandation', 'Publicité', 'Ancien client', 'Autre'].map((v) => ({ value: v, label: v })),
    },
    { name: 'need', label: 'Demande du client', type: 'textarea', group: 'Demande' },
    { name: 'status_etape_id', label: 'Étape', type: 'status', axis: 'etape', list: true, form: false },
    { name: 'status_suivi_id', label: 'Suivi', type: 'status', axis: 'suivi', list: true, form: false },
    { name: 'owner_id', label: 'Responsable', type: 'ref', ref: 'users', list: true, writePerm: 'contacts.assign', group: 'Affectation' },
    { name: 'team_id', label: 'Équipe', type: 'ref', ref: 'teams', writePerm: 'contacts.assign', group: 'Affectation' },
    { name: 'created_at', label: 'Créée le', type: 'datetime', readonly: true, list: true },
    { name: 'updated_at', label: 'Modifiée le', type: 'datetime', readonly: true },
  ],
  hooks: {
    async beforeCreate(data, ctx, conn) {
      await applyContactRules(data, null, ctx, conn);
      data.public_key = crypto.randomBytes(32).toString('base64url');
      data.created_by = ctx.user.id;
      if (data.owner_id == null) data.owner_id = ctx.user.id;
      if (data.team_id == null) {
        const owner = await db.one('SELECT team_id FROM users WHERE id = ?', [data.owner_id], conn);
        data.team_id = owner ? owner.team_id : null;
      }
      await statusRules('contacts').onCreate(data, conn);
      if (!ctx.force && (await settings.flag('contacts.duplicate_check'))) {
        const dups = await findDuplicates(data, conn);
        if (dups.length) {
          throw new HttpError(409, 'Une fiche existe déjà avec ce téléphone ou cet e-mail.', { duplicates: dups });
        }
      }
    },
    async beforeUpdate(patch, before, ctx, conn) {
      await applyContactRules(patch, before, ctx, conn);
      // Changer de responsable entraîne son équipe, sauf si l'équipe est donnée explicitement.
      if ('owner_id' in patch && !('team_id' in patch) && patch.owner_id != null) {
        const owner = await db.one('SELECT team_id FROM users WHERE id = ?', [patch.owner_id], conn);
        if (owner && owner.team_id !== before.team_id) patch.team_id = owner.team_id;
      }
      await statusRules('contacts').onUpdate(patch, before, conn);
    },
    async afterCreate(id, data, ctx, conn) {
      await statusRules('contacts').log(id, data, null, ctx.user.id, conn);
    },
    async afterUpdate(id, patch, before, ctx, conn) {
      await statusRules('contacts').log(id, patch, before, ctx.user.id, conn);
    },
  },
};

async function applyContactRules(data, before, ctx, conn) {
  if (data.last_name && (await settings.flag('contacts.uppercase_lastname'))) data.last_name = data.last_name.toUpperCase();
  if ('phone' in data) data.phone_e164 = data.phone ? normalizePhone(data.phone).e164 : null;
  if (data.email) data.email = data.email.toLowerCase();
}

async function findDuplicates(data, conn) {
  const conds = [];
  const args = [];
  if (data.phone_e164) { conds.push('c.phone_e164 = ?'); args.push(data.phone_e164); }
  if (data.email) { conds.push('c.email = ?'); args.push(data.email); }
  if (!conds.length) return [];
  return db.q(
    `SELECT c.id, ${defs.contacts.labelSql('c')} AS name, c.city, u.name AS owner
       FROM contacts c LEFT JOIN users u ON u.id = c.owner_id
      WHERE c.deleted_at IS NULL AND (${conds.join(' OR ')}) ORDER BY c.id DESC LIMIT 5`,
    args,
    conn
  );
}

// ───────────────────────────── Utilisateurs ─────────────────────────────
defs.users = {
  table: 'users',
  label: 'Utilisateurs',
  labelOne: 'Utilisateur',
  softDelete: true,
  activeField: 'active',
  perms: { read: 'users.manage', create: 'users.manage', update: 'users.manage', delete: 'users.manage', options: null },
  labelSql: (a) => `${a}.name`,
  defaultSort: { field: 'name', dir: 'asc' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true },
    { name: 'name', label: 'Nom', type: 'text', required: true, searchable: true, list: true, max: 120 },
    { name: 'email', label: 'E-mail', type: 'email', required: true, searchable: true, list: true },
    { name: 'role_id', label: 'Rôle', type: 'ref', ref: 'roles', required: true, list: true },
    { name: 'team_id', label: 'Équipe', type: 'ref', ref: 'teams', list: true },
    { name: 'active', label: 'Actif', type: 'bool', list: true, default: 1 },
    { name: 'password', label: 'Mot de passe', type: 'password', virtual: true, requiredOnCreate: true, help: '10 caractères minimum. Laisser vide pour ne pas le changer.' },
    { name: 'last_login_at', label: 'Dernière connexion', type: 'datetime', readonly: true, list: true },
  ],
  hooks: {
    async beforeCreate(data) {
      data.email = data.email.toLowerCase();
      data.password_hash = await bcrypt.hash(data.password, 12);
      delete data.password;
    },
    async beforeUpdate(patch, before, ctx) {
      if (before.id === ctx.user.id && (patch.active === 0 || 'role_id' in patch)) {
        throw new HttpError(422, 'Vous ne pouvez pas désactiver votre propre compte ni changer votre propre rôle.');
      }
      if (patch.email) patch.email = patch.email.toLowerCase();
      if (patch.password) patch.password_hash = await bcrypt.hash(patch.password, 12);
      delete patch.password;
    },
    async afterUpdate(id, patch, before, ctx, conn) {
      // Mot de passe, rôle ou désactivation : les sessions ouvertes de ce compte tombent.
      if ('password_hash' in patch || 'role_id' in patch || patch.active === 0) await revokeSessions(id, conn);
    },
    async beforeDelete(before, ctx) {
      if (before.id === ctx.user.id) throw new HttpError(422, 'Vous ne pouvez pas supprimer votre propre compte.');
    },
    async afterDelete(id, before, ctx, conn) {
      await revokeSessions(id, conn);
    },
  },
};

// ───────────────────────────── Rôles ─────────────────────────────
defs.roles = {
  table: 'roles',
  label: 'Rôles',
  labelOne: 'Rôle',
  softDelete: true,
  perms: { read: 'roles.manage', create: 'roles.manage', update: 'roles.manage', delete: 'roles.manage', options: 'users.manage' },
  labelSql: (a) => `${a}.label`,
  defaultSort: { field: 'label', dir: 'asc' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true },
    { name: 'label', label: 'Libellé', type: 'text', required: true, searchable: true, list: true, max: 120 },
    { name: 'code', label: 'Code', type: 'text', list: true, readonlyOnUpdate: true, max: 40, help: 'Identifiant technique, figé après création. Vide = déduit du libellé.' },
    {
      name: 'scope', label: 'Périmètre des fiches', type: 'select', required: true, list: true, default: 'own',
      options: [{ value: 'own', label: 'Ses fiches' }, { value: 'team', label: 'Son équipe' }, { value: 'all', label: 'Toutes les fiches' }],
    },
    { name: 'is_system', label: 'Système', type: 'bool', readonly: true, list: true },
  ],
  hooks: {
    async beforeCreate(data) {
      data.code = slug(data.code || data.label);
      if (!data.code) throw new HttpError(422, 'Code invalide.');
    },
    async beforeDelete(before, ctx, conn) {
      if (before.is_system) throw new HttpError(422, 'Un rôle système ne peut pas être supprimé.');
      const used = await db.one('SELECT COUNT(*) AS n FROM users WHERE role_id = ? AND deleted_at IS NULL', [before.id], conn);
      if (used.n) throw new HttpError(422, `Ce rôle est attribué à ${used.n} utilisateur(s).`);
    },
  },
};

// ───────────────────────────── Équipes ─────────────────────────────
defs.teams = {
  table: 'teams',
  label: 'Équipes',
  labelOne: 'Équipe',
  softDelete: true,
  perms: { read: 'refs.manage', create: 'refs.manage', update: 'refs.manage', delete: 'refs.manage', options: null },
  labelSql: (a) => `${a}.name`,
  defaultSort: { field: 'name', dir: 'asc' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true },
    { name: 'name', label: 'Nom', type: 'text', required: true, searchable: true, list: true, max: 120 },
    { name: 'created_at', label: 'Créée le', type: 'datetime', readonly: true, list: true },
  ],
  hooks: {
    async beforeDelete(before, ctx, conn) {
      const used = await db.one('SELECT COUNT(*) AS n FROM users WHERE team_id = ? AND deleted_at IS NULL', [before.id], conn);
      if (used.n) throw new HttpError(422, `Cette équipe compte encore ${used.n} utilisateur(s).`);
    },
  },
};

// ───────────────────────────── Statuts ─────────────────────────────
defs.status_axes = {
  table: 'status_axes',
  label: 'Axes de statut',
  labelOne: 'Axe',
  perms: { read: 'refs.manage', create: '__never__', update: '__never__', delete: '__never__', options: 'refs.manage' },
  labelSql: (a) => `${a}.label`,
  defaultSort: { field: 'position', dir: 'asc' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true },
    { name: 'label', label: 'Libellé', type: 'text', list: true },
    { name: 'position', label: 'Ordre', type: 'int' },
  ],
};

defs.statuses = {
  table: 'statuses',
  label: 'Statuts',
  labelOne: 'Statut',
  softDelete: true,
  perms: { read: 'refs.manage', create: 'refs.manage', update: 'refs.manage', delete: 'refs.manage' },
  labelSql: (a) => `${a}.label`,
  defaultSort: { field: 'axis_id', dir: 'asc', then: 'position' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true },
    { name: 'axis_id', label: 'Axe', type: 'ref', ref: 'status_axes', required: true, list: true, readonlyOnUpdate: true },
    { name: 'label', label: 'Libellé', type: 'text', required: true, searchable: true, list: true, max: 120 },
    { name: 'code', label: 'Code', type: 'text', list: true, readonlyOnUpdate: true, max: 40, help: 'Identifiant stable utilisé par les automatismes. Figé après création.' },
    { name: 'color', label: 'Couleur', type: 'color', list: true, default: '#64748b' },
    { name: 'position', label: 'Ordre', type: 'int', list: true, default: 0 },
    { name: 'is_initial', label: 'Statut de départ', type: 'bool', list: true, default: 0 },
    { name: 'active', label: 'Actif', type: 'bool', list: true, default: 1 },
  ],
  hooks: {
    async beforeCreate(data) {
      data.code = slug(data.code || data.label);
      if (!data.code) throw new HttpError(422, 'Code invalide.');
    },
    async afterCreate(id, data, ctx, conn) {
      if (data.is_initial) await db.q('UPDATE statuses SET is_initial = 0 WHERE axis_id = ? AND id <> ?', [data.axis_id, id], conn);
    },
    async afterUpdate(id, patch, before, ctx, conn) {
      if (patch.is_initial) await db.q('UPDATE statuses SET is_initial = 0 WHERE axis_id = ? AND id <> ?', [before.axis_id, id], conn);
    },
    async beforeDelete(before, ctx, conn) {
      const axis = await db.one('SELECT code, entity FROM status_axes WHERE id = ?', [before.axis_id], conn);
      const target = defs[axis.entity];
      const used = await db.one(
        `SELECT COUNT(*) AS n FROM \`${target.table}\` WHERE \`status_${axis.code}_id\` = ? AND deleted_at IS NULL`,
        [before.id],
        conn
      );
      if (used.n) throw new HttpError(422, `Ce statut est porté par ${used.n} fiche(s). Désactivez-le plutôt que de le supprimer.`);
    },
  },
};

// ───────────────────────────── Types de documents ─────────────────────────────
defs.document_types = {
  table: 'document_types',
  label: 'Types de documents',
  labelOne: 'Type de document',
  softDelete: true,
  perms: { read: 'refs.manage', create: 'refs.manage', update: 'refs.manage', delete: 'refs.manage', options: null },
  labelSql: (a) => `${a}.label`,
  defaultSort: { field: 'label', dir: 'asc' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true },
    { name: 'label', label: 'Libellé', type: 'text', required: true, searchable: true, list: true, max: 120 },
    { name: 'code', label: 'Code', type: 'text', list: true, readonlyOnUpdate: true, max: 40, help: 'Vide = déduit du libellé.' },
  ],
  hooks: {
    async beforeCreate(data) {
      data.code = slug(data.code || data.label);
      if (!data.code) throw new HttpError(422, 'Code invalide.');
    },
  },
};

// ───────────────────────────── Rendez-vous ─────────────────────────────
defs.appointment_types = {
  table: 'appointment_types',
  label: 'Types de rendez-vous',
  labelOne: 'Type de rendez-vous',
  softDelete: true,
  perms: { read: 'refs.manage', create: 'refs.manage', update: 'refs.manage', delete: 'refs.manage', options: null },
  labelSql: (a) => `${a}.label`,
  defaultSort: { field: 'position', dir: 'asc' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true },
    { name: 'label', label: 'Libellé', type: 'text', required: true, searchable: true, list: true, max: 120 },
    { name: 'code', label: 'Code', type: 'text', list: true, readonlyOnUpdate: true, max: 40, help: 'Vide = déduit du libellé.' },
    { name: 'color', label: 'Couleur', type: 'color', list: true, default: '#2563eb' },
    { name: 'duration_min', label: 'Durée par défaut (minutes)', type: 'int', required: true, list: true, default: 60 },
    { name: 'position', label: 'Ordre', type: 'int', list: true, default: 0 },
  ],
  hooks: {
    async beforeCreate(data) {
      data.code = slug(data.code || data.label);
      if (!data.code) throw new HttpError(422, 'Code invalide.');
      checkDuration(data);
    },
    async beforeUpdate(patch) {
      checkDuration(patch);
    },
    async beforeDelete(before, ctx, conn) {
      const used = await db.one('SELECT COUNT(*) AS n FROM appointments WHERE type_id = ? AND deleted_at IS NULL', [before.id], conn);
      if (used.n) throw new HttpError(422, `Ce type est utilisé par ${used.n} rendez-vous.`);
    },
  },
};

function checkDuration(data) {
  if ('duration_min' in data && (data.duration_min < 5 || data.duration_min > 1440)) {
    throw new HttpError(422, 'Certains champs sont invalides.', { fields: { duration_min: 'Entre 5 et 1 440 minutes' } });
  }
}

/** Ajoute des minutes à une date « YYYY-MM-DD HH:MM:SS » sans passer par un fuseau horaire. */
function addMinutes(dt, minutes) {
  const [y, mo, d, h, mi, s] = dt.split(/[- :]/).map(Number);
  const x = new Date(y, mo - 1, d, h, mi + minutes, s || 0);
  const p = (n) => String(n).padStart(2, '0');
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}:${p(x.getSeconds())}`;
}
const minutesBetween = (a, b) => {
  const t = (dt) => {
    const [y, mo, d, h, mi] = dt.split(/[- :]/).map(Number);
    return new Date(y, mo - 1, d, h, mi).getTime();
  };
  return Math.round((t(b) - t(a)) / 60000);
};

defs.appointments = {
  table: 'appointments',
  label: 'Rendez-vous',
  labelOne: 'Rendez-vous',
  softDelete: true,
  scope: {
    owner: ['assignee_id', 'created_by'],
    team: 'team_id',
    // Qui voit une fiche (par son périmètre direct) voit aussi tous ses rendez-vous.
    extra: (user, a) => {
      const s = rbac.scopeWhere(defs.contacts, user, 'pc', { withExtra: false });
      return { sql: `EXISTS (SELECT 1 FROM contacts pc WHERE pc.id = ${a}.contact_id AND pc.deleted_at IS NULL AND ${s.sql})`, args: s.args };
    },
  },
  perms: { read: 'appointments.read', create: 'appointments.create', update: 'appointments.update', delete: 'appointments.delete', export: 'appointments.read' },
  labelSql: (a) => `DATE_FORMAT(${a}.starts_at, '%d/%m/%Y %H:%i')`,
  defaultSort: { field: 'starts_at', dir: 'desc' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true },
    { name: 'starts_at', label: 'Début', type: 'datetime', required: true, list: true },
    { name: 'ends_at', label: 'Fin', type: 'datetime', list: true, help: 'Vide = durée par défaut du type.' },
    { name: 'contact_id', label: 'Fiche', type: 'ref', ref: 'contacts', search: true, required: true, list: true, readonlyOnUpdate: true },
    { name: 'type_id', label: 'Type', type: 'ref', ref: 'appointment_types', required: true, list: true },
    { name: 'assignee_id', label: 'Intervenant', type: 'ref', ref: 'users', list: true, writePerm: 'appointments.assign', help: 'Vide = à affecter.' },
    { name: 'status_rdv_id', label: 'Statut', type: 'status', axis: 'rdv', list: true },
    { name: 'notes', label: 'Consignes', type: 'textarea' },
    { name: 'created_at', label: 'Créé le', type: 'datetime', readonly: true },
  ],
  hooks: {
    async beforeCreate(data, ctx, conn) {
      // La fiche doit être dans le périmètre de l'auteur : on ne pose pas un rendez-vous sur la fiche d'un autre.
      const engine = require('./listEngine');
      if (!rbac.can(ctx.user, defs.contacts.perms.read) || !(await engine.getRaw(defs.contacts, ctx.user, data.contact_id, conn))) {
        throw new HttpError(422, 'Certains champs sont invalides.', { fields: { contact_id: 'Fiche introuvable' } });
      }
      data.created_by = ctx.user.id;
      // Sans le droit d'affecter, on ne crée que ses propres rendez-vous.
      if (!rbac.can(ctx.user, 'appointments.assign')) data.assignee_id = ctx.user.id;
      await statusRules('appointments').onCreate(data, conn);
      await appointmentRules(data, null, ctx, conn);
    },
    async beforeUpdate(patch, before, ctx, conn) {
      await statusRules('appointments').onUpdate(patch, before, conn);
      await appointmentRules(patch, before, ctx, conn);
    },
    async afterCreate(id, data, ctx, conn) {
      await statusRules('appointments').log(id, data, null, ctx.user.id, conn);
      await markContactRdvPris(data.contact_id, ctx, conn);
    },
    async afterUpdate(id, patch, before, ctx, conn) {
      await statusRules('appointments').log(id, patch, before, ctx.user.id, conn);
    },
  },
};

async function appointmentRules(data, before, ctx, conn) {
  const cur = { ...(before || {}), ...data };
  if ('starts_at' in data || 'ends_at' in data || !before) {
    if (!('ends_at' in data) || data.ends_at == null) {
      // Déplacer le début conserve la durée ; à la création, la durée vient du type.
      let duration = before ? minutesBetween(before.starts_at, before.ends_at) : null;
      if (!before || data.ends_at === null) {
        const type = await db.one('SELECT duration_min FROM appointment_types WHERE id = ?', [cur.type_id], conn);
        duration = type ? type.duration_min : 60;
      }
      data.ends_at = addMinutes(cur.starts_at, duration);
      cur.ends_at = data.ends_at;
    }
    if (cur.ends_at <= cur.starts_at) {
      throw new HttpError(422, 'Certains champs sont invalides.', { fields: { ends_at: 'La fin doit être après le début' } });
    }
    if (minutesBetween(cur.starts_at, cur.ends_at) > 31 * 1440) {
      throw new HttpError(422, 'Certains champs sont invalides.', { fields: { ends_at: 'Un rendez-vous ne peut pas durer plus de 31 jours' } });
    }
  }
  if ('assignee_id' in data) {
    const who = data.assignee_id ? await db.one('SELECT team_id FROM users WHERE id = ?', [data.assignee_id], conn) : null;
    data.team_id = who ? who.team_id : null;
  }

  const moved = 'starts_at' in data || 'ends_at' in data || 'assignee_id' in data;
  if (moved && cur.assignee_id && !ctx.force && (await settings.flag('appointments.conflict_check'))) {
    const status = cur.status_rdv_id ? await db.one('SELECT code FROM statuses WHERE id = ?', [cur.status_rdv_id], conn) : null;
    if (!status || status.code !== 'annule') {
      const conflicts = await db.q(
        `SELECT a.id, a.starts_at, a.ends_at, ${defs.contacts.labelSql('c')} AS label
           FROM appointments a JOIN contacts c ON c.id = a.contact_id LEFT JOIN statuses s ON s.id = a.status_rdv_id
          WHERE a.deleted_at IS NULL AND a.assignee_id = ? AND a.id <> ? AND a.starts_at < ? AND a.ends_at > ?
            AND (s.code IS NULL OR s.code <> 'annule')
          ORDER BY a.starts_at LIMIT 5`,
        [cur.assignee_id, before ? before.id : 0, cur.ends_at, cur.starts_at],
        conn
      );
      if (conflicts.length) throw new HttpError(409, 'L’intervenant a déjà un rendez-vous sur ce créneau.', { conflicts });
    }
  }
}

/**
 * Fait passer une fiche à un statut donné, si elle est actuellement sur l'un des statuts de départ.
 * Tout repose sur les CODES des statuts : renommer un libellé ne casse aucun automatisme.
 * Renvoie true si la fiche a changé.
 */
async function moveContactStatus(conn, ctx, contactId, axisCode, targetCode, fromCodes, reason) {
  const axis = (await axesOf('contacts', conn)).find((a) => a.code === axisCode);
  const target = axis && axis.statuses.find((s) => s.code === targetCode && s.active);
  if (!target) return false;
  const col = `status_${axisCode}_id`;
  const contact = await db.one(`SELECT id, \`${col}\` AS cur FROM contacts WHERE id = ? FOR UPDATE`, [contactId], conn);
  if (!contact || contact.cur === target.id) return false;
  const current = axis.statuses.find((s) => s.id === contact.cur);
  if (current && !fromCodes.includes(current.code)) return false;
  await db.q(`UPDATE contacts SET \`${col}\` = ? WHERE id = ?`, [target.id, contactId], conn);
  await logStatus(conn, 'contacts', contactId, axis.id, contact.cur, target.id, ctx.user.id);
  const journal = require('./journal');
  const field = defs.contacts.fieldMap[col];
  ctx.afterCommit.push(() =>
    journal.log({
      req: ctx.req, action: 'update', entity: 'contacts', entityId: contactId,
      summary: `${field.label} passé à « ${target.label} » (${reason})`,
      diff: [{ field: col, label: field.label, from: current ? current.label : null, to: target.label }],
    })
  );
  return true;
}

/** Automatisme : un premier rendez-vous fait passer le suivi de la fiche à « RDV pris ». */
async function markContactRdvPris(contactId, ctx, conn) {
  if (!(await settings.flag('appointments.auto_rdv_pris'))) return;
  await moveContactStatus(conn, ctx, contactId, 'suivi', 'rdv_pris', ['a_traiter', 'a_rappeler', 'nrp'], 'rendez-vous créé');
}

// ───────────────────────────── Catalogue, devis, factures ─────────────────────────────
const UNITS = ['u', 'h', 'jour', 'forfait', 'm', 'm²', 'm³', 'kg', 'lot'];
const VAT_OPTIONS = [[0, '0 %'], [210, '2,1 %'], [550, '5,5 %'], [1000, '10 %'], [2000, '20 %']].map(([value, label]) => ({ value, label }));

defs.products = {
  table: 'products',
  label: 'Catalogue',
  labelOne: 'Article',
  softDelete: true,
  activeField: 'active',
  perms: { read: 'sales.read', create: 'products.manage', update: 'products.manage', delete: 'products.manage', export: 'products.manage' },
  labelSql: (a) => `${a}.label`,
  defaultSort: { field: 'label', dir: 'asc' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true },
    { name: 'ref', label: 'Référence', type: 'text', searchable: true, list: true, max: 40 },
    { name: 'label', label: 'Désignation', type: 'text', required: true, searchable: true, list: true, max: 190 },
    { name: 'description', label: 'Description (reprise sur le devis)', type: 'textarea' },
    { name: 'unit', label: 'Unité', type: 'select', required: true, list: true, default: 'u', options: UNITS.map((u) => ({ value: u, label: u })) },
    { name: 'price_ht_cents', label: 'Prix de vente HT', type: 'money', required: true, list: true, default: 0 },
    { name: 'vat_rate', label: 'TVA', type: 'select', required: true, list: true, default: 2000, options: VAT_OPTIONS },
    { name: 'active', label: 'Proposé dans les devis', type: 'bool', list: true, default: 1 },
  ],
};

// Qui voit une fiche (par son périmètre direct) voit aussi ses devis et ses factures.
const viaContact = (user, a) => {
  const s = rbac.scopeWhere(defs.contacts, user, 'pc', { withExtra: false });
  return { sql: `EXISTS (SELECT 1 FROM contacts pc WHERE pc.id = ${a}.contact_id AND pc.deleted_at IS NULL AND ${s.sql})`, args: s.args };
};
const statusCode = async (id, conn) => (id ? (await db.one('SELECT code FROM statuses WHERE id = ?', [id], conn))?.code : null);

// Les devis et factures s'écrivent par leur module (modules/sales.js) : lignes, totaux, numérotation et
// changements d'état y sont contrôlés. Le socle générique fournit la liste, l'export et la suppression.
defs.quotes = {
  table: 'quotes',
  label: 'Devis',
  labelOne: 'Devis',
  softDelete: true,
  detailPath: '/devis',
  scope: { owner: 'owner_id', team: 'team_id', extra: viaContact },
  perms: { read: 'sales.read', create: '__never__', update: '__never__', delete: 'quotes.write', export: 'sales.read' },
  labelSql: (a) => `COALESCE(${a}.number, CONCAT('Devis n° ', ${a}.id))`,
  defaultSort: { field: 'id', dir: 'desc' },
  fields: [
    { name: 'id', label: 'N° interne', type: 'int', readonly: true },
    { name: 'number', label: 'Numéro', type: 'text', searchable: true, list: true },
    { name: 'amendment_no', label: 'Avenant n°', type: 'int' },
    { name: 'contact_id', label: 'Client', type: 'ref', ref: 'contacts', search: true, list: true },
    { name: 'title', label: 'Objet', type: 'text', searchable: true, list: true },
    { name: 'issue_date', label: 'Date', type: 'date', list: true },
    { name: 'valid_until', label: 'Valable jusqu’au', type: 'date' },
    { name: 'status_devis_id', label: 'Statut', type: 'status', axis: 'devis', list: true },
    { name: 'total_ht_cents', label: 'Total HT', type: 'money', list: true },
    { name: 'total_ttc_cents', label: 'Total TTC', type: 'money', list: true },
    { name: 'owner_id', label: 'Auteur', type: 'ref', ref: 'users', list: true },
    { name: 'created_at', label: 'Créé le', type: 'datetime' },
  ],
  hooks: {
    async beforeDelete(before, ctx, conn) {
      if ((await statusCode(before.status_devis_id, conn)) === 'accepte') throw new HttpError(422, 'Un devis accepté ne se supprime pas.');
      const used = await db.one('SELECT COUNT(*) AS n FROM invoices WHERE quote_id = ? AND deleted_at IS NULL', [before.id], conn);
      if (used.n) throw new HttpError(422, 'Ce devis a déjà donné lieu à une facture.');
    },
  },
};

defs.invoices = {
  table: 'invoices',
  label: 'Factures',
  labelOne: 'Facture',
  softDelete: true,
  detailPath: '/factures',
  scope: { owner: 'owner_id', team: 'team_id', extra: viaContact },
  perms: { read: 'sales.read', create: '__never__', update: '__never__', delete: 'invoices.write', export: 'sales.read' },
  labelSql: (a) => `COALESCE(${a}.number, CONCAT('Brouillon n° ', ${a}.id))`,
  defaultSort: { field: 'id', dir: 'desc' },
  fields: [
    { name: 'id', label: 'N° interne', type: 'int', readonly: true },
    { name: 'kind', label: 'Nature', type: 'select', list: true, options: [{ value: 'invoice', label: 'Facture' }, { value: 'credit', label: 'Avoir' }] },
    { name: 'is_deposit', label: 'Acompte', type: 'bool', list: true },
    { name: 'situation_no', label: 'Situation n°', type: 'int' },
    { name: 'number', label: 'Numéro', type: 'text', searchable: true, list: true },
    { name: 'contact_id', label: 'Client', type: 'ref', ref: 'contacts', search: true, list: true },
    { name: 'title', label: 'Objet', type: 'text', searchable: true, list: true },
    { name: 'issue_date', label: 'Date', type: 'date', list: true },
    { name: 'due_date', label: 'Échéance', type: 'date', list: true },
    { name: 'status_facture_id', label: 'Statut', type: 'status', axis: 'facture', list: true },
    { name: 'total_ht_cents', label: 'Total HT', type: 'money', list: true },
    { name: 'total_ttc_cents', label: 'Total TTC', type: 'money', list: true },
    { name: 'paid_cents', label: 'Déjà réglé', type: 'money' },
    { name: 'balance_cents', label: 'Reste dû', type: 'money', list: true },
    { name: 'retention_cents', label: 'Retenue de garantie', type: 'money' },
    { name: 'retention_due', label: 'Retenue exigible le', type: 'date' },
    { name: 'paid_at', label: 'Soldée le', type: 'date' },
    { name: 'owner_id', label: 'Auteur', type: 'ref', ref: 'users' },
    { name: 'created_at', label: 'Créée le', type: 'datetime' },
  ],
  hooks: {
    // Une facture émise porte un numéro : elle ne se supprime plus, elle s'annule par un avoir.
    async beforeDelete(before) {
      if (before.number) throw new HttpError(422, 'Une facture émise ne se supprime pas : annulez-la par un avoir.');
    },
  },
};

// ───────────────────────────── Journal (lecture seule) ─────────────────────────────
defs.journal = {
  table: 'journal',
  label: 'Journal',
  labelOne: 'Événement',
  perms: { read: 'journal.read', create: '__never__', update: '__never__', delete: '__never__', export: 'journal.read' },
  labelSql: (a) => `${a}.summary`,
  defaultSort: { field: 'id', dir: 'desc' },
  fields: [
    { name: 'id', label: 'N°', type: 'int', readonly: true },
    { name: 'at', label: 'Date', type: 'datetime', list: true },
    { name: 'user_id', label: 'Utilisateur', type: 'ref', ref: 'users', list: true },
    {
      name: 'action', label: 'Action', type: 'select', list: true,
      options: [
        ['create', 'Création'], ['update', 'Modification'], ['delete', 'Suppression'], ['login', 'Connexion'],
        ['login_failed', 'Connexion refusée'], ['logout', 'Déconnexion'], ['export', 'Export'], ['comment', 'Commentaire'],
        ['document', 'Document'], ['settings', 'Réglages'], ['rights', 'Droits'],
      ].map(([value, label]) => ({ value, label })),
    },
    { name: 'summary', label: 'Détail', type: 'text', searchable: true, list: true },
    { name: 'entity', label: 'Objet', type: 'text', list: true },
    { name: 'entity_id', label: 'N° objet', type: 'int' },
    { name: 'result', label: 'Résultat', type: 'select', options: [{ value: 'ok', label: 'Réussi' }, { value: 'error', label: 'Échec' }] },
    { name: 'ip', label: 'Adresse IP', type: 'text' },
    { name: 'diff', label: 'Avant / après', type: 'json' },
  ],
};

// Profil métier : entités supplémentaires et vocabulaire (src/profile.js).
require('../profile').applyTo(defs, { db, HttpError, slug });

for (const [name, def] of Object.entries(defs)) {
  def.name = name;
  def.pk = 'id';
  def.fieldMap = Object.fromEntries(def.fields.map((f) => [f.name, f]));
}

module.exports = {
  defs,
  get: (name) => (Object.prototype.hasOwnProperty.call(defs, name) ? defs[name] : null),
  slug,
  addMinutes,
  minutesBetween,
  moveContactStatus,
  logStatus,
  UNITS,
};
