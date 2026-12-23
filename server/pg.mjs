// PostgreSQL 연결 어댑터. DATABASE_URL이 있으면 공용 PostgreSQL(comfymui-db)에,
// 없으면 같은 SQL을 쓰는 내장 PGlite(테스트와 단독 실행)에 연결한다.
import pg from 'pg';
import { PGlite, types as liteTypes } from '@electric-sql/pglite';
import { mkdirSync } from 'node:fs';

const SCHEMA = /^[a-z_][a-z0-9_]{0,40}$/;
const INT8 = 20;
const toNumber = value => (value === null || value === undefined ? value : Number(value));

export const isDatabaseUrl = value => /^postgres(?:ql)?:\/\//.test(String(value || ''));

function wrap(run) {
  return async (sql, params = []) => {
    const result = await run(sql, params);
    return { rows: result.rows, rowCount: result.rowCount ?? result.affectedRows ?? 0 };
  };
}

async function openServer(url, schema) {
  const types = { getTypeParser: (oid, format) => (oid === INT8 ? toNumber : pg.types.getTypeParser(oid, format)) };
  const config = { connectionString: url, options: `-c search_path=${schema}`, types, keepAlive: true, connectionTimeoutMillis: 10_000 };
  const pool = new pg.Pool({ ...config, max: 10, idleTimeoutMillis: 30_000 });
  pool.on('error', error => console.error('[DB] 유휴 연결 오류:', error.message));
  const query = wrap((sql, params) => pool.query(sql, params));
  const found = await query(`SELECT nspname
  FROM pg_namespace
 WHERE nspname = $1`, [schema]);
  if (!found.rows.length) await query(`CREATE SCHEMA ${schema}`);
  const listeners = new Set();
  const owners = new Set();
  return {
    kind: 'postgres',
    query,
    async exec(sql) { await pool.query(sql); },
    // 같은 앱의 쓰기는 하나씩 처리한다 (SQLite의 BEGIN IMMEDIATE와 같은 순서 보장)
    async tx(work) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [schema]);
        const result = await work(wrap((sql, params) => client.query(sql, params)));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    // 다른 프로세스(컨테이너, 개발 서버)의 변경 알림을 받는다. 연결이 끊기면 다시 연결하고,
    // 끊긴 동안 놓친 알림이 있을 수 있음을 onReconnect로 알린다
    async listen(channel, handler, onReconnect = () => {}) {
      let client, stopped = false, timer, connected = false;
      const connect = async () => {
        if (stopped) return;
        client = new pg.Client(config);
        client.on('notification', message => { if (message.channel === channel) handler(message.payload); });
        client.on('error', () => {});
        client.on('end', () => { clearTimeout(timer); if (!stopped) timer = setTimeout(connect, 2000); });
        try {
          await client.connect();
          await client.query(`LISTEN ${channel}`);
          if (connected) onReconnect();
          connected = true;
        } catch {
          client.end().catch(() => {});
        }
      };
      const entry = { stop: () => { stopped = true; clearTimeout(timer); client?.end().catch(() => {}); } };
      listeners.add(entry);
      await connect();
      return () => { entry.stop(); listeners.delete(entry); };
    },
    async notify(channel, payload) { await query('SELECT pg_notify($1, $2)', [channel, payload]); },
    // 이 스키마를 한 프로세스만 쓰도록 세션 잠금을 잡는다. 연결이 끊기면 잠금도 풀리므로 프로세스를 끝낸다
    async claimOwner(name) {
      const client = new pg.Client(config);
      await client.connect();
      const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [name]);
      if (!rows[0].ok) {
        await client.end();
        throw new Error(`다른 서버가 ${schema} 데이터를 쓰고 있어요. 개발 서버는 STATE_URL로 앱 서버에 연결해 주세요`);
      }
      let closing = false;
      client.on('error', () => {});
      client.on('end', () => {
        if (closing) return;
        console.error(`[DB] ${schema} 소유 연결이 끊겨 서버를 다시 시작합니다`);
        process.exit(1);
      });
      owners.add({ release: () => { closing = true; return client.end(); } });
    },
    async close() {
      for (const entry of listeners) entry.stop();
      listeners.clear();
      for (const owner of owners) await owner.release().catch(() => {});
      owners.clear();
      await pool.end();
    },
  };
}

async function openEmbedded(dir, schema) {
  const options = { parsers: { [liteTypes.INT8]: toNumber } };
  const memory = !dir || dir === ':memory:';
  if (!memory) mkdirSync(dir, { recursive: true });
  const db = memory ? new PGlite(options) : new PGlite(dir, options);
  await db.exec(`CREATE SCHEMA IF NOT EXISTS ${schema}; SET search_path TO ${schema}`);
  const query = wrap((sql, params) => db.query(sql, params));
  const stops = new Set();
  return {
    kind: 'pglite',
    query,
    async exec(sql) { await db.exec(sql); },
    tx: work => db.transaction(tx => work(wrap((sql, params) => tx.query(sql, params)))),
    async listen(channel, handler) {
      const unsubscribe = await db.listen(channel, handler);
      stops.add(unsubscribe);
      return () => { stops.delete(unsubscribe); return unsubscribe(); };
    },
    async notify(channel, payload) { await query('SELECT pg_notify($1, $2)', [channel, payload]); },
    // 내장 DB는 이 프로세스만 열 수 있으므로 따로 잠글 필요가 없다
    async claimOwner() {},
    async close() {
      for (const stop of stops) await stop();
      stops.clear();
      await db.close();
    },
  };
}

export async function openDatabase(target, { schema }) {
  if (!SCHEMA.test(schema)) throw new Error('DB 스키마 이름을 확인해 주세요');
  return isDatabaseUrl(target) ? openServer(target, schema) : openEmbedded(target, schema);
}
