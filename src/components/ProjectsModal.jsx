import React, { useRef, useState } from 'react';
import { ArrowDownToLine, Check, ChevronDown, FileArchive, FileJson, Plus, Trash2, Upload } from 'lucide-react';
import { Button, Modal, Popover } from './ui';
import { imageUrl } from '../lib/images.mjs';

export default function ProjectsModal({ isOpen, onClose, project, projects, busy, onSwitch, onCreate, onDelete, onBackup, onImportFile, onImportPackage }) {
  const fileInput = useRef(null);
  const zipInput = useRef(null);
  const importButton = useRef(null);
  const [menu, setMenu] = useState(false);
  const [importing, setImporting] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const list = [project, ...projects.filter(p => p.id !== project.id)];
  const closeMenu = () => setMenu(false);

  async function runImport(task, file) {
    if (!file) return;
    setImporting(true);
    try { await task(file); } finally { setImporting(false); }
  }

  async function confirmDelete() {
    const target = deleteTarget;
    if (await onDelete(target)) setDeleteTarget(null);
  }

  return <>
    <Modal isOpen={isOpen} onClose={onClose} title="프로젝트" size="md" footer={<>
      <div className="footer-start">
        <Button ref={importButton} icon={Upload} disabled={busy || importing} busy={importing} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(open => !open)}>가져오기<ChevronDown size={14}/></Button>
        <Popover anchorRef={importButton} open={menu} onClose={closeMenu} align="start" label="가져오기">
          <button type="button" role="menuitem" className="menu-item" onClick={() => { closeMenu(); fileInput.current.click(); }}><FileJson size={16}/>백업 파일(.json)</button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { closeMenu(); zipInput.current.click(); }}><FileArchive size={16}/>학습 데이터셋 ZIP</button>
        </Popover>
      </div>
      <Button variant="primary" icon={Plus} disabled={busy} onClick={onCreate}>새 프로젝트</Button>
    </>}>
      <ul className="project-list">
        {list.map(p => {
          const current = p.id === project.id;
          const filled = p.slots.filter(s => s.image).length;
          return <li className={`project-row${current ? ' current' : ''}`} key={p.id}>
            <button type="button" className="project-main" disabled={busy} aria-current={current || undefined} onClick={() => current ? onClose() : onSwitch(p)}>
              <span className="thumb">{p.reference ? <img src={imageUrl(p.reference)} alt=""/> : (p.name.trim().slice(0, 1) || 'P')}</span>
              <span className="project-meta"><strong>{p.name}</strong><small>{filled}/{p.size}장 · {p.trigger}</small></span>
              {current && <Check size={18} className="project-check" aria-label="현재 프로젝트"/>}
            </button>
            <button type="button" className="icon-button" aria-label={`${p.name} 백업 내려받기`} data-tooltip="백업 내려받기" onClick={() => onBackup(p)}><ArrowDownToLine size={18}/></button>
            {!current && <button type="button" className="icon-button danger" disabled={busy} aria-label={`${p.name} 프로젝트 삭제`} data-tooltip="삭제" onClick={() => setDeleteTarget(p)}><Trash2 size={18}/></button>}
          </li>;
        })}
      </ul>
      <input ref={fileInput} type="file" accept="application/json,.json" hidden onChange={async e => { const file = e.target.files[0]; e.target.value = ''; await runImport(onImportFile, file); }}/>
      <input ref={zipInput} type="file" accept="application/zip,.zip" hidden onChange={async e => { const file = e.target.files[0]; e.target.value = ''; await runImport(onImportPackage, file); }}/>
    </Modal>
    <Modal isOpen={!!deleteTarget} onClose={() => setDeleteTarget(null)} title="프로젝트 삭제" size="sm" footer={<>
      <Button onClick={() => setDeleteTarget(null)}>유지하기</Button>
      <Button variant="danger" onClick={confirmDelete}>프로젝트 삭제</Button>
    </>}>
      <p>{deleteTarget?.name}의 이미지와 캡션을 작업실 서버에서 삭제해요 · 모든 브라우저에서 함께 사라져요 · 보관할 내용이 있다면 해당 프로젝트의 백업을 먼저 내려받아 주세요</p>
    </Modal>
  </>;
}
