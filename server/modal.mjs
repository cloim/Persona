// Modal CLI로 LoRA를 학습하고 결과를 ComfyUI loras 폴더에 배포한다.
// CLI는 셸 없이 비동기로 실행한다. 셸을 거치면 인자가 명령으로 해석될 수 있고, 취소 신호가 modal에 닿지 않아 GPU가 계속 돈다
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { deployLora, rescanLoraManager, LORA_TARGETS } from './deploy.mjs';
import { childEnv } from './child-env.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TRIGGER = /^[a-zA-Z0-9_-]{2,64}$/;
const LEARNING_RATE_MAX = 0.01;
const MAX_LOG_LINES = 800;
const DAY_MS = 24 * 3600_000;
const IMAGE_EXTS = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const isActive = job => job?.status === 'running' || job?.status === 'cancelling';

function runModal(args, { timeout = 15_000 } = {}) {
  return new Promise(resolve => {
    execFile('modal', args, { env: childEnv({ PYTHONUTF8: '1' }), windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf-8' }, (error, stdout, stderr) => {
      resolve({ ok: !error, missing: error?.code === 'ENOENT', stdout: stdout || '', stderr: stderr || '' });
    });
  });
}

const spawnModal = args => spawn('modal', args, { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv({ PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' }) });

export function cleanLogLine(line) {
  return line.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/hf_[A-Za-z0-9]+/g, '[HF_TOKEN]').trimEnd();
}

const roundLoss = value => (Number.isFinite(value) ? Number(value.toPrecision(4)) : null);

// AI Toolkit 진행 막대("120/1000 [02:11<16:01, lr: 1.0e-04 loss: 4.215e-01]")와 "Step 120/1000, loss: 0.1234" 형식을 읽는다.
// loss가 없는 막대는 모델 내려받기나 캐싱 진행률이므로 스텝으로 보지 않는다
export function parseProgress(line) {
  const bar = line.match(/\|\s*(\d+)\/(\d+)\s*\[.*?loss:\s*([0-9.]+(?:e[+-]?\d+)?)/i);
  if (bar) return { step: Number(bar[1]), total: Number(bar[2]), loss: roundLoss(Number(bar[3])), bar: true };
  const result = {};
  const step = line.match(/\bstep\b\s*[:=]?\s*(\d+)(?:\s*\/\s*(\d+))?/i);
  if (step) { result.step = Number(step[1]); if (step[2]) result.total = Number(step[2]); }
  const loss = line.match(/\bloss\b\s*[:=]?\s*([0-9.]+(?:e[+-]?\d+)?)/i);
  if (loss) result.loss = roundLoss(Number(loss[1]));
  return result;
}

function applyLine(job, raw) {
  const line = cleanLogLine(raw);
  if (!line.trim() || line.includes('DeprecationWarning')) return;
  const progress = parseProgress(line);
  if (progress.total) job.steps = progress.total;
  if (progress.step !== undefined && progress.step >= job.currentStep && progress.step <= job.steps) job.currentStep = progress.step;
  if (progress.loss !== undefined && progress.loss !== null) job.loss = progress.loss;
  // 진행 막대는 마지막 한 줄만 남겨 로그가 막대로 가득 차지 않게 한다
  if (progress.bar && job.lastLineWasBar) job.logs[job.logs.length - 1] = line;
  else job.logs.push(line);
  job.lastLineWasBar = Boolean(progress.bar);
  if (job.logs.length > MAX_LOG_LINES) job.logs.splice(0, job.logs.length - MAX_LOG_LINES);
}

const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 이 트리거로 학습한 파일만 고른다. 부분 일치로 찾으면 "ann"이 "joanna_krea2"를 자기 결과로 가져간다
export function trainedLoraPattern(trigger, modelId) {
  const models = modelId ? escapeRegExp(modelId) : Object.keys(LORA_TARGETS).join('|');
  return new RegExp(`^${escapeRegExp(trigger)}_(${models})(?:_modal)?(?:_\\d{4,})?\\.safetensors$`);
}

async function listSafetensors(dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(entries.map(async entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name.startsWith('.') ? [] : listSafetensors(full);
    if (!entry.isFile() || !entry.name.endsWith('.safetensors')) return [];
    const info = await stat(full).catch(() => null);
    return info ? [{ name: entry.name, path: full, time: info.mtimeMs, size: info.size }] : [];
  }));
  return nested.flat();
}

export function createTrainer({
  loraDir,
  viewDir = '/data/models-view/loras',
  tempDir,
  comfyUrl = '',
  run = runModal,
  launch = spawnModal,
  onChange = () => {},
  killGraceMs = 30_000,
} = {}) {
  const stateFile = path.join(tempDir, 'last_train_job.json');
  let active = null;
  let starting = false;
  let external = { until: 0, job: null, pending: null };
  let cli = { until: 0, info: null, pending: null };

  const ready = (async () => {
    await mkdir(loraDir, { recursive: true });
    await mkdir(tempDir, { recursive: true });
    // 서버가 학습 도중 꺼지면 남는 임시 데이터셋을 하루 뒤 정리한다. 다른 서버가 쓰는 최근 폴더는 건드리지 않는다
    for (const entry of await readdir(tempDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^train_\d+_/.test(entry.name)) continue;
      const full = path.join(tempDir, entry.name);
      const info = await stat(full).catch(() => null);
      if (info && Date.now() - info.mtimeMs > DAY_MS) await rm(full, { recursive: true, force: true }).catch(() => {});
    }
  })().catch(error => console.error('[학습] 작업 폴더 준비 실패:', error.message));

  const publicJob = ({ process: _process, deployProject: _project, lastLineWasBar: _bar, killTimer: _timer, finished: _finished, ...info }) => info;

  async function findTrained(trigger, { modelId, since = 0 } = {}) {
    if (!TRIGGER.test(trigger || '')) return null;
    const pattern = trainedLoraPattern(trigger, modelId);
    return (await listSafetensors(loraDir))
      .filter(file => pattern.test(file.name) && file.time >= since)
      .sort((a, b) => b.time - a.time)[0] || null;
  }
  const exists = async name => (await listSafetensors(loraDir)).some(file => file.name === name);

  async function inspectExternal() {
    const list = await run(['app', 'list', '--json'], { timeout: 15_000 });
    if (!list.ok) return { job: null, ttl: list.missing ? 60_000 : 15_000 };
    let apps = [];
    try { apps = JSON.parse(list.stdout.slice(list.stdout.indexOf('['))); } catch {}
    const app = Array.isArray(apps) && apps.find(a => a.description?.includes('persona') && a.state === 'ephemeral' && !a.stopped_at);
    if (!app) return { job: null, ttl: 15_000 };
    const logs = await run(['app', 'logs', app.app_id, '--tail', '80'], { timeout: 10_000 });
    const job = {
      id: app.app_id,
      status: 'running',
      isExternal: true,
      trigger: app.description,
      modelId: Object.keys(LORA_TARGETS).find(id => app.description.includes(id)) || null,
      steps: Infinity,
      currentStep: 0,
      loss: null,
      startedAt: new Date(app.created_at).getTime(),
      completedAt: null,
      logs: [],
      outputFile: null,
      outputSize: null,
    };
    for (const line of logs.stdout.split(/[\r\n]+/)) applyLine(job, line);
    if (!Number.isFinite(job.steps)) job.steps = null;
    return { job: publicJob(job), ttl: 2000 };
  }

  // 여러 화면이 동시에 물어도 CLI는 한 번만 실행한다
  function detectExternal() {
    if (Date.now() < external.until) return Promise.resolve(external.job);
    external.pending ??= inspectExternal()
      .catch(() => ({ job: null, ttl: 15_000 }))
      .then(({ job, ttl }) => { external = { until: Date.now() + ttl, job, pending: null }; return job; });
    return external.pending;
  }

  async function inspectCli() {
    const version = await run(['--version']);
    if (!version.ok) return { available: false, error: 'modal CLI가 설치되어 있지 않습니다.' };
    const profiles = await run(['profile', 'list']);
    return {
      available: true,
      version: version.stdout.match(/modal client version:\s*([^\s]+)/i)?.[1] || 'installed',
      profile: profiles.ok ? profiles.stdout.match(/•\s+([^\s]+)/)?.[1] || '' : '',
    };
  }
  function checkCli() {
    if (Date.now() < cli.until) return Promise.resolve(cli.info);
    cli.pending ??= inspectCli().then(info => {
      cli = { until: Date.now() + (info.available ? 10 * 60_000 : 15_000), info, pending: null };
      return info;
    });
    return cli.pending;
  }

  async function deploy(file, project) {
    const result = await deployLora({ loraDir, viewDir, file, project });
    result.rescanned = await rescanLoraManager(comfyUrl, result.metadata);
    return result;
  }

  // 결과 파일을 확인하고(없으면 Modal Volume에서 받고) 모델 폴더로 배포한다
  async function collect(job) {
    let found = await findTrained(job.trigger, { modelId: job.modelId, since: job.startedAt - 1000 });
    if (!found) {
      const base = `${job.trigger}_${job.modelId}`;
      job.logs.push('[시스템] Modal Volume에서 결과 파일을 받고 있어요');
      await run(['volume', 'get', '--force', 'persona-output', `${base}/${base}.safetensors`, path.join(loraDir, `${base}.safetensors`)], { timeout: 5 * 60_000 });
      found = await findTrained(job.trigger, { modelId: job.modelId, since: job.startedAt - 1000 });
    }
    if (!found) {
      job.logs.push('[경고] 학습은 끝났지만 결과 파일을 받지 못했어요. Modal Volume persona-output에서 확인해 주세요');
      return;
    }
    job.outputFile = found.name;
    job.outputSize = found.size;
    job.logs.push(`[시스템] 결과 파일: ${found.name} (${(found.size / 1024 / 1024).toFixed(1)} MB)`);
    try {
      const result = await deploy(found.name, job.deployProject);
      job.deployed = { folder: result.folder, preview: result.preview, previewHash: result.previewHash, at: Date.now() };
      job.logs.push(`[시스템] ComfyUI 배포 완료: loras/${result.folder}/${result.file}${result.preview ? ' · 예시 이미지 등록' : ''}`);
    } catch (error) {
      job.logs.push(`[경고] ComfyUI 배포 중 오류: ${error.message}`);
    }
  }

  async function finish(job, datasetDir, code, failure) {
    if (job.finished) return;
    job.finished = true;
    clearTimeout(job.killTimer);
    await rm(datasetDir, { recursive: true, force: true }).catch(() => {});
    if (job.status === 'cancelling') {
      job.status = 'cancelled';
      job.logs.push('[시스템] 학습 작업이 취소되었습니다.');
    } else if (failure || code !== 0) {
      job.status = 'failed';
      job.logs.push(failure ? `[오류] 프로세스 실행 오류: ${failure.message}` : `[시스템] 학습 실패 (프로세스 종료 코드: ${code})`);
    } else {
      job.logs.push('[시스템] 원격 학습을 마쳤어요. 결과를 정리하고 있어요');
      await collect(job).catch(error => job.logs.push(`[경고] 결과 파일 확인 중 오류: ${error.message}`));
      job.currentStep = job.steps;
      job.status = 'completed';
    }
    job.completedAt = Date.now();
    job.deployProject = null;
    if (job.status === 'completed') {
      const { logs, ...saved } = publicJob(job);
      await writeFile(stateFile, JSON.stringify({ ...saved, logs: logs.slice(-30) }), 'utf-8').catch(() => {});
    }
    onChange();
  }

  async function status(trigger) {
    await ready;
    if (isActive(active)) return publicJob(active);
    const outside = await detectExternal();
    if (outside) return outside;
    if (active && (!trigger || active.trigger === trigger || active.status !== 'completed')) {
      // 모델 화면에서 지운 파일을 완료된 결과로 다시 알리지 않는다
      if (active.status !== 'completed' || !active.outputFile || await exists(active.outputFile)) return publicJob(active);
      return { status: 'idle' };
    }
    if (!trigger) return { status: 'idle' };
    // 새로고침이나 재시작 뒤: 마지막 학습 기록이나 이 트리거로 학습한 파일을 찾는다
    try {
      const saved = JSON.parse(await readFile(stateFile, 'utf-8'));
      if (saved?.trigger === trigger && saved.outputFile && await exists(saved.outputFile)) return saved;
    } catch {}
    const found = await findTrained(trigger);
    if (!found) return { status: 'idle' };
    return {
      status: 'completed',
      trigger,
      outputFile: found.name,
      outputSize: found.size,
      completedAt: found.time,
      modelId: found.name.match(trainedLoraPattern(trigger))[1],
      currentStep: null,
      steps: null,
      logs: [`[시스템] 완성된 LoRA 모델 파일이 준비되었습니다: ${found.name}`],
    };
  }

  function stopProcess(job) {
    const child = job.process;
    if (!child?.pid) return;
    if (process.platform === 'win32') {
      execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      return;
    }
    // modal은 SIGINT를 받으면 원격 앱까지 정리한다. 응답이 없을 때만 강제로 끝낸다
    child.kill('SIGINT');
    job.killTimer = setTimeout(() => child.kill('SIGKILL'), killGraceMs);
    job.killTimer.unref?.();
  }

  async function cancel() {
    if (isActive(active)) {
      if (active.status === 'cancelling') return { ok: true };
      active.status = 'cancelling';
      active.logs.push('[시스템] 사용자가 학습 취소를 요청했어요.');
      stopProcess(active);
      onChange();
      return { ok: true };
    }
    const outside = await detectExternal();
    if (!outside) return { ok: false, message: '진행 중인 학습 작업이 없습니다.' };
    const stopped = await run(['app', 'stop', '-y', outside.id], { timeout: 20_000 });
    external = { until: 0, job: null, pending: null };
    onChange();
    return stopped.ok ? { ok: true, message: '외부 Modal 앱을 중지했습니다.' } : { ok: false, message: '외부 Modal 앱을 중지하지 못했어요. Modal 화면에서 확인해 주세요' };
  }

  // slots: [{ caption, type, data: Buffer }]
  async function start({ project, slots }) {
    if (starting || isActive(active)) throw new Error('이미 실행 중인 Modal 학습 작업이 있습니다.');
    starting = true;
    let datasetDir = null;
    try {
      const { trigger, model: modelId } = project;
      if (!TRIGGER.test(trigger || '')) throw new Error('트리거 단어를 영문, 숫자, _, -로 2~64자 입력해 주세요');
      if (!Object.hasOwn(LORA_TARGETS, modelId)) throw new Error('지원하는 학습 베이스를 선택해 주세요');
      const t = project.training || {};
      const steps = Number(t.steps), rank = Number(t.rank), lr = Number(t.learningRate);
      const checkpoint = String(t.checkpoint || '').trim();
      if (!Number.isInteger(steps) || steps < 100 || steps > 10_000) throw new Error('학습 스텝은 100~10,000 사이로 입력해 주세요');
      if (!Number.isInteger(rank) || rank < 1 || rank > 128) throw new Error('LoRA rank를 확인해 주세요');
      if (!(lr > 0 && lr <= LEARNING_RATE_MAX)) throw new Error('학습률을 확인해 주세요');
      if (checkpoint && !/^[\w./:-]{3,300}$/.test(checkpoint) || checkpoint.startsWith('-')) throw new Error('베이스 모델 경로를 확인해 주세요');
      const valid = (slots || []).filter(slot => slot.data?.length && IMAGE_EXTS[slot.type] && slot.caption?.trim());
      if (!valid.length) throw new Error('학습에 사용할 등록된 이미지와 캡션이 없습니다.');
      const script = path.join(root, 'scripts', modelId === 'krea2' ? 'modal_train_krea2.py' : 'modal_train.py');
      if (!existsSync(script)) throw new Error(`학습 스크립트를 찾을 수 없어요: ${path.basename(script)}`);

      const info = await checkCli();
      if (!info.available) throw new Error(`Modal CLI를 실행할 수 없습니다: ${info.error}`);
      if (await detectExternal()) throw new Error('다른 곳에서 시작한 Modal 학습이 진행 중이에요. 끝난 뒤 다시 시도해 주세요');

      await ready;
      const id = `train_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      datasetDir = path.join(tempDir, id);
      await mkdir(datasetDir, { recursive: true });
      await Promise.all(valid.flatMap((slot, index) => {
        const base = path.join(datasetDir, `${trigger}_${String(index + 1).padStart(3, '0')}`);
        return [writeFile(`${base}.${IMAGE_EXTS[slot.type]}`, slot.data), writeFile(`${base}.txt`, slot.caption.trim() + '\n', 'utf-8')];
      }));

      const args = ['run', script, '--dataset-dir', datasetDir, '--steps', String(steps), '--rank', String(rank), '--lr', String(lr),
        ...(checkpoint ? ['--checkpoint', checkpoint] : []),
        ...(modelId === 'krea2' ? ['--name', trigger, '--trigger-word', trigger] : ['--model', modelId, '--trigger', trigger]),
        '--output-dir', loraDir];
      const job = {
        id,
        status: 'running',
        projectId: project.id ?? null,
        trigger,
        modelId,
        steps,
        currentStep: 0,
        loss: null,
        startedAt: Date.now(),
        completedAt: null,
        logs: [
          `[시스템] Modal A10G 클라우드 학습을 시작합니다. (트리거: ${trigger}, 모델: ${modelId}, 스텝: ${steps})`,
          `[시스템] 데이터셋 준비 완료: 이미지 ${valid.length}장 및 TXT 캡션.`,
          `[시스템] 실행 명령: modal ${args.join(' ')}`,
        ],
        outputFile: null,
        outputSize: null,
        deployProject: { name: project.name, trigger, model: modelId, identity: project.identity, reference: project.reference, training: { steps, rank } },
      };
      const child = launch(args);
      job.process = child;
      active = job;
      for (const stream of [child.stdout, child.stderr]) {
        // 한 줄이 여러 조각으로 나뉘어 와도 온전한 줄 단위로 읽는다. 진행 막대는 \r로 줄을 바꾼다
        let rest = '';
        stream.setEncoding('utf-8');
        stream.on('data', chunk => {
          const lines = (rest + chunk).split(/[\r\n]+/);
          rest = lines.pop().slice(-8192);
          for (const line of lines) applyLine(job, line);
        });
        stream.on('end', () => { if (rest) applyLine(job, rest); });
      }
      const dir = datasetDir;
      child.on('close', code => finish(job, dir, code));
      child.on('error', error => finish(job, dir, null, error));
      onChange();
      return { jobId: id, status: 'running' };
    } catch (error) {
      if (datasetDir && active?.id !== path.basename(datasetDir)) await rm(datasetDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    } finally {
      starting = false;
    }
  }

  async function outputFile(name) {
    const safe = path.basename(String(name || ''));
    if (!safe.endsWith('.safetensors')) return null;
    return (await listSafetensors(loraDir)).find(file => file.name === safe) || null;
  }

  return {
    loraDir,
    ready,
    checkCli,
    status,
    start,
    cancel,
    deploy,
    outputFile,
    // 서버가 꺼질 때 직접 시작한 학습의 원격 GPU도 함께 정리한다
    shutdown() { if (isActive(active)) stopProcess(active); },
  };
}

export function defaultTrainer(options = {}) {
  const env = process.env;
  return createTrainer({
    loraDir: env.LORA_DIR || (existsSync('/comfy-data/models/loras') ? '/comfy-data/models/loras' : path.join(root, 'output')),
    viewDir: env.LORA_VIEW_DIR || '/data/models-view/loras',
    tempDir: env.TEMP_TRAIN_DIR || (existsSync('/data') ? '/data/modal_train' : path.join(root, '.cache', 'modal_train')),
    comfyUrl: env.COMFY_URL || '',
    ...options,
  });
}
