let token;
// 이 탭을 구분하는 ID. 서버가 보낸 변경 알림 중 내가 만든 것을 거르는 데 쓴다
export const CLIENT_ID = globalThis.crypto?.randomUUID?.() || String(Math.random()).slice(2);
async function ensureToken(request, json, signal) {
  if (token) return token;
  const session = await request('/api/session', { signal });
  if (!session.ok) throw new Error('작업실 서버에 연결하지 못했어요. 네트워크 연결을 확인한 뒤 다시 시도해 주세요');
  const data = await json(session);
  if (typeof data.token !== 'string' || !data.token) throw new Error('작업실 연결 정보를 확인해 주세요. 앱 접속 주소를 확인해 주세요');
  token = data.token;
  return token;
}
export async function api(url, body, options = {}) {
  async function request(path,init){try{return await fetch(path,{cache:'no-store',credentials:'same-origin',...init});}catch(error){if(options.signal?.aborted)throw error;throw new Error('작업실 서버에 연결하지 못했어요. 네트워크 연결을 확인한 뒤 다시 시도해 주세요');}}
  async function json(response){const type=response.headers.get('content-type')||'';if(!type.includes('application/json'))throw new Error('이 주소에서 작업실 API를 확인하지 못했어요. 앱 접속 주소를 확인해 주세요');try{return await response.json();}catch{throw new Error('서버 응답을 읽지 못했어요. 연결을 다시 확인해 주세요');}}
  const method = options.method || (body === undefined ? 'GET' : 'POST');
  if (method !== 'GET') await ensureToken(request, json, options.signal);
  const binary=body instanceof Blob;
  const res = await request(url, method === 'GET' ? {signal:options.signal} : { method, headers: { ...(body===undefined?{}:{'Content-Type': binary?'application/octet-stream':'application/json'}), 'x-persona-token': token, 'x-persona-client': CLIENT_ID, ...options.headers }, body: body===undefined?undefined:binary?body:JSON.stringify(body), signal:options.signal });
  const result = await json(res);
  if(res.status===403 && result.code==='csrf' && !options.retried){token=undefined;return api(url,body,{...options,retried:true});}
  if (!res.ok) throw Object.assign(new Error(result.error || '요청을 처리하지 못했어요'), { status: res.status, data: result }); return result;
}
export async function apiBlob(url, body, options = {}) {
  async function request(path, init) { try { return await fetch(path, { cache: 'no-store', credentials: 'same-origin', ...init }); } catch (error) { if (options.signal?.aborted) throw error; throw new Error('작업실 서버에 연결하지 못했어요. 네트워크 연결을 확인한 뒤 다시 시도해 주세요'); } }
  async function json(response) { try { return await response.json(); } catch { return {}; } }
  const method = options.method || (body === undefined ? 'GET' : 'POST');
  if (method !== 'GET') await ensureToken(request, json, options.signal);
  const res = await request(url, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), 'x-persona-token': token, 'x-persona-client': CLIENT_ID, ...options.headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: options.signal,
  });
  if (res.status === 403 && !options.retried) {
    const data = await json(res);
    if (data.code === 'csrf') { token = undefined; return apiBlob(url, body, { ...options, retried: true }); }
    throw Object.assign(new Error(data.error || '요청을 처리하지 못했어요'), { status: res.status, data });
  }
  if (!res.ok) {
    const data = await json(res);
    throw Object.assign(new Error(data.error || '요청을 처리하지 못했어요'), { status: res.status, data });
  }
  const blob = await res.blob();
  const rawName = res.headers.get('x-image-name');
  const name = decodeName(rawName) || 'source-image.png';
  return { blob, type: blob.type || res.headers.get('content-type') || 'image/png', name };
}

function decodeName(value) {
  try { return decodeURIComponent(value || ''); } catch { return ''; }
}
