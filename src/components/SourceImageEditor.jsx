import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CopyPlus, Download, FlipHorizontal2, RotateCcw, RotateCw, Save, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, Modal } from './ui';
import ImageCropper from './ImageCropper';
import { CROP_RATIOS, clampZoom, initialCropRect, rotatedDimensions } from '../lib/crop.mjs';
import { sourceImageUrl } from '../lib/images.mjs';
import { sourceImageFromBlob } from '../lib/storage.mjs';
import { download } from '../lib/export.mjs';

const MAX_ZOOM = 5;

export default function SourceImageEditor({ item, onClose, onSaveReplace, onSaveCopy, notify }) {
  const [ratioId, setRatioId] = useState('free');
  const [rotation, setRotation] = useState(0);
  const [flipX, setFlipX] = useState(false);
  const [viewTransform, setViewTransform] = useState({ zoom: 1, pan: { x: 0, y: 0 } });
  const [transformed, setTransformed] = useState(null);
  const [crop, setCrop] = useState(null);
  const [saving, setSaving] = useState('');
  const baseImageRef = useRef(null);
  const transformedCanvasRef = useRef(null);

  const ratioObj = CROP_RATIOS.find(r => r.id === ratioId) || CROP_RATIOS[CROP_RATIOS.length - 1];

  useEffect(() => {
    let cancelled = false;
    setRotation(0);
    setFlipX(false);
    setRatioId('free');
    setViewTransform({ zoom: 1, pan: { x: 0, y: 0 } });
    setTransformed(null);
    setCrop(null);
    const img = new Image();
    img.src = sourceImageUrl(item.image);
    img.decode().then(() => {
      if (cancelled) return;
      baseImageRef.current = img;
      renderTransformed(img, 0, false, null);
    }).catch(() => {
      if (!cancelled) notify('이미지를 불러오지 못했어요', true);
    });
    return () => { cancelled = true; };
  }, [item.id, item.image.hash]);

  function renderTransformed(img, nextRotation, nextFlipX, nextRatio) {
    const dims = rotatedDimensions(img.naturalWidth || img.width, img.naturalHeight || img.height, nextRotation);
    const canvas = document.createElement('canvas');
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext('2d');
    ctx.translate(dims.width / 2, dims.height / 2);
    ctx.rotate((nextRotation * Math.PI) / 180);
    if (nextFlipX) ctx.scale(-1, 1);
    ctx.drawImage(img, -img.width / 2, -img.height / 2);
    transformedCanvasRef.current = canvas;
    setTransformed({ url: canvas.toDataURL('image/png'), width: dims.width, height: dims.height });
    setViewTransform({ zoom: 1, pan: { x: 0, y: 0 } });
    setCrop(initialCropRect(dims.width, dims.height, nextRatio));
  }

  function applyTransform(nextRotation, nextFlipX) {
    const norm = ((nextRotation % 360) + 360) % 360;
    setRotation(norm);
    setFlipX(nextFlipX);
    if (baseImageRef.current) {
      renderTransformed(baseImageRef.current, norm, nextFlipX, ratioObj.ratio);
    }
  }

  function changeRatio(nextId) {
    setRatioId(nextId);
    setViewTransform({ zoom: 1, pan: { x: 0, y: 0 } });
  }

  function setZoomKeepingCenter(nextZoom) {
    setViewTransform(prev => {
      const clamped = clampZoom(typeof nextZoom === 'function' ? nextZoom(prev.zoom) : nextZoom, 1, MAX_ZOOM);
      const factor = prev.zoom > 0 ? clamped / prev.zoom : 1;
      return {
        zoom: clamped,
        pan: { x: prev.pan.x * factor, y: prev.pan.y * factor },
      };
    });
  }

  const handleCropChange = useCallback(nextCrop => {
    setCrop(prev => (
      prev && prev.x === nextCrop.x && prev.y === nextCrop.y && prev.width === nextCrop.width && prev.height === nextCrop.height
        ? prev
        : nextCrop
    ));
  }, []);

  function resetAll() {
    setRatioId('free');
    setRotation(0);
    setFlipX(false);
    setViewTransform({ zoom: 1, pan: { x: 0, y: 0 } });
    if (baseImageRef.current) {
      renderTransformed(baseImageRef.current, 0, false, null);
    }
  }

  async function renderOutputBlob() {
    const sourceCanvas = transformedCanvasRef.current;
    if (!sourceCanvas || !crop) throw new Error('편집할 이미지를 준비하지 못했어요');
    const out = document.createElement('canvas');
    out.width = crop.width;
    out.height = crop.height;
    out.getContext('2d').drawImage(sourceCanvas, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    return new Promise((resolve, reject) => {
      out.toBlob(blob => (blob ? resolve(blob) : reject(new Error('편집 이미지를 생성하지 못했어요'))), 'image/png');
    });
  }

  async function handleSave(mode) {
    setSaving(mode);
    try {
      const blob = await renderOutputBlob();
      const baseName = (item.image.name || 'source.png').replace(/\.[^.]+$/, '');
      const fileName = mode === 'copy' ? `${baseName}_edit.png` : `${baseName}.png`;
      const stored = await sourceImageFromBlob(blob, fileName);
      if (mode === 'copy') {
        await onSaveCopy(stored);
        notify('편집한 이미지를 사본으로 저장했어요');
      } else {
        await onSaveReplace(item.id, stored);
        notify('편집 내용을 저장했어요');
      }
      onClose();
    } catch (error) {
      notify(error.message, true);
    } finally {
      setSaving('');
    }
  }

  async function handleDownload() {
    try {
      const blob = await renderOutputBlob();
      const baseName = (item.image.name || 'source').replace(/\.[^.]+$/, '');
      download(blob, `${baseName}_edit.png`);
    } catch (error) {
      notify(error.message, true);
    }
  }

  const unchanged = transformed && crop
    && rotation === 0
    && !flipX
    && crop.x === 0
    && crop.y === 0
    && crop.width === transformed.width
    && crop.height === transformed.height;

  const zoomPercent = Math.round(viewTransform.zoom * 100);

  return <Modal
    isOpen
    onClose={() => !saving && onClose()}
    title="소스 이미지 편집"
    size="xl"
    closeOnOverlayClick={!saving}
    footer={<>
      <Button variant="ghost" icon={Download} disabled={!transformed || !!saving} onClick={handleDownload}>내려받기</Button>
      <div className="footer-end">
        <Button icon={CopyPlus} busy={saving === 'copy'} disabled={!transformed || !!saving} onClick={() => handleSave('copy')}>사본으로 저장</Button>
        <Button variant="primary" icon={Save} busy={saving === 'replace'} disabled={!transformed || !!saving || unchanged} onClick={() => handleSave('replace')}>덮어쓰기 저장</Button>
      </div>
    </>}
  >
    <div className="source-editor">
      <div className="editor-canvas-col">
        <div className="editor-preview">
          {transformed ? (
            <ImageCropper
              src={transformed.url}
              width={transformed.width}
              height={transformed.height}
              ratio={ratioObj.ratio}
              zoom={viewTransform.zoom}
              pan={viewTransform.pan}
              onTransformChange={setViewTransform}
              onCropChange={handleCropChange}
              alt={item.image.name || '소스 이미지'}
            />
          ) : <span className="card-note">이미지를 준비하고 있어요</span>}
        </div>
        <div className="zoom-bar" role="group" aria-label="이미지 확대 및 축소">
          <button
            type="button"
            className="icon-button compact"
            aria-label="이미지 축소"
            disabled={!transformed || viewTransform.zoom <= 1}
            onClick={() => setZoomKeepingCenter(z => z - 0.25)}
          >
            <ZoomOut size={16}/>
          </button>
          <input
            type="range"
            aria-label="이미지 확대 배율"
            min="100"
            max={MAX_ZOOM * 100}
            step="5"
            disabled={!transformed}
            value={zoomPercent}
            onChange={e => setZoomKeepingCenter(Number(e.target.value) / 100)}
          />
          <button
            type="button"
            className="icon-button compact"
            aria-label="이미지 확대"
            disabled={!transformed || viewTransform.zoom >= MAX_ZOOM}
            onClick={() => setZoomKeepingCenter(z => z + 0.25)}
          >
            <ZoomIn size={16}/>
          </button>
          <button
            type="button"
            className="zoom-reset"
            disabled={!transformed || viewTransform.zoom === 1}
            onClick={() => setViewTransform({ zoom: 1, pan: { x: 0, y: 0 } })}
            title="기본 크기로 맞추기 (100%)"
          >
            {zoomPercent}%
          </button>
        </div>
      </div>

      <div className="editor-controls">
        <div className="editor-group">
          <span className="field-label">자르기 비율</span>
          <div className="chip-row" role="group" aria-label="자르기 비율">
            {CROP_RATIOS.map(r => (
              <button
                key={r.id}
                type="button"
                className="chip"
                aria-pressed={ratioId === r.id}
                onClick={() => changeRatio(r.id)}
              >
                {r.label}
              </button>
            ))}
          </div>
        </div>

        <div className="editor-group">
          <span className="field-label">회전 및 반전</span>
          <div className="inline-actions">
            <Button icon={RotateCcw} disabled={!transformed} onClick={() => applyTransform(rotation - 90, flipX)}>왼쪽 90°</Button>
            <Button icon={RotateCw} disabled={!transformed} onClick={() => applyTransform(rotation + 90, flipX)}>오른쪽 90°</Button>
            <Button icon={FlipHorizontal2} disabled={!transformed} onClick={() => applyTransform(rotation, !flipX)}>좌우 반전</Button>
            <Button variant="ghost" icon={Undo2} disabled={!transformed} onClick={resetAll}>초기화</Button>
          </div>
        </div>

        {crop && <div className="crop-row">
          <div className="crop-meta">
            <strong>편집 결과 크기</strong>
            <span>{crop.width} × {crop.height} px</span>
          </div>
          <small className="field-hint">이미지를 드래그하거나 휠·두 손가락 핀치로 확대·축소해 자르기 영역 안에 맞춰 주세요</small>
          {Math.min(crop.width, crop.height) < 768 && (
            <small className="field-error">768px 미만이면 학습 시 저해상도 경고가 표시될 수 있어요</small>
          )}
        </div>}
      </div>
    </div>
  </Modal>;
}
