import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { openPersonaDb, imageMime, projectImageHashes } from '../server/db.mjs';
import { stateApi, projectError } from '../server/state-api.mjs';
import { newProject } from '../src/lib/dataset.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const ref = (stored, name = 'a.png') => ({ ...stored, name });
const memoryDb = async t => { const db = await openPersonaDb(':memory:'); t.after(() => db.close()); return db; };

test('image signatures decide the stored type and hashes are content based', async t => {
  const db = await memoryDb(t);
  assert.equal(imageMime(PNG), 'image/png');
  assert.equal(imageMime(Buffer.from('not an image')), null);
  const first = await db.addImage(PNG, { width: 1, height: 1 });
  const again = await db.addImage(PNG, { width: 1, height: 1 });
  assert.equal(first.hash, again.hash);
  assert.match(first.hash, /^[a-f0-9]{64}$/);
  assert.match(await db.imageDataUrl(first.hash), /^data:image\/png;base64,iVBOR/);
  assert.deepEqual((await db.image(first.hash)).data, PNG);
  await assert.rejects(db.addImage(Buffer.from('<svg/>'), { width: 1, height: 1 }), /PNG, JPG, WebP/);
});

test('projects save only on the current revision and report conflicts with the server copy', async t => {
  const db = await memoryDb(t);
  const project = newProject();
  assert.deepEqual(await db.saveProject(project, 0), { revision: 1 });
  assert.deepEqual(await db.saveProject({ ...project, name: 'A' }, 1), { revision: 2 });
  const stale = await db.saveProject({ ...project, name: 'B' }, 1);
  assert.equal(stale.conflict.revision, 2);
  assert.equal(stale.conflict.project.name, 'A');
  assert.equal((await db.project(project.id)).project.name, 'A');
  assert.deepEqual(await db.saveProject(newProject(), 3), { conflict: null, deleted: true });
});

test('stored project JSON keeps its key order so unchanged projects compare equal', async t => {
  const db = await memoryDb(t);
  const project = { ...newProject(), zeta: 1, alpha: 2 };
  await db.saveProject(project, 0);
  assert.equal(JSON.stringify((await db.project(project.id)).project), JSON.stringify(project));
});

test('concurrent saves on the same revision let exactly one through', async t => {
  const db = await memoryDb(t);
  const project = newProject();
  await db.saveProject(project, 0);
  const results = await Promise.all(['A', 'B', 'C'].map(name => db.saveProject({ ...project, name }, 1)));
  assert.equal(results.filter(result => result.revision === 2).length, 1);
  assert.equal(results.filter(result => result.conflict).length, 2);
});

test('projects cannot point to images the server does not have, and unused images are pruned after the grace time', async t => {
  const db = await memoryDb(t);
  const stored = await db.addImage(PNG, { width: 1, height: 1 });
  const project = newProject();
  const missing = { ...project, reference: ref({ ...stored, hash: 'f'.repeat(64) }) };
  assert.deepEqual((await db.saveProject(missing, 0)).missing, ['f'.repeat(64)]);
  project.slots[0].image = ref(stored);
  await db.saveProject(project, 0);
  assert.deepEqual(projectImageHashes(project), [stored.hash]);
  assert.equal(await db.pruneImages(0), 0);
  await db.deleteProject(project.id);
  assert.equal(await db.pruneImages(60_000), 0, 'recent uploads survive while a project save is pending');
  assert.equal(await db.pruneImages(0), 1);
  assert.equal(await db.image(stored.hash), null);
});

test('project validation rejects embedded image data and mismatched ids', () => {
  const project = newProject();
  assert.equal(projectError(project, project.id), '');
  assert.match(projectError(project, 'other'), /ID/);
  const embedded = { ...project, reference: { data: 'data:image/png;base64,AA==', hash: 'a'.repeat(64), width: 1, height: 1 } };
  assert.match(projectError(embedded, project.id), /이미지/);
});

async function serve(t) {
  const db = await openPersonaDb(':memory:');
  const app = express();
  app.use(express.json());
  const router = stateApi(db);
  await router.ready;
  app.use('/api', router);
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { router.close(); server.closeAllConnections(); server.close(); await db.close(); });
  return { db, base: `http://127.0.0.1:${server.address().port}/api` };
}

function listen(url) {
  const controller = new AbortController();
  const events = [];
  const ready = fetch(url, { signal: controller.signal }).then(async response => {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          for (const match of buffer.matchAll(/^data: (.+)$/gm)) events.push(JSON.parse(match[1]));
          buffer = buffer.slice(buffer.lastIndexOf('\n') + 1);
        }
      } catch {}
    })();
  });
  return { events, ready, close: () => controller.abort() };
}

const until = async check => { for (let i = 0; i < 50 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 20)); };

test('every browser sees the same projects, images and settings through the HTTP API', async t => {
  const { base } = await serve(t);
  const json = (path, method, body, client = 'tab-a') => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', 'x-persona-client': client }, body: body && JSON.stringify(body) });
  const other = listen(base + '/events');
  await other.ready;

  const upload = await fetch(base + '/images?name=a.png&width=1&height=1', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: PNG });
  const stored = await upload.json();
  assert.equal(upload.status, 200);
  const image = await fetch(base + '/images/' + stored.hash);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.match(image.headers.get('cache-control'), /immutable/);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);

  const project = newProject();
  project.slots[0].image = ref(stored);
  assert.equal((await json('/projects/' + project.id, 'PUT', { project, revision: 0 })).status, 200);
  const stale = await json('/projects/' + project.id, 'PUT', { project: { ...project, name: 'late' }, revision: 0 }, 'tab-b');
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).revision, 1);
  assert.equal((await json('/projects/' + project.id, 'PUT', { project, revision: 'x' })).status, 428);

  const state = await (await fetch(base + '/state')).json();
  assert.equal(state.projects[0].project.slots[0].image.hash, stored.hash);

  assert.equal((await json('/state/settings', 'PUT', { value: { provider: 'api', apiKey: 'secret-value' } })).status, 200);
  assert.equal((await (await fetch(base + '/state')).json()).settings.value.apiKey, undefined);
  await json('/state/current-project', 'PUT', { value: project.id });
  assert.equal((await (await fetch(base + '/state')).json()).currentProject, project.id);

  assert.equal((await json('/projects/' + project.id, 'DELETE')).status, 200);
  await until(() => other.events.some(event => event.type === 'project-deleted'));
  other.close();
  assert.deepEqual(other.events.map(event => [event.type, event.source]), [['project', 'tab-a'], ['state', 'tab-a'], ['project-deleted', 'tab-a']]);
  assert.equal((await (await fetch(base + '/state')).json()).currentProject, null);
});
