import express, { Router } from 'express';
import { IMAGE_HASH, PROJECT_ID } from './db.mjs';

const SECRET_SETTINGS = ['apiKey', 'captionApiKey'];
const MAX_PROJECT_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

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

// 비동기 처리 중 오류를 응답으로 바꾼다
const handle = work => (req, res, next) => Promise.resolve(work(req, res)).catch(next);

export function stateApi(db) {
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
    const [projects, settings, current] = await Promise.all([db.projects(), db.state('settings'), db.state('current-project')]);
    res.json({ projects, settings, currentProject: current.value });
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

  router.put('/state/:key', handle(async (req, res) => {
    const key = req.params.key, value = req.body?.value;
    if (key === 'settings') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return res.status(400).json({ error: '연결 설정을 확인해 주세요' });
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
