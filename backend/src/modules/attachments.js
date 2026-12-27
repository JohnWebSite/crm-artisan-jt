// Commentaires, rappels et documents rattachés à une fiche.
// L'accès passe toujours par la fiche parente : mêmes droits, même périmètre.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const db = require('../db');
const config = require('../config');
const rbac = require('../core/rbac');
const entities = require('../core/entities');
const engine = require('../core/listEngine');
const journal = require('../core/journal');
const { HttpError } = require('../core/http');

const ALLOWED_EXT = new Set(['pdf', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt']);
const INLINE_MIME = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp']);
const tmpDir = path.join(config.storageDir, 'tmp');
fs.mkdirSync(tmpDir, { recursive: true });
const upload = multer({ dest: tmpDir, limits: { fileSize: 15 * 1024 * 1024, files: 1 } });

/** Vérifie que l'utilisateur peut lire l'enregistrement parent et renvoie sa définition. */
async function parent(req, entity, entityId) {
  const def = entities.get(String(entity));
  const id = Number(entityId);
  if (!def || !def.attachable || !Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Rattachement invalide.');
  if (!rbac.can(req.user, def.perms.read) || !(await engine.getOne(def, req.user, id))) {
    throw new HttpError(404, `${def.labelOne} introuvable.`);
  }
  return { def, id };
}

function parseDateTime(v) {
  const m = String(v || '').match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/);
  if (!m || Number.isNaN(Date.parse(`${m[1]}T${m[2]}`))) throw new HttpError(422, 'Date de rappel invalide.');
  return `${m[1]} ${m[2]}:00`;
}

function router() {
  const r = express.Router();

  // ── Commentaires et rappels ──
  r.get('/comments', async (req, res) => {
    const p = await parent(req, req.query.entity, req.query.entity_id);
    res.json(
      await db.q(
        `SELECT c.id, c.body, c.created_at, c.remind_at, c.remind_done_at, c.remind_user_id, a.name AS author, ru.name AS remind_user
           FROM comments c JOIN users a ON a.id = c.author_id LEFT JOIN users ru ON ru.id = c.remind_user_id
          WHERE c.entity = ? AND c.entity_id = ? AND c.deleted_at IS NULL ORDER BY c.id DESC LIMIT 300`,
        [p.def.name, p.id]
      )
    );
  });

  r.post('/comments', rbac.requirePerm('comments.write'), async (req, res) => {
    const p = await parent(req, req.body.entity, req.body.entity_id);
    const body = String(req.body.body || '').trim();
    if (!body) throw new HttpError(422, 'Le commentaire est vide.');
    if (body.length > 5000) throw new HttpError(422, 'Commentaire trop long (5 000 caractères maximum).');
    const remindAt = req.body.remind_at ? parseDateTime(req.body.remind_at) : null;
    const result = await db.q('INSERT INTO comments (entity, entity_id, body, author_id, remind_at, remind_user_id) VALUES (?,?,?,?,?,?)', [
      p.def.name, p.id, body, req.user.id, remindAt, remindAt ? req.user.id : null,
    ]);
    await journal.log({
      req, action: 'comment', entity: p.def.name, entityId: p.id,
      summary: remindAt ? `Rappel programmé le ${remindAt.slice(0, 16)}` : 'Commentaire ajouté',
    });
    res.status(201).json({ id: result.insertId });
  });

  // Mes rappels : échus, plus ceux des 7 prochains jours.
  r.get('/reminders', async (req, res) => {
    const def = entities.get('contacts');
    const scope = rbac.scopeWhere(def, req.user, 'k');
    const rows = await db.q(
      `SELECT c.id, c.body, c.remind_at, c.entity, c.entity_id, ${def.labelSql('k')} AS record_label, (c.remind_at <= NOW()) AS due
         FROM comments c JOIN contacts k ON k.id = c.entity_id AND k.deleted_at IS NULL
        WHERE c.entity = 'contacts' AND c.deleted_at IS NULL AND c.remind_user_id = ? AND c.remind_done_at IS NULL
          AND c.remind_at <= DATE_ADD(NOW(), INTERVAL 7 DAY) ${scope ? 'AND ' + scope.sql : ''}
        ORDER BY c.remind_at LIMIT 100`,
      [req.user.id, ...(scope ? scope.args : [])]
    );
    res.json(rows);
  });

  r.post('/reminders/:id/done', async (req, res) => {
    const result = await db.q('UPDATE comments SET remind_done_at = NOW() WHERE id = ? AND remind_user_id = ? AND remind_done_at IS NULL', [
      Number(req.params.id) || 0, req.user.id,
    ]);
    if (!result.affectedRows) throw new HttpError(404, 'Rappel introuvable.');
    res.json({ ok: true });
  });

  // ── Documents ──
  r.get('/documents', async (req, res) => {
    const p = await parent(req, req.query.entity, req.query.entity_id);
    res.json(
      await db.q(
        `SELECT d.id, d.original_name, d.mime, d.size, d.created_at, d.type_id, t.label AS type_label, u.name AS uploaded_by
           FROM documents d LEFT JOIN document_types t ON t.id = d.type_id JOIN users u ON u.id = d.uploaded_by
          WHERE d.entity = ? AND d.entity_id = ? AND d.deleted_at IS NULL ORDER BY d.id DESC`,
        [p.def.name, p.id]
      )
    );
  });

  r.post('/documents', rbac.requirePerm('documents.write'), upload.single('file'), async (req, res) => {
    const file = req.file;
    try {
      if (!file) throw new HttpError(422, 'Aucun fichier reçu.');
      const p = await parent(req, req.body.entity, req.body.entity_id);
      // multer lit le nom en latin1 : on le remet en UTF-8.
      const original = path.basename(Buffer.from(file.originalname, 'latin1').toString('utf8')).slice(0, 255);
      const ext = original.includes('.') ? original.split('.').pop().toLowerCase() : '';
      if (!ALLOWED_EXT.has(ext)) throw new HttpError(422, `Type de fichier non accepté (.${ext || '?'}).`);
      let typeId = null;
      if (req.body.type_id) {
        const type = await db.one('SELECT id FROM document_types WHERE id = ? AND deleted_at IS NULL', [Number(req.body.type_id) || 0]);
        if (!type) throw new HttpError(422, 'Type de document inconnu.');
        typeId = type.id;
      }
      const stored = crypto.randomBytes(24).toString('hex') + '.' + ext;
      const dir = path.join(config.storageDir, p.def.name, String(p.id));
      fs.mkdirSync(dir, { recursive: true });
      fs.renameSync(file.path, path.join(dir, stored));
      const result = await db.q(
        'INSERT INTO documents (entity, entity_id, type_id, original_name, stored_name, mime, size, uploaded_by) VALUES (?,?,?,?,?,?,?,?)',
        [p.def.name, p.id, typeId, original, stored, file.mimetype.slice(0, 120), file.size, req.user.id]
      );
      await journal.log({ req, action: 'document', entity: p.def.name, entityId: p.id, summary: `Document ajouté : ${original}` });
      res.status(201).json({ id: result.insertId });
    } catch (e) {
      if (file && fs.existsSync(file.path)) fs.unlinkSync(file.path);
      throw e;
    }
  });

  async function loadDoc(req) {
    const doc = await db.one('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL', [Number(req.params.id) || 0]);
    if (!doc) throw new HttpError(404, 'Document introuvable.');
    await parent(req, doc.entity, doc.entity_id);
    return doc;
  }

  // Les fichiers ne sont jamais servis directement : toujours par cette passerelle, après contrôle d'accès.
  r.get('/documents/:id/download', async (req, res) => {
    const doc = await loadDoc(req);
    const file = path.join(config.storageDir, doc.entity, String(doc.entity_id), doc.stored_name);
    if (!fs.existsSync(file)) throw new HttpError(404, 'Fichier manquant sur le serveur.');
    const inline = INLINE_MIME.has(doc.mime) && req.query.inline === '1';
    res.setHeader('Content-Type', inline ? doc.mime : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(doc.original_name)}`);
    res.setHeader('Cache-Control', 'private, no-store');
    fs.createReadStream(file).pipe(res);
  });

  r.delete('/documents/:id', rbac.requirePerm('documents.delete'), async (req, res) => {
    const doc = await loadDoc(req);
    await db.q('UPDATE documents SET deleted_at = NOW() WHERE id = ?', [doc.id]);
    await journal.log({ req, action: 'document', entity: doc.entity, entityId: doc.entity_id, summary: `Document supprimé : ${doc.original_name}` });
    res.status(204).end();
  });

  return r;
}

module.exports = { router };
