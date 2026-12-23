import { PRESETS } from './dataset.mjs';

export const MAX_FOLDER_ITEMS = 500;
export const MAX_SOURCE_ZIP_BYTES = 450 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 600 * 1024 * 1024;
const MAX_SINGLE_IMAGE_BYTES = 25 * 1024 * 1024;
const ZIP_IMAGE_MIMES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  avif: 'image/avif',
};

export const sameFolder = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function newSourceFolder(name = '새 캐릭터') {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    name: String(name || '새 캐릭터').trim().slice(0, 80) || '새 캐릭터',
    note: '',
    items: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function newSourceItem(image, origin = 'file') {
  const now = Date.now();
  return {
    id: crypto.randomUUID(),
    image,
    origin,
    createdAt: now,
    updatedAt: now,
  };
}

export function mergeSourceFolder(base, local, server) {
  if (!server) return local;
  if (base && sameFolder(base, local)) return server;
  if (!base) return { ...local, updatedAt: Math.max(local.updatedAt || 0, server.updatedAt || 0) + 1 };
  const name = local.name !== base.name ? local.name : server.name;
  const note = local.note !== base.note ? local.note : server.note;
  const baseMap = new Map((base.items || []).map(i => [i.id, i]));
  const localMap = new Map((local.items || []).map(i => [i.id, i]));
  const serverMap = new Map((server.items || []).map(i => [i.id, i]));
  const order = [];
  const seen = new Set();
  for (const item of local.items || []) {
    if (seen.has(item.id)) continue;
    // 이 화면에서 고치지 않은 항목은 서버 상태를 따른다. 서버에서 고쳤으면 그 값을 쓰고, 지웠으면 함께 지운다
    const untouched = baseMap.has(item.id) && sameFolder(baseMap.get(item.id), item);
    if (untouched && !serverMap.has(item.id)) continue;
    order.push(untouched ? serverMap.get(item.id) : item);
    seen.add(item.id);
  }
  for (const item of server.items || []) {
    if (seen.has(item.id)) continue;
    if (baseMap.has(item.id) && !localMap.has(item.id)) continue;
    order.push(item);
    seen.add(item.id);
  }
  return {
    ...server,
    name,
    note,
    items: order,
    updatedAt: Math.max(local.updatedAt || 0, server.updatedAt || 0, Date.now()),
  };
}

export function bestPresetSize(count) {
  if (!count || count <= 0) return 32;
  const sizes = PRESETS.map(p => p.value).sort((a, b) => a - b);
  return sizes.find(size => size >= count) || sizes[sizes.length - 1];
}

export function triggerFromFolderName(name) {
  const ascii = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  if (ascii.length >= 2) return ascii;
  return `char_${Math.random().toString(36).slice(2, 6)}`;
}

export function isZipFile(file) {
  if (!file) return false;
  const type = String(file.type || '').toLowerCase();
  const name = String(file.name || '').toLowerCase();
  return type === 'application/zip' || type === 'application/x-zip-compressed' || name.endsWith('.zip');
}

export function folderNameFromZip(filename) {
  const clean = String(filename || '').replace(/\.zip$/i, '').trim().slice(0, 80);
  return clean || 'ZIP 폴더';
}

export async function extractImagesFromZip(bytes, { maxCount = MAX_FOLDER_ITEMS } = {}) {
  if (bytes.byteLength > MAX_SOURCE_ZIP_BYTES) {
    throw new Error('ZIP 파일은 450MB 이내로 선택해 주세요');
  }
  const { default: JSZip } = await import('jszip');
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new Error('올바른 ZIP 파일인지 확인해 주세요');
  }

  let unpacked = 0;
  const imageEntries = [];
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const rawName = entry.unsafeOriginalName || entry.name;
    const norm = rawName.replace(/\\/g, '/');
    const parts = norm.split('/');
    if (entry.name !== rawName || parts.some(p => p === '..') || norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) {
      throw new Error('ZIP 파일의 경로를 확인해 주세요');
    }
    const base = parts[parts.length - 1];
    if (!base || base.startsWith('.') || parts.includes('__MACOSX')) continue;
    const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
    const mime = ZIP_IMAGE_MIMES[ext];
    if (!mime) continue;
    const declaredSize = entry._data?.uncompressedSize || 0;
    if (declaredSize > MAX_SINGLE_IMAGE_BYTES) {
      throw new Error(`${base} 파일이 25MB를 초과해요`);
    }
    unpacked += declaredSize;
    if (unpacked > MAX_UNPACKED_BYTES) {
      throw new Error('ZIP 압축 해제 크기가 600MB를 초과해요');
    }
    imageEntries.push({ entry, name: base, mime, sortKey: norm });
  }

  imageEntries.sort((a, b) => a.sortKey.localeCompare(b.sortKey, undefined, { numeric: true }));
  if (!imageEntries.length) {
    throw new Error('ZIP 파일 안에 지원하는 이미지(PNG, JPG, WebP 등)가 없어요');
  }

  const limit = Math.max(0, maxCount);
  const selected = imageEntries.slice(0, limit);
  const skippedByLimit = Math.max(0, imageEntries.length - selected.length);
  const files = [];
  let actualTotal = 0;

  for (const item of selected) {
    const data = await item.entry.async('uint8array');
    if (data.byteLength > MAX_SINGLE_IMAGE_BYTES) {
      throw new Error(`${item.name} 파일이 25MB를 초과해요`);
    }
    actualTotal += data.byteLength;
    if (actualTotal > MAX_UNPACKED_BYTES) {
      throw new Error('ZIP 압축 해제 크기가 600MB를 초과해요');
    }
    files.push(new File([data], item.name, { type: item.mime }));
  }

  return { files, totalFound: imageEntries.length, skippedByLimit };
}
