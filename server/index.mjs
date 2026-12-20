import express from 'express';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { allowedAccess } from './access.mjs';
import { compatibleGenerate, comfyGenerate, codexGenerate, testProvider, codexStartDeviceAuth, codexGetDeviceAuthStatus } from './providers.mjs';
import { captionImage } from './captions.mjs';
import { openPersonaDb } from './db.mjs';
import { stateApi } from './state-api.mjs';
import { createThumbCache } from './thumbs.mjs';
import { checkModalCli, getModalTrainingJob, cancelModalTraining, startModalTraining, getOutputFileStream, deployTrainedLora, getLoraDir } from './modal.mjs';
import { rescanLoraManager } from './deploy.mjs';
import { fetchRemoteImage } from './sources.mjs';
import { listDeployedModels, getModelPreviewStream, getModelDownloadStream, deleteDeployedModel } from './models.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));
const app = express(); const token = randomBytes(32).toString('hex');
const port = Number(process.env.PORT || 8190); const production = process.argv.includes('--production');
const access = allowedAccess(port, process.env.PERSONA_ALLOWED_ORIGINS || process.env.PERSONAS_ALLOWED_ORIGINS);
const jobs = new Map();
// DATABASE_URL이 있으면 공용 PostgreSQL(comfymui-db)을, 없으면 data/pglite의 내장 PostgreSQL을 쓴다
const db = await openPersonaDb(process.env.DATABASE_URL || path.resolve(root, process.env.PERSONA_DATA_DIR || 'data/pglite'));
const thumbDir = process.env.SOURCE_THUMB_DIR || (existsSync('/data') ? '/data/source_thumbs' : path.join(root, '.cache', 'source_thumbs'));
const thumbCache = createThumbCache(thumbDir);
const prune = () => Promise.all([
  db.pruneImages().catch(error => console.error('[DB] 이미지 정리 실패:', error.message)),
  db.pruneSourceImages()
    .then(async () => thumbCache.prune(await db.sourceImageHashes()))
    .catch(error => console.error('[DB] 소스 이미지 정리 실패:', error.message)),
]);
prune();
setInterval(prune, 6 * 3600_000).unref();
// 해시로 저장된 이미지를 학습, 배포와 생성 도구가 쓰는 data URL 형식으로 바꾼다
const withImageData = async image => image?.hash && !image.data ? { ...image, data: await db.imageDataUrl(image.hash) } : image;
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use('/api', (req, res, next) => {
  const host = req.headers.host;
  if (!access.hosts.has(host)) return res.status(403).json({ error: '허용된 작업실 주소에서 연결해 주세요' });
  if (req.headers.origin && !access.origins.has(req.headers.origin)) return res.status(403).json({ error: '같은 작업실에서 요청해 주세요' });
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.headers['x-persona-token'] !== token && req.headers['x-personas-token'] !== token) return res.status(403).json({ code:'csrf', error: '작업실을 새로고침한 뒤 다시 시도해 주세요' });
  next();
});
app.use(express.json({ limit: '16mb' }));
app.get('/api/session', (req, res) => res.json({ token, version: '1.0.0' }));
const stateRouter = stateApi(db, { thumbCache });
await stateRouter.ready;
app.use('/api', stateRouter);
let captionRunning=0;
app.post('/api/caption',async(req,res)=>{
  if(captionRunning>=2)return res.status(429).json({error:'진행 중인 캡션 작성이 끝나면 다시 시도해 주세요'});
  if(!req.body.settings || typeof req.body.trigger!=='string')return res.status(400).json({error:'캡션 설정과 트리거를 확인해 주세요'});
  captionRunning++;const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),180_000);
  res.on('close',()=>{if(!res.writableEnded)controller.abort();});
  try{res.json(await captionImage(req.body,controller.signal));}
  catch(error){res.status(400).json({error:error.message});}
  finally{clearTimeout(timer);captionRunning--;}
});
app.post('/api/test-connection', async (req, res) => {
  try { res.json(await testProvider(req.body)); } catch (error) { res.status(400).json({ error: error.message.startsWith('fetch') ? '서버에 연결하지 못했어요. 주소와 실행 상태를 확인해 주세요' : error.message }); }
});
app.post('/api/codex/device-auth', async (req, res) => {
  try { res.json(await codexStartDeviceAuth()); } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get('/api/codex/device-auth/status', (req, res) => {
  res.json(codexGetDeviceAuthStatus());
});
app.post('/api/generate', async (req, res) => {
  const { settings, prompt } = req.body;
  const reference = typeof req.body.referenceHash === 'string' ? await db.imageDataUrl(req.body.referenceHash) || undefined : req.body.reference;
  if (!settings || !['comfy', 'codex', 'api'].includes(settings.provider) || typeof prompt !== 'string' || prompt.length < 5 || prompt.length > 16000 || (reference && typeof reference !== 'string')) return res.status(400).json({ error: '생성 연결과 프롬프트를 확인해 주세요' });
  if ([...jobs.values()].some(j => j.status === 'running')) return res.status(409).json({ error: '진행 중인 이미지 생성이 끝난 뒤 시도해 주세요' });
  const id = crypto.randomUUID(); const controller = new AbortController();
  const job = { id, status: 'running', message: '이미지 생성을 준비하고 있어요', controller, createdAt: Date.now() }; jobs.set(id, job);
  const timer = setTimeout(() => controller.abort(), 10 * 60 * 1000);
  const generate = settings.provider === 'comfy' ? comfyGenerate : settings.provider === 'codex' ? codexGenerate : compatibleGenerate;
  generate({ settings, prompt, reference }, controller.signal, message => { job.message = message; })
    .then(image => { job.status = 'complete'; job.image = image; job.message = '이미지가 준비됐어요'; })
    .catch(error => { job.status = controller.signal.aborted ? 'cancelled' : 'error'; job.message = controller.signal.aborted ? '생성을 취소했거나 제한 시간 10분을 초과했어요' : error.message; })
    .finally(() => { clearTimeout(timer); delete job.controller; setTimeout(() => jobs.delete(id), 15 * 60 * 1000).unref(); });
  res.status(202).json({ id });
});
app.get('/api/jobs/:id', (req, res) => {
  const job = jobs.get(req.params.id); if (!job) return res.status(404).json({ error: '생성 작업이 만료됐어요. 다시 생성해 주세요' });
  const { controller, ...safe } = job; res.json(safe);
});
app.post('/api/jobs/:id/cancel', (req, res) => { const job = jobs.get(req.params.id); job?.controller?.abort(); res.json({ ok: true }); });
app.get('/api/train/info', (req, res) => { res.json(checkModalCli()); });
app.get('/api/train/status', async (req, res) => { res.json({ ...getModalTrainingJob(req.query.trigger), projectId: (await db.state('training-project')).value }); });
app.post('/api/train/start', async (req, res) => {
  try {
    const found = typeof req.body?.projectId === 'string' ? await db.project(req.body.projectId) : null;
    if (!found) return res.status(400).json({ error: '학습할 프로젝트를 찾을 수 없어요. 저장이 끝난 뒤 다시 시도해 주세요' });
    const { slots, ...meta } = found.project;
    const ready = await Promise.all(slots.filter(s => s.image && s.caption?.trim()).map(async s => ({ id: s.id, caption: s.caption.trim(), image: await withImageData(s.image) })));
    const result = await startModalTraining({ project: { ...meta, reference: await withImageData(meta.reference) }, slots: ready });
    await db.setState('training-project', found.project.id);
    res.json(result);
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/train/cancel', (req, res) => { res.json(cancelModalTraining()); });
app.post('/api/train/deploy', async (req, res) => {
  try {
    const { file, project } = req.body || {};
    if (!project || typeof project !== 'object') return res.status(400).json({ error: '프로젝트 정보가 필요합니다.' });
    const { metadata, path: _path, ...result } = await deployTrainedLora(file, { ...project, reference: await withImageData(project.reference) });
    res.json(result);
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get('/api/train/output/:filename', (req, res) => {
  const file = getOutputFileStream(req.params.filename);
  if (!file) return res.status(404).json({ error: '파일을 찾을 수 없습니다.' });
  res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', file.size);
  file.stream.pipe(res);
});
app.post('/api/sources/fetch-url', async (req, res) => {
  try {
    const url = req.body?.url;
    if (typeof url !== 'string' || !url.trim()) return res.status(400).json({ error: '이미지 URL을 입력해 주세요' });
    const { buffer, mime, name } = await fetchRemoteImage(url);
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('X-Image-Name', encodeURIComponent(name));
    res.end(buffer);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});
app.get('/api/models', async (req, res) => {
  try {
    const projects = (await db.projects()).map(entry => entry.project);
    const models = listDeployedModels({ loraDir: getLoraDir(), projects });
    res.json({ models, loraDir: getLoraDir() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
app.get('/api/models/preview', (req, res) => {
  const file = getModelPreviewStream(getLoraDir(), req.query.path);
  if (!file) return res.status(404).json({ error: '미리보기 이미지를 찾을 수 없어요' });
  res.setHeader('Content-Type', file.mime);
  res.setHeader('Content-Length', String(file.size));
  res.setHeader('Cache-Control', 'private, max-age=60');
  file.stream.pipe(res);
});
app.get('/api/models/download', (req, res) => {
  const file = getModelDownloadStream(getLoraDir(), req.query.path);
  if (!file) return res.status(404).json({ error: '모델 파일을 찾을 수 없어요' });
  res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', String(file.size));
  file.stream.pipe(res);
});
app.delete('/api/models', async (req, res) => {
  try {
    const targetPath = req.body?.path;
    const result = deleteDeployedModel(getLoraDir(), targetPath);
    const rescanned = await rescanLoraManager(process.env.COMFY_URL);
    res.json({ ...result, rescanned });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});
app.post('/api/models/rescan', async (req, res) => {
  try {
    const comfyUrl = req.body?.comfyUrl || process.env.COMFY_URL;
    const rescanned = await rescanLoraManager(comfyUrl);
    res.json({ ok: true, rescanned });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});
app.use('/api', (req, res) => res.status(404).json({ error: '지원하는 API 경로를 확인해 주세요' }));
if (production) { app.use(express.static(path.join(root, 'dist'))); app.get('/{*path}', (req, res) => res.sendFile(path.join(root, 'dist/index.html'))); }
else { const { createServer: createViteServer } = await import('vite'); const vite = await createViteServer({ root, server: { middlewareMode: true, allowedHosts: [...access.origins].map(origin => new URL(origin).hostname) }, appType: 'spa' }); app.use(vite.middlewares); }
app.use((error, req, res, next) => {
  console.error('[API 에러]', error?.message || error);
  const status = error.status || error.statusCode || 400;
  const message = error.type === 'entity.too.large'
    ? '요청 파일의 총 용량이 너무 큽니다. 사진 크기를 확인해 주세요'
    : (error.message || '요청 형식과 파일 크기를 확인해 주세요');
  res.status(status).json({ error: message });
});
app.listen(port, process.env.HOST || '0.0.0.0', () => console.log(`Persona 작업실 http://${process.env.HOST || '0.0.0.0'}:${port} (${production ? 'production' : 'development'})`));
