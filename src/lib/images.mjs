import { api } from './api.mjs';

// 이미지는 서버 DB에 해시로 저장하고 프로젝트에는 해시와 크기 정보만 남긴다
export function imageUrl(image) {
  if (!image) return '';
  return image.data || `/api/images/${image.hash}`;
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
  const slots = [];
  for (const slot of project.slots) slots.push(slot.image ? { ...slot, image: await convert(slot.image) } : slot);
  return { ...project, reference: await convert(project.reference), slots };
}

// 백업 파일은 다른 서버에서도 열 수 있도록 이미지 데이터를 직접 담는다
export async function inlineImages(project, read = imageDataUrl) {
  const convert = async image => image ? { ...image, data: await read(image) } : image;
  const slots = [];
  for (const slot of project.slots) slots.push(slot.image ? { ...slot, image: await convert(slot.image) } : slot);
  return { ...project, reference: await convert(project.reference), slots };
}
