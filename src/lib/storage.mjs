import { uploadImage } from './images.mjs';

// 브라우저에서 1280px 이내로 줄인 뒤 서버 DB에 올리고 해시 참조를 돌려준다
export async function imageFromFile(file) {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) throw new Error('PNG, JPG, WebP 이미지를 선택해 주세요');
  if (file.size > 25 * 1024 * 1024) throw new Error('이미지 한 장은 25MB까지 등록할 수 있어요');
  const bitmap = await createImageBitmap(file);
  let width = bitmap.width, height = bitmap.height;
  const maxDim = 1280;
  let blob = file;

  if (typeof document !== 'undefined' && (width > maxDim || height > maxDim)) {
    if (width > height) {
      height = Math.round((height * maxDim) / width);
      width = maxDim;
    } else {
      width = Math.round((width * maxDim) / height);
      height = maxDim;
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    blob = await new Promise((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error('이미지를 변환하지 못했어요')), type, 0.92));
  } else {
    bitmap.close();
  }
  return uploadImage(blob, { name: file.name, width, height });
}

export async function imageFromData(data) {
  const blob = await (await fetch(data)).blob();
  return imageFromFile(new File([blob], 'generated.png', { type: blob.type }));
}
