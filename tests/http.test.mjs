import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { allowedAccess } from '../server/access.mjs';
import { apiGuard, compress, errorHandler, securityHeaders, staticApp } from '../server/http.mjs';
import { comfyBase } from '../server/providers.mjs';
import { assertSafeImageUrl, fetchRemoteImage, isPrivateIp, pinnedFetch } from '../server/sources.mjs';

const TOKEN = 'a'.repeat(64);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const listen = (t, handler) => new Promise(resolve => {
  const server = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(server.address().port));
  t.after(() => { server.closeAllConnections(); server.close(); });
});

// fetch는 Host와 Sec-Fetch-Site를 바꿀 수 없어 http.request로 보낸다
const send = (port, { url = '/api/echo', method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const request = http.request({ port, host: '127.0.0.1', path: url, method, headers }, response => {
    const chunks = [];
    response.on('data', chunk => chunks.push(chunk));
    response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }));
  });
  request.on('error', reject);
  request.end(body);
});

async function serve(t) {
  const dist = mkdtempSync(path.join(os.tmpdir(), 'persona-dist-'));
  t.after(() => rmSync(dist, { recursive: true, force: true }));
  mkdirSync(path.join(dist, 'assets'));
  writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>app</title>');
  writeFileSync(path.join(dist, 'sw.js'), '//');
  writeFileSync(path.join(dist, 'assets', 'index-abc.js'), 'console.log(1);'.repeat(500));
  const app = express();
  const port = await listen(t, app);
  app.use(securityHeaders());
  app.use(compress());
  app.use('/api', apiGuard(allowedAccess(port), TOKEN));
  app.use(express.json({ limit: '1kb' }));
  app.all('/api/echo', (req, res) => res.json({ ok: true, filler: 'x'.repeat(4000) }));
  app.get('/api/boom', async () => { throw new Error('password=secret at db'); });
  app.get('/api/events', (req, res) => { res.set('Content-Type', 'text/event-stream'); res.write('data: 1\n\n'); });
  app.use(staticApp(dist));
  app.use(errorHandler(() => {}));
  return port;
}

test('API accepts only this workspace: host, origin, fetch site and token', async t => {
  const port = await serve(t);
  assert.equal((await send(port)).status, 200);
  assert.equal((await send(port, { headers: { host: 'attacker.example' } })).status, 403);
  assert.equal((await send(port, { headers: { origin: 'https://attacker.example' } })).status, 403);
  for (const [site, status] of [['cross-site', 403], ['same-site', 403], ['same-origin', 200], ['none', 200]]) {
    assert.equal((await send(port, { headers: { 'sec-fetch-site': site } })).status, status, site);
  }
  assert.equal((await send(port, { method: 'POST' })).status, 403);
  assert.equal((await send(port, { method: 'POST', headers: { 'x-persona-token': 'b'.repeat(64) } })).status, 403);
  assert.equal((await send(port, { method: 'DELETE', headers: { 'x-persona-token': TOKEN } })).status, 200);
});

test('responses carry security headers and hide internal errors', async t => {
  const port = await serve(t);
  const page = await send(port, { url: '/projects/any' });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-security-policy'], /script-src 'self'.*frame-ancestors 'none'/);
  assert.equal(page.headers['x-content-type-options'], 'nosniff');
  assert.equal(page.headers['x-frame-options'], 'DENY');
  const boom = await send(port, { url: '/api/boom' });
  assert.equal(boom.status, 500);
  assert.ok(!boom.body.toString().includes('secret'));
  const big = await send(port, { method: 'POST', headers: { 'x-persona-token': TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ a: 'x'.repeat(2000) }) });
  assert.equal(big.status, 413);
  assert.match(JSON.parse(big.body).error, /용량/);
});

test('assets are compressed and cached for good, entry files are revalidated, old assets are 404', async t => {
  const port = await serve(t);
  const asset = await send(port, { url: '/assets/index-abc.js', headers: { 'accept-encoding': 'gzip' } });
  assert.equal(asset.headers['content-encoding'], 'gzip');
  assert.ok(asset.body.length < 1000);
  assert.match(asset.headers['cache-control'], /max-age=31536000, immutable/);
  assert.equal((await send(port, { url: '/' })).headers['cache-control'], 'no-cache');
  const broken = await send(port, { url: '/projects/%E0%A4%A' });
  assert.equal(broken.status, 200);
  assert.match(broken.body.toString(), /<!doctype/);
  assert.equal((await send(port, { url: '/sw.js' })).headers['cache-control'], 'no-cache');
  const gone = await send(port, { url: '/assets/index-old.js' });
  assert.equal(gone.status, 404);
  assert.ok(!gone.body.toString().includes('<!doctype'));
  assert.equal((await send(port, { headers: { 'accept-encoding': 'gzip' } })).headers['content-encoding'], 'gzip');
});

test('live events are sent immediately without compression', async t => {
  const port = await serve(t);
  await new Promise((resolve, reject) => {
    const request = http.get({ port, host: '127.0.0.1', path: '/api/events', headers: { 'accept-encoding': 'gzip' } }, response => {
      assert.equal(response.headers['content-encoding'], undefined);
      response.once('data', chunk => { assert.equal(chunk.toString(), 'data: 1\n\n'); request.destroy(); resolve(); });
    });
    request.on('error', error => { if (error.code !== 'ECONNRESET') reject(error); });
  });
});

test('SSRF guard covers IPv4-mapped, tunnelled and special ranges', async () => {
  for (const ip of ['127.0.0.1', '100.64.0.1', '192.0.0.8', '198.18.0.1', '255.255.255.255', '::', '::1', '::7f00:1', '::ffff:7f00:1', '::ffff:10.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'fd7a:115c::1', 'fe80::1', 'ff02::1', '', 'nope']) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  for (const ip of ['93.184.216.34', '172.32.0.1', '2606:4700::1111', '::ffff:93.184.216.34', '::ffff:5db8:d822']) assert.equal(isPrivateIp(ip), false, ip);
  const local = async () => [{ address: '127.0.0.1', family: 4 }];
  for (const url of ['http://[::ffff:127.0.0.1]/a.png', 'http://[64:ff9b::7f00:1]/', 'http://198.18.0.1/', 'http://localhost./', 'http://2130706433/']) {
    await assert.rejects(assertSafeImageUrl(url, local), /내부 네트워크/, url);
  }
});

test('downloads connect only to the verified address and check every redirect', async t => {
  const port = await listen(t, (req, res) => { res.setHeader('content-type', 'image/png'); res.end(req.headers.host.startsWith('images.invalid') ? PNG : 'bad host'); });
  // 존재하지 않는 도메인이지만 검증한 주소로 직접 연결하므로 DNS를 다시 조회하지 않는다
  const response = await pinnedFetch(`http://images.invalid:${port}/a.png`, { addresses: [{ address: '127.0.0.1', family: 4 }] });
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), PNG);

  const lookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const seen = [];
  const image = await fetchRemoteImage('https://example.com/%E0%A4%A.png', { lookup, fetchImpl: async (url, options) => { seen.push(options.addresses); return new Response(PNG); } });
  assert.deepEqual(seen, [[{ address: '93.184.216.34', family: 4 }]]);
  assert.match(image.name, /\.png$/);
  await assert.rejects(fetchRemoteImage('https://example.com/a.png', { lookup, fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest' } }) }), /내부 네트워크/);
});

test('a loopback ComfyUI address resolves to the Compose service inside the container', () => {
  assert.equal(comfyBase('http://127.0.0.1:8188', 'http://comfymui-comfyui:8188'), 'http://comfymui-comfyui:8188');
  assert.equal(comfyBase('http://127.0.0.1:8188', ''), 'http://127.0.0.1:8188');
  assert.equal(comfyBase('http://gpu-box:8188', 'http://comfymui-comfyui:8188'), 'http://gpu-box:8188');
});
