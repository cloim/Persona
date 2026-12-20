import React, { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowDownToLine, ChevronDown, FileArchive, FileJson, FolderKanban, Plus, Search, Sprout, Trash2, Upload } from 'lucide-react';
import { Button, Empty, Modal, Popover } from '../components/ui';
import { readiness } from '../lib/dataset.mjs';
import { imageUrl } from '../lib/images.mjs';

const FILTERS = [
  { key: 'all', label: '전체' },
  { key: 'ready', label: '학습 준비됨' },
  { key: 'draft', label: '구성 중' },
  { key: 'trained', label: '학습 완료' },
];

function previewOf(project) {
  if (project.reference) return imageUrl(project.reference);
  const first = project.slots?.find(s => s.image);
  return first ? imageUrl(first.image) : '';
}

function statusBadgeOf(project, progress) {
  if (project.lora?.file) return { label: '학습 완료', tone: 'green' };
  if (progress.ready) return { label: '학습 준비됨', tone: 'green' };
  return { label: '구성 중', tone: '' };
}

export default function ProjectsPage({ projects, busy, onOpenProject, onCreate, onDelete, onBackup, onImportFile, onImportPackage }) {
  const navigate = useNavigate();
  const fileInput = useRef(null);
  const zipInput = useRef(null);
  const importButton = useRef(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [menu, setMenu] = useState(false);
  const [importing, setImporting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const enriched = useMemo(() => projects.map(p => ({ project: p, progress: readiness(p) })), [projects]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return enriched.filter(({ project, progress }) => {
      if (filter === 'ready' && !progress.ready) return false;
      if (filter === 'draft' && (progress.ready || project.lora?.file)) return false;
      if (filter === 'trained' && !project.lora?.file) return false;
      if (!q) return true;
      return (project.name || '').toLowerCase().includes(q)
        || (project.trigger || '').toLowerCase().includes(q)
        || (project.identity || '').toLowerCase().includes(q);
    });
  }, [enriched, query, filter]);

  async function runImport(task, file) {
    if (!file) return;
    setImporting(true);
    try { await task(file); } finally { setImporting(false); }
  }

  async function handleCreate() {
    setCreating(true);
    try { await onCreate(); } finally { setCreating(false); }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      if (await onDelete(deleteTarget)) setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  const hasFilters = query.trim().length > 0 || filter !== 'all';

  return <div className="page projects-page">
    <div className="toolbar" role="toolbar" aria-label="프로젝트 도구">
      <div className="search-field">
        <Search size={16} aria-hidden="true"/>
        <input
          type="search"
          aria-label="프로젝트 검색"
          placeholder="이름, 트리거 검색"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
      </div>
      <div className="segmented" role="group" aria-label="프로젝트 상태 필터">
        {FILTERS.map(f => (
          <button type="button" key={f.key} className={filter === f.key ? 'active' : ''} aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}>
            {f.label}
          </button>
        ))}
      </div>
      <div className="toolbar-end">
        <Button ref={importButton} icon={Upload} disabled={busy || importing} busy={importing} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(open => !open)}>
          가져오기<ChevronDown size={14}/>
        </Button>
        <Popover anchorRef={importButton} open={menu} onClose={() => setMenu(false)} align="end" label="가져오기">
          <button type="button" role="menuitem" className="menu-item" onClick={() => { setMenu(false); fileInput.current.click(); }}><FileJson size={16}/>백업 파일(.json)</button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { setMenu(false); zipInput.current.click(); }}><FileArchive size={16}/>학습 데이터셋 ZIP</button>
        </Popover>
        <Button variant="primary" icon={Plus} busy={creating} disabled={busy} onClick={handleCreate}>새 프로젝트</Button>
      </div>
    </div>

    {filtered.length > 0 ? <div className="resource-grid" data-ui-audit-card-group>
      {filtered.map(({ project, progress }) => {
        const preview = previewOf(project);
        const badge = statusBadgeOf(project, progress);
        const pct = progress.total ? Math.round((progress.filled / progress.total) * 100) : 0;
        return <article className="resource-card project-card" key={project.id} data-ui-audit-card>
          <button type="button" className="resource-card-main" disabled={busy} onClick={() => onOpenProject(project)}>
            <span className="resource-thumb">
              {preview ? <img src={preview} alt="" loading="lazy"/> : <span className="resource-initial">{project.name?.trim().slice(0, 1) || 'P'}</span>}
            </span>
            <div className="resource-body">
              <div className="resource-head">
                <strong>{project.name || '이름 없는 프로젝트'}</strong>
                <span className={`badge${badge.tone ? ` ${badge.tone}` : ''}`}>{badge.label}</span>
              </div>
              <div className="resource-meta">
                <code>{project.trigger || '트리거 미입력'}</code>
                <span>{progress.filled}/{progress.total}장</span>
                <span>캡션 {progress.reviewed}/{progress.total}</span>
              </div>
              <div className="progress-track" aria-hidden="true"><i style={{ width: `${pct}%` }}/></div>
            </div>
          </button>
          <div className="resource-actions">
            <Button variant="ghost" onClick={() => onOpenProject(project)} disabled={busy}>데이터 구성</Button>
            {progress.ready && <Button variant="ghost" icon={Sprout} onClick={() => navigate(`/training?project=${encodeURIComponent(project.id)}`)}>학습</Button>}
            <div className="resource-actions-end">
              <button type="button" className="icon-button" aria-label={`${project.name} 백업 내려받기`} data-tooltip="백업" onClick={() => onBackup(project)}><ArrowDownToLine size={17}/></button>
              <button type="button" className="icon-button danger" disabled={busy} aria-label={`${project.name} 삭제`} data-tooltip="삭제" onClick={() => setDeleteTarget(project)}><Trash2 size={17}/></button>
            </div>
          </div>
        </article>;
      })}
    </div> : (projects.length === 0
      ? <Empty icon={FolderKanban} title="아직 만든 프로젝트가 없어요">
          <Button variant="primary" icon={Plus} busy={creating} onClick={handleCreate}>새 프로젝트 만들기</Button>
        </Empty>
      : <Empty icon={FolderKanban} title="조건에 맞는 프로젝트가 없어요">
          {hasFilters && <Button onClick={() => { setQuery(''); setFilter('all'); }}>필터 초기화</Button>}
        </Empty>)}

    <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={async e => { const file = e.target.files[0]; e.target.value = ''; await runImport(onImportFile, file); }}/>
    <input ref={zipInput} type="file" accept="application/zip,.zip" hidden onChange={async e => { const file = e.target.files[0]; e.target.value = ''; await runImport(onImportPackage, file); }}/>

    <Modal isOpen={!!deleteTarget} onClose={() => !deleting && setDeleteTarget(null)} title="프로젝트 삭제" size="sm" footer={<>
      <Button disabled={deleting} onClick={() => setDeleteTarget(null)}>유지하기</Button>
      <Button variant="danger" busy={deleting} onClick={confirmDelete}>프로젝트 삭제</Button>
    </>}>
      <p>{deleteTarget?.name}의 이미지와 캡션을 작업실 서버에서 삭제해요 · 모든 브라우저에서 함께 사라져요 · 보관할 내용이 있다면 백업을 먼저 내려받아 주세요</p>
    </Modal>
  </div>;
}
