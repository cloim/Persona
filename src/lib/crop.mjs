export const CROP_RATIOS = [
  { id: '1:1', label: '1:1', desc: '정사각형', ratio: 1 },
  { id: '3:4', label: '3:4', desc: '세로', ratio: 3 / 4 },
  { id: '4:3', label: '4:3', desc: '가로', ratio: 4 / 3 },
  { id: '2:3', label: '2:3', desc: '인물', ratio: 2 / 3 },
  { id: '3:2', label: '3:2', desc: '사진', ratio: 3 / 2 },
  { id: 'free', label: '자유', desc: '자유 비율', ratio: null },
];

export function minSquareSize(width, height) {
  const maxSize = Math.min(width, height);
  return Math.min(maxSize, Math.max(64, Math.round(maxSize * 0.1)));
}

export function initialSquareCrop(width, height) {
  const size = Math.min(width, height);
  return {
    x: Math.round((width - size) / 2),
    y: Math.round((height - size) / 2),
    size,
  };
}

export function clampSquareCrop(rect, width, height) {
  const maxSize = Math.min(width, height);
  const minSize = minSquareSize(width, height);
  const size = Math.max(minSize, Math.min(maxSize, Math.round(rect.size)));
  const x = Math.max(0, Math.min(width - size, Math.round(rect.x)));
  const y = Math.max(0, Math.min(height - size, Math.round(rect.y)));
  return { x, y, size };
}

export function moveSquareCrop(start, dx, dy, width, height) {
  return clampSquareCrop({ x: start.x + dx, y: start.y + dy, size: start.size }, width, height);
}

export function resizeSquareCrop(start, handle, dx, dy, width, height) {
  const minSize = minSquareSize(width, height);
  const right = start.x + start.size;
  const bottom = start.y + start.size;
  const dirX = handle.includes('w') ? -1 : 1;
  const dirY = handle.includes('n') ? -1 : 1;
  const delta = Math.abs(dx) >= Math.abs(dy) ? dirX * dx : dirY * dy;

  let maxFromAnchor;
  if (handle === 'se') maxFromAnchor = Math.min(width - start.x, height - start.y);
  else if (handle === 'sw') maxFromAnchor = Math.min(right, height - start.y);
  else if (handle === 'ne') maxFromAnchor = Math.min(width - start.x, bottom);
  else maxFromAnchor = Math.min(right, bottom);

  const size = Math.max(minSize, Math.min(maxFromAnchor, Math.round(start.size + delta)));
  const x = handle.includes('w') ? right - size : start.x;
  const y = handle.includes('n') ? bottom - size : start.y;
  return { x, y, size };
}

// 일반 비율(고정 비율 또는 자유 비율) 자르기 연산
export function minCropDim(imgW, imgH) {
  const smallest = Math.min(imgW, imgH);
  return Math.min(smallest, Math.max(64, Math.round(smallest * 0.1)));
}

export function initialCropRect(imgW, imgH, ratio = 1) {
  if (!ratio) {
    return { x: 0, y: 0, width: imgW, height: imgH };
  }
  let width = imgW;
  let height = Math.round(width / ratio);
  if (height > imgH) {
    height = imgH;
    width = Math.round(height * ratio);
  }
  width = Math.max(1, Math.min(imgW, width));
  height = Math.max(1, Math.min(imgH, height));
  return {
    x: Math.round((imgW - width) / 2),
    y: Math.round((imgH - height) / 2),
    width,
    height,
  };
}

export function clampCropRect(rect, imgW, imgH, ratio = null) {
  const minDim = minCropDim(imgW, imgH);
  let width = Math.max(minDim, Math.min(imgW, Math.round(rect.width)));
  let height = Math.max(minDim, Math.min(imgH, Math.round(rect.height)));
  if (ratio) {
    if (width / height > ratio) width = Math.round(height * ratio);
    else height = Math.round(width / ratio);
    if (width > imgW) { width = imgW; height = Math.round(width / ratio); }
    if (height > imgH) { height = imgH; width = Math.round(height * ratio); }
    width = Math.max(1, Math.min(imgW, width));
    height = Math.max(1, Math.min(imgH, height));
  }
  const x = Math.max(0, Math.min(imgW - width, Math.round(rect.x)));
  const y = Math.max(0, Math.min(imgH - height, Math.round(rect.y)));
  return { x, y, width, height };
}

export function moveCropRect(start, dx, dy, imgW, imgH, ratio = null) {
  return clampCropRect({ x: start.x + dx, y: start.y + dy, width: start.width, height: start.height }, imgW, imgH, ratio);
}

export function resizeCropRect(start, handle, dx, dy, imgW, imgH, ratio = null) {
  const minDim = minCropDim(imgW, imgH);
  const right = start.x + start.width;
  const bottom = start.y + start.height;
  const fromW = handle.includes('w');
  const fromN = handle.includes('n');

  if (!ratio) {
    let x = start.x;
    let y = start.y;
    let width = start.width;
    let height = start.height;
    if (fromW) {
      x = Math.max(0, Math.min(right - minDim, Math.round(start.x + dx)));
      width = right - x;
    } else {
      width = Math.max(minDim, Math.min(imgW - start.x, Math.round(start.width + dx)));
    }
    if (fromN) {
      y = Math.max(0, Math.min(bottom - minDim, Math.round(start.y + dy)));
      height = bottom - y;
    } else {
      height = Math.max(minDim, Math.min(imgH - start.y, Math.round(start.height + dy)));
    }
    return { x, y, width, height };
  }

  const maxW = fromW ? right : imgW - start.x;
  const maxH = fromN ? bottom : imgH - start.y;
  const maxAllowedW = Math.min(maxW, Math.floor(maxH * ratio));
  const minAllowedW = Math.min(maxAllowedW, Math.max(minDim, Math.ceil(minDim * ratio)));

  const dirX = fromW ? -1 : 1;
  const dirY = fromN ? -1 : 1;
  const deltaW = Math.abs(dx) >= Math.abs(dy * ratio) ? dirX * dx : dirY * dy * ratio;

  const width = Math.max(minAllowedW, Math.min(maxAllowedW, Math.round(start.width + deltaW)));
  const height = Math.max(1, Math.min(maxH, Math.round(width / ratio)));
  const x = fromW ? right - width : start.x;
  const y = fromN ? bottom - height : start.y;
  return { x, y, width, height };
}

export function rotatedDimensions(width, height, rotation) {
  const norm = ((rotation % 360) + 360) % 360;
  return norm === 90 || norm === 270 ? { width: height, height: width } : { width, height };
}

export function clampZoom(value, min = 1, max = 5) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.round(Math.max(min, Math.min(max, num)) * 100) / 100;
}

// 고정 크롭 프레임(화면 중앙) 크기 계산: 프리뷰 뷰포트 안에 여백을 두고 선택한 비율로 맞춘다
export function computeFrameSize(viewW, viewH, aspectRatio, paddingRatio = 0.84) {
  const maxW = Math.max(48, viewW * paddingRatio);
  const maxH = Math.max(48, viewH * paddingRatio);
  const ratio = aspectRatio > 0 ? aspectRatio : 1;
  let width = maxW;
  let height = width / ratio;
  if (height > maxH) {
    height = maxH;
    width = height * ratio;
  }
  return { width: Math.round(width), height: Math.round(height) };
}

// 이미지가 크롭 프레임을 빈틈없이 덮는 최소 배율(zoom=1 기준)
export function coverScale(imgW, imgH, frameW, frameH) {
  if (!imgW || !imgH || !frameW || !frameH) return 1;
  return Math.max(frameW / imgW, frameH / imgH);
}

// 이미지 이동(pan)을 크롭 프레임 경계 안으로 제한한다 (프레임 안에 빈 공간이 생기지 않도록 보장)
export function clampImagePan(pan, imgW, imgH, frameW, frameH, zoom) {
  const scale = coverScale(imgW, imgH, frameW, frameH) * zoom;
  const maxX = Math.max(0, (imgW * scale - frameW) / 2);
  const maxY = Math.max(0, (imgH * scale - frameH) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, pan.x || 0)),
    y: Math.max(-maxY, Math.min(maxY, pan.y || 0)),
  };
}

// 고정 크롭 프레임 중심 기준 (anchor0 -> anchor1) 위치의 이미지 픽셀이 유지되도록 확대/축소 + 이동 계산
export function zoomImageAroundPoint({
  startZoom,
  nextZoom,
  startPan,
  anchorStart = { x: 0, y: 0 },
  anchorCurrent = anchorStart,
  imgW,
  imgH,
  frameW,
  frameH,
  min = 1,
  max = 5,
}) {
  const clampedZoom = clampZoom(nextZoom, min, max);
  const factor = startZoom > 0 ? clampedZoom / startZoom : 1;
  const rawPan = {
    x: anchorCurrent.x - (anchorStart.x - startPan.x) * factor,
    y: anchorCurrent.y - (anchorStart.y - startPan.y) * factor,
  };
  return {
    zoom: clampedZoom,
    pan: clampImagePan(rawPan, imgW, imgH, frameW, frameH, clampedZoom),
  };
}

// 고정 크롭 프레임과 현재 이미지 zoom/pan 상태로부터 원본 픽셀 기준 크롭 사각형을 산출한다
export function cropRectFromFrame({ imgW, imgH, frameW, frameH, zoom, pan }) {
  if (!imgW || !imgH || !frameW || !frameH) {
    return { x: 0, y: 0, width: imgW || 0, height: imgH || 0 };
  }
  const scale = coverScale(imgW, imgH, frameW, frameH) * zoom;
  const safePan = clampImagePan(pan, imgW, imgH, frameW, frameH, zoom);
  const dispW = imgW * scale;
  const dispH = imgH * scale;
  const leftCss = dispW / 2 - safePan.x - frameW / 2;
  const topCss = dispH / 2 - safePan.y - frameH / 2;
  const width = Math.max(1, Math.min(imgW, Math.round(frameW / scale)));
  const height = Math.max(1, Math.min(imgH, Math.round(frameH / scale)));
  const x = Math.max(0, Math.min(imgW - width, Math.round(leftCss / scale)));
  const y = Math.max(0, Math.min(imgH - height, Math.round(topCss / scale)));
  return { x, y, width, height };
}
