import React, { useRef } from 'react';
import { clampSquareCrop, moveSquareCrop, resizeSquareCrop } from '../lib/crop.mjs';

const HANDLES = [
  { key: 'nw', label: '왼쪽 위 모서리 크기 조절' },
  { key: 'ne', label: '오른쪽 위 모서리 크기 조절' },
  { key: 'sw', label: '왼쪽 아래 모서리 크기 조절' },
  { key: 'se', label: '오른쪽 아래 모서리 크기 조절' },
];

export default function SquareCropper({ src, width, height, crop, onChange, alt = '' }) {
  const stageRef = useRef(null);
  const dragRef = useRef(null);

  if (!width || !height || !crop) return null;

  function beginDrag(mode, event) {
    event.preventDefault();
    event.stopPropagation();
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    dragRef.current = {
      mode,
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      scale: width / rect.width,
      start: crop,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handlePointerMove(event) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = (event.clientX - drag.clientX) * drag.scale;
    const dy = (event.clientY - drag.clientY) * drag.scale;
    const next = drag.mode === 'move'
      ? moveSquareCrop(drag.start, dx, dy, width, height)
      : resizeSquareCrop(drag.start, drag.mode, dx, dy, width, height);
    onChange(next);
  }

  function endDrag(event) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleKeyDown(event) {
    const step = event.shiftKey ? 32 : 8;
    if (event.key === 'ArrowLeft') { event.preventDefault(); onChange(moveSquareCrop(crop, -step, 0, width, height)); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); onChange(moveSquareCrop(crop, step, 0, width, height)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); onChange(moveSquareCrop(crop, 0, -step, width, height)); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); onChange(moveSquareCrop(crop, 0, step, width, height)); }
    else if (event.key === '+' || event.key === '=') {
      event.preventDefault();
      const next = clampSquareCrop({ x: crop.x - step / 2, y: crop.y - step / 2, size: crop.size + step }, width, height);
      onChange(next);
    } else if (event.key === '-' || event.key === '_') {
      event.preventDefault();
      const next = clampSquareCrop({ x: crop.x + step / 2, y: crop.y + step / 2, size: crop.size - step }, width, height);
      onChange(next);
    }
  }

  const stageStyle = {
    aspectRatio: `${width} / ${height}`,
    width: width >= height ? '100%' : 'auto',
    height: height > width ? '100%' : 'auto',
  };

  const boxStyle = {
    left: `${(crop.x / width) * 100}%`,
    top: `${(crop.y / height) * 100}%`,
    width: `${(crop.size / width) * 100}%`,
    height: `${(crop.size / height) * 100}%`,
  };

  return <div className="crop-stage" ref={stageRef} style={stageStyle}>
    <img src={src} alt={alt} draggable={false}/>
    <div
      className="crop-box"
      style={boxStyle}
      role="application"
      tabIndex={0}
      aria-label={`1:1 자르기 영역, ${crop.size} × ${crop.size} 픽셀`}
      onPointerDown={e => beginDrag('move', e)}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={handleKeyDown}
    >
      <span className="crop-grid" aria-hidden="true">
        <i className="crop-line v1"/>
        <i className="crop-line v2"/>
        <i className="crop-line h1"/>
        <i className="crop-line h2"/>
      </span>
      {HANDLES.map(h => (
        <span
          key={h.key}
          className={`crop-handle ${h.key}`}
          role="slider"
          aria-label={h.label}
          aria-valuenow={crop.size}
          onPointerDown={e => beginDrag(h.key, e)}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        />
      ))}
    </div>
  </div>;
}
