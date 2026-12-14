import test from 'node:test';
import assert from 'node:assert/strict';
test('GET reads skip the write session and reports transport failures accurately',async t=>{
  const calls=[];t.mock.method(globalThis,'fetch',async(url,options)=>{calls.push({url,options});return Response.json({projects:[]});});
  const{api}=await import('../src/lib/api.mjs');assert.equal((await api('/api/state')).projects.length,0);
  assert.deepEqual(calls.map(c=>c.url),['/api/state']);assert.equal(calls[0].options.cache,'no-store');assert.equal(calls[0].options.credentials,'same-origin');
  globalThis.fetch.mock.mockImplementation(async()=>{throw new TypeError('Failed to fetch');});
  await assert.rejects(api('/api/state'),/네트워크/);
  globalThis.fetch.mock.mockImplementation(async()=>new Response('<html>cached app</html>',{headers:{'Content-Type':'text/html'}}));
  await assert.rejects(api('/api/state'),/접속 주소/);
  globalThis.fetch.mock.mockImplementation(async()=>Response.json({projects:[{id:1}]}));
  assert.equal((await api('/api/state')).projects.length,1);
});
