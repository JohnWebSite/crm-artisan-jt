// Authentification : session par cookie HttpOnly, jeton aléatoire stocké haché, révocable,
// limitation des tentatives, jeton anti-CSRF exigé sur toute écriture.
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcrypt');
const db = require('../db');
const config = require('../config');
const settings = require('./settings');
const journal = require('./journal');
const { HttpError } = require('./http');

const COOKIE = config.cookieName;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const csrfFor = (token) => crypto.createHmac('sha256', config.sessionSecret).update(token).digest('base64url');
// Empreinte factice : un compte inconnu coûte le même temps de calcul qu'un compte existant.
const DUMMY_HASH = bcrypt.hashSync('compte-inexistant', 12);

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function cookieOptions(days) {
  return { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/', maxAge: days * 86400000 };
}

/** Charge l'utilisateur de la session courante dans req.user, ou répond 401. */
async function authenticate(req, res, next) {
  const token = req.cookies && req.cookies[COOKIE];
  if (!token) throw new HttpError(401, 'Connexion requise.');
  const row = await db.one(
    `SELECT s.id AS session_id, s.last_seen_at, u.id, u.name, u.email, u.team_id, u.role_id,
            r.code AS role_code, r.label AS role_label, r.scope
       FROM sessions s
       JOIN users u ON u.id = s.user_id AND u.active = 1 AND u.deleted_at IS NULL
       JOIN roles r ON r.id = u.role_id AND r.deleted_at IS NULL
      WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > NOW()`,
    [sha256(token)]
  );
  if (!row) {
    res.clearCookie(COOKIE, { path: '/' });
    throw new HttpError(401, 'Session expirée.');
  }
  const perms = await db.q('SELECT permission FROM role_permissions WHERE role_id = ?', [row.role_id]);
  req.user = { ...row, perms: new Set(perms.map((p) => p.permission)) };
  req.sessionToken = token;

  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !safeEqual(req.get('x-csrf-token') || '', csrfFor(token))) {
    throw new HttpError(403, 'Jeton de sécurité invalide. Rechargez la page.');
  }
  // Session glissante, sans écrire en base à chaque requête.
  if (Date.now() - new Date(row.last_seen_at.replace(' ', 'T')).getTime() > 5 * 60000) {
    const days = Number(await settings.get('session.days'));
    await db.q('UPDATE sessions SET last_seen_at = NOW(), expires_at = DATE_ADD(NOW(), INTERVAL ? DAY) WHERE id = ?', [days, row.session_id]);
  }
  next();
}

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email, team_id: u.team_id, role: { code: u.role_code, label: u.role_label, scope: u.scope } };
}

function router() {
  const r = express.Router();

  r.post('/login', async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase().slice(0, 190);
    const password = String(req.body.password || '');
    if (!email || !password) throw new HttpError(400, 'E-mail et mot de passe requis.');

    const fails = await db.one(
      `SELECT SUM(email = ?) AS by_email, COUNT(*) AS by_ip FROM login_attempts
        WHERE success = 0 AND at > DATE_SUB(NOW(), INTERVAL 15 MINUTE) AND (email = ? OR ip = ?)`,
      [email, email, req.ip]
    );
    if (Number(fails.by_email) >= 5 || Number(fails.by_ip) >= 20) {
      throw new HttpError(429, 'Trop de tentatives. Réessayez dans 15 minutes.');
    }

    const user = await db.one('SELECT id, name, password_hash FROM users WHERE email = ? AND active = 1 AND deleted_at IS NULL', [email]);
    const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    await db.q('INSERT INTO login_attempts (email, ip, success) VALUES (?,?,?)', [email, req.ip, user && ok ? 1 : 0]);
    if (!user || !ok) {
      await journal.log({ req, action: 'login_failed', summary: `Connexion refusée pour ${email}`, result: 'error' });
      throw new HttpError(401, 'E-mail ou mot de passe incorrect.');
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const days = Number(await settings.get('session.days'));
    await db.q(
      'INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? DAY), ?, ?)',
      [sha256(token), user.id, days, req.ip, String(req.get('user-agent') || '').slice(0, 255)]
    );
    await db.q('UPDATE users SET last_login_at = NOW() WHERE id = ?', [user.id]);
    await journal.log({ req, user, action: 'login', summary: `Connexion de ${user.name}` });
    res.cookie(COOKIE, token, cookieOptions(days));
    res.json({ ok: true });
  });

  // Accès de démonstration : une session courte sur le compte désigné par DEMO_EMAIL, sans mot de passe.
  r.get('/demo', (req, res) => res.json({ enabled: Boolean(config.demoEmail) }));
  r.post('/demo', async (req, res) => {
    if (!config.demoEmail) throw new HttpError(404, 'Démonstration désactivée.');
    const user = await db.one('SELECT id, name FROM users WHERE email = ? AND active = 1 AND deleted_at IS NULL', [config.demoEmail]);
    if (!user) throw new HttpError(404, 'Démonstration désactivée.');
    const recent = await db.one('SELECT COUNT(*) AS n, SUM(ip = ?) AS mine FROM sessions WHERE user_id = ? AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)', [req.ip, user.id]);
    if (Number(recent.n) >= 200 || Number(recent.mine) >= 20) throw new HttpError(429, 'Trop de démonstrations ouvertes. Réessayez plus tard.');
    const token = crypto.randomBytes(32).toString('base64url');
    await db.q(
      'INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 1 DAY), ?, ?)',
      [sha256(token), user.id, req.ip, String(req.get('user-agent') || '').slice(0, 255)]
    );
    res.cookie(COOKIE, token, cookieOptions(1));
    res.json({ ok: true });
  });

  r.get('/me', authenticate, async (req, res) => {
    const all = await settings.all();
    const pub = Object.fromEntries(Object.entries(settings.REGISTRY).filter(([, d]) => d.public).map(([k]) => [k, all[k]]));
    res.json({ user: publicUser(req.user), permissions: [...req.user.perms], csrf: csrfFor(req.sessionToken), settings: pub });
  });

  r.post('/logout', authenticate, async (req, res) => {
    await db.q('UPDATE sessions SET revoked_at = NOW() WHERE id = ?', [req.user.session_id]);
    await journal.log({ req, action: 'logout', summary: `Déconnexion de ${req.user.name}` });
    res.clearCookie(COOKIE, { path: '/' });
    res.json({ ok: true });
  });

  r.post('/password', authenticate, async (req, res) => {
    const current = String(req.body.current || '');
    const next = String(req.body.next || '');
    if (config.demoEmail && req.user.email === config.demoEmail) throw new HttpError(403, 'Le mot de passe du compte de démonstration ne se change pas.');
    if (next.length < 10 || next.length > 200) throw new HttpError(422, 'Le nouveau mot de passe doit faire au moins 10 caractères.');
    const row = await db.one('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
    if (!(await bcrypt.compare(current, row.password_hash))) throw new HttpError(422, 'Mot de passe actuel incorrect.');
    await db.q('UPDATE users SET password_hash = ? WHERE id = ?', [await bcrypt.hash(next, 12), req.user.id]);
    // Toutes les autres sessions de ce compte tombent.
    await db.q('UPDATE sessions SET revoked_at = NOW() WHERE user_id = ? AND id <> ? AND revoked_at IS NULL', [req.user.id, req.user.session_id]);
    await journal.log({ req, action: 'update', entity: 'users', entityId: req.user.id, summary: `${req.user.name} a changé son mot de passe` });
    res.json({ ok: true });
  });

  return r;
}

module.exports = { router, authenticate };
