const mysql = require('mysql2/promise');
const config = require('./config');

const pool = mysql.createPool({
  ...config.db,
  charset: 'utf8mb4',
  dateStrings: true, // les dates restent des chaînes 'YYYY-MM-DD HH:MM:SS' : pas de décalage de fuseau
  waitForConnections: true,
  connectionLimit: 10,
});

/** Exécute une requête et renvoie les lignes. `conn` permet de rester dans une transaction. */
async function q(sql, params = [], conn = pool) {
  const [rows] = await conn.query(sql, params);
  return rows;
}

async function one(sql, params = [], conn = pool) {
  const rows = await q(sql, params, conn);
  return rows[0] || null;
}

/** Exécute `fn(conn)` dans une transaction : commit si tout va bien, rollback sinon. */
async function tx(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

module.exports = { pool, q, one, tx };
