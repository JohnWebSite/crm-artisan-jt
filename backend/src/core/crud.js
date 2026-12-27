// CRUD générique : une seule implémentation pour toutes les entités du registre.
// Chaque opération passe par les mêmes étapes : droit → périmètre → validation → règles (hooks) → écriture → journal.
const express = require('express');
const db = require('../db');
const rbac = require('./rbac');
const entities = require('./entities');
const engine = require('./listEngine');
const journal = require('./journal');
const { normalizePhone } = require('./phone');
const { HttpError } = require('./http');
const { fmtEuro } = require('./money');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

/** Convertit et contrôle une valeur selon le type du champ. Lève une Error au message lisible. */
async function cast(f, raw, conn) {
  if (f.type === 'bool') return raw === true || raw === 1 || raw === '1' ? 1 : 0;
  if (isBlank(raw)) return null;
  if (typeof raw === 'object') throw new Error('Valeur invalide');
  const s = String(raw).trim();
  switch (f.type) {
    case 'text':
    case 'textarea': {
      const max = f.max || (f.type === 'textarea' ? 10000 : 255);
      if (s.length > max) throw new Error(`${max} caractères maximum`);
      return s;
    }
    case 'email':
      if (s.length > 190 || !EMAIL.test(s)) throw new Error('Adresse e-mail invalide');
      return s.toLowerCase();
    case 'phone':
      return normalizePhone(s).display;
    case 'color':
      if (!/^#[0-9a-fA-F]{6}$/.test(s)) throw new Error('Couleur invalide');
      return s.toLowerCase();
    case 'select': {
      const opt = f.options.find((o) => String(o.value) === s);
      if (!opt) throw new Error('Valeur hors liste');
      return opt.value;
    }
    case 'int': {
      const n = Number(s);
      if (!Number.isInteger(n) || Math.abs(n) > 2147483647) throw new Error('Nombre entier attendu');
      return n;
    }
    case 'money': {
      // Un montant voyage toujours en centimes entiers.
      const n = Number(s);
      if (!Number.isInteger(n) || Math.abs(n) > 99999999) throw new Error('Montant invalide');
      return n;
    }
    case 'date':
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw new Error('Date invalide');
      return s;
    case 'datetime': {
      const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?$/);
      if (!m || Number.isNaN(Date.parse(`${m[1]}T${m[2]}`))) throw new Error('Date et heure invalides');
      return `${m[1]} ${m[2]}${m[3] || ':00'}`;
    }
    case 'ref': {
      const id = Number(s);
      const target = entities.get(f.ref);
      if (!Number.isInteger(id) || id <= 0) throw new Error('Référence invalide');
      const row = await db.one(
        `SELECT id FROM \`${target.table}\` WHERE id = ?${target.softDelete ? ' AND deleted_at IS NULL' : ''}`,
        [id],
        conn
      );
      if (!row) throw new Error('Élément introuvable');
      return id;
    }
    case 'status': {
      const id = Number(s);
      if (!Number.isInteger(id) || id <= 0) throw new Error('Statut invalide');
      return id; // l'appartenance à l'axe et la transition sont contrôlées par les règles de l'entité
    }
    case 'password':
      if (s.length < 10) throw new Error('10 caractères minimum');
      if (s.length > 200) throw new Error('200 caractères maximum');
      return String(raw);
    default:
      throw new Error('Champ non modifiable');
  }
}

/**
 * Valide un corps de requête. En modification, seules les clés ENVOYÉES sont traitées :
 * un champ absent n'est jamais remis à vide.
 */
async function validate(def, user, body, mode, conn) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Corps de requête invalide.');
  const out = {};
  const errors = {};
  for (const f of def.fields) {
    if (f.readonly || f.type === 'json' || !rbac.can(user, f.perm)) continue;
    const provided = Object.prototype.hasOwnProperty.call(body, f.name);
    const mayWrite = rbac.can(user, f.writePerm) && !(mode === 'update' && f.readonlyOnUpdate);
    if (!provided || !mayWrite) {
      if (mode === 'create') {
        if (f.default !== undefined) out[f.name] = f.default;
        else if ((f.required && !f.writePerm) || f.requiredOnCreate) errors[f.name] = 'Champ obligatoire';
      }
      continue;
    }
    let value;
    try {
      value = await cast(f, body[f.name], conn);
    } catch (e) {
      errors[f.name] = e.message;
      continue;
    }
    if (value === null) {
      if (f.virtual && mode === 'update') continue; // mot de passe laissé vide : inchangé
      if (f.required || (f.requiredOnCreate && mode === 'create')) {
        errors[f.name] = 'Champ obligatoire';
        continue;
      }
    }
    out[f.name] = value;
  }
  if (Object.keys(errors).length) throw new HttpError(422, 'Certains champs sont invalides.', { fields: errors });
  return out;
}

/** Valeur lisible d'un champ pour le journal (libellé d'un statut, d'une référence, Oui/Non…). */
async function display(f, v, conn) {
  if (v == null || v === '') return null;
  if (f.virtual || f.type === 'password') return '•••';
  if (f.type === 'bool') return Number(v) ? 'Oui' : 'Non';
  if (f.type === 'money') return fmtEuro(v);
  if (f.type === 'select') return f.options.find((o) => String(o.value) === String(v))?.label ?? String(v);
  if (f.type === 'status') return (await db.one('SELECT label FROM statuses WHERE id = ?', [v], conn))?.label ?? String(v);
  if (f.type === 'ref') {
    const t = entities.get(f.ref);
    return (await db.one(`SELECT ${t.labelSql('t')} AS label FROM \`${t.table}\` t WHERE t.id = ?`, [v], conn))?.label ?? String(v);
  }
  return String(v);
}

async function recordLabel(def, id, conn) {
  const row = await db.one(`SELECT ${def.labelSql('t')} AS label FROM \`${def.table}\` t WHERE t.id = ?`, [id], conn);
  return row ? row.label : `n° ${id}`;
}

const need = (def, user, action) => {
  const perm = def.perms[action] === undefined && action === 'options' ? def.perms.read : def.perms[action];
  if (action === 'export' && def.perms.export === undefined) throw new HttpError(403, 'Export non disponible.');
  if (!rbac.can(user, perm)) throw new HttpError(403, 'Action non autorisée.');
};

function listParams(query) {
  let filters = [];
  if (query.filters) {
    try {
      filters = JSON.parse(query.filters);
    } catch {
      throw new HttpError(400, 'Filtres illisibles.');
    }
  }
  return { page: query.page, pageSize: query.pageSize, sort: query.sort, dir: query.dir, q: query.q, filters };
}

async function createRecord(def, req, body) {
  const ctx = { user: req.user, req, force: req.query.force === '1', afterCommit: [] };
  const data = await validate(def, req.user, body, 'create');
  const id = await db.tx(async (conn) => {
    if (def.hooks?.beforeCreate) await def.hooks.beforeCreate(data, ctx, conn);
    const res = await db.q('INSERT INTO ?? SET ?', [def.table, data], conn);
    if (def.hooks?.afterCreate) await def.hooks.afterCreate(res.insertId, data, ctx, conn);
    return res.insertId;
  });
  for (const fn of ctx.afterCommit) await fn();
  await journal.log({ req, action: 'create', entity: def.name, entityId: id, summary: `Création — ${def.labelOne} « ${await recordLabel(def, id)} »` });
  return id;
}

async function updateRecord(def, req, id, body) {
  const ctx = { user: req.user, req, force: req.query.force === '1', afterCommit: [] };
  const result = await db.tx(async (conn) => {
    const before = await engine.getRaw(def, req.user, id, conn, { lock: true });
    if (!before) throw new HttpError(404, `${def.labelOne} introuvable.`);
    const patch = await validate(def, req.user, body, 'update', conn);
    for (const k of Object.keys(patch)) {
      const f = def.fieldMap[k];
      if (!f.virtual && String(patch[k] ?? '') === String(before[k] ?? '')) delete patch[k];
    }
    if (!Object.keys(patch).length) return null;
    const asked = Object.keys(patch);
    if (def.hooks?.beforeUpdate) await def.hooks.beforeUpdate(patch, before, ctx, conn);
    if (!Object.keys(patch).length) return null;

    const diff = [];
    for (const f of def.fields) {
      const touched = f.virtual ? asked.includes(f.name) : f.name in patch && String(patch[f.name] ?? '') !== String(before[f.name] ?? '');
      if (!touched) continue;
      diff.push({ field: f.name, label: f.label, from: f.virtual ? '•••' : await display(f, before[f.name], conn), to: f.virtual ? '•••' : await display(f, patch[f.name], conn) });
    }
    await db.q('UPDATE ?? SET ? WHERE id = ?', [def.table, patch, id], conn);
    if (def.hooks?.afterUpdate) await def.hooks.afterUpdate(id, patch, before, ctx, conn);
    return diff;
  });
  for (const fn of ctx.afterCommit) await fn();
  if (result && result.length) {
    await journal.log({
      req,
      action: 'update',
      entity: def.name,
      entityId: id,
      summary: `Modification — ${def.labelOne} « ${await recordLabel(def, id)} » : ${result.map((d) => d.label).join(', ')}`,
      diff: result,
    });
  }
  return !!result;
}

async function deleteRecord(def, req, id) {
  const ctx = { user: req.user, req };
  const label = await db.tx(async (conn) => {
    const before = await engine.getRaw(def, req.user, id, conn, { lock: true });
    if (!before) throw new HttpError(404, `${def.labelOne} introuvable.`);
    if (def.hooks?.beforeDelete) await def.hooks.beforeDelete(before, ctx, conn);
    const name = await recordLabel(def, id, conn);
    if (def.softDelete) await db.q('UPDATE ?? SET deleted_at = NOW() WHERE id = ?', [def.table, id], conn);
    else await db.q('DELETE FROM ?? WHERE id = ?', [def.table, id], conn);
    if (def.hooks?.afterDelete) await def.hooks.afterDelete(id, before, ctx, conn);
    return name;
  });
  await journal.log({ req, action: 'delete', entity: def.name, entityId: id, summary: `Suppression — ${def.labelOne} « ${label} »` });
}

// ───────────────────────────── Export CSV ─────────────────────────────
function csvCell(v) {
  if (v == null) return '';
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise les formules à l'ouverture dans un tableur
  return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

async function exportCsv(def, req, res) {
  const params = listParams(req.query);
  const rows = await engine.listAll(def, req.user, params);
  const fields = engine.visibleFields(def, req.user).filter((f) => f.type !== 'json');
  const statusLabels = Object.fromEntries((await db.q('SELECT id, label FROM statuses')).map((s) => [s.id, s.label]));
  const value = (f, row) => {
    const v = row[f.name];
    if (v == null) return '';
    if (f.type === 'ref') return row[`${f.name}__label`] ?? '';
    if (f.type === 'status') return statusLabels[v] ?? v;
    if (f.type === 'bool') return v ? 'Oui' : 'Non';
    if (f.type === 'money') return fmtEuro(v, { symbol: false });
    if (f.type === 'select') return f.options.find((o) => String(o.value) === String(v))?.label ?? v;
    return v;
  };
  const lines = [fields.map((f) => csvCell(f.label)).join(';')];
  for (const row of rows) lines.push(fields.map((f) => csvCell(value(f, row))).join(';'));
  await journal.log({ req, action: 'export', entity: def.name, summary: `Export — ${def.label} : ${rows.length} ligne(s)` });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${def.name}-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send('﻿' + lines.join('\r\n'));
}

// ───────────────────────────── Routes ─────────────────────────────
function router() {
  const r = express.Router();

  r.param('entity', (req, res, next, name) => {
    req.def = entities.get(name);
    next(req.def ? undefined : new HttpError(404, 'Entité inconnue.'));
  });
  r.param('id', (req, res, next, id) => {
    req.recordId = /^\d{1,10}$/.test(id) ? Number(id) : null;
    next(req.recordId ? undefined : new HttpError(404, 'Élément introuvable.'));
  });

  r.get('/:entity', async (req, res) => {
    need(req.def, req.user, 'read');
    res.json(await engine.list(req.def, req.user, listParams(req.query)));
  });

  r.get('/:entity/export.csv', async (req, res) => {
    need(req.def, req.user, 'export');
    await exportCsv(req.def, req, res);
  });

  r.get('/:entity/options', async (req, res) => {
    need(req.def, req.user, 'options');
    const ids = String(req.query.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 50);
    res.json(await engine.options(req.def, req.user, { q: req.query.q, ids }));
  });

  r.post('/:entity/bulk', async (req, res) => {
    need(req.def, req.user, 'update');
    const ids = Array.isArray(req.body.ids) ? [...new Set(req.body.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
    if (!ids.length || ids.length > 500) throw new HttpError(400, 'Sélection vide ou trop grande (500 lignes maximum).');
    let updated = 0;
    const errors = [];
    for (const id of ids) {
      try {
        if (await updateRecord(req.def, req, id, req.body.patch)) updated++;
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        errors.push({ id, error: e.message });
      }
    }
    res.json({ updated, errors });
  });

  r.post('/:entity', async (req, res) => {
    need(req.def, req.user, 'create');
    const id = await createRecord(req.def, req, req.body);
    res.status(201).json(await engine.getOne(req.def, req.user, id));
  });

  r.get('/:entity/:id', async (req, res) => {
    need(req.def, req.user, 'read');
    const row = await engine.getOne(req.def, req.user, req.recordId);
    if (!row) throw new HttpError(404, `${req.def.labelOne} introuvable.`);
    res.json(row);
  });

  r.patch('/:entity/:id', async (req, res) => {
    need(req.def, req.user, 'update');
    await updateRecord(req.def, req, req.recordId, req.body);
    // La modification peut avoir sorti la fiche du périmètre de l'auteur (changement de responsable).
    res.json((await engine.getOne(req.def, req.user, req.recordId)) || { id: req.recordId, __outOfScope: true });
  });

  r.delete('/:entity/:id', async (req, res) => {
    need(req.def, req.user, 'delete');
    await deleteRecord(req.def, req, req.recordId);
    res.status(204).end();
  });

  // Historique d'un enregistrement : mêmes droits que sa lecture.
  r.get('/:entity/:id/history', async (req, res) => {
    need(req.def, req.user, 'read');
    if (!(await engine.getOne(req.def, req.user, req.recordId))) throw new HttpError(404, `${req.def.labelOne} introuvable.`);
    res.json(
      await db.q(
        `SELECT j.id, j.at, j.action, j.summary, j.diff, u.name AS user
           FROM journal j LEFT JOIN users u ON u.id = j.user_id
          WHERE j.entity = ? AND j.entity_id = ? ORDER BY j.id DESC LIMIT 200`,
        [req.def.name, req.recordId]
      )
    );
  });

  return r;
}

module.exports = { router, validate, cast, createRecord, updateRecord, deleteRecord, csvCell };
