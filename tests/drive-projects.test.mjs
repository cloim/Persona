import test from 'node:test';
import assert from 'node:assert/strict';
import { listDriveProjects, getDriveProjectArchive } from '../server/drive-projects.mjs';

const folderType = 'application/vnd.google-apps.folder';
const folder = (id, name, parents = []) => ({ id, name, parents, mimeType: folderType, createdTime: '2026-11-29T00:00:00Z' });
const archive = id => ({ id, name: 'dataset.zip', mimeType: 'application/zip', size: '4' });

test('Drive discovery traverses every nested path and page without app metadata', async () => {
  const root = folder('root', 'Persona Studio'), secondRoot = folder('root2', 'Persona Studio');
  const group = folder('group', 'Characters', ['root']);
  const children = new Map([
    ['root', [group, folder('empty', 'Empty', ['root'])]],
    ['group', [folder('nested', 'Hero', ['group'])]],
    ['nested', [archive('zip')]], ['empty', []], ['root2', [archive('root-zip')]],
  ]);
  const calls = [];
  const call = async value => {
    const url = new URL(value), query = url.searchParams.get('q'); calls.push(url);
    assert.ok(!query.includes('appProperties'));
    assert.ok(query.includes('trashed = false'));
    if (query.includes("name = 'Persona Studio'")) {
      return url.searchParams.has('pageToken') ? { files: [secondRoot] } : { files: [root], nextPageToken: 'roots-next' };
    }
    const id = query.match(/^'([^']+)' in parents/)[1];
    if (id === 'group' && !url.searchParams.has('pageToken')) return { files: [], nextPageToken: 'children-next' };
    return { files: children.get(id) || [] };
  };
  const results = await listDriveProjects(call);
  assert.deepEqual(results.map(file => file.path), ['Persona Studio', 'Persona Studio/Characters/Hero']);
  assert.equal(calls.filter(url => url.searchParams.has('pageToken')).length, 2);
});

test('Drive discovery does not stop at the old 50-project limit', async () => {
  const projects = Array.from({ length: 51 }, (_, i) => folder(`project-${i}`, `Project ${i}`, ['root']));
  const call = async value => {
    const query = new URL(value).searchParams.get('q');
    if (query.includes("name = 'Persona Studio'")) return { files: [folder('root', 'Persona Studio')] };
    if (query.startsWith("'root'")) return { files: projects };
    return { files: [archive('zip')] };
  };
  assert.equal((await listDriveProjects(call)).length, 51);
  assert.deepEqual(await listDriveProjects(async () => ({ files: [] })), []);
});

test('Import checks current ancestry and accepts an untagged dataset archive', async () => {
  const nodes = new Map([
    ['root', folder('root', 'Persona Studio')], ['group', folder('group', 'Group', ['root'])],
    ['nested', folder('nested', 'Hero', ['group'])], ['outside', folder('outside', 'Outside')],
    ['deleted', { ...folder('deleted', 'Deleted', ['root']), trashed: true }],
    ['loop', folder('loop', 'Loop', ['loop'])],
  ]);
  let files = [archive('zip')];
  const call = async value => {
    const url = new URL(value);
    if (url.searchParams.has('q')) {
      assert.ok(!url.searchParams.get('q').includes('appProperties'));
      return { files };
    }
    return nodes.get(url.pathname.split('/').at(-1));
  };
  assert.equal((await getDriveProjectArchive(call, 'nested')).id, 'zip');
  for (const id of ['outside', 'deleted', 'loop']) await assert.rejects(getDriveProjectArchive(call, id), /Persona Studio/);
  files = []; await assert.rejects(getDriveProjectArchive(call, 'nested'), /dataset\.zip/);
  files = [archive('one'), archive('two')]; await assert.rejects(getDriveProjectArchive(call, 'nested'), /dataset\.zip/);
});
