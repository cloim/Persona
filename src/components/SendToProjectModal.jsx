import React, { useEffect, useState } from 'react';
import { FolderPlus, Layers } from 'lucide-react';
import { Button, Field, Modal, SelectControl } from './ui';
import { PRESETS } from '../lib/dataset.mjs';
import { bestPresetSize, triggerFromFolderName } from '../lib/sources.mjs';
import { TRIGGER_PATTERN, triggerOwner, uniqueTrigger } from '../lib/steps.mjs';
import SourceThumb from './SourceThumb';

export default function SendToProjectModal({
  isOpen,
  onClose,
  folder,
  items,
  projects,
  onCreateProjectWithSources,
  onAddSourcesToProject,
}) {
  const [mode, setMode] = useState('new');
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState('');
  const [style, setStyle] = useState('illustration');
  const [size, setSize] = useState(32);
  const [setReference, setSetReference] = useState(true);
  const [targetProjectId, setTargetProjectId] = useState('');
  const [assignMode, setAssignMode] = useState('slots');
  const [busy, setBusy] = useState(false);

  // 열릴 때만 초기화한다. 자동 저장으로 프로젝트 목록이 바뀌어도 입력하던 값을 유지한다
  useEffect(() => {
    if (!isOpen) return;
    setName(folder?.name || '새 캐릭터');
    setTrigger(uniqueTrigger(projects, triggerFromFolderName(folder?.name || 'character')));
    setSize(bestPresetSize(items.length));
    setSetReference(true);
    setTargetProjectId(projects[0]?.id || '');
    setAssignMode('slots');
    setMode('new');
  }, [isOpen]);

  const triggerInvalid = !TRIGGER_PATTERN.test(trigger);
  const duplicate = triggerOwner(projects, trigger);
  const targetProject = projects.find(p => p.id === targetProjectId);
  const emptySlotCount = targetProject ? targetProject.slots.filter(s => !s.image).length : 0;

  async function handleSubmit() {
    setBusy(true);
    try {
      if (mode === 'new') {
        if (!name.trim() || triggerInvalid) return;
        await onCreateProjectWithSources({
          name: name.trim(),
          trigger,
          style,
          size,
          setReference,
          items,
        });
      } else {
        if (!targetProject) return;
        await onAddSourcesToProject({
          projectId: targetProject.id,
          assignMode,
          items,
        });
      }
      onClose();
    } finally {
      setBusy(false);
    }
  }

  const canSubmit = mode === 'new'
    ? Boolean(name.trim() && !triggerInvalid && items.length > 0)
    : Boolean(targetProject && items.length > 0 && (assignMode === 'reference' || emptySlotCount > 0));

  return <Modal
    isOpen={isOpen}
    onClose={() => !busy && onClose()}
    title="학습 데이터 구성"
    size="md"
    closeOnOverlayClick={!busy}
    footer={<>
      <Button disabled={busy} onClick={onClose}>취소</Button>
      <Button
        variant="primary"
        icon={mode === 'new' ? FolderPlus : Layers}
        busy={busy}
        disabled={!canSubmit}
        onClick={handleSubmit}
      >
        {mode === 'new' ? '새 프로젝트 만들기' : '프로젝트에 추가'}
      </Button>
    </>}
  >
    <div className="send-project-body">
      <div className="selected-strip" aria-label={`선택된 소스 이미지 ${items.length}장`}>
        <div className="selected-thumbs">
          {items.slice(0, 6).map(item => (
            <span className="mini-thumb" key={item.id}>
              <SourceThumb image={item.image} alt=""/>
            </span>
          ))}
          {items.length > 6 && <span className="mini-thumb more">+{items.length - 6}</span>}
        </div>
        <span className="card-note">선택한 소스 이미지 <strong>{items.length}장</strong>으로 학습 데이터를 구성해요</span>
      </div>

      <div className="segmented full" role="group" aria-label="구성 방식">
        <button type="button" className={mode === 'new' ? 'active' : ''} aria-pressed={mode === 'new'} onClick={() => setMode('new')}>새 프로젝트 만들기</button>
        <button type="button" className={mode === 'existing' ? 'active' : ''} aria-pressed={mode === 'existing'} disabled={!projects.length} onClick={() => setMode('existing')}>기존 프로젝트에 추가</button>
      </div>

      {mode === 'new' ? <div className="form-stack">
        <div className="form-grid two">
          <Field label="프로젝트 이름">
            <input maxLength={60} value={name} onChange={e => setName(e.target.value)}/>
          </Field>
          <Field label="트리거 단어" hint={triggerInvalid ? <span className="field-error" role="alert">영문, 숫자, _, -로 2~64자</span> : duplicate ? <span className="field-error" role="alert">'{duplicate.name}' 프로젝트가 쓰는 단어예요</span> : undefined}>
            <input maxLength={64} aria-invalid={triggerInvalid || undefined} value={trigger} onChange={e => setTrigger(e.target.value.replace(/[^a-zA-Z0-9_-]/g, ''))}/>
          </Field>
        </div>
        <div className="form-grid two">
          <Field label="이미지 스타일">
            <SelectControl value={style} onChange={e => setStyle(e.target.value)}>
              <option value="illustration">캐릭터 일러스트</option>
              <option value="anime">애니메이션</option>
              <option value="photo">실사</option>
            </SelectControl>
          </Field>
          <Field label="이미지셋 크기">
            <SelectControl value={size} onChange={e => setSize(Number(e.target.value))}>
              {PRESETS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
            </SelectControl>
          </Field>
        </div>
        <label className="check-row compact">
          <input type="checkbox" checked={setReference} onChange={e => setSetReference(e.target.checked)}/>
          <span>첫 번째 이미지를 캐릭터 참조 이미지로 함께 등록</span>
        </label>
        {items.length > size && (
          <p className="field-error">선택한 {items.length}장 중 앞 {size}장만 슬롯에 배치돼요 · 크기를 늘리면 모두 담을 수 있어요</p>
        )}
      </div> : <div className="form-stack">
        <Field label="대상 프로젝트">
          <SelectControl value={targetProjectId} onChange={e => setTargetProjectId(e.target.value)}>
            {projects.map(p => {
              const empty = p.slots.filter(s => !s.image).length;
              return <option key={p.id} value={p.id}>{p.name} ({p.trigger}) · 빈 슬롯 {empty}개</option>;
            })}
          </SelectControl>
        </Field>
        <Field label="배치 위치">
          <SelectControl value={assignMode} onChange={e => setAssignMode(e.target.value)}>
            <option value="slots">빈 슬롯에 순서대로 추가 ({emptySlotCount}개 비어 있음)</option>
            {items.length === 1 && <option value="reference">캐릭터 참조 이미지로 지정</option>}
          </SelectControl>
        </Field>
        {assignMode === 'slots' && emptySlotCount === 0 && (
          <p className="field-error">이 프로젝트에는 빈 슬롯이 없어요 · 이미지셋 크기를 늘리거나 다른 프로젝트를 선택해 주세요</p>
        )}
        {assignMode === 'slots' && emptySlotCount > 0 && items.length > emptySlotCount && (
          <p className="card-note">남은 빈 슬롯 {emptySlotCount}개에 앞 순서부터 배치돼요</p>
        )}
      </div>}
    </div>
  </Modal>;
}
