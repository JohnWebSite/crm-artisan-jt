// Moteur de listes générique. Il construit le SQL à partir du méta-modèle :
// seuls des noms de colonnes déclarés entrent dans la requête, toutes les valeurs sont paramétrées.
const db = require('../db');
const rbac = require('./rbac');
const entities = require('./entities');
const { HttpError } = require('./http');

const TEXT_TYPES = new Set(['text', 'textarea', 'email', 'phone', 'color']);
const ORDERED_TYPES = new Set(['int', 'money', 'date', 'datetime']);
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

const likeEscape = (s) => String(s).replace(/[\\%_]/g, (c) => '\\' + c);

/** Champs que cet utilisateur a le droit de voir (les champs virtuels, ex. mot de passe, ne sont jamais lus). */
function visibleFields(def, user) {
  return def.fields.filter((f) => !f.virtual && rbac.can(user, f.perm));
}

/** Opérateurs autorisés pour un type de champ. */
function opsFor(type) {
  if (TEXT_TYPES.has(type)) return ['contains', 'ncontains', 'eq', 'ne', 'starts', 'ends', 'empty', 'notempty'];
  if (ORDERED_TYPES.has(type)) return ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'notempty'];
  if (type === 'bool') return ['eq'];
  if (type === 'select' || type === 'ref' || type === 'status') return ['in', 'nin', 'empty', 'notempty'];
  return [];
}

function filterSql(field, op, value) {
  const col = `t.\`${field.name}\``;
  const isDt = field.type === 'datetime';
  const dayStart = (v) => (isDt && DATE_ONLY.test(v) ? v + ' 00:00:00' : v);
  const dayEnd = (v) => (isDt && DATE_ONLY.test(v) ? v + ' 23:59:59' : v);
  if (!opsFor(field.type).includes(op)) throw new HttpError(400, `Filtre non pris en charge sur « ${field.label} ».`);

  switch (op) {
    case 'empty':
      return { sql: TEXT_TYPES.has(field.type) || field.type === 'select' ? `(${col} IS NULL OR ${col} = '')` : `${col} IS NULL`, args: [] };
    case 'notempty':
      return { sql: TEXT_TYPES.has(field.type) || field.type === 'select' ? `(${col} IS NOT NULL AND ${col} <> '')` : `${col} IS NOT NULL`, args: [] };
    case 'contains':
      return { sql: `${col} LIKE ?`, args: [`%${likeEscape(value)}%`] };
    case 'ncontains':
      return { sql: `(${col} IS NULL OR ${col} NOT LIKE ?)`, args: [`%${likeEscape(value)}%`] };
    case 'starts':
      return { sql: `${col} LIKE ?`, args: [`${likeEscape(value)}%`] };
    case 'ends':
      return { sql: `${col} LIKE ?`, args: [`%${likeEscape(value)}`] };
    case 'eq':
      if (isDt && DATE_ONLY.test(value)) return { sql: `${col} BETWEEN ? AND ?`, args: [dayStart(value), dayEnd(value)] };
      return { sql: `${col} = ?`, args: [field.type === 'bool' ? (Number(value) ? 1 : 0) : value] };
    case 'ne':
      if (isDt && DATE_ONLY.test(value)) return { sql: `(${col} IS NULL OR ${col} NOT BETWEEN ? AND ?)`, args: [dayStart(value), dayEnd(value)] };
      return { sql: `(${col} IS NULL OR ${col} <> ?)`, args: [value] };
    case 'gt':
      return { sql: `${col} > ?`, args: [dayEnd(value)] };
    case 'gte':
      return { sql: `${col} >= ?`, args: [dayStart(value)] };
    case 'lt':
      return { sql: `${col} < ?`, args: [dayStart(value)] };
    case 'lte':
      return { sql: `${col} <= ?`, args: [dayEnd(value)] };
    case 'between': {
      if (!Array.isArray(value) || value.length !== 2) throw new HttpError(400, 'Filtre « entre » : deux valeurs attendues.');
      return { sql: `${col} BETWEEN ? AND ?`, args: [dayStart(value[0]), dayEnd(value[1])] };
    }
    case 'in':
    case 'nin': {
      const list = (Array.isArray(value) ? value : [value]).filter((v) => v !== '' && v != null);
      if (!list.length) return null;
      return op === 'in' ? { sql: `${col} IN (?)`, args: [list] } : { sql: `(${col} IS NULL OR ${col} NOT IN (?))`, args: [list] };
    }
    default:
      throw new HttpError(400, 'Opérateur de filtre inconnu.');
  }
}

/** WHERE commun à la liste, au comptage et à l'export : suppression logique + périmètre + recherche + filtres. */
function buildWhere(def, user, { q, filters } = {}) {
  const where = [];
  const args = [];
  const visible = Object.fromEntries(visibleFields(def, user).map((f) => [f.name, f]));

  if (def.softDelete) where.push('t.deleted_at IS NULL');
  const scope = rbac.scopeWhere(def, user);
  if (scope) {
    where.push(scope.sql);
    args.push(...scope.args);
  }

  const term = String(q || '').trim();
  if (term) {
    const digits = term.replace(/\D/g, '');
    const parts = [];
    for (const f of Object.values(visible).filter((x) => x.searchable)) {
      parts.push(`t.\`${f.name}\` LIKE ?`);
      // Un téléphone se cherche quel que soit son format de saisie (espaces, points, +33).
      args.push(`%${likeEscape(f.type === 'phone' && digits.length >= 4 ? digits.replace(/^33/, '0') : term)}%`);
    }
    if (/^\d+$/.test(term)) {
      parts.push('t.`id` = ?');
      args.push(Number(term));
    }
    where.push(parts.length ? `(${parts.join(' OR ')})` : '0');
  }

  for (const flt of Array.isArray(filters) ? filters.slice(0, 30) : []) {
    const field = flt && visible[flt.field];
    if (!field) throw new HttpError(400, 'Filtre sur un champ inconnu.');
    const part = filterSql(field, flt.op, flt.value);
    if (part) {
      where.push(part.sql);
      args.push(...part.args);
    }
  }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

/** SELECT + jointures : chaque champ `ref` ramène aussi son libellé dans `<champ>__label`. */
function buildSelect(def, user) {
  const cols = [];
  const joins = [];
  for (const f of visibleFields(def, user)) {
    cols.push(`t.\`${f.name}\``);
    if (f.type === 'ref') {
      const target = entities.get(f.ref);
      const alias = `r_${f.name}`;
      joins.push(`LEFT JOIN \`${target.table}\` ${alias} ON ${alias}.id = t.\`${f.name}\``);
      cols.push(`${target.labelSql(alias)} AS \`${f.name}__label\``);
    }
  }
  return { cols: cols.join(', '), joins: joins.join(' ') };
}

function buildOrder(def, user, sort, dir) {
  const visible = Object.fromEntries(visibleFields(def, user).map((f) => [f.name, f]));
  const d = String(dir).toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  const field = visible[sort];
  if (!field || field.type === 'json') {
    const ds = def.defaultSort;
    const first = `t.\`${ds.field}\` ${ds.dir === 'asc' ? 'ASC' : 'DESC'}`;
    return `ORDER BY ${first}${ds.then ? `, t.\`${ds.then}\` ASC` : ''}, t.id DESC`;
  }
  const expr = field.type === 'ref' ? `\`${field.name}__label\`` : `t.\`${field.name}\``;
  return `ORDER BY ${expr} ${d}, t.id ${d}`;
}

async function list(def, user, params = {}) {
  const pageSize = Math.min(Math.max(parseInt(params.pageSize, 10) || 25, 1), 200);
  const page = Math.max(parseInt(params.page, 10) || 1, 1);
  const where = buildWhere(def, user, params);
  const { cols, joins } = buildSelect(def, user);
  const order = buildOrder(def, user, params.sort, params.dir);
  const [rows, count] = await Promise.all([
    db.q(`SELECT ${cols} FROM \`${def.table}\` t ${joins} ${where.sql} ${order} LIMIT ? OFFSET ?`, [...where.args, pageSize, (page - 1) * pageSize]),
    db.one(`SELECT COUNT(*) AS n FROM \`${def.table}\` t ${where.sql}`, where.args),
  ]);
  return { rows, total: count.n, page, pageSize };
}

/** Toutes les lignes correspondant aux critères, plafonnées (pour l'export). */
async function listAll(def, user, params = {}, cap = 20000) {
  const where = buildWhere(def, user, params);
  const { cols, joins } = buildSelect(def, user);
  const order = buildOrder(def, user, params.sort, params.dir);
  return db.q(`SELECT ${cols} FROM \`${def.table}\` t ${joins} ${where.sql} ${order} LIMIT ?`, [...where.args, cap]);
}

/** Une ligne par son id, avec libellés, en respectant périmètre et suppression logique. `null` si inaccessible. */
async function getOne(def, user, id, conn) {
  const where = buildWhere(def, user);
  const { cols, joins } = buildSelect(def, user);
  const sql = `SELECT ${cols} FROM \`${def.table}\` t ${joins} ${where.sql ? where.sql + ' AND' : 'WHERE'} t.id = ? LIMIT 1`;
  return db.one(sql, [...where.args, id], conn);
}

/** La ligne brute (toutes colonnes), avec le même contrôle d'accès. Sert de « avant » pour une modification. */
async function getRaw(def, user, id, conn, { lock = false } = {}) {
  const where = buildWhere(def, user);
  const sql = `SELECT t.* FROM \`${def.table}\` t ${where.sql ? where.sql + ' AND' : 'WHERE'} t.id = ? LIMIT 1${lock ? ' FOR UPDATE' : ''}`;
  return db.one(sql, [...where.args, id], conn);
}

/** Options d'une liste déroulante de référence : `[{ id, label }]`. */
async function options(def, user, { q, ids } = {}) {
  const where = [];
  const args = [];
  if (def.softDelete) where.push('t.deleted_at IS NULL');
  if (def.activeField) where.push(`t.\`${def.activeField}\` = 1`);
  const scope = rbac.scopeWhere(def, user);
  if (scope) {
    where.push(scope.sql);
    args.push(...scope.args);
  }
  const label = def.labelSql('t');
  if (q) {
    where.push(`${label} LIKE ?`);
    args.push(`%${likeEscape(q)}%`);
  }
  let sql = `SELECT t.id, ${label} AS label FROM \`${def.table}\` t ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
  // Une valeur déjà portée par la fiche reste proposée même si elle a été désactivée depuis.
  // (Jamais pour une entité cloisonnée : cela contournerait le périmètre.)
  if (!def.scope && Array.isArray(ids) && ids.length) {
    sql = `(${sql}) UNION (SELECT t.id, ${label} AS label FROM \`${def.table}\` t WHERE t.id IN (?))`;
    args.push(ids);
  }
  return db.q(`${sql} ORDER BY label LIMIT 300`, args);
}

module.exports = { visibleFields, opsFor, buildWhere, buildSelect, buildOrder, list, listAll, getOne, getRaw, options };
