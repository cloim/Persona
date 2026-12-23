import { uploadImage, uploadSourceImage, uploadThumb, createThumbBlob, promoteSourceImage, sourceImageUrl } from './images.mjs';
import { apiBlob } from './api.mjs';

const STANDARD_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

async function prepareImageBlob(file, maxDim, allowExtraRaster = false, withThumb = false) {
  const type = file.type || '';
  if (!STANDARD_TYPES.includes(type) && !(allowExtraRaster && type.startsWith('image/') && type !== 'image/svg+xml')) {
    throw new Error('PNG, JPG, WebP 이미지를 선택해 주세요');
  }
  if (file.size > 25 * 1024 * 1024) throw new Error('이미지 한 장은 25MB까지 등록할 수 있어요');
  const bitmap = await createImageBitmap(file);
  let width = bitmap.width, height = bitmap.height;
  let blob = file;
  let thumbBlob = null;
  const needsConvert = !STANDARD_TYPES.includes(type);
  const needsScale = width > maxDim || height > maxDim;

  try {
    if (withThumb && typeof document !== 'undefined') {
      thumbBlob = await createThumbBlob(bitmap).catch(() => null);
    }
    if (typeof document !== 'undefined' && (needsScale || needsConvert)) {
      if (needsScale) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
      const outType = type === 'image/png' || needsConvert ? 'image/png' : 'image/jpeg';
      blob = await new Promise((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('이미지를 변환하지 못했어요')), outType, 0.92));
    }
  } finally {
    bitmap.close();
  }
  return { blob, thumbBlob, width, height, name: file.name || 'image.png' };
}

// 브라우저에서 1280px 이내로 줄인 뒤 서버 DB에 올리고 해시 참조를 돌려준다
export async function imageFromFile(file) {
  const prepared = await prepareImageBlob(file, 1280, false, true);
  const stored = await uploadImage(prepared.blob, prepared);
  if (prepared.thumbBlob) await uploadThumb(stored.hash, prepared.thumbBlob).catch(() => {});
  return stored;
}

export async function imageFromData(data) {
  const blob = await (await fetch(data)).blob();
  return imageFromFile(new File([blob], 'generated.png', { type: blob.type }));
}

// 소스 보관함은 자르기·회전 화질 유지를 위해 장변 최대 2048px까지 보관하고, 목록용 썸네일 캐시를 함께 올린다
export async function sourceImageFromFile(file) {
  const prepared = await prepareImageBlob(file, 2048, true, true);
  const stored = await uploadSourceImage(prepared.blob, prepared);
  if (prepared.thumbBlob) {
    await uploadThumb(stored.hash, prepared.thumbBlob, 'source-images').catch(() => {});
  }
  return stored;
}

export async function sourceImageFromBlob(blob, name = 'source-image.png') {
  const type = blob.type || 'image/png';
  return sourceImageFromFile(new File([blob], name, { type }));
}

export async function sourceImageFromUrl(url) {
  const { blob, type, name } = await apiBlob('/api/sources/fetch-url', { url });
  return sourceImageFromFile(new File([blob], name, { type }));
}

// 소스 이미지를 학습 프로젝트 슬롯용(1280px 이내)으로 변환/승격한다
export async function projectImageFromSource(sourceImage) {
  if (!sourceImage?.hash) throw new Error('소스 이미지 정보를 확인해 주세요');
  if (Math.max(sourceImage.width || 0, sourceImage.height || 0) <= 1280) {
    return promoteSourceImage(sourceImage);
  }
  const response = await fetch(sourceImageUrl(sourceImage));
  if (!response.ok) throw new Error('소스 이미지를 불러오지 못했어요');
  const blob = await response.blob();
  const type = STANDARD_TYPES.includes(blob.type) ? blob.type : (sourceImage.type || 'image/png');
  return imageFromFile(new File([blob], sourceImage.name || 'source.png', { type }));
}
