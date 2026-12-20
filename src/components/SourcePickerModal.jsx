import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, FolderOpen, Images } from 'lucide-react';
import { Button, Empty, Modal, SelectControl } from './ui';
import SourceThumb from './SourceThumb';

export default function SourcePickerModal({
  isOpen,
  onClose,
  folders,
  multiple = false,
  maxSelect = 0,
  title = '소스 보관함에서 선택',
  confirmLabel = '가져오기',
  onSelect,
}) {
  const [folderId, setFolderId] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [busy, setBusy] = useState(false);

  const nonEmptyFolders = useMemo(() => folders.filter(f => (f.items || []).length > 0), [folders]);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedIds([]);
    const initial = nonEmptyFolders[0]?.id || folders[0]?.id || '';
    setFolderId(initial);
  }, [isOpen, nonEmptyFolders, folders]);

  const currentFolder = folders.find(f => f.id === folderId) || folders[0] || null;
  const items = currentFolder?.items || [];

  function toggleItem(item) {
    if (!multiple) {
      setSelectedIds(prev => (prev[0] === item.id ? [] : [item.id]));
      return;
    }
    setSelectedIds(prev => {
      if (prev.includes(item.id)) return prev.filter(id => id !== item.id);
      if (maxSelect > 0 && prev.length >= maxSelect) return prev;
      return [...prev, item.id];
    });
  }

  function selectAllInFolder() {
    if (!multiple) return;
    const limit = maxSelect > 0 ? items.slice(0, maxSelect) : items;
    setSelectedIds(limit.map(item => item.id));
  }

  async function handleConfirm() {
    const picked = items.filter(item => selectedIds.includes(item.id));
    if (!picked.length) return;
    setBusy(true);
    try {
      await onSelect(picked);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return <Modal
    isOpen={isOpen}
    onClose={() => !busy && onClose()}
    title={title}
    size="lg"
    closeOnOverlayClick={!busy}
    footer={<>
      <span className="editor-footer-hint">
        {multiple
          ? `${selectedIds.length}장 선택${maxSelect > 0 ? ` · 빈 슬롯 ${maxSelect}개` : ''}`
          : (selectedIds.length ? '1장 선택됨' : '이미지를 선택해 주세요')}
      </span>
      <Button disabled={busy} onClick={onClose}>취소</Button>
      <Button variant="primary" busy={busy} disabled={!selectedIds.length} onClick={handleConfirm}>{confirmLabel}</Button>
    </>}
  >
    {folders.length === 0 ? (
      <Empty icon={FolderOpen} title="아직 만든 캐릭터 폴더가 없어요">
        <Link className="button primary" to="/sources" onClick={onClose}>소스 보관함으로 이동</Link>
      </Empty>
    ) : <div className="source-picker">
      <div className="toolbar">
        <SelectControl aria-label="캐릭터 폴더 선택" value={currentFolder?.id || ''} onChange={e => { setFolderId(e.target.value); setSelectedIds([]); }}>
          {folders.map(f => <option key={f.id} value={f.id}>{f.name} ({f.items.length}장)</option>)}
        </SelectControl>
        {multiple && items.length > 0 && (
          <div className="toolbar-end">
            <Button variant="ghost" onClick={selectedIds.length ? () => setSelectedIds([]) : selectAllInFolder}>
              {selectedIds.length ? '선택 해제' : (maxSelect > 0 && items.length > maxSelect ? `앞 ${maxSelect}장 선택` : '전체 선택')}
            </Button>
          </div>
        )}
      </div>

      {items.length > 0 ? <div className="picker-grid">
        {items.map(item => {
          const order = selectedIds.indexOf(item.id);
          const selected = order >= 0;
          const disabled = multiple && !selected && maxSelect > 0 && selectedIds.length >= maxSelect;
          return <button
            type="button"
            key={item.id}
            className={`picker-item${selected ? ' selected' : ''}`}
            disabled={disabled}
            aria-pressed={selected}
            onClick={() => toggleItem(item)}
          >
            <SourceThumb image={item.image} alt={item.image.name || ''}/>
            <span className="picker-check">{selected ? (multiple ? order + 1 : <Check size={14} strokeWidth={3}/>) : null}</span>
            <span className="picker-dim">{item.image.width}×{item.image.height}</span>
          </button>;
        })}
      </div> : (
        <Empty icon={Images} title="이 폴더에 등록된 소스 이미지가 없어요">
          <Link className="button" to={`/sources/${encodeURIComponent(currentFolder.id)}`} onClick={onClose}>폴더에서 이미지 추가</Link>
        </Empty>
      )}
    </div>}
  </Modal>;
}
