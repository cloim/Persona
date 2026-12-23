import express, { Router } from 'express';
import { FOLDER_ID, IMAGE_HASH, PROJECT_ID } from './db.mjs';
import { MAX_THUMB_BYTES } from './thumbs.mjs';

const SECRET_SETTINGS = ['apiKey', 'captionApiKey'];
const MAX_PROJECT_BYTES = 4 * 1024 * 1024;
const MAX_FOLDER_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;
const MAX_SETTINGS_BYTES = 3 * 1024 * 1024;

const safeSettings = value => Object.fromEntries(Object.entries(value).filter(([key]) => !SECRET_SETTINGS.includes(key)));
const validImageRef = image => image === null || image === undefined || (
  typeof image === 'object' && IMAGE_HASH.test(image.hash) && image.data === undefined
  && Number.isFinite(image.width) && image.width > 0 && Number.isFinite(image.height) && image.height > 0
);

// 저장할 프로젝트의 형태를 확인한다. 이미지는 먼저 /api/images로 올리고 해시로만 가리킨다
export function projectError(project, id) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) return '저장할 프로젝트를 확인해 주세요';
  if (!PROJECT_ID.test(project.id) || (id !== undefined && project.id !== id)) return '프로젝트 ID를 확인해 주세요';
  if (typeof project.name !== 'string' || typeof project.trigger !== 'string' || !Array.isArray(project.slots) || project.slots.length > 64) return '프로젝트 데이터 형식을 확인해 주세요';
  if (!validImageRef(project.reference) || project.slots.some(slot => !slot || typeof slot.id !== 'string' || !validImageRef(slot.image))) return '이미지를 서버에 먼저 저장한 뒤 다시 시도해 주세요';
  if (Buffer.byteLength(JSON.stringify(project)) > MAX_PROJECT_BYTES) return '프로젝트 데이터가 너무 커요';
  return '';
}

export function folderError(folder, id) {
  if (!folder || typeof folder !== 'object' || Array.isArray(folder)) return '저장할 폴더 정보를 확인해 주세요';
  if (!FOLDER_ID.test(folder.id) || (id !== undefined && folder.id !== id)) return '폴더 ID를 확인해 주세요';
  if (typeof folder.name !== 'string' || !folder.name.trim() || folder.name.trim().length > 80) return '폴더 이름을 1~80자로 입력해 주세요';
  if (!Array.isArray(folder.items) || folder.items.length > 500) return '폴더 항목 구성을 확인해 주세요';
  if (folder.items.some(item => !item || typeof item.id !== 'string' || !item.image || !validImageRef(item.image))) return '소스 이미지를 서버에 먼저 저장한 뒤 다시 시도해 주세요';
  if (Buffer.byteLength(JSON.stringify(folder)) > MAX_FOLDER_BYTES) return '폴더 데이터가 너무 커요';
  return '';
}

// 비동기 처리 중 오류를 응답으로 바꾼다
const handle = work => (req, res, next) => Promise.resolve(work(req, res)).catch(next);

export function stateApi(db, { thumbCache = null } = {}) {
  const router = Router();
  const clients = new Set();
  // 다른 서버 프로세스의 변경도 DB 알림으로 받아 열려 있는 화면에 전달한다
  router.ready = db.subscribe(event => {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of clients) client.write(payload);
  });
  const publish = (event, source) => db.publish({ ...event, source: source || null }).catch(error => console.error('[DB] 변경 알림 실패:', error.message));
  const source = req => {
    const value = req.headers['x-persona-client'];
    return typeof value === 'string' && value.length <= 80 ? value : null;
  };

  router.get('/state', handle(async (req, res) => {
    const [projects, settings, current, sourceFolders] = await Promise.all([
      db.projects(),
      db.state('settings'),
      db.state('current-project'),
      db.sourceFolders(),
    ]);
    res.json({ projects, settings, currentProject: current.value, sourceFolders });
  }));

  router.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders();
    res.write('retry: 3000\n\n');
    clients.add(res);
    const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 20_000);
    req.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
  });

  router.get('/projects/:id', handle(async (req, res) => {
    const found = PROJECT_ID.test(req.params.id) ? await db.project(req.params.id) : null;
    if (!found) return res.status(404).json({ error: '프로젝트를 찾을 수 없어요' });
    res.json(found);
  }));

  router.put('/projects/:id', handle(async (req, res) => {
    const { project, revision } = req.body || {};
    const error = projectError(project, req.params.id);
    if (error) return res.status(400).json({ error });
    if (!Number.isSafeInteger(revision) || revision < 0) return res.status(428).json({ error: '저장 전에 최신 프로젝트를 확인해 주세요' });
    const result = await db.saveProject(project, revision);
    if (result.missing) return res.status(400).json({ code: 'missing-images', error: '서버에 없는 이미지가 있어요. 이미지를 다시 등록해 주세요', missing: result.missing });
    if (result.deleted) return res.status(410).json({ code: 'deleted', error: '다른 화면에서 삭제한 프로젝트예요' });
    if (result.conflict) return res.status(409).json({ code: 'conflict', ...result.conflict });
    await publish({ type: 'project', id: project.id, revision: result.revision }, source(req));
    res.json({ revision: result.revision });
  }));

  router.delete('/projects/:id', handle(async (req, res) => {
    if (!PROJECT_ID.test(req.params.id)) return res.status(400).json({ error: '프로젝트 ID를 확인해 주세요' });
    const deleted = await db.deleteProject(req.params.id);
    if ((await db.state('current-project')).value === req.params.id) await db.setState('current-project', null);
    await db.pruneImages();
    if (thumbCache) thumbCache.prune(await db.storedImageHashes());
    if (deleted) await publish({ type: 'project-deleted', id: req.params.id }, source(req));
    res.json({ ok: true, deleted });
  }));

  router.post('/images', express.raw({ type: 'application/octet-stream', limit: MAX_IMAGE_BYTES }), handle(async (req, res) => {
    const width = Number(req.query.width), height = Number(req.query.height);
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: '이미지 파일을 확인해 주세요' });
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16384 || height > 16384) return res.status(400).json({ error: '이미지 크기를 확인해 주세요' });
    try {
      const stored = await db.addImage(req.body, { width, height });
      res.json({ ...stored, name: String(req.query.name || 'image').slice(0, 200) });
    } catch (error) { res.status(400).json({ error: error.message }); }
  }));

  router.get('/images/:hash', handle(async (req, res) => {
    const image = await db.image(req.params.hash);
    if (!image) return res.status(404).json({ error: '이미지를 찾을 수 없어요' });
    res.set({ 'Content-Type': image.mime, 'Cache-Control': 'private, max-age=31536000, immutable', 'Content-Length': String(image.data.length) });
    res.end(image.data);
  }));

  router.get('/sources', handle(async (req, res) => {
    res.json({ folders: await db.sourceFolders() });
  }));

  router.get('/sources/:id', handle(async (req, res) => {
    const found = FOLDER_ID.test(req.params.id) ? await db.sourceFolder(req.params.id) : null;
    if (!found) return res.status(404).json({ error: '소스 폴더를 찾을 수 없어요' });
    res.json(found);
  }));

  router.put('/sources/:id', handle(async (req, res) => {
    const { folder, revision } = req.body || {};
    const error = folderError(folder, req.params.id);
    if (error) return res.status(400).json({ error });
    if (!Number.isSafeInteger(revision) || revision < 0) return res.status(428).json({ error: '저장 전에 최신 폴더를 확인해 주세요' });
    const result = await db.saveSourceFolder(folder, revision);
    if (result.missing) return res.status(400).json({ code: 'missing-images', error: '서버에 없는 소스 이미지가 있어요. 이미지를 다시 등록해 주세요', missing: result.missing });
    if (result.deleted) return res.status(410).json({ code: 'deleted', error: '다른 화면에서 삭제한 폴더예요' });
    if (result.conflict) return res.status(409).json({ code: 'conflict', ...result.conflict });
    await publish({ type: 'source-folder', id: folder.id, revision: result.revision }, source(req));
    res.json({ revision: result.revision });
  }));

  router.delete('/sources/:id', handle(async (req, res) => {
    if (!FOLDER_ID.test(req.params.id)) return res.status(400).json({ error: '폴더 ID를 확인해 주세요' });
    const deleted = await db.deleteSourceFolder(req.params.id);
    await db.pruneSourceImages();
    if (thumbCache) thumbCache.prune(await db.storedImageHashes());
    if (deleted) await publish({ type: 'source-folder-deleted', id: req.params.id }, source(req));
    res.json({ ok: true, deleted });
  }));

  router.post('/source-images', express.raw({ type: 'application/octet-stream', limit: MAX_IMAGE_BYTES }), handle(async (req, res) => {
    const width = Number(req.query.width), height = Number(req.query.height);
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: '이미지 파일을 확인해 주세요' });
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16384 || height > 16384) return res.status(400).json({ error: '이미지 크기를 확인해 주세요' });
    try {
      const stored = await db.addSourceImage(req.body, { width, height });
      res.json({ ...stored, name: String(req.query.name || 'source-image').slice(0, 200) });
    } catch (error) { res.status(400).json({ error: error.message }); }
  }));

  // 목록 화면용 썸네일. 캐시에 없으면 원본을 보내고, 브라우저가 줄인 썸네일을 PUT으로 채운다
  function thumbRoutes(base, { read, has, missing }) {
    router.get(`${base}/:hash/thumb`, handle(async (req, res) => {
      const hash = req.params.hash;
      if (!IMAGE_HASH.test(hash)) return res.status(404).json({ error: missing });
      const cached = thumbCache?.get(hash);
      if (cached) {
        res.set({
          'Content-Type': cached.mime,
          'Cache-Control': 'private, max-age=31536000, immutable',
          'Content-Length': String(cached.data.length),
          'X-Thumb-Cache': 'hit',
        });
        return res.end(cached.data);
      }
      const image = await read(hash);
      if (!image) return res.status(404).json({ error: missing });
      const alreadySmall = Math.max(image.width || 0, image.height || 0) <= 360;
      res.set({
        'Content-Type': image.mime,
        'Cache-Control': alreadySmall ? 'private, max-age=31536000, immutable' : 'no-store',
        'Content-Length': String(image.data.length),
        'X-Thumb-Cache': alreadySmall ? 'original-small' : 'miss',
      });
      res.end(image.data);
    }));

    router.put(`${base}/:hash/thumb`, express.raw({ type: 'application/octet-stream', limit: MAX_THUMB_BYTES }), handle(async (req, res) => {
      const hash = req.params.hash;
      if (!IMAGE_HASH.test(hash)) return res.status(400).json({ error: '이미지 해시를 확인해 주세요' });
      if (!thumbCache) return res.status(503).json({ error: '썸네일 캐시가 비활성화되어 있어요' });
      if (!await has(hash)) return res.status(404).json({ error: missing });
      try { res.json(thumbCache.put(hash, req.body)); } catch (error) { res.status(400).json({ error: error.message }); }
    }));
  }
  thumbRoutes('/images', { read: hash => db.image(hash), has: hash => db.hasImage(hash), missing: '이미지를 찾을 수 없어요' });
  thumbRoutes('/source-images', { read: hash => db.sourceImage(hash), has: hash => db.hasSourceImage(hash), missing: '소스 이미지를 찾을 수 없어요' });

  router.get('/source-images/:hash', handle(async (req, res) => {
    const image = await db.sourceImage(req.params.hash);
    if (!image) return res.status(404).json({ error: '소스 이미지를 찾을 수 없어요' });
    res.set({ 'Content-Type': image.mime, 'Cache-Control': 'private, max-age=31536000, immutable', 'Content-Length': String(image.data.length) });
    res.end(image.data);
  }));

  router.post('/source-images/promote', handle(async (req, res) => {
    const hash = req.body?.hash;
    if (typeof hash !== 'string' || !IMAGE_HASH.test(hash)) return res.status(400).json({ error: '이미지 해시를 확인해 주세요' });
    const promoted = await db.promoteSourceImage(hash);
    if (!promoted) return res.status(404).json({ error: '소스 이미지를 찾을 수 없어요' });
    res.json(promoted);
  }));

  router.get('/state/settings', handle(async (req, res) => {
    res.json(await db.state('settings'));
  }));

  router.put('/state/:key', handle(async (req, res) => {
    const key = req.params.key, value = req.body?.value;
    if (key === 'settings') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return res.status(400).json({ error: '연결 설정을 확인해 주세요' });
      if (Buffer.byteLength(JSON.stringify(value)) > MAX_SETTINGS_BYTES) return res.status(400).json({ error: '연결 설정이 너무 커요. 워크플로 JSON은 2MB 이내로 등록해 주세요' });
      const saved = await db.setState(key, safeSettings(value));
      await publish({ type: 'state', key, revision: saved.revision }, source(req));
      return res.json(saved);
    }
    if (key === 'current-project') {
      if (value !== null && !PROJECT_ID.test(value)) return res.status(400).json({ error: '프로젝트 ID를 확인해 주세요' });
      return res.json(await db.setState(key, value));
    }
    res.status(404).json({ error: '지원하는 상태 항목을 확인해 주세요' });
  }));

  router.close = () => { for (const client of clients) client.end(); clients.clear(); };
  return router;
}
