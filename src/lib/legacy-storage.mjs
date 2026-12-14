// 서버 DB 이전 버전은 프로젝트를 브라우저마다 IndexedDB에 저장했다.
// 그 데이터는 서버로 옮기지 않고 폐기하므로, 접속한 브라우저에 남은 저장소를 지운다.
const DATABASES = ['persona-studio', 'personas-studio'];
const KEYS = ['persona-training-project', 'persona-server-migrated'];

export async function discardBrowserStorage() {
  try { for (const key of KEYS) localStorage.removeItem(key); } catch {}
  if (typeof indexedDB === 'undefined') return;
  const names = indexedDB.databases ? new Set((await indexedDB.databases()).map(item => item.name)) : new Set(DATABASES);
  await Promise.all(DATABASES.filter(name => names.has(name)).map(name => new Promise(resolve => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  })));
}
