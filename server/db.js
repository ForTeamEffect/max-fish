'use strict';

const { Pool, types } = require('pg');
const config = require('./config');

// NUMERIC -> number (суммы у нас умеренные, точности double хватает с запасом)
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));

// BIGINT (id) -> number
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

const pool = new Pool({ connectionString: config.databaseUrl, max: 10 });

async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const res = await fn(client);
    await client.query('COMMIT');
    return res;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

module.exports = { pool, query: (...a) => pool.query(...a), tx };
