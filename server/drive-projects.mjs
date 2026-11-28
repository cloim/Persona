const api = 'https://www.googleapis.com/drive/v3/files';
const folderType = 'application/vnd.google-apps.folder';

async function listFiles(call, q, fields) {
  const files = [];
  const params = new URLSearchParams({ q, fields: `nextPageToken,files(${fields})`, pageSize: '1000' });
  do {
    const result = await call(api + '?' + params);
    files.push(...(result.files || []));
    if (!result.nextPageToken) break;
    params.set('pageToken', result.nextPageToken);
  } while (true);
  return files;
}

export async function listDriveProjects(call) {
  const roots = await listFiles(call, `trashed = false and mimeType = '${folderType}' and name = 'Persona Studio'`, 'id,name,createdTime');
  const pending = roots.map(folder => ({ ...folder, path: folder.name }));
  const visited = new Set(), projects = [];
  for (let index = 0; index < pending.length; index++) {
    const folder = pending[index];
    if (visited.has(folder.id)) continue;
    visited.add(folder.id);
    const children = await listFiles(call, `'${folder.id}' in parents and trashed = false and (mimeType = '${folderType}' or name = 'dataset.zip')`, 'id,name,mimeType,createdTime');
    if (children.some(file => file.name === 'dataset.zip' && file.mimeType !== folderType)) {
      projects.push({ id: folder.id, name: folder.name, path: folder.path, createdTime: folder.createdTime });
    }
    for (const child of children) {
      if (child.mimeType === folderType) pending.push({ ...child, path: `${folder.path}/${child.name}` });
    }
  }
  return projects.sort((a, b) => (b.createdTime || '').localeCompare(a.createdTime || '') || a.path.localeCompare(b.path));
}

export async function getDriveProjectArchive(call, folderId) {
  // 직접 요청한 폴더도 Persona Studio 하위인지 다시 확인한다.
  const visited = new Set();
  let current = folderId, inside = false;
  while (current && !visited.has(current)) {
    visited.add(current);
    const folder = await call(api + '/' + encodeURIComponent(current) + '?fields=id,name,mimeType,trashed,parents');
    if (folder.trashed || folder.mimeType !== folderType) break;
    if (folder.name === 'Persona Studio') { inside = true; break; }
    current = folder.parents?.[0];
  }
  if (!inside) throw Error('Persona Studio 폴더 안의 프로젝트를 선택해 주세요');
  const files = await listFiles(call, `'${folderId}' in parents and trashed = false and name = 'dataset.zip' and mimeType != '${folderType}'`, 'id,size');
  if (files.length !== 1) throw Error('이 경로에 dataset.zip이 하나 있어야 불러올 수 있어요');
  return files[0];
}
