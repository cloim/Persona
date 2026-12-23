import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createTrainer, parseProgress, trainedLoraPattern } from '../server/modal.mjs';
import { childEnv } from '../server/child-env.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const until = async check => { for (const end = Date.now() + 20_000; Date.now() < end;) { if (await check()) return; await new Promise(r => setTimeout(r, 20)); } assert.fail('시간 안에 끝나지 않음'); };
const project = (patch = {}) => ({ id: 'p', name: '하나', trigger: 'hana', model: 'flux1dev', training: { steps: 200, rank: 8, learningRate: '0.0001', checkpoint: 'black-forest-labs/FLUX.1-dev' }, ...patch });
const slots = [{ caption: 'hana, portrait', type: 'image/png', data: PNG }];

// 실제 modal CLI를 부르지 않는 학습기. calls에 실행한 명령이 쌓인다
function setup(t, { apps = [], missing = false, onRun = () => null, ...options } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'persona-trainer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [], launched = [], children = [];
  const loraDir = path.join(dir, 'loras'), tempDir = path.join(dir, 'work');
  const trainer = createTrainer({
    loraDir,
    tempDir,
    run: async args => {
      calls.push(args.join(' '));
      if (missing) return { ok: false, missing: true, stdout: '', stderr: '' };
      const custom = onRun(args, { loraDir });
      if (custom) return custom;
      if (args[0] === 'app' && args[1] === 'list') return { ok: true, stdout: `notice\n${JSON.stringify(apps)}`, stderr: '' };
      if (args[0] === '--version') return { ok: true, stdout: 'modal client version: 1.2.3', stderr: '' };
      if (args[0] === 'profile') return { ok: true, stdout: ' • studio ', stderr: '' };
      return { ok: true, stdout: '', stderr: '' };
    },
    launch: args => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      launched.push(args);
      children.push(child);
      return child;
    },
    ...options,
  });
  return { trainer, loraDir, tempDir, calls, launched, children };
}

test('progress parser reads AI Toolkit bars and ignores download bars', () => {
  assert.deepEqual(parseProgress('hana_krea2:  12%|█▏        | 120/1000 [02:11<16:01,  1.09s/it, lr: 1.0e-04 loss: 4.215e-01]'), { step: 120, total: 1000, loss: 0.4215, bar: true });
  assert.deepEqual(parseProgress('Step 30/200, loss: 0.1234'), { step: 30, total: 200, loss: 0.1234 });
  assert.deepEqual(parseProgress('Fetching 10 files:  50%|█████     | 5/10 [00:01<00:01]'), {});
  assert.deepEqual(parseProgress('학습 계획: 약 31 Epochs | 총 992 Steps (체크포인트 저장: 매 248 steps)'), {});
});

test('a trigger only claims LoRA files trained with that exact trigger', () => {
  assert.ok(trainedLoraPattern('ann').test('ann_krea2.safetensors'));
  assert.ok(trainedLoraPattern('ann').test('ann_flux1dev_000000250.safetensors'));
  assert.ok(!trainedLoraPattern('ann').test('joanna_krea2.safetensors'));
  assert.ok(!trainedLoraPattern('ann').test('ann_dress_krea2.safetensors'));
  assert.ok(!trainedLoraPattern('ann', 'krea2').test('ann_moss.safetensors'));
});

test('an unrelated LoRA in the shared folder is never reported as the project result', async t => {
  const { trainer, loraDir } = setup(t);
  await trainer.ready;
  writeFileSync(path.join(loraDir, 'joanna_krea2.safetensors'), 'x');
  assert.equal((await trainer.status('ann')).status, 'idle');
  assert.equal((await trainer.status('')).status, 'idle');
  assert.equal((await trainer.status('joanna')).outputFile, 'joanna_krea2.safetensors');
});

test('training streams progress, deploys the new file and cleans the dataset folder', async t => {
  let changes = 0;
  const { trainer, loraDir, tempDir, launched, children } = setup(t, { onChange: () => { changes++; } });
  await trainer.start({ project: project(), slots });
  const args = launched[0];
  assert.match(args[1], /modal_train\.py$/);
  assert.equal(args[args.indexOf('--steps') + 1], '200');
  assert.equal(args[args.indexOf('--checkpoint') + 1], 'black-forest-labs/FLUX.1-dev');
  const dataset = args[args.indexOf('--dataset-dir') + 1];
  assert.deepEqual(readdirSync(dataset).sort(), ['hana_001.png', 'hana_001.txt']);
  await assert.rejects(trainer.start({ project: project(), slots }), /이미 실행 중/);

  // 한 줄이 두 조각으로 나뉘어 오고, 진행 막대는 \r로 갱신된다
  children[0].stdout.write('hana:  10%|█ | 20/2');
  children[0].stdout.write('00 [00:10<01:30, lr: 1.0e-04 loss: 5.000e-01]\rhana:  20%|██ | 40/200 [00:20<01:20, lr: 1.0e-04 loss: 3.210e-01]\r');
  children[0].stderr.write('token hf_abcDEF123\n');
  await until(async () => (await trainer.status('hana')).currentStep === 40);
  const running = await trainer.status('hana');
  assert.equal(running.loss, 0.321);
  assert.equal(running.logs.filter(line => line.includes('loss')).length, 1);
  assert.ok(running.logs.every(line => !line.includes('hf_abc')));
  assert.equal(running.process, undefined);
  assert.equal(running.deployProject, undefined);

  writeFileSync(path.join(loraDir, 'hana_flux1dev.safetensors'), Buffer.alloc(32));
  children[0].emit('close', 0);
  await until(async () => (await trainer.status('hana')).status === 'completed');
  const done = await trainer.status('hana');
  assert.equal(done.outputFile, 'hana_flux1dev.safetensors');
  assert.equal(done.deployed.folder, 'Flux1.D');
  assert.ok(existsSync(path.join(loraDir, 'Flux1.D', 'hana_flux1dev.safetensors')));
  assert.ok(!existsSync(dataset));
  assert.ok(changes >= 2);

  // 모델 화면에서 지운 뒤에는 완료 결과로 다시 알리지 않고, 재시작한 서버도 마찬가지다
  const restarted = createTrainer({ loraDir, tempDir, run: async () => ({ ok: false, missing: true, stdout: '' }) });
  assert.equal((await restarted.status('hana')).outputFile, 'hana_flux1dev.safetensors');
  rmSync(path.join(loraDir, 'Flux1.D'), { recursive: true });
  assert.equal((await trainer.status('hana')).status, 'idle');
  assert.equal((await restarted.status('hana')).status, 'idle');
});

test('an old LoRA is not mistaken for the new result, and the Modal volume is tried instead', async t => {
  const { trainer, loraDir, children, calls } = setup(t, {
    onRun: (args, { loraDir: dir }) => {
      if (args[0] !== 'volume') return null;
      writeFileSync(path.join(dir, 'hana_krea2.safetensors'), Buffer.alloc(64));
      return { ok: true, stdout: '' };
    },
  });
  await trainer.ready;
  mkdirSync(path.join(loraDir, 'Krea2'));
  const old = path.join(loraDir, 'Krea2', 'hana_krea2.safetensors');
  writeFileSync(old, Buffer.alloc(16));
  utimesSync(old, new Date(2020, 1, 1), new Date(2020, 1, 1));
  await trainer.start({ project: project({ model: 'krea2' }), slots });
  children[0].emit('close', 0);
  await until(async () => (await trainer.status('hana')).status === 'completed');
  assert.ok(calls.some(call => call.startsWith('volume get --force persona-output hana_krea2/hana_krea2.safetensors')));
  assert.equal((await trainer.status('hana')).outputSize, 64);
});

test('unsafe or invalid training input never reaches the CLI', async t => {
  const { trainer, launched } = setup(t);
  const training = project().training;
  for (const bad of [
    project({ model: 'x; calc.exe' }),
    project({ model: 'constructor' }),
    project({ trigger: 'a b' }),
    project({ training: { ...training, steps: 5 } }),
    project({ training: { ...training, learningRate: '1' } }),
    project({ training: { ...training, checkpoint: '--output-dir' } }),
    project({ training: { ...training, checkpoint: 'a & calc.exe' } }),
  ]) await assert.rejects(trainer.start({ project: bad, slots }));
  await assert.rejects(trainer.start({ project: project(), slots: [] }), /이미지와 캡션/);
  assert.equal(launched.length, 0);
  await trainer.start({ project: project(), slots });
  assert.equal(launched.length, 1, '거절된 요청이 다음 학습을 막지 않는다');
});

test('missing CLI is explained and concurrent screens share one lookup', async t => {
  const { trainer, calls } = setup(t, { missing: true });
  assert.equal((await trainer.checkCli()).available, false);
  calls.length = 0;
  await Promise.all([trainer.status('hana'), trainer.status('hana'), trainer.status('other')]);
  await trainer.status('hana');
  assert.deepEqual(calls, ['app list --json']);
  await assert.rejects(trainer.start({ project: project(), slots }), /Modal CLI/);
});

test('cancel stops an external app only through its id and blocks a second training', async t => {
  const app = { app_id: 'ap-1', description: 'persona-krea2-training', state: 'ephemeral', created_at: '2026-12-01T00:00:00Z' };
  const { trainer, calls } = setup(t, { apps: [app] });
  const seen = await trainer.status('hana');
  assert.equal(seen.isExternal, true);
  assert.equal(seen.modelId, 'krea2');
  await assert.rejects(trainer.start({ project: project(), slots }), /다른 곳에서/);
  assert.equal((await trainer.cancel()).ok, true);
  assert.ok(calls.includes('app stop -y ap-1'));
  const idle = setup(t);
  assert.equal((await idle.trainer.cancel()).ok, false);
});

test('cancelled and failed runs keep their own status', async t => {
  const cancelled = setup(t);
  await cancelled.trainer.start({ project: project(), slots });
  assert.equal((await cancelled.trainer.cancel()).ok, true);
  assert.equal((await cancelled.trainer.status('hana')).status, 'cancelling');
  cancelled.children[0].emit('close', null);
  await until(async () => (await cancelled.trainer.status('hana')).status === 'cancelled');

  const failed = setup(t);
  await failed.trainer.start({ project: project(), slots });
  failed.children[0].emit('error', new Error('spawn modal ENOENT'));
  failed.children[0].emit('close', -2);
  await until(async () => (await failed.trainer.status('hana')).status === 'failed');
  assert.equal((await failed.trainer.status('hana')).logs.filter(line => line.includes('ENOENT')).length, 1);
});

test('child processes do not inherit database and OAuth secrets', () => {
  const env = childEnv({ PYTHONUTF8: '1' }, { PATH: '/bin', DATABASE_URL: 'postgres://x', GOOGLE_CLIENT_SECRET: 's', PGPASSWORD: 'p', CODEX_HOME: '/c', PERSONA_ALLOWED_ORIGINS: 'o' });
  assert.deepEqual(env, { PATH: '/bin', CODEX_HOME: '/c', PYTHONUTF8: '1' });
});
