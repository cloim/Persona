import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import express from 'express';
import { createServer } from 'node:http';
import JSZip from 'jszip';
import { openPersonaDb } from '../server/db.mjs';
import { stateApi, folderError } from '../server/state-api.mjs';
import { createThumbCache } from '../server/thumbs.mjs';
import { assertSafeImageUrl, fetchRemoteImage, isPrivateIp, detectRasterMime } from '../server/sources.mjs';
import { newSourceFolder, newSourceItem, mergeSourceFolder, bestPresetSize, triggerFromFolderName, extractImagesFromZip, isZipFile, folderNameFromZip } from '../src/lib/sources.mjs';
import {
  initialCropRect,
  clampCropRect,
  moveCropRect,
  resizeCropRect,
  rotatedDimensions,
  clampZoom,
  computeFrameSize,
  clampImagePan,
  zoomImageAroundPoint,
  cropRectFromFrame,
} from '../src/lib/crop.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function serve(t) {
  const db = await openPersonaDb(':memory:');
  const thumbDir = mkdtempSync(path.join(os.tmpdir(), 'persona-thumbs-'));
  const thumbCache = createThumbCache(thumbDir);
  const app = express();
  app.use(express.json());
  const router = stateApi(db, { thumbCache });
  await router.ready;
  app.use('/api', router);
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    router.close();
    server.closeAllConnections();
    server.close();
    await db.close();
    rmSync(thumbDir, { recursive: true, force: true });
  });
  return { db, thumbCache, base: `http://127.0.0.1:${server.address().port}/api` };
}

test('source_images stay isolated from project pruneImages and promote into images table', async t => {
  const db = await openPersonaDb(':memory:');
  t.after(() => db.close());

  const stored = await db.addSourceImage(PNG, { width: 1000, height: 1500 });
  const folder = newSourceFolder('하나');
  folder.items.push(newSourceItem({ ...stored, name: 'hana.png' }, 'file'));

  assert.equal(folderError(folder, folder.id), '');
  assert.deepEqual(await db.saveSourceFolder(folder, 0), { revision: 1 });
  // 프로젝트용 pruneImages는 소스 이미지를 절대 삭제하지 않는다
  assert.equal(await db.pruneImages(0), 0);
  assert.ok(await db.sourceImage(stored.hash));

  // 소스 이미지를 프로젝트용 images 테이블로 승격한다
  const promoted = await db.promoteSourceImage(stored.hash);
  assert.equal(promoted.hash, stored.hash);
  assert.ok(await db.image(stored.hash));

  // 소스 폴더 삭제 후 유예 시간이 지나면 source_images만 정리된다
  await db.deleteSourceFolder(folder.id);
  assert.equal(await db.pruneSourceImages(0), 1);
  assert.equal(await db.sourceImage(stored.hash), null);
  assert.ok(await db.image(stored.hash));
});

test('source folders HTTP API supports CRUD, conflict checks, and promote', async t => {
  const { base } = await serve(t);
  const json = (p, method, body) => fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-persona-client': 'tab-1' },
    body: body && JSON.stringify(body),
  });

  const up = await fetch(base + '/source-images?name=ref.png&width=512&height=512', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: PNG,
  });
  assert.equal(up.status, 200);
  const stored = await up.json();

  const imgRes = await fetch(base + '/source-images/' + stored.hash);
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get('content-type'), 'image/png');

  const folder = newSourceFolder('아린');
  folder.items.push(newSourceItem(stored, 'clipboard'));
  assert.equal((await json('/sources/' + folder.id, 'PUT', { folder, revision: 0 })).status, 200);
  assert.equal((await json('/sources/' + folder.id, 'PUT', { folder: { ...folder, name: 'stale' }, revision: 0 })).status, 409);

  const state = await (await fetch(base + '/state')).json();
  assert.equal(state.sourceFolders.length, 1);
  assert.equal(state.sourceFolders[0].folder.name, '아린');

  const promoteRes = await json('/source-images/promote', 'POST', { hash: stored.hash });
  assert.equal(promoteRes.status, 200);
  assert.equal((await fetch(base + '/images/' + stored.hash)).status, 200);

  assert.equal((await json('/sources/' + folder.id, 'DELETE')).status, 200);
  assert.equal((await (await fetch(base + '/sources')).json()).folders.length, 0);
});

test('SSRF guard blocks private/loopback hosts and fetchRemoteImage validates image payload', async () => {
  assert.equal(isPrivateIp('127.0.0.1'), true);
  assert.equal(isPrivateIp('10.0.0.5'), true);
  assert.equal(isPrivateIp('192.168.1.10'), true);
  assert.equal(isPrivateIp('169.254.169.254'), true);
  assert.equal(isPrivateIp('::1'), true);
  assert.equal(isPrivateIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateIp('93.184.216.34'), false);

  const fakeLookup = async host => (host === 'internal.test' ? [{ address: '10.1.2.3' }] : [{ address: '93.184.216.34' }]);
  await assert.rejects(assertSafeImageUrl('http://127.0.0.1/a.png', fakeLookup), /내부 네트워크/);
  await assert.rejects(assertSafeImageUrl('http://localhost:8190/a.png', fakeLookup), /내부 네트워크/);
  await assert.rejects(assertSafeImageUrl('http://internal.test/a.png', fakeLookup), /내부 네트워크/);
  await assert.rejects(assertSafeImageUrl('file:///etc/passwd', fakeLookup), /http 또는 https/);
  await assert.rejects(assertSafeImageUrl('https://user:pass@example.com/a.png', fakeLookup), /인증 정보/);

  const mockFetch = async url => {
    if (url.includes('html')) return new Response('<html>not image</html>', { status: 200 });
    return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } });
  };
  const ok = await fetchRemoteImage('https://example.com/hero.png', { fetchImpl: mockFetch, lookup: fakeLookup });
  assert.equal(ok.mime, 'image/png');
  assert.equal(ok.name, 'hero.png');
  assert.equal(detectRasterMime(ok.buffer), 'image/png');
  await assert.rejects(fetchRemoteImage('https://example.com/html', { fetchImpl: mockFetch, lookup: fakeLookup }), /지원하는 이미지 형식/);
});

test('generalized crop and rotation helpers maintain aspect ratio and bounds', () => {
  const c1 = initialCropRect(1600, 900, 1);
  assert.deepEqual(c1, { x: 350, y: 0, width: 900, height: 900 });

  const c34 = initialCropRect(1000, 1000, 3 / 4);
  assert.equal(c34.width, 750);
  assert.equal(c34.height, 1000);
  assert.equal(c34.x, 125);

  const moved = moveCropRect(c34, -500, 50, 1000, 1000, 3 / 4);
  assert.equal(moved.x, 0);
  assert.equal(moved.y, 0);

  const resized = resizeCropRect(c1, 'se', -200, -200, 1600, 900, 1);
  assert.equal(resized.width, resized.height);
  assert.ok(resized.width < 900);

  const freeResized = resizeCropRect({ x: 100, y: 100, width: 400, height: 300 }, 'nw', -50, 50, 1000, 1000, null);
  assert.deepEqual(freeResized, { x: 50, y: 150, width: 450, height: 250 });

  assert.deepEqual(rotatedDimensions(1200, 800, 90), { width: 800, height: 1200 });
  assert.deepEqual(rotatedDimensions(1200, 800, 180), { width: 1200, height: 800 });
  assert.deepEqual(clampCropRect({ x: -10, y: -10, width: 2000, height: 2000 }, 800, 600, 1), { x: 0, y: 0, width: 600, height: 600 });

  // 고정 크롭 프레임 + 이미지만 확대/축소 및 이동 연산 검증
  assert.equal(clampZoom(0.5), 1);
  assert.equal(clampZoom(8), 5);
  assert.equal(clampZoom(2.25), 2.25);

  const frame = computeFrameSize(500, 500, 1, 0.8);
  assert.deepEqual(frame, { width: 400, height: 400 });

  // 800x600 이미지를 400x400 1:1 프레임에 zoom=1로 맞추면 중앙 600x600이 잡힌다
  assert.deepEqual(
    cropRectFromFrame({ imgW: 800, imgH: 600, frameW: 400, frameH: 400, zoom: 1, pan: { x: 0, y: 0 } }),
    { x: 100, y: 0, width: 600, height: 600 },
  );

  // 이미지만 2배 확대하면 프레임은 그대로(400x400)이고 크롭 영역은 중앙 300x300이 된다
  assert.deepEqual(
    cropRectFromFrame({ imgW: 800, imgH: 600, frameW: 400, frameH: 400, zoom: 2, pan: { x: 0, y: 0 } }),
    { x: 250, y: 150, width: 300, height: 300 },
  );

  // 이미지 이동은 프레임 밖으로 벗어나지 않도록 클램프된다
  const clamped = clampImagePan({ x: 9999, y: -9999 }, 800, 600, 400, 400, 2);
  assert.equal(Math.round(clamped.x), 333);
  assert.equal(Math.round(clamped.y), -200);

  // 핀치/휠 줌 시 기준점 아래의 이미지 픽셀이 유지된다
  const zoomed = zoomImageAroundPoint({
    startZoom: 1,
    nextZoom: 2,
    startPan: { x: 0, y: 0 },
    anchorStart: { x: 50, y: 0 },
    anchorCurrent: { x: 50, y: 0 },
    imgW: 800,
    imgH: 600,
    frameW: 400,
    frameH: 400,
  });
  assert.equal(zoomed.zoom, 2);
  assert.equal(zoomed.pan.x, -50);
  assert.equal(zoomed.pan.y, 0);
});

test('source helpers pick preset sizes, derive safe triggers, and merge folders', () => {
  assert.equal(bestPresetSize(10), 12);
  assert.equal(bestPresetSize(14), 15);
  assert.equal(bestPresetSize(20), 24);
  assert.equal(bestPresetSize(30), 32);
  assert.equal(bestPresetSize(60), 48);
  assert.equal(triggerFromFolderName('Hana Character'), 'hana_character');
  assert.match(triggerFromFolderName('하나'), /^char_[a-z0-9]+$/);

  const base = newSourceFolder('A');
  const i1 = newSourceItem({ hash: 'a'.repeat(64), width: 100, height: 100, type: 'image/png', name: '1.png' });
  const i2 = newSourceItem({ hash: 'b'.repeat(64), width: 100, height: 100, type: 'image/png', name: '2.png' });
  const local = { ...base, items: [i1] };
  const server = { ...base, name: 'A-renamed', items: [i2] };
  const merged = mergeSourceFolder(base, local, server);
  assert.equal(merged.name, 'A-renamed');
  assert.equal(merged.items.length, 2);
});

test('extractImagesFromZip extracts sorted images, ignores macOS metadata/non-images, enforces limits and blocks traversal', async () => {
  assert.equal(isZipFile({ name: 'hana.zip', type: 'application/zip' }), true);
  assert.equal(isZipFile({ name: 'hana.ZIP', type: '' }), true);
  assert.equal(isZipFile({ name: 'hana.png', type: 'image/png' }), false);
  assert.equal(folderNameFromZip('하나_소스.zip'), '하나_소스');

  const zip = new JSZip();
  zip.file('sub/10.png', PNG);
  zip.file('sub/2.png', PNG);
  zip.file('__MACOSX/._2.png', PNG);
  zip.file('.DS_Store', 'junk');
  zip.file('readme.txt', 'hello');
  const bytes = await zip.generateAsync({ type: 'uint8array' });

  const extracted = await extractImagesFromZip(bytes);
  assert.equal(extracted.totalFound, 2);
  assert.equal(extracted.skippedByLimit, 0);
  assert.deepEqual(extracted.files.map(f => f.name), ['2.png', '10.png']);
  assert.equal(extracted.files[0].type, 'image/png');

  const limited = await extractImagesFromZip(bytes, { maxCount: 1 });
  assert.equal(limited.files.length, 1);
  assert.equal(limited.skippedByLimit, 1);

  const emptyZip = new JSZip();
  emptyZip.file('notes.txt', 'no images');
  await assert.rejects(extractImagesFromZip(await emptyZip.generateAsync({ type: 'uint8array' })), /지원하는 이미지/);

  const badZip = new JSZip();
  badZip.file('../evil.png', PNG);
  await assert.rejects(extractImagesFromZip(await badZip.generateAsync({ type: 'uint8array' })), /경로/);
});

test('source thumbnail cache serves cached thumbs, falls back on miss, validates uploads, and prunes orphans', async t => {
  const { base, thumbCache } = await serve(t);
  const up = await fetch(base + '/source-images?name=big.png&width=1600&height=1200', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: PNG,
  });
  assert.equal(up.status, 200);
  const stored = await up.json();

  // 캐시 미스: 원본 폴백 + no-store + X-Thumb-Cache: miss
  const miss = await fetch(base + `/source-images/${stored.hash}/thumb`);
  assert.equal(miss.status, 200);
  assert.equal(miss.headers.get('x-thumb-cache'), 'miss');
  assert.equal(miss.headers.get('cache-control'), 'no-store');

  // 존재하지 않는 해시나 비이미지 업로드는 거부
  const unknownPut = await fetch(base + `/source-images/${'a'.repeat(64)}/thumb`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: PNG,
  });
  assert.equal(unknownPut.status, 404);
  const badPut = await fetch(base + `/source-images/${stored.hash}/thumb`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: Buffer.from('not-an-image'),
  });
  assert.equal(badPut.status, 400);

  // 정상 썸네일 업로드 후 캐시 히트 + immutable
  const put = await fetch(base + `/source-images/${stored.hash}/thumb`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: PNG,
  });
  assert.equal(put.status, 200);
  const hit = await fetch(base + `/source-images/${stored.hash}/thumb`);
  assert.equal(hit.status, 200);
  assert.equal(hit.headers.get('x-thumb-cache'), 'hit');
  assert.match(hit.headers.get('cache-control'), /immutable/);

  // 유효 해시 목록에서 빠지면 썸네일 캐시도 정리된다
  assert.equal(thumbCache.prune([stored.hash]), 0);
  assert.equal(thumbCache.prune([]), 1);
  assert.equal(thumbCache.get(stored.hash), null);
});
