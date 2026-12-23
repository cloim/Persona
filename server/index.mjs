import express from 'express';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { allowedAccess } from './access.mjs';
import { compatibleGenerate, comfyGenerate, codexGenerate, testProvider, codexStartDeviceAuth, codexGetDeviceAuthStatus, comfyBase } from './providers.mjs';
import { captionImage } from './captions.mjs';
import { openPersonaDb } from './db.mjs';
import { stateApi } from './state-api.mjs';
import { createThumbCache } from './thumbs.mjs';
import { defaultTrainer } from './modal.mjs';
import { rescanLoraManager } from './deploy.mjs';
import { fetchRemoteImage } from './sources.mjs';
import { listDeployedModels, modelPreviewFile, modelFile, deleteDeployedModel } from './models.mjs';
import { apiGuard, compress, errorHandler, securityHeaders, staticApp } from './http.mjs';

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
  db.pruneSourceImages().catch(error => console.error('[DB] 소스 이미지 정리 실패:', error.message)),
]).then(async () => thumbCache.prune(await db.storedImageHashes())).catch(error => console.error('[썸네일] 캐시 정리 실패:', error.message));
const trainer = defaultTrainer({ onChange: () => db.publish({ type: 'training' }).catch(() => {}) });
prune();
setInterval(prune, 6 * 3600_000).unref();
// 해시로 저장된 이미지를 학습, 배포와 생성 도구가 쓰는 data URL 형식으로 바꾼다
const withImageData = async image => image?.hash && !image.data ? { ...image, data: await db.imageDataUrl(image.hash) } : image;
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');
app.use(securityHeaders({ production }));
app.use(compress());
app.use('/api', apiGuard(access, token));
app.use(express.json({ limit: '16mb' }));
app.get('/api/session', (req, res) => res.json({ token, version: '1.0.0' }));
const stateRouter = stateApi(db, { thumbCache });
await stateRouter.ready;
app.use('/api', stateRouter);
let captionRunning=0;
app.post('/api/caption',async(req,res)=>{
  if(captionRunning>=2)return res.status(429).json({error:'진행 중인 캡션 작성이 끝나면 다시 시도해 주세요'});
  if(!req.body?.settings || typeof req.body.trigger!=='string')return res.status(400).json({error:'캡션 설정과 트리거를 확인해 주세요'});
  captionRunning++;const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),180_000);
  res.on('close',()=>{if(!res.writableEnded)controller.abort();});
  try{res.json(await captionImage(req.body,controller.signal));}
  catch(error){res.status(400).json({error:error.message});}
  finally{clearTimeout(timer);captionRunning--;}
});
app.post('/api/test-connection', async (req, res) => {
  try { res.json(await testProvider(req.body || {})); } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/codex/device-auth', async (req, res) => {
  try { res.json(await codexStartDeviceAuth()); } catch (error) { res.status(400).json({ error: error.message }); }
});
app.get('/api/codex/device-auth/status', (req, res) => {
  res.json(codexGetDeviceAuthStatus());
});
app.post('/api/generate', async (req, res) => {
  const { settings, prompt } = req.body || {};
  const reference = typeof req.body?.referenceHash === 'string' ? await db.imageDataUrl(req.body.referenceHash) || undefined : req.body?.reference;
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
app.get('/api/train/info', async (req, res) => { res.json(await trainer.checkCli()); });
app.get('/api/train/status', async (req, res) => {
  const trigger = typeof req.query.trigger === 'string' ? req.query.trigger : '';
  const [job, project] = await Promise.all([trainer.status(trigger), db.state('training-project')]);
  // 파일 이름으로 찾은 결과는 마지막에 학습한 프로젝트의 것이 아닐 수 있다
  res.json({ ...job, projectId: job.projectId ?? (job.status === 'completed' ? null : project.value) });
});
app.post('/api/train/start', async (req, res) => {
  try {
    const found = typeof req.body?.projectId === 'string' ? await db.project(req.body.projectId) : null;
    if (!found) return res.status(400).json({ error: '학습할 프로젝트를 찾을 수 없어요. 저장이 끝난 뒤 다시 시도해 주세요' });
    const { slots, ...meta } = found.project;
    const ready = await Promise.all(slots.filter(s => s.image && s.caption?.trim()).map(async s => {
      const image = await db.image(s.image.hash);
      return { caption: s.caption, type: image?.mime, data: image?.data };
    }));
    const result = await trainer.start({ project: { ...meta, reference: await withImageData(meta.reference) }, slots: ready });
    await db.setState('training-project', found.project.id);
    res.json(result);
  } catch (error) { res.status(400).json({ error: error.message }); }
});
app.post('/api/train/cancel', async (req, res) => { res.json(await trainer.cancel()); });
app.post('/api/train/deploy', async (req, res) => {
  try {
    const { file, project } = req.body || {};
    if (!project || typeof project !== 'object') return res.status(400).json({ error: '프로젝트 정보가 필요합니다.' });
    const { metadata, path: _path, ...result } = await trainer.deploy(file, { ...project, reference: await withImageData(project.reference) });
    res.json(result);
  } catch (error) { res.status(400).json({ error: error.message }); }
});
// 이어받기(Range)를 지원하고, 한글 파일명도 안전하게 내려보낸다
function sendModel(res, next, file, missing) {
  if (!file) return res.status(404).json({ error: missing });
  res.type('application/octet-stream');
  res.download(path.basename(file.path), file.name, { root: path.dirname(file.path), cacheControl: false }, error => { if (error && !res.headersSent) next(error); });
}
app.get('/api/train/output/:filename', async (req, res, next) => sendModel(res, next, await trainer.outputFile(req.params.filename), '파일을 찾을 수 없습니다.'));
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
    res.json({ models: await listDeployedModels({ loraDir: trainer.loraDir, projects }) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});
app.get('/api/models/preview', (req, res, next) => {
  const file = modelPreviewFile(trainer.loraDir, req.query.path);
  if (!file) return res.status(404).json({ error: '미리보기 이미지를 찾을 수 없어요' });
  res.set({ 'Content-Type': file.mime, 'Cache-Control': 'private, max-age=60' });
  res.sendFile(path.basename(file.path), { root: path.dirname(file.path), cacheControl: false }, error => { if (error && !res.headersSent) next(error); });
});
app.get('/api/models/download', (req, res, next) => sendModel(res, next, modelFile(trainer.loraDir, req.query.path), '모델 파일을 찾을 수 없어요'));
app.delete('/api/models', async (req, res) => {
  try {
    const targetPath = req.body?.path;
    const result = deleteDeployedModel(trainer.loraDir, targetPath);
    const rescanned = await rescanLoraManager(process.env.COMFY_URL);
    res.json({ ...result, rescanned });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});
app.post('/api/models/rescan', async (req, res) => {
  try {
    const requested = typeof req.body?.comfyUrl === 'string' ? req.body.comfyUrl.trim() : '';
    const rescanned = await rescanLoraManager(requested ? comfyBase(requested) : process.env.COMFY_URL);
    res.json({ ok: true, rescanned });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});
app.use('/api', (req, res) => res.status(404).json({ error: '지원하는 API 경로를 확인해 주세요' }));
if (production) app.use(staticApp(path.join(root, 'dist')));
else { const { createServer: createViteServer } = await import('vite'); const vite = await createViteServer({ root, server: { middlewareMode: true, allowedHosts: [...access.origins].map(origin => new URL(origin).hostname) }, appType: 'spa' }); app.use(vite.middlewares); }
app.use(errorHandler());
// Host 헤더는 브라우저 밖에서 꾸밀 수 있으므로, 다른 기기에 열려면 HOST를 직접 지정하게 한다
const host = process.env.HOST || '127.0.0.1';
const server = app.listen(port, host, error => {
  if (error) {
    console.error(error.code === 'EADDRINUSE' ? `포트 ${port}를 다른 프로그램이 쓰고 있어요. 기존 서버를 먼저 중지해 주세요` : `서버를 시작하지 못했어요: ${error.message}`);
    process.exit(1);
  }
  console.log(`Persona 작업실 http://${host}:${port} (${production ? 'production' : 'development'})`);
});

// 컨테이너 종료(SIGTERM)와 Ctrl+C에서 열린 연결과 DB를 정리한 뒤 끝낸다
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(1), 8000).unref();
  trainer.shutdown();
  for (const job of jobs.values()) job.controller?.abort();
  stateRouter.close();
  await new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); setTimeout(() => server.closeAllConnections(), 3000).unref(); });
  await db.close().catch(error => console.error('[DB] 연결 정리 실패:', error.message));
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
