const path = require('path');
// Une seconde instance (autre profil, autre base) pointe son propre fichier par CRM_ENV_FILE.
require('dotenv').config({ path: process.env.CRM_ENV_FILE || path.join(__dirname, '..', '.env'), quiet: true });

const env = process.env;

if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
  throw new Error('SESSION_SECRET manquant ou trop court dans backend/.env');
}

module.exports = {
  env: env.APP_ENV || 'dev',
  isProd: env.APP_ENV === 'prod',
  host: env.HOST || '127.0.0.1',
  port: Number(env.PORT || 4100),
  // Connexion par socket Unix si DB_SOCKET est défini (local, sans réseau), sinon par TCP.
  db: {
    ...(env.DB_SOCKET ? { socketPath: env.DB_SOCKET } : { host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306) }),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
  },
  sessionSecret: env.SESSION_SECRET,
  cookieSecure: env.COOKIE_SECURE === '1',
  // Deux CRM sur le même hôte (ports différents) partagent leurs cookies : chacun porte donc le sien.
  cookieName: env.COOKIE_NAME || 'crm_sid',
  // Profil métier (voir src/profile.js).
  profile: env.CRM_PROFILE || 'artisan',
  // Compte de démonstration (lecture seule) ouvert sans mot de passe depuis la page de connexion ; vide = désactivé.
  demoEmail: String(env.DEMO_EMAIL || '').trim().toLowerCase(),
  storageDir: env.STORAGE_DIR || path.join(__dirname, '..', 'storage'),
  frontendDist: path.join(__dirname, '..', '..', 'frontend', 'dist'),
};
