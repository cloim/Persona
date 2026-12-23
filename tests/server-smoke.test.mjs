import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const freePort = () => new Promise(resolve => { const server = net.createServer().listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); }); });

// 실제 서버를 임시 DB와 폴더로 띄운다. 사용자의 DB, 모델 폴더와 학습에는 닿지 않는다
function boot(dir, port) {
  const child = spawn(process.execPath, ['server/index.mjs', '--production'], {
    cwd: root,
    env: { ...process.env, DATABASE_URL: ':memory:', COMFY_URL: '', HOST: '', PORT: String(port), LORA_DIR: path.join(dir, 'loras'), LORA_VIEW_DIR: path.join(dir, 'view'), TEMP_TRAIN_DIR: path.join(dir, 'work'), SOURCE_THUMB_DIR: path.join(dir, 'thumbs') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  const exited = new Promise(resolve => child.on('exit', code => resolve({ code, output })));
  const listening = new Promise((resolve, reject) => {
    const check = () => { if (output.includes('http://')) resolve(output); };
    child.stdout.on('data', check);
    exited.then(result => reject(new Error(result.output)));
  });
  listening.catch(() => {});
  return { child, exited, listening };
}

test('the real server boots on a private address and serves models, thumbnails and state', { timeout: 60_000 }, async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'persona-smoke-'));
  const port = await freePort();
  mkdirSync(path.join(dir, 'loras', 'Krea2'), { recursive: true });
  const body = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
  writeFileSync(path.join(dir, 'loras', 'Krea2', '하나_krea2.safetensors'), body);
  const server = boot(dir, port);
  t.after(async () => { server.child.kill('SIGKILL'); await server.exited; await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {}); });
  assert.match(await server.listening, new RegExp(`http://127\\.0\\.0\\.1:${port}`));

  const base = `http://127.0.0.1:${port}`;
  const { token } = await (await fetch(`${base}/api/session`)).json();
  const send = (url, init = {}) => fetch(base + url, { ...init, headers: { 'x-persona-token': token, ...init.headers } });

  const models = await (await fetch(`${base}/api/models`)).json();
  assert.equal(models.models.length, 1);
  assert.equal(models.loraDir, undefined);
  const url = `/api/models/download?path=${encodeURIComponent(models.models[0].path)}`;
  const full = await fetch(base + url);
  assert.equal(full.status, 200);
  assert.match(full.headers.get('content-disposition'), /filename\*=UTF-8''%ED%95%98/);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), body);
  const part = await fetch(base + url, { headers: { range: 'bytes=10-19' } });
  assert.equal(part.status, 206);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), body.subarray(10, 20));
  assert.equal((await fetch(`${base}/api/models/download?path=..%2Fdb%2FPG_VERSION`)).status, 404);

  const image = await (await send('/api/images?width=1&height=1&name=a.png', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: PNG })).json();
  assert.ok(image.hash, JSON.stringify(image));
  assert.equal((await fetch(`${base}/api/images/${image.hash}/thumb`)).headers.get('x-thumb-cache'), 'original-small');
  assert.equal((await send(`/api/images/${image.hash}/thumb`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: PNG })).status, 200);
  assert.equal((await fetch(`${base}/api/images/${image.hash}/thumb`)).headers.get('x-thumb-cache'), 'hit');
  assert.equal((await send(`/api/images/${'0'.repeat(64)}/thumb`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: PNG })).status, 404);

  assert.equal((await send('/api/state/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: { provider: 'comfy' } }) })).status, 200);
  assert.equal((await (await fetch(`${base}/api/state/settings`)).json()).value.provider, 'comfy');
  assert.equal((await send('/api/state/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ value: { workflow: 'x'.repeat(4 * 1024 * 1024) } }) })).status, 400);

  // 이미 쓰는 포트에서는 성공으로 보이지 않고 이유를 알리며 끝난다
  const second = boot(mkdtempSync(path.join(dir, 'second-')), port);
  const result = await second.exited;
  assert.equal(result.code, 1);
  assert.match(result.output, /다른 프로그램이 쓰고 있어요/);
});

// Windows는 SIGTERM을 전달하지 않고 바로 끝내므로 컨테이너와 같은 Linux에서 확인한다
test('SIGTERM closes live event streams and the database, then exits cleanly', { timeout: 60_000, skip: process.platform === 'win32' }, async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'persona-term-'));
  const port = await freePort();
  const server = boot(dir, port);
  t.after(async () => { server.child.kill('SIGKILL'); await rm(dir, { recursive: true, force: true }).catch(() => {}); });
  await server.listening;
  const events = await fetch(`http://127.0.0.1:${port}/api/events`);
  assert.equal(events.status, 200);
  const started = Date.now();
  server.child.kill('SIGTERM');
  assert.equal((await server.exited).code, 0);
  assert.ok(Date.now() - started < 8000);
  await events.text().catch(() => {});
});
