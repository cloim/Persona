import { api } from './api.mjs';
import { mapLimit } from './pool.mjs';

// 이미지는 서버 DB에 해시로 저장하고 프로젝트에는 해시와 크기 정보만 남긴다
export function imageUrl(image) {
  if (!image) return '';
  return image.data || `/api/images/${image.hash}`;
}

export function imageThumbUrl(image) {
  if (!image) return '';
  return image.data || `/api/images/${image.hash}/thumb`;
}

export const THUMB_MAX = 360;
const warmedThumbs = new Set();

export function sourceImageUrl(image) {
  if (!image) return '';
  return image.data || `/api/source-images/${image.hash}`;
}

export function sourceThumbUrl(image) {
  if (!image) return '';
  return image.data || `/api/source-images/${image.hash}/thumb`;
}

export async function imageBlob(image) {
  const response = await fetch(imageUrl(image));
  if (!response.ok) throw new Error('저장된 이미지를 불러오지 못했어요');
  return response.blob();
}

export async function imageDataUrl(image) {
  if (image.data) return image.data;
  const blob = await imageBlob(image);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || image.type};base64,${btoa(binary)}`;
}

export async function uploadImage(blob, { name, width, height }) {
  const query = new URLSearchParams({ name: name || 'image', width: String(width), height: String(height) });
  const stored = await api(`/api/images?${query}`, blob);
  return { hash: stored.hash, type: stored.type, width: stored.width, height: stored.height, name: stored.name };
}

export async function uploadSourceImage(blob, { name, width, height }) {
  const query = new URLSearchParams({ name: name || 'source-image', width: String(width), height: String(height) });
  const stored = await api(`/api/source-images?${query}`, blob);
  return { hash: stored.hash, type: stored.type, width: stored.width, height: stored.height, name: stored.name };
}

export async function uploadThumb(hash, blob, store = 'images') {
  if (!hash || !blob) return null;
  return api(`/api/${store}/${encodeURIComponent(hash)}/thumb`, blob, { method: 'PUT' });
}

export async function createThumbBlob(source, maxDim = THUMB_MAX) {
  if (typeof document === 'undefined' || !source) return null;
  const srcW = source.naturalWidth || source.width || 0;
  const srcH = source.naturalHeight || source.height || 0;
  if (!srcW || !srcH) return null;
  let width = srcW, height = srcH;
  if (width > maxDim || height > maxDim) {
    if (width >= height) {
      height = Math.max(1, Math.round((height * maxDim) / width));
      width = maxDim;
    } else {
      width = Math.max(1, Math.round((width * maxDim) / height));
      height = maxDim;
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);
  const toBlob = type => new Promise(resolve => canvas.toBlob(resolve, type, 0.82));
  const webp = await toBlob('image/webp');
  if (webp && webp.type === 'image/webp') return webp;
  return toBlob('image/jpeg');
}

// 기존에 등록되어 썸네일 캐시가 없던 이미지는 목록에서 로드된 직후 1회만 서버 캐시를 채운다
export function warmThumb(hash, imgEl, store = 'images') {
  if (!hash || !imgEl || warmedThumbs.has(hash)) return;
  const longest = Math.max(imgEl.naturalWidth || 0, imgEl.naturalHeight || 0);
  if (longest <= THUMB_MAX + 40) {
    warmedThumbs.add(hash);
    return;
  }
  warmedThumbs.add(hash);
  createThumbBlob(imgEl)
    .then(blob => (blob ? uploadThumb(hash, blob, store) : null))
    .catch(() => { warmedThumbs.delete(hash); });
}

export async function promoteSourceImage(image) {
  const stored = await api('/api/source-images/promote', { hash: image.hash });
  return { hash: stored.hash, type: stored.type, width: stored.width, height: stored.height, name: image.name || 'source-image.png' };
}

// data URL로 들어온 이미지(백업, 이전 브라우저 저장소)를 서버에 올리고 해시 참조로 바꾼다
export async function externalizeImages(project, upload = uploadImage) {
  const cache = new Map();
  async function convert(image) {
    if (!image || !image.data) return image;
    if (!cache.has(image.data)) cache.set(image.data, (async () => {
      const blob = await (await fetch(image.data)).blob();
      return upload(blob, image);
    })());
    const { data: _data, hash: _hash, ...rest } = image;
    const stored = await cache.get(image.data);
    return { ...rest, hash: stored.hash, type: stored.type, width: stored.width, height: stored.height };
  }
  const slots = await mapLimit(project.slots, 4, async slot => slot.image ? { ...slot, image: await convert(slot.image) } : slot);
  return { ...project, reference: await convert(project.reference), slots };
}

// 백업 파일은 다른 서버에서도 열 수 있도록 이미지 데이터를 직접 담는다
export async function inlineImages(project, read = imageDataUrl) {
  const convert = async image => image ? { ...image, data: await read(image) } : image;
  const slots = await mapLimit(project.slots, 4, async slot => slot.image ? { ...slot, image: await convert(slot.image) } : slot);
  return { ...project, reference: await convert(project.reference), slots };
}
