import test from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { mergeProject } from '../src/lib/merge.mjs';
import { externalizeImages, inlineImages } from '../src/lib/images.mjs';
import { newProject, createSlots, captionFor } from '../src/lib/dataset.mjs';
import { exportDataset, validateBackup } from '../src/lib/export.mjs';

const clone = value => structuredClone(value);
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('edits from two browsers on different fields and slots are both kept', () => {
  const base = newProject();
  const local = clone(base), server = clone(base);
  local.name = 'Local name';
  local.slots[0].caption = 'local caption';
  server.identity = 'server identity';
  server.slots[1].caption = 'server caption';
  const merged = mergeProject(base, local, server);
  assert.equal(merged.name, 'Local name');
  assert.equal(merged.identity, 'server identity');
  assert.equal(merged.slots[0].caption, 'local caption');
  assert.equal(merged.slots[1].caption, 'server caption');
});

test('the browser that saves last wins on the same field, and an unchanged browser takes the server copy', () => {
  const base = newProject();
  const local = clone(base), server = clone(base);
  local.slots[0].caption = 'local';
  server.slots[0].caption = 'server';
  assert.equal(mergeProject(base, local, server).slots[0].caption, 'local');
  assert.equal(mergeProject(base, clone(base), server), server);
});

test('a resized slot list from this browser keeps its order while server edits on shared slots survive', () => {
  const base = newProject();
  const local = { ...clone(base), size: 12, slots: createSlots(12) };
  const server = clone(base);
  server.slots[0].caption = 'server caption';
  const merged = mergeProject(base, local, server);
  assert.equal(merged.slots.length, 12);
  assert.equal(merged.slots[0].caption, 'server caption');
});

test('backup images move to the server once and come back inline for a portable backup', async () => {
  const project = newProject();
  const image = { data: PIXEL, name: 'a.png', type: 'image/png', width: 1, height: 1, hash: 'b'.repeat(64) };
  project.reference = image;
  project.slots[0].image = image;
  project.slots[1].image = image;
  const uploads = [];
  const stored = await externalizeImages(project, async (blob, info) => { uploads.push(blob.size); return { hash: 'c'.repeat(64), type: 'image/png', width: info.width, height: info.height }; });
  assert.equal(uploads.length, 1);
  assert.equal(stored.reference.data, undefined);
  assert.equal(stored.slots[1].image.hash, 'c'.repeat(64));
  assert.equal(stored.slots[1].image.name, 'a.png');
  const inline = await inlineImages(stored, async () => PIXEL);
  assert.equal(inline.slots[0].image.data, PIXEL);
  assert.equal(validateBackup({ format: 'persona-project-v1', project: inline }).slots[0].image.data, PIXEL);
  assert.equal(validateBackup({ format: 'persona-project-v1', project: stored }).slots[0].image.hash, 'c'.repeat(64));
});

test('dataset ZIP reads server images by hash', async t => {
  const bytes = Buffer.from(PIXEL.split(',')[1], 'base64');
  const requested = [];
  t.mock.method(globalThis, 'fetch', async url => { requested.push(url); return new Response(bytes, { headers: { 'Content-Type': 'image/png' } }); });
  const p = { ...newProject(), size: 12 };
  const image = { hash: 'd'.repeat(64), name: 'a.png', type: 'image/png', width: 1024, height: 1024 };
  p.reference = image;
  p.slots = createSlots(12).map(s => ({ ...s, image, caption: captionFor(p, s), reviewed: true }));
  const zip = await JSZip.loadAsync(await (await exportDataset(p)).arrayBuffer());
  assert.deepEqual(Buffer.from(await zip.file('dataset/my_persona_001.png').async('uint8array')), bytes);
  assert.equal(JSON.parse(await zip.file('manifest.json').async('string')).reference.data, PIXEL);
  assert.ok(requested.every(url => url === '/api/images/' + 'd'.repeat(64)));
});
