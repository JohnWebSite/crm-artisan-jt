// Méta-modèle exposé à l'interface, droits des rôles, transitions de statuts, réglages, vues, tableau de bord.
const express = require('express');
const db = require('../db');
const rbac = require('../core/rbac');
const entities = require('../core/entities');
const engine = require('../core/listEngine');
const statuses = require('../core/statuses');
const settings = require('../core/settings');
const journal = require('../core/journal');
const planning = require('./planning');
const profile = require('../profile');
const { HttpError } = require('../core/http');

/** Ce que l'interface a le droit de savoir d'une entité, pour cet utilisateur. */
function describe(def, user) {
  const canDo = (a) => rbac.can(user, def.perms[a]);
  return {
    name: def.name,
    label: def.label,
    labelOne: def.labelOne,
    hasDetailPage: !!def.detailPath,
    detailPath: def.detailPath || null,
    attachable: !!def.attachable,
    defaultSort: def.defaultSort,
    can: { read: canDo('read'), create: canDo('create'), update: canDo('update'), delete: canDo('delete'), export: def.perms.export !== undefined && canDo('export') },
    fields: def.fields
      .filter((f) => rbac.can(user, f.perm))
      .map((f) => ({
        name: f.name, label: f.label, type: f.type, group: f.group || null, help: f.help || null,
        required: !!(f.required || f.requiredOnCreate), list: !!f.list, form: f.form !== false && !f.readonly && f.type !== 'json',
        readonly: !!f.readonly, readonlyOnUpdate: !!f.readonlyOnUpdate, virtual: !!f.virtual,
        canWrite: !f.readonly && rbac.can(user, f.writePerm),
        options: f.options, ref: f.ref, axis: f.axis, default: f.default, search: !!f.search,
        // Une référence à recherche (trop de valeurs pour une liste) ne se filtre que sur vide / non vide.
        ops: f.virtual ? [] : f.search ? ['empty', 'notempty'] : engine.opsFor(f.type),
      })),
  };
}

function menu(user) {
  const can = (p) => rbac.can(user, p);
  const sections = [
    {
      title: null,
      items: [
        { label: 'Tableau de bord', path: '/', icon: 'home' },
        can('contacts.read') && { label: 'Fiches', path: '/fiches', icon: 'users' },
        can('appointments.read') && { label: 'Planning', path: '/planning', icon: 'calendar' },
        can('appointments.read') && { label: 'Rendez-vous', path: '/rendez-vous', icon: 'clock' },
        can('sales.read') && { label: 'Devis', path: '/devis', icon: 'file' },
        can('sales.read') && { label: 'Factures', path: '/factures', icon: 'euro' },
        can('sales.read') && { label: 'Pilotage', path: '/pilotage', icon: 'chart' },
      ],
    },
    {
      title: 'Administration',
      items: [
        can('users.manage') && { label: 'Utilisateurs', path: '/admin/users', icon: 'user' },
        can('roles.manage') && { label: 'Rôles et droits', path: '/admin/roles', icon: 'shield' },
        can('refs.manage') && { label: 'Équipes', path: '/admin/teams', icon: 'team' },
        can('refs.manage') && { label: 'Statuts', path: '/admin/statuts', icon: 'tag' },
        can('refs.manage') && { label: 'Types de rendez-vous', path: '/admin/appointment_types', icon: 'calendar' },
        can('products.manage') && { label: 'Catalogue', path: '/admin/products', icon: 'box' },
        can('refs.manage') && { label: 'Types de documents', path: '/admin/document_types', icon: 'file' },
        can('settings.manage') && { label: 'Réglages', path: '/admin/reglages', icon: 'settings' },
        can('journal.read') && { label: 'Journal', path: '/admin/journal', icon: 'list' },
      ],
    },
  ];
  const out = sections.map((s) => ({ ...s, items: s.items.filter(Boolean).map((i) => ({ ...i, label: profile.menu[i.path] || i.label })) }));
  // Entrées propres au profil métier, placées après l'entrée indiquée du menu principal.
  for (const extra of profile.extraMenu) {
    if (!can(extra.perm)) continue;
    const items = out[0].items;
    const at = items.findIndex((i) => i.path === extra.after);
    items.splice(at < 0 ? items.length : at + 1, 0, { label: extra.label, path: extra.path, icon: extra.icon });
  }
  return out.filter((s) => s.items.length);
}

function router() {
  const r = express.Router();

  r.get('/meta', async (req, res) => {
    const out = {};
    for (const def of Object.values(entities.defs)) out[def.name] = describe(def, req.user);
    res.json({ entities: out, axes: await statuses.axes(), menu: menu(req.user), terms: profile.terms, profile: profile.key });
  });

  // ── Tableau de bord ──
  r.get('/dashboard', async (req, res) => {
    const def = entities.get('contacts');
    // Séries par jour pour les graphiques : jours en chaînes « AAAA-MM-JJ », calculés à partir de la date du serveur SQL.
    const today = (await db.one("SELECT DATE_FORMAT(CURDATE(), '%Y-%m-%d') AS d")).d;
    const dayAt = (offset) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
    const series = (from, count, rows) => Array.from({ length: count }, (_, i) => dayAt(from + i)).map((day) => ({ day, n: rows.filter((r) => r === day).length }));
    let upcoming = null;
    let upcomingByDay = null;
    if (rbac.can(req.user, 'appointments.read')) {
      const next = await planning.fetch(req.user, { upcoming: true, limit: 500 });
      upcoming = next.slice(0, 8);
      // Un rendez-vous commencé avant aujourd'hui mais pas encore terminé compte pour aujourd'hui.
      upcomingByDay = series(0, 7, next.map((r) => { const d = String(r.starts_at).slice(0, 10); return d < today ? today : d; }));
    }
    const sales = await require('./sales').summary(req.user);
    if (!rbac.can(req.user, def.perms.read)) return res.json({ allowed: false, upcoming, upcoming_by_day: upcomingByDay, sales });
    const where = engine.buildWhere(def, req.user);
    const axes = (await statuses.axes()).filter((a) => a.entity === 'contacts');
    const created = await db.q(
      `SELECT DATE_FORMAT(t.created_at, '%Y-%m-%d') AS d FROM contacts t ${where.sql ? `${where.sql} AND` : 'WHERE'} t.created_at >= CURDATE() - INTERVAL 13 DAY`,
      where.args
    );
    const [totals, recent, ...byAxis] = await Promise.all([
      db.one(
        `SELECT COUNT(*) AS total, COALESCE(SUM(t.created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)), 0) AS week,
                COALESCE(SUM(DATE(t.created_at) = CURDATE()), 0) AS today FROM contacts t ${where.sql}`,
        where.args
      ),
      engine.list(def, req.user, { pageSize: 8 }),
      ...axes.map((a) => db.q(`SELECT t.\`status_${a.code}_id\` AS id, COUNT(*) AS n FROM contacts t ${where.sql} GROUP BY 1`, where.args)),
    ]);
    res.json({
      allowed: true,
      totals: { total: totals.total, week: Number(totals.week), today: Number(totals.today) },
      axes: axes.map((a, i) => ({
        code: a.code, label: a.label, field: `status_${a.code}_id`,
        counts: a.statuses.map((s) => ({ id: s.id, label: s.label, color: s.color, n: byAxis[i].find((x) => x.id === s.id)?.n || 0 })),
      })),
      recent: recent.rows,
      created_by_day: series(-13, 14, created.map((r) => r.d)),
      upcoming,
      upcoming_by_day: upcomingByDay,
      sales,
    });
  });

  // ── Rôles et droits ──
  r.get('/roles-permissions', rbac.requirePerm('roles.manage'), async (req, res) => {
    const roles = await db.q('SELECT id, code, label, scope, is_system FROM roles WHERE deleted_at IS NULL ORDER BY is_system DESC, label');
    const perms = await db.q('SELECT role_id, permission FROM role_permissions');
    res.json({
      catalog: rbac.CATALOG,
      roles: roles.map((role) => ({ ...role, permissions: perms.filter((p) => p.role_id === role.id).map((p) => p.permission) })),
    });
  });

  r.put('/roles/:id/permissions', rbac.requirePerm('roles.manage'), async (req, res) => {
    const role = await db.one('SELECT id, code, label FROM roles WHERE id = ? AND deleted_at IS NULL', [Number(req.params.id) || 0]);
    if (!role) throw new HttpError(404, 'Rôle introuvable.');
    if (role.code === 'admin') throw new HttpError(422, 'Le rôle Administrateur garde toujours tous les droits.');
    const wanted = [...new Set((Array.isArray(req.body.permissions) ? req.body.permissions : []).filter((p) => rbac.CODES.has(p)))];
    await db.tx(async (conn) => {
      await db.q('DELETE FROM role_permissions WHERE role_id = ?', [role.id], conn);
      if (wanted.length) await db.q('INSERT INTO role_permissions (role_id, permission) VALUES ?', [wanted.map((p) => [role.id, p])], conn);
    });
    await journal.log({ req, action: 'rights', entity: 'roles', entityId: role.id, summary: `Droits du rôle « ${role.label} » modifiés (${wanted.length} droits)` });
    res.json({ ok: true });
  });

  // ── Transitions de statuts ──
  r.put('/status-axes/:id', rbac.requirePerm('refs.manage'), async (req, res) => {
    const axis = (await statuses.axes()).find((a) => a.id === Number(req.params.id));
    if (!axis) throw new HttpError(404, 'Axe introuvable.');
    const ids = new Set(axis.statuses.map((s) => s.id));
    const pairs = (Array.isArray(req.body.transitions) ? req.body.transitions : [])
      .filter((p) => Array.isArray(p) && ids.has(p[0]) && ids.has(p[1]) && p[0] !== p[1])
      .map((p) => [p[0], p[1]]);
    const unique = [...new Map(pairs.map((p) => [p.join('>'), p])).values()];
    await db.tx(async (conn) => {
      await db.q('UPDATE status_axes SET strict = ? WHERE id = ?', [req.body.strict ? 1 : 0, axis.id], conn);
      if (ids.size) await db.q('DELETE FROM status_transitions WHERE from_id IN (?)', [[...ids]], conn);
      if (unique.length) await db.q('INSERT INTO status_transitions (from_id, to_id) VALUES ?', [unique], conn);
    });
    await journal.log({
      req, action: 'settings', entity: 'status_axes', entityId: axis.id,
      summary: `Transitions de l’axe « ${axis.label} » : ${req.body.strict ? `${unique.length} passage(s) autorisé(s)` : 'libres'}`,
    });
    res.json({ ok: true });
  });

  // ── Réglages ──
  r.get('/settings', rbac.requirePerm('settings.manage'), async (req, res) => {
    const values = await settings.all();
    res.json(Object.entries(settings.REGISTRY).map(([key, d]) => ({ key, type: d.type, label: d.label, group: d.group, min: d.min, max: d.max, options: d.options,
      // Un secret n'est jamais renvoyé : l'interface sait seulement s'il est renseigné.
      ...(d.type === 'secret' ? { value: '', is_set: !!values[key] } : { value: values[key] }),
    })));
  });

  r.put('/settings', rbac.requirePerm('settings.manage'), async (req, res) => {
    const before = await settings.all();
    const diff = [];
    const todo = [];
    for (const [key, value] of Object.entries(req.body || {})) {
      if (!settings.REGISTRY[key]) throw new HttpError(400, `Réglage inconnu : ${key}`);
      let v;
      try {
        v = settings.normalize(key, value);
      } catch (e) {
        throw new HttpError(422, e.message);
      }
      const secret = settings.REGISTRY[key].type === 'secret';
      if (secret && v === '') continue; // champ laissé vide : on garde le secret en place
      if (v !== before[key]) {
        todo.push([key, v]);
        diff.push({ field: key, label: settings.REGISTRY[key].label, from: secret ? (before[key] ? '•••' : null) : before[key], to: secret ? '•••' : v });
      }
    }
    for (const [key, v] of todo) await settings.set(key, v, req.user.id);
    if (diff.length) await journal.log({ req, action: 'settings', summary: `Réglages modifiés : ${diff.map((d) => d.label).join(', ')}`, diff });
    res.json({ ok: true });
  });

  // ── Vues enregistrées des listes ──
  r.get('/views', async (req, res) => {
    res.json(
      await db.q(
        `SELECT v.id, v.name, v.config, v.shared, v.user_id = ? AS mine, u.name AS owner
           FROM list_views v JOIN users u ON u.id = v.user_id
          WHERE v.entity = ? AND (v.user_id = ? OR v.shared = 1) ORDER BY v.name`,
        [req.user.id, String(req.query.entity || ''), req.user.id]
      )
    );
  });

  r.post('/views', async (req, res) => {
    const def = entities.get(String(req.body.entity || ''));
    if (!def || !rbac.can(req.user, def.perms.read)) throw new HttpError(400, 'Entité inconnue.');
    const name = String(req.body.name || '').trim().slice(0, 120);
    if (!name) throw new HttpError(422, 'Donnez un nom à la vue.');
    const config = JSON.stringify(req.body.config || {});
    if (config.length > 20000) throw new HttpError(422, 'Vue trop volumineuse.');
    const result = await db.q('INSERT INTO list_views (user_id, entity, name, config, shared) VALUES (?,?,?,?,?)', [
      req.user.id, def.name, name, config, req.body.shared ? 1 : 0,
    ]);
    res.status(201).json({ id: result.insertId });
  });

  r.delete('/views/:id', async (req, res) => {
    const result = await db.q('DELETE FROM list_views WHERE id = ? AND user_id = ?', [Number(req.params.id) || 0, req.user.id]);
    if (!result.affectedRows) throw new HttpError(404, 'Vue introuvable (seul son auteur peut la supprimer).');
    res.status(204).end();
  });

  return r;
}

module.exports = { router };
