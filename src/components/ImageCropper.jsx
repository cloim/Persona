import React, { useEffect, useMemo, useRef, useState } from 'react';
import { clampImagePan, clampZoom, computeFrameSize, coverScale, cropRectFromFrame, zoomImageAroundPoint } from '../lib/crop.mjs';

const HANDLES = [
  { key: 'nw', label: '왼쪽 위 모서리 비율 조절' },
  { key: 'ne', label: '오른쪽 위 모서리 비율 조절' },
  { key: 'sw', label: '왼쪽 아래 모서리 비율 조절' },
  { key: 'se', label: '오른쪽 아래 모서리 비율 조절' },
];

const MIN_FRAME_PX = 88;
const MAX_ZOOM = 5;

function touchMetrics(touches, rect) {
  const a = touches[0], b = touches[1];
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  return {
    dist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY) || 1,
    mid: {
      x: (a.clientX + b.clientX) / 2 - cx,
      y: (a.clientY + b.clientY) / 2 - cy,
    },
  };
}

export default function ImageCropper({
  src,
  width,
  height,
  ratio = null,
  zoom = 1,
  pan = { x: 0, y: 0 },
  onTransformChange,
  onCropChange,
  alt = '',
}) {
  const viewportRef = useRef(null);
  const panDragRef = useRef(null);
  const pinchRef = useRef(null);
  const frameDragRef = useRef(null);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [freeFrame, setFreeFrame] = useState(null);
  const [dragging, setDragging] = useState(false);

  const stateRef = useRef({ zoom, pan, frame: { width: 0, height: 0 }, width, height });

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;
    const measure = () => setViewportSize({ width: el.clientWidth, height: el.clientHeight });
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 이미지나 비율 모드가 바뀌면 자유 프레임 크기를 초기화한다
  useEffect(() => {
    setFreeFrame(null);
  }, [ratio, width, height]);

  const frame = useMemo(() => {
    if (!viewportSize.width || !viewportSize.height || !width || !height) return { width: 0, height: 0 };
    if (ratio === null && freeFrame) {
      const maxW = Math.max(MIN_FRAME_PX, Math.round(viewportSize.width * 0.88));
      const maxH = Math.max(MIN_FRAME_PX, Math.round(viewportSize.height * 0.88));
      return {
        width: Math.max(MIN_FRAME_PX, Math.min(maxW, freeFrame.width)),
        height: Math.max(MIN_FRAME_PX, Math.min(maxH, freeFrame.height)),
      };
    }
    const targetAspect = ratio ?? (width / height);
    return computeFrameSize(viewportSize.width, viewportSize.height, targetAspect, 0.84);
  }, [viewportSize.width, viewportSize.height, width, height, ratio, freeFrame]);

  const safePan = useMemo(() => {
    if (!frame.width || !frame.height || !width || !height) return { x: 0, y: 0 };
    return clampImagePan(pan, width, height, frame.width, frame.height, zoom);
  }, [pan, width, height, frame.width, frame.height, zoom]);

  stateRef.current = { zoom, pan: safePan, frame, width, height };

  // 현재 고정 크롭 프레임과 이미지 줌/이동으로부터 실제 픽셀 크롭 영역을 부모에 전달
  useEffect(() => {
    if (!frame.width || !frame.height || !width || !height) return;
    onCropChange(cropRectFromFrame({
      imgW: width,
      imgH: height,
      frameW: frame.width,
      frameH: frame.height,
      zoom,
      pan: safePan,
    }));
  }, [width, height, frame.width, frame.height, zoom, safePan.x, safePan.y, onCropChange]);

  // 마우스 휠: 고정 크롭 프레임 뒤의 이미지만 커서 위치 기준으로 확대/축소
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;
    const onWheel = event => {
      const { zoom: curZoom, pan: curPan, frame: curFrame, width: imgW, height: imgH } = stateRef.current;
      if (!curFrame.width || !curFrame.height) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const anchor = {
        x: event.clientX - (rect.left + rect.width / 2),
        y: event.clientY - (rect.top + rect.height / 2),
      };
      const step = event.deltaY < 0 ? 0.15 : -0.15;
      const next = zoomImageAroundPoint({
        startZoom: curZoom,
        nextZoom: curZoom + step,
        startPan: curPan,
        anchorStart: anchor,
        anchorCurrent: anchor,
        imgW,
        imgH,
        frameW: curFrame.width,
        frameH: curFrame.height,
        min: 1,
        max: MAX_ZOOM,
      });
      onTransformChange(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [onTransformChange]);

  // 모바일 두 손가락 핀치: 고정 크롭 프레임 뒤의 이미지만 핀치 확대/축소 + 동시 이동
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;

    const onTouchStart = event => {
      if (event.touches.length < 2) return;
      const { zoom: curZoom, pan: curPan, frame: curFrame } = stateRef.current;
      if (!curFrame.width || !curFrame.height) return;
      event.preventDefault();
      panDragRef.current = null;
      frameDragRef.current = null;
      setDragging(false);
      const rect = el.getBoundingClientRect();
      const { dist, mid } = touchMetrics(event.touches, rect);
      pinchRef.current = {
        startDist: dist,
        startZoom: curZoom,
        startPan: curPan,
        startMid: mid,
      };
    };

    const onTouchMove = event => {
      const pinch = pinchRef.current;
      if (!pinch || event.touches.length < 2) return;
      const { frame: curFrame, width: imgW, height: imgH } = stateRef.current;
      if (!curFrame.width || !curFrame.height) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const { dist, mid } = touchMetrics(event.touches, rect);
      const next = zoomImageAroundPoint({
        startZoom: pinch.startZoom,
        nextZoom: pinch.startZoom * (dist / pinch.startDist),
        startPan: pinch.startPan,
        anchorStart: pinch.startMid,
        anchorCurrent: mid,
        imgW,
        imgH,
        frameW: curFrame.width,
        frameH: curFrame.height,
        min: 1,
        max: MAX_ZOOM,
      });
      onTransformChange(next);
    };

    const onTouchEnd = event => {
      if (event.touches.length < 2) {
        pinchRef.current = null;
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: false });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd);
    el.addEventListener('touchcancel', onTouchEnd);
    return () => {
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [onTransformChange]);

  if (!width || !height) return null;

  // 이미지 드래그 이동 (마우스 좌클릭 / 모바일 한 손가락)
  function beginImagePan(event) {
    if (pinchRef.current || frameDragRef.current || event.button !== 0) return;
    if (event.target.closest?.('.crop-handle')) return;
    event.preventDefault();
    panDragRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      startPan: stateRef.current.pan,
    };
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function moveImagePan(event) {
    if (pinchRef.current) return;
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const { zoom: curZoom, frame: curFrame } = stateRef.current;
    const nextPan = clampImagePan(
      { x: drag.startPan.x + (event.clientX - drag.clientX), y: drag.startPan.y + (event.clientY - drag.clientY) },
      width,
      height,
      curFrame.width,
      curFrame.height,
      curZoom,
    );
    onTransformChange({ zoom: curZoom, pan: nextPan });
  }

  function endImagePan(event) {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    panDragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  // '자유' 비율 모드에서만 크롭 프레임 모서리를 끌어 프레임 가로/세로 비율 조절 (중앙 고정)
  function beginFrameResize(handle, event) {
    if (ratio !== null || pinchRef.current || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    frameDragRef.current = {
      handle,
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      startFrame: stateRef.current.frame,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function moveFrameResize(event) {
    const drag = frameDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dirX = drag.handle.includes('w') ? -1 : 1;
    const dirY = drag.handle.includes('n') ? -1 : 1;
    const maxW = Math.max(MIN_FRAME_PX, Math.round(viewportSize.width * 0.88));
    const maxH = Math.max(MIN_FRAME_PX, Math.round(viewportSize.height * 0.88));
    const nextW = Math.max(MIN_FRAME_PX, Math.min(maxW, Math.round(drag.startFrame.width + dirX * (event.clientX - drag.clientX) * 2)));
    const nextH = Math.max(MIN_FRAME_PX, Math.min(maxH, Math.round(drag.startFrame.height + dirY * (event.clientY - drag.clientY) * 2)));
    setFreeFrame({ width: nextW, height: nextH });
  }

  function endFrameResize(event) {
    const drag = frameDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    frameDragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleKeyDown(event) {
    const { zoom: curZoom, pan: curPan, frame: curFrame } = stateRef.current;
    if (!curFrame.width || !curFrame.height) return;
    const step = event.shiftKey ? 28 : 10;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onTransformChange({ zoom: curZoom, pan: clampImagePan({ x: curPan.x - step, y: curPan.y }, width, height, curFrame.width, curFrame.height, curZoom) });
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onTransformChange({ zoom: curZoom, pan: clampImagePan({ x: curPan.x + step, y: curPan.y }, width, height, curFrame.width, curFrame.height, curZoom) });
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      onTransformChange({ zoom: curZoom, pan: clampImagePan({ x: curPan.x, y: curPan.y - step }, width, height, curFrame.width, curFrame.height, curZoom) });
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      onTransformChange({ zoom: curZoom, pan: clampImagePan({ x: curPan.x, y: curPan.y + step }, width, height, curFrame.width, curFrame.height, curZoom) });
    } else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      onTransformChange(zoomImageAroundPoint({
        startZoom: curZoom,
        nextZoom: clampZoom(curZoom + 0.15, 1, MAX_ZOOM),
        startPan: curPan,
        imgW: width,
        imgH: height,
        frameW: curFrame.width,
        frameH: curFrame.height,
        min: 1,
        max: MAX_ZOOM,
      }));
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      onTransformChange(zoomImageAroundPoint({
        startZoom: curZoom,
        nextZoom: clampZoom(curZoom - 0.15, 1, MAX_ZOOM),
        startPan: curPan,
        imgW: width,
        imgH: height,
        frameW: curFrame.width,
        frameH: curFrame.height,
        min: 1,
        max: MAX_ZOOM,
      }));
    }
  }

  const totalScale = frame.width && frame.height ? coverScale(width, height, frame.width, frame.height) * zoom : 1;
  const imgStyle = frame.width && frame.height ? {
    width: `${Math.round(width * totalScale)}px`,
    height: `${Math.round(height * totalScale)}px`,
    transform: `translate3d(${safePan.x}px, ${safePan.y}px, 0)`,
  } : undefined;

  const frameStyle = frame.width && frame.height ? {
    width: `${frame.width}px`,
    height: `${frame.height}px`,
  } : undefined;

  return <div
    ref={viewportRef}
    className={`crop-viewport fixed-frame${dragging ? ' panning' : ''}`}
    role="application"
    tabIndex={0}
    aria-label="이미지 위치 및 확대 조절, 방향키 이동, + - 확대 축소"
    onPointerDown={beginImagePan}
    onPointerMove={moveImagePan}
    onPointerUp={endImagePan}
    onPointerCancel={endImagePan}
    onKeyDown={handleKeyDown}
  >
    {imgStyle && <img className="crop-image-layer" src={src} alt={alt} draggable={false} style={imgStyle}/>}
    {frameStyle && (
      <div className="crop-frame" style={frameStyle} aria-hidden={ratio !== null || undefined}>
        <span className="crop-grid" aria-hidden="true">
          <i className="crop-line v1"/>
          <i className="crop-line v2"/>
          <i className="crop-line h1"/>
          <i className="crop-line h2"/>
        </span>
        {ratio === null && HANDLES.map(h => (
          <span
            key={h.key}
            className={`crop-handle ${h.key}`}
            role="slider"
            aria-label={h.label}
            aria-valuenow={frame.width}
            onPointerDown={e => beginFrameResize(h.key, e)}
            onPointerMove={moveFrameResize}
            onPointerUp={endFrameResize}
            onPointerCancel={endFrameResize}
          />
        ))}
      </div>
    )}
  </div>;
}
