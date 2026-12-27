// Migrations versionnées : chaque fichier migrations/NNN_nom.sql est appliqué une seule fois, dans l'ordre.
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const config = require('./config');

async function migrate() {
  const conn = await mysql.createConnection({ ...config.db, multipleStatements: true, charset: 'utf8mb4' });
  try {
    await conn.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version VARCHAR(100) PRIMARY KEY, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB'
    );
    const [done] = await conn.query('SELECT version FROM schema_migrations');
    const applied = new Set(done.map((r) => r.version));
    const dir = path.join(__dirname, '..', 'migrations');
    // Migrations du socle, puis celles du profil métier (suivies sous « profil/fichier »).
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort().map((f) => ({ version: f, file: path.join(dir, f) }));
    const profile = require('./profile');
    if (profile.migrationsDir) {
      for (const f of fs.readdirSync(profile.migrationsDir).filter((x) => x.endsWith('.sql')).sort()) files.push({ version: `${profile.key}/${f}`, file: path.join(profile.migrationsDir, f) });
    }
    let count = 0;
    for (const { version, file } of files) {
      if (applied.has(version)) continue;
      process.stdout.write(`Migration ${version}… `);
      await conn.query(fs.readFileSync(file, 'utf8'));
      await conn.query('INSERT INTO schema_migrations (version) VALUES (?)', [version]);
      console.log('ok');
      count++;
    }
    console.log(count ? `${count} migration(s) appliquée(s).` : 'Base déjà à jour.');
  } finally {
    await conn.end();
  }
}

if (require.main === module) {
  migrate().catch((e) => {
    console.error('\nÉchec de la migration :', e.message);
    process.exit(1);
  });
}

module.exports = { migrate };
