// Persona의 모든 프로젝트, 이미지와 공유 상태를 PostgreSQL의 persona 스키마에 둔다.
// 어느 브라우저나 서버 프로세스(컨테이너, 개발 서버)에서 접속해도 이 DB가 유일한 원본이다.
import { createHash } from 'node:crypto';
import { openDatabase } from './pg.mjs';

export const IMAGE_HASH = /^[a-f0-9]{64}$/;
export const PROJECT_ID = /^[a-zA-Z0-9_-]{1,80}$/;
export const FOLDER_ID = /^[a-zA-Z0-9_-]{1,80}$/;
export const EVENT_CHANNEL = 'persona_events';
const MIME = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp' };

// 파일 앞부분의 서명으로 이미지 형식을 판별한다
export function imageMime(buffer) {
  if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return MIME.png;
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return MIME.jpeg;
  if (buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return MIME.webp;
  return null;
}

// 프로젝트가 가리키는 이미지 해시 목록
export function projectImageHashes(project) {
  return [project?.reference, ...(Array.isArray(project?.slots) ? project.slots.map(s => s?.image) : [])]
    .filter(image => image && typeof image.hash === 'string')
    .map(image => image.hash);
}

// 소스 폴더가 가리키는 소스 이미지 해시 목록
export function folderImageHashes(folder) {
  return (Array.isArray(folder?.items) ? folder.items.map(item => item?.image) : [])
    .filter(image => image && typeof image.hash === 'string')
    .map(image => image.hash);
}

// 프로젝트 JSON은 키 순서를 그대로 지키도록 TEXT로 저장한다 (JSONB는 순서를 바꾼다)
const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS images (
  hash TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  data BYTEA NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS source_folders (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS source_images (
  hash TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  data BYTEA NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  revision INTEGER NOT NULL,
  updated_at BIGINT NOT NULL
);`;

export async function openPersonaDb(target) {
  const db = await openDatabase(target, { schema: 'persona' });
  await db.exec(SCHEMA_SQL);

  const parseProject = row => ({ project: JSON.parse(row.data), revision: row.revision });
  const parseFolder = row => ({ folder: JSON.parse(row.data), revision: row.revision });
  async function missingImages(q, project) {
    const hashes = [...new Set(projectImageHashes(project))];
    if (!hashes.length) return [];
    const { rows } = await q(`SELECT hash
  FROM images
 WHERE hash = ANY($1::text[])`, [hashes]);
    const found = new Set(rows.map(row => row.hash));
    return hashes.filter(hash => !found.has(hash));
  }
  async function missingSourceImages(q, folder) {
    const hashes = [...new Set(folderImageHashes(folder))];
    if (!hashes.length) return [];
    const { rows } = await q(`SELECT hash
  FROM source_images
 WHERE hash = ANY($1::text[])`, [hashes]);
    const found = new Set(rows.map(row => row.hash));
    return hashes.filter(hash => !found.has(hash));
  }
  async function readState(q, key) {
    const { rows } = await q(`SELECT value, revision
  FROM state
 WHERE key = $1`, [key]);
    if (!rows.length) return { value: null, revision: 0 };
    try { return { value: JSON.parse(rows[0].value), revision: rows[0].revision }; } catch { return { value: null, revision: rows[0].revision }; }
  }
  const upsertState = (q, key, value) => q(`INSERT INTO state (key, value, revision, updated_at)
VALUES ($1, $2, 1, $3)
    ON CONFLICT (key) DO UPDATE
   SET value = excluded.value, revision = state.revision + 1, updated_at = excluded.updated_at`, [key, JSON.stringify(value), Date.now()]);
  const insertProject = (q, project) => q(`INSERT INTO projects (id, data, revision, updated_at)
VALUES ($1, $2, 1, $3)`, [project.id, JSON.stringify(project), Date.now()]);

  return {
    kind: db.kind,
    close: () => db.close(),
    async projects() {
      const { rows } = await db.query(`SELECT id, data, revision
  FROM projects
 ORDER BY updated_at DESC`);
      return rows.flatMap(row => { try { return [parseProject(row)]; } catch { return []; } });
    },
    async project(id) {
      const { rows } = await db.query(`SELECT data, revision
  FROM projects
 WHERE id = $1`, [id]);
      return rows.length ? parseProject(rows[0]) : null;
    },
    // revision이 서버와 같을 때만 쓴다. 다르면 conflict로 서버 값을 돌려준다
    saveProject(project, revision) {
      return db.tx(async q => {
        const missing = await missingImages(q, project);
        if (missing.length) return { missing };
        const { rows } = await q(`SELECT data, revision
  FROM projects
 WHERE id = $1`, [project.id]);
        if (!rows.length) {
          if (revision !== 0) return { conflict: null, deleted: true };
          await insertProject(q, project);
          return { revision: 1 };
        }
        if (rows[0].revision !== revision) return { conflict: parseProject(rows[0]) };
        await q(`UPDATE projects
   SET data = $1, revision = revision + 1, updated_at = $2
 WHERE id = $3`, [JSON.stringify(project), Date.now(), project.id]);
        return { revision: rows[0].revision + 1 };
      });
    },
    async deleteProject(id) {
      const { rowCount } = await db.query(`DELETE FROM projects
 WHERE id = $1`, [id]);
      return rowCount > 0;
    },
    async addImage(buffer, { width, height }) {
      const mime = imageMime(buffer);
      if (!mime) throw new Error('PNG, JPG, WebP 이미지를 선택해 주세요');
      const hash = createHash('sha256').update(buffer).digest('hex');
      await db.query(`INSERT INTO images (hash, mime, width, height, data, created_at)
VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (hash) DO NOTHING`, [hash, mime, width, height, buffer, Date.now()]);
      const { rows } = await db.query(`SELECT mime, width, height
  FROM images
 WHERE hash = $1`, [hash]);
      return { hash, type: rows[0].mime, width: rows[0].width, height: rows[0].height };
    },
    async image(hash) {
      if (!IMAGE_HASH.test(hash)) return null;
      const { rows } = await db.query(`SELECT mime, width, height, data
  FROM images
 WHERE hash = $1`, [hash]);
      return rows[0] ? { ...rows[0], data: Buffer.from(rows[0].data) } : null;
    },
    // 해시로 저장된 이미지를 data URL 형식으로 되돌린다
    async imageDataUrl(hash) {
      const row = await this.image(hash);
      return row ? `data:${row.mime};base64,${row.data.toString('base64')}` : null;
    },
    // 어느 프로젝트도 쓰지 않고 유예 시간이 지난 이미지를 지운다
    pruneImages(graceMs = 3600_000) {
      return db.tx(async q => {
        const used = new Set();
        for (const row of (await q(`SELECT data
  FROM projects`)).rows) {
          try { for (const hash of projectImageHashes(JSON.parse(row.data))) used.add(hash); } catch {}
        }
        const { rowCount } = await q(`DELETE FROM images
 WHERE created_at <= $1
   AND NOT (hash = ANY($2::text[]))`, [Date.now() - graceMs, [...used]]);
        return rowCount;
      });
    },
    async sourceFolders() {
      const { rows } = await db.query(`SELECT id, data, revision
  FROM source_folders
 ORDER BY updated_at DESC`);
      return rows.flatMap(row => { try { return [parseFolder(row)]; } catch { return []; } });
    },
    async sourceFolder(id) {
      const { rows } = await db.query(`SELECT data, revision
  FROM source_folders
 WHERE id = $1`, [id]);
      return rows.length ? parseFolder(rows[0]) : null;
    },
    saveSourceFolder(folder, revision) {
      return db.tx(async q => {
        const missing = await missingSourceImages(q, folder);
        if (missing.length) return { missing };
        const { rows } = await q(`SELECT data, revision
  FROM source_folders
 WHERE id = $1`, [folder.id]);
        if (!rows.length) {
          if (revision !== 0) return { conflict: null, deleted: true };
          await q(`INSERT INTO source_folders (id, data, revision, updated_at)
VALUES ($1, $2, 1, $3)`, [folder.id, JSON.stringify(folder), Date.now()]);
          return { revision: 1 };
        }
        if (rows[0].revision !== revision) return { conflict: parseFolder(rows[0]) };
        await q(`UPDATE source_folders
   SET data = $1, revision = revision + 1, updated_at = $2
 WHERE id = $3`, [JSON.stringify(folder), Date.now(), folder.id]);
        return { revision: rows[0].revision + 1 };
      });
    },
    async deleteSourceFolder(id) {
      const { rowCount } = await db.query(`DELETE FROM source_folders
 WHERE id = $1`, [id]);
      return rowCount > 0;
    },
    async addSourceImage(buffer, { width, height }) {
      const mime = imageMime(buffer);
      if (!mime) throw new Error('PNG, JPG, WebP 이미지를 선택해 주세요');
      const hash = createHash('sha256').update(buffer).digest('hex');
      await db.query(`INSERT INTO source_images (hash, mime, width, height, data, created_at)
VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (hash) DO NOTHING`, [hash, mime, width, height, buffer, Date.now()]);
      const { rows } = await db.query(`SELECT mime, width, height
  FROM source_images
 WHERE hash = $1`, [hash]);
      return { hash, type: rows[0].mime, width: rows[0].width, height: rows[0].height };
    },
    async sourceImage(hash) {
      if (!IMAGE_HASH.test(hash)) return null;
      const { rows } = await db.query(`SELECT mime, width, height, data
  FROM source_images
 WHERE hash = $1`, [hash]);
      return rows[0] ? { ...rows[0], data: Buffer.from(rows[0].data) } : null;
    },
    // 본문을 읽지 않고 이미지가 있는지만 확인한다
    async hasImage(hash) {
      if (!IMAGE_HASH.test(hash)) return false;
      const { rows } = await db.query(`SELECT 1
  FROM images
 WHERE hash = $1`, [hash]);
      return rows.length > 0;
    },
    async hasSourceImage(hash) {
      if (!IMAGE_HASH.test(hash)) return false;
      const { rows } = await db.query(`SELECT 1
  FROM source_images
 WHERE hash = $1`, [hash]);
      return rows.length > 0;
    },
    // 썸네일 캐시는 프로젝트와 소스 이미지가 해시로 함께 쓴다
    async storedImageHashes() {
      const { rows } = await db.query(`SELECT hash
  FROM images
 UNION
SELECT hash
  FROM source_images`);
      return rows.map(row => row.hash);
    },
    // 소스 보관함 이미지를 프로젝트용 images 테이블로 즉시 복사한다
    async promoteSourceImage(hash) {
      if (!IMAGE_HASH.test(hash)) return null;
      return db.tx(async q => {
        const { rows } = await q(`SELECT hash, mime, width, height, data
  FROM source_images
 WHERE hash = $1`, [hash]);
        if (!rows.length) return null;
        const row = rows[0];
        await q(`INSERT INTO images (hash, mime, width, height, data, created_at)
VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (hash) DO NOTHING`, [row.hash, row.mime, row.width, row.height, row.data, Date.now()]);
        return { hash: row.hash, type: row.mime, width: row.width, height: row.height };
      });
    },
    pruneSourceImages(graceMs = 3600_000) {
      return db.tx(async q => {
        const used = new Set();
        for (const row of (await q(`SELECT data
  FROM source_folders`)).rows) {
          try { for (const hash of folderImageHashes(JSON.parse(row.data))) used.add(hash); } catch {}
        }
        const { rowCount } = await q(`DELETE FROM source_images
 WHERE created_at <= $1
   AND NOT (hash = ANY($2::text[]))`, [Date.now() - graceMs, [...used]]);
        return rowCount;
      });
    },
    state: key => readState(db.query, key),
    async setState(key, value) {
      await upsertState(db.query, key, value);
      return readState(db.query, key);
    },
    // 변경 알림은 PostgreSQL NOTIFY로 보내 다른 서버 프로세스의 화면에도 전달한다
    publish: event => db.notify(EVENT_CHANNEL, JSON.stringify(event)),
    subscribe: handler => db.listen(EVENT_CHANNEL, payload => { try { handler(JSON.parse(payload)); } catch {} }, () => handler({ type: 'resync' })),
  };
}
