import test from 'node:test';
import assert from 'node:assert/strict';
import { mapLimit } from '../src/lib/pool.mjs';
import { mergeSourceFolder } from '../src/lib/sources.mjs';
import { triggerOwner, uniqueTrigger } from '../src/lib/steps.mjs';

test('mapLimit keeps order, respects the limit and stops after a failure', async () => {
  let running = 0, peak = 0;
  const result = await mapLimit([30, 5, 20, 1, 10], 2, async (ms, index) => {
    peak = Math.max(peak, ++running);
    await new Promise(resolve => setTimeout(resolve, ms));
    running--;
    return index;
  });
  assert.deepEqual(result, [0, 1, 2, 3, 4]);
  assert.equal(peak, 2);
  assert.deepEqual(await mapLimit([], 3, async () => 1), []);

  const started = [];
  await assert.rejects(mapLimit([1, 2, 3, 4], 1, async value => { started.push(value); if (value === 2) throw new Error('stop'); }), /stop/);
  assert.deepEqual(started, [1, 2]);
});

test('a folder merge keeps edits made in the other browser to items this browser did not touch', () => {
  const item = (id, hash) => ({ id, image: { hash } });
  const base = { id: 'f', name: 'n', items: [item('a', 'old'), item('b', 'old'), item('c', 'old')] };
  const server = { ...base, items: [item('a', 'server'), item('b', 'server')] };
  const local = { ...base, items: [item('new', 'x'), item('a', 'old'), item('b', 'local'), item('c', 'old')] };
  const merged = mergeSourceFolder(base, local, server);
  assert.deepEqual(merged.items.map(i => [i.id, i.image.hash]), [['new', 'x'], ['a', 'server'], ['b', 'local']]);
});

test('a trigger already used by another project is detected and avoided', () => {
  const projects = [{ id: '1', trigger: 'hana' }, { id: '2', trigger: 'hana_2' }];
  assert.equal(triggerOwner(projects, 'hana').id, '1');
  assert.equal(triggerOwner(projects, 'hana', '1'), null);
  assert.equal(uniqueTrigger(projects, 'hana'), 'hana_3');
  assert.equal(uniqueTrigger(projects, 'arin'), 'arin');
});
