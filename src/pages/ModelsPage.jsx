import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Box, Copy, Download, Info, RefreshCw, Search, Trash2 } from 'lucide-react';
import { Button, Empty, Modal, SelectControl } from '../components/ui';
import { api } from '../lib/api.mjs';
import { copyText } from '../lib/export.mjs';

const SCOPE_FILTERS = [
  { key: 'all', label: '전체' },
  { key: 'persona', label: 'Persona 모델' },
  { key: 'other', label: '기타 모델' },
];

function formatSize(bytes) {
  if (!bytes) return '';
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function previewUrlOf(model) {
  if (model.previewPath) return `/api/models/preview?path=${encodeURIComponent(model.previewPath)}`;
  if (model.projectReferenceHash) return `/api/images/${model.projectReferenceHash}/thumb`;
  return '';
}

export default function ModelsPage({ projects, settings, updateProjectById, onModelsChanged, notify }) {
  const [models, setModels] = useState([]);
  const [loading, setLoading] = useState(true);
  const [rescanning, setRescanning] = useState(false);
  const [deployingId, setDeployingId] = useState('');
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState('all');
  const [baseFilter, setBaseFilter] = useState('all');
  const [detailModel, setDetailModel] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const loadModels = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api('/api/models');
      setModels(Array.isArray(res.models) ? res.models : []);
    } catch (error) {
      notify(error.message, true);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => { loadModels(); }, [loadModels]);

  const baseModels = useMemo(() => {
    return [...new Set(models.map(m => m.baseModel).filter(Boolean))].sort();
  }, [models]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter(model => {
      if (scope === 'persona' && !model.isPersona) return false;
      if (scope === 'other' && model.isPersona) return false;
      if (baseFilter !== 'all' && model.baseModel !== baseFilter) return false;
      if (!q) return true;
      return model.title.toLowerCase().includes(q)
        || model.name.toLowerCase().includes(q)
        || model.trigger.toLowerCase().includes(q)
        || model.folder.toLowerCase().includes(q)
        || model.baseModel.toLowerCase().includes(q);
    });
  }, [models, query, scope, baseFilter]);

  async function handleRescan() {
    setRescanning(true);
    try {
      const res = await api('/api/models/rescan', { comfyUrl: settings?.comfyUrl });
      await loadModels(true);
      notify(res.rescanned ? 'ComfyUI LoRA 목록과 동기화했어요' : '로컬 모델 목록을 새로고침했어요');
    } catch (error) {
      notify(error.message, true);
    } finally {
      setRescanning(false);
    }
  }

  async function handleRedeploy(model) {
    const linked = projects.find(p => p.id === model.projectId);
    if (!linked) return;
    setDeployingId(model.id);
    try {
      const { slots: _omitted, ...meta } = linked;
      const result = await api('/api/train/deploy', { file: model.name, project: { ...meta, model: linked.lora?.model || linked.model } });
      if (updateProjectById) {
        updateProjectById(linked.id, prev => ({
          lora: {
            ...(prev.lora || { file: model.name, size: model.size, completedAt: model.modifiedAt, model: prev.model }),
            deployed: { folder: result.folder, preview: result.preview, previewHash: result.previewHash, at: Date.now() },
          },
        }));
      }
      await loadModels(true);
      notify(`ComfyUI loras/${result.folder} 폴더에 메타데이터와 미리보기를 갱신했어요`);
    } catch (error) {
      notify(error.message, true);
    } finally {
      setDeployingId('');
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api('/api/models', { path: deleteTarget.path }, { method: 'DELETE' });
      // 프로젝트에 남은 학습 완료 표시도 함께 지운다. 같은 이름의 다른 파일이 있으면 유지한다
      const linked = projects.filter(p => p.lora?.file === deleteTarget.name);
      if (linked.length && !models.some(m => m.name === deleteTarget.name && m.id !== deleteTarget.id)) {
        await onModelsChanged?.();
        for (const item of linked) await updateProjectById(item.id, { lora: null });
      }
      if (detailModel?.id === deleteTarget.id) setDetailModel(null);
      setDeleteTarget(null);
      await loadModels(true);
      notify('배포된 모델 파일을 삭제했어요');
    } catch (error) {
      notify(error.message, true);
    } finally {
      setDeleting(false);
    }
  }

  async function copy(text, message) {
    notify(await copyText(text) ? message : '직접 선택해 복사해 주세요', false);
  }

  const hasFilters = query.trim().length > 0 || scope !== 'all' || baseFilter !== 'all';
  const activeDetail = detailModel ? (models.find(m => m.id === detailModel.id) || detailModel) : null;

  return <div className="page models-page">
    <div className="toolbar" role="toolbar" aria-label="모델 도구">
      <div className="search-field">
        <Search size={16} aria-hidden="true"/>
        <input
          type="search"
          aria-label="모델 검색"
          placeholder="모델명, 파일명, 트리거 검색"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
      </div>
      <div className="segmented" role="group" aria-label="모델 구분">
        {SCOPE_FILTERS.map(f => (
          <button type="button" key={f.key} className={scope === f.key ? 'active' : ''} aria-pressed={scope === f.key} onClick={() => setScope(f.key)}>
            {f.label}
          </button>
        ))}
      </div>
      <div className="toolbar-end">
        {baseModels.length > 0 && (
          <SelectControl aria-label="베이스 모델 필터" value={baseFilter} onChange={e => setBaseFilter(e.target.value)}>
            <option value="all">모든 베이스</option>
            {baseModels.map(base => <option key={base} value={base}>{base}</option>)}
          </SelectControl>
        )}
        <Button icon={RefreshCw} busy={rescanning || loading} onClick={handleRescan}>동기화</Button>
      </div>
    </div>

    {loading && !models.length ? <div className="card">
      <p className="card-note">배포된 모델 목록을 불러오고 있어요</p>
    </div> : filtered.length > 0 ? <div className="model-grid" data-ui-audit-card-group>
      {filtered.map(model => {
        const preview = previewUrlOf(model);
        return <article className="model-card" key={model.id} data-ui-audit-card>
          <button type="button" className="model-visual" onClick={() => setDetailModel(model)} aria-label={`${model.title} 상세 보기`}>
            {preview ? <img src={preview} alt="" loading="lazy"/> : <div className="model-placeholder"><Box size={28}/></div>}
            <div className="model-badges">
              {model.baseModel && <span className="badge">{model.baseModel}</span>}
              {model.isPersona && <span className="badge green">Persona</span>}
            </div>
          </button>
          <div className="model-body">
            <div className="model-head">
              <strong title={model.title}>{model.title}</strong>
              <small title={model.path}>{model.folder ? `${model.folder}/` : ''}{model.name}</small>
            </div>
            <div className="model-specs">
              {model.size > 0 && <span>{formatSize(model.size)}</span>}
              {model.rank && <span>Rank {model.rank}</span>}
              {model.steps && <span>{model.steps} steps</span>}
            </div>
            {model.trigger && (
              <button type="button" className="trigger-inline" onClick={() => copy(model.trigger, '트리거 단어를 복사했어요')} title="클릭해 트리거 복사">
                <code>{model.trigger}</code>
                <Copy size={13}/>
              </button>
            )}
          </div>
          <div className="model-actions">
            <a className="button" href={`/api/models/download?path=${encodeURIComponent(model.path)}`} download={model.name}>
              <Download size={15}/>다운로드
            </a>
            <button type="button" className="icon-button" aria-label={`${model.title} 상세 정보`} data-tooltip="상세" onClick={() => setDetailModel(model)}><Info size={17}/></button>
            <button type="button" className="icon-button danger" aria-label={`${model.title} 삭제`} data-tooltip="삭제" onClick={() => setDeleteTarget(model)}><Trash2 size={17}/></button>
          </div>
        </article>;
      })}
    </div> : (models.length === 0
      ? <Empty icon={Box} title="배포된 LoRA 모델이 아직 없어요">
          <Link className="button primary" to="/training">학습으로 이동<ArrowRight size={16}/></Link>
        </Empty>
      : <Empty icon={Box} title="조건에 맞는 모델이 없어요">
          {hasFilters && <Button onClick={() => { setQuery(''); setScope('all'); setBaseFilter('all'); }}>필터 초기화</Button>}
        </Empty>)}

    <Modal isOpen={!!activeDetail} onClose={() => setDetailModel(null)} title={activeDetail?.title || '모델 상세'} size="lg" footer={<>
      {activeDetail?.projectId && (
        <Button icon={RefreshCw} busy={deployingId === activeDetail.id} onClick={() => handleRedeploy(activeDetail)}>
          ComfyUI 재배포
        </Button>
      )}
      {activeDetail && (
        <a className="button primary" href={`/api/models/download?path=${encodeURIComponent(activeDetail.path)}`} download={activeDetail.name}>
          <Download size={16}/>LoRA 다운로드
        </a>
      )}
    </>}>
      {activeDetail && <div className="model-detail">
        <dl className="detail-list">
          <div><dt>파일</dt><dd>{activeDetail.path}</dd></div>
          {activeDetail.size > 0 && <div><dt>크기</dt><dd>{formatSize(activeDetail.size)}</dd></div>}
          {activeDetail.baseModel && <div><dt>베이스 모델</dt><dd>{activeDetail.baseModel}</dd></div>}
          {activeDetail.rank && <div><dt>Rank</dt><dd>{activeDetail.rank}</dd></div>}
          {activeDetail.steps && <div><dt>학습 스텝</dt><dd>{activeDetail.steps}</dd></div>}
          <div><dt>수정 시각</dt><dd>{new Date(activeDetail.modifiedAt).toLocaleString('ko-KR')}</dd></div>
        </dl>
        {activeDetail.trigger && <>
          <div className="copy-row">
            <span className="trigger-chip">{activeDetail.trigger}</span>
            <Button icon={Copy} onClick={() => copy(activeDetail.trigger, '트리거 단어를 복사했어요')}>트리거 복사</Button>
          </div>
          <div className="copy-row">
            <code className="code-block">{`${activeDetail.trigger}, a portrait in soft daylight`}</code>
            <Button icon={Copy} onClick={() => copy(`${activeDetail.trigger}, a portrait in soft daylight`, '예시 프롬프트를 복사했어요')}>예시 복사</Button>
          </div>
        </>}
        {activeDetail.notes && <p className="card-note">{activeDetail.notes}</p>}
        {activeDetail.projectId && (
          <div className="inline-actions">
            <Link className="text-link" to={`/projects/${encodeURIComponent(activeDetail.projectId)}`} onClick={() => setDetailModel(null)}>
              연결된 프로젝트 ({activeDetail.projectName}) 열기<ArrowRight size={14}/>
            </Link>
          </div>
        )}
      </div>}
    </Modal>

    <Modal isOpen={!!deleteTarget} onClose={() => !deleting && setDeleteTarget(null)} title="모델 삭제" size="sm" footer={<>
      <Button disabled={deleting} onClick={() => setDeleteTarget(null)}>유지하기</Button>
      <Button variant="danger" busy={deleting} onClick={confirmDelete}>모델 삭제</Button>
    </>}>
      <p>{deleteTarget?.path} 파일과 미리보기·메타데이터를 ComfyUI loras 폴더에서 삭제해요 · 프로젝트의 학습 데이터는 유지돼요</p>
    </Modal>
  </div>;
}
