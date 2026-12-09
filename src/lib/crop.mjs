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
