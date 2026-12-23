import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Check, ClipboardPaste, Crop, FileArchive, FolderOpen, FolderPlus, Images, Layers, Link2, Pencil, Plus, Search, Trash2, Upload } from 'lucide-react';
import { Button, Empty, Field, Modal } from '../components/ui';
import SourceImageEditor from '../components/SourceImageEditor';
import SendToProjectModal from '../components/SendToProjectModal';
import SourceThumb from '../components/SourceThumb';
import { sourceImageFromBlob, sourceImageFromFile, sourceImageFromUrl } from '../lib/storage.mjs';
import { mapLimit } from '../lib/pool.mjs';
import { extractImagesFromZip, folderNameFromZip, isZipFile, MAX_FOLDER_ITEMS, newSourceItem } from '../lib/sources.mjs';

const UPLOAD_LIMIT = 3;
// 여러 장을 함께 올리되 고른 순서를 지킨다. 실패한 항목은 건너뛰고 이유를 모은다
async function collectItems(list, work, onProgress = () => {}) {
  const errors = [];
  let done = 0;
  const results = await mapLimit(list, UPLOAD_LIMIT, async entry => {
    try { return await work(entry); } catch (error) { errors.push(error.message); return null; } finally { onProgress(++done); }
  });
  return { added: results.filter(Boolean), errors };
}
// 올리는 동안 다른 화면이 추가했더라도 폴더 한도를 넘기지 않는다
const withItems = added => prev => ({ ...prev, items: [...added.slice(0, Math.max(0, MAX_FOLDER_ITEMS - (prev.items?.length || 0))), ...(prev.items || [])] });

const ORIGIN_LABELS = { file: '파일', zip: 'ZIP', clipboard: '클립보드', url: 'URL', edit: '편집' };

export default function SourcesPage({
  folders,
  projects,
  onCreateFolder,
  onUpdateFolder,
  onDeleteFolder,
  onCreateProjectWithSources,
  onAddSourcesToProject,
  notify,
}) {
  const { folderId } = useParams();
  const navigate = useNavigate();

  if (folderId) {
    const folder = folders.find(f => f.id === folderId);
    return <FolderDetailView
      folder={folder}
      projects={projects}
      onUpdateFolder={onUpdateFolder}
      onDeleteFolder={onDeleteFolder}
      onCreateProjectWithSources={onCreateProjectWithSources}
      onAddSourcesToProject={onAddSourcesToProject}
      onBack={() => navigate('/sources')}
      notify={notify}
    />;
  }

  return <FolderListView
    folders={folders}
    onCreateFolder={onCreateFolder}
    onUpdateFolder={onUpdateFolder}
    onDeleteFolder={onDeleteFolder}
    onOpenFolder={id => navigate(`/sources/${encodeURIComponent(id)}`)}
    notify={notify}
  />;
}

function FolderListView({ folders, onCreateFolder, onUpdateFolder, onDeleteFolder, onOpenFolder, notify }) {
  const zipInput = useRef(null);
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [folderName, setFolderName] = useState('');
  const [busy, setBusy] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return folders;
    return folders.filter(f => (f.name || '').toLowerCase().includes(q));
  }, [folders, query]);

  async function handleZipFolder(file) {
    if (!file) return;
    setZipBusy(true);
    try {
      const { files, skippedByLimit } = await extractImagesFromZip(await file.arrayBuffer(), { maxCount: MAX_FOLDER_ITEMS });
      const { added, errors } = await collectItems(files, async file => newSourceItem(await sourceImageFromFile(file), 'zip'));
      if (!added.length) {
        return notify(errors[0] || 'ZIP에서 등록할 이미지를 찾지 못했어요', true);
      }
      const created = await onCreateFolder(folderNameFromZip(file.name));
      if (!created) return;
      if (!await onUpdateFolder(created.id, withItems(added))) return;
      notify(`'${created.name}' 폴더에 ZIP 이미지 ${added.length}장을 등록했어요${skippedByLimit ? ` · 최대 ${MAX_FOLDER_ITEMS}장 제한으로 ${skippedByLimit}장 제외` : ''}${errors.length ? ` · ${errors.length}장 실패` : ''}`, errors.length > 0);
      onOpenFolder(created.id);
    } catch (error) {
      notify(error.message, true);
    } finally {
      setZipBusy(false);
      if (zipInput.current) zipInput.current.value = '';
    }
  }

  async function handleCreate(e) {
    e?.preventDefault();
    const trimmed = folderName.trim();
    if (!trimmed) return notify('캐릭터 폴더 이름을 입력해 주세요', true);
    setBusy(true);
    try {
      const created = await onCreateFolder(trimmed);
      setCreateOpen(false);
      setFolderName('');
      if (created) onOpenFolder(created.id);
    } finally {
      setBusy(false);
    }
  }

  async function handleRename(e) {
    e?.preventDefault();
    const trimmed = folderName.trim();
    if (!trimmed || !renameTarget) return notify('폴더 이름을 입력해 주세요', true);
    setBusy(true);
    try {
      const saved = await onUpdateFolder(renameTarget.id, prev => ({ ...prev, name: trimmed }));
      setRenameTarget(null);
      setFolderName('');
      if (saved) notify('폴더 이름을 변경했어요');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      if (await onDeleteFolder(deleteTarget.id)) setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  }

  return <div className="page sources-page">
    <div className="toolbar" role="toolbar" aria-label="소스 보관함 도구">
      <div className="search-field">
        <Search size={16} aria-hidden="true"/>
        <input
          type="search"
          aria-label="캐릭터 폴더 검색"
          placeholder="캐릭터 폴더 검색"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
      </div>
      <div className="toolbar-end">
        <Button icon={FileArchive} busy={zipBusy} onClick={() => zipInput.current.click()}>ZIP으로 폴더 추가</Button>
        <Button variant="primary" icon={FolderPlus} disabled={zipBusy} onClick={() => { setFolderName(''); setCreateOpen(true); }}>새 캐릭터 폴더</Button>
        <input ref={zipInput} hidden type="file" accept="application/zip,.zip" onChange={e => handleZipFolder(e.target.files[0])}/>
      </div>
    </div>

    {filtered.length > 0 ? <div className="resource-grid" data-ui-audit-card-group>
      {filtered.map(folder => {
        const thumbs = (folder.items || []).slice(0, 4);
        return <article className="resource-card folder-card" key={folder.id} data-ui-audit-card>
          <button type="button" className="folder-card-main" onClick={() => onOpenFolder(folder.id)}>
            <div className={`folder-collage count-${thumbs.length}`}>
              {thumbs.length > 0
                ? thumbs.map(item => <SourceThumb key={item.id} image={item.image} alt=""/>)
                : <div className="folder-empty-art"><FolderOpen size={30}/></div>}
            </div>
            <div className="folder-info">
              <strong>{folder.name}</strong>
              <small>{folder.items.length}장 · {new Date(folder.updatedAt || folder.createdAt).toLocaleDateString('ko-KR')}</small>
            </div>
          </button>
          <div className="resource-actions">
            <Button variant="ghost" onClick={() => onOpenFolder(folder.id)}>열기</Button>
            <div className="resource-actions-end">
              <button type="button" className="icon-button" aria-label={`${folder.name} 이름 변경`} data-tooltip="이름 변경" onClick={() => { setRenameTarget(folder); setFolderName(folder.name); }}><Pencil size={16}/></button>
              <button type="button" className="icon-button danger" aria-label={`${folder.name} 삭제`} data-tooltip="삭제" onClick={() => setDeleteTarget(folder)}><Trash2 size={16}/></button>
            </div>
          </div>
        </article>;
      })}
    </div> : (folders.length === 0
      ? <Empty icon={FolderOpen} title="캐릭터 폴더를 만들어 소스 이미지를 모아 보세요">
          <div className="inline-actions">
            <Button variant="primary" icon={FolderPlus} disabled={zipBusy} onClick={() => { setFolderName(''); setCreateOpen(true); }}>새 캐릭터 폴더 만들기</Button>
            <Button icon={FileArchive} busy={zipBusy} onClick={() => zipInput.current.click()}>ZIP으로 폴더 추가</Button>
          </div>
        </Empty>
      : <Empty icon={FolderOpen} title="검색 결과가 없어요">
          <Button onClick={() => setQuery('')}>검색어 지우기</Button>
        </Empty>)}

    <Modal isOpen={createOpen} onClose={() => !busy && setCreateOpen(false)} title="새 캐릭터 폴더" size="sm" footer={<>
      <Button disabled={busy} onClick={() => setCreateOpen(false)}>취소</Button>
      <Button variant="primary" busy={busy} onClick={handleCreate}>폴더 만들기</Button>
    </>}>
      <form onSubmit={handleCreate}>
        <Field label="캐릭터 이름">
          <input autoFocus maxLength={80} placeholder="예: 하나, 아린" value={folderName} onChange={e => setFolderName(e.target.value)}/>
        </Field>
      </form>
    </Modal>

    <Modal isOpen={!!renameTarget} onClose={() => !busy && setRenameTarget(null)} title="폴더 이름 변경" size="sm" footer={<>
      <Button disabled={busy} onClick={() => setRenameTarget(null)}>취소</Button>
      <Button variant="primary" busy={busy} onClick={handleRename}>저장</Button>
    </>}>
      <form onSubmit={handleRename}>
        <Field label="폴더 이름">
          <input autoFocus maxLength={80} value={folderName} onChange={e => setFolderName(e.target.value)}/>
        </Field>
      </form>
    </Modal>

    <Modal isOpen={!!deleteTarget} onClose={() => !busy && setDeleteTarget(null)} title="캐릭터 폴더 삭제" size="sm" footer={<>
      <Button disabled={busy} onClick={() => setDeleteTarget(null)}>유지하기</Button>
      <Button variant="danger" busy={busy} onClick={handleDelete}>폴더 삭제</Button>
    </>}>
      <p>{deleteTarget?.name} 폴더와 보관된 소스 이미지 {deleteTarget?.items?.length || 0}장을 삭제해요 · 이미 프로젝트에 추가한 이미지는 영향받지 않아요</p>
    </Modal>
  </div>;
}

function FolderDetailView({
  folder,
  projects,
  onUpdateFolder,
  onDeleteFolder,
  onCreateProjectWithSources,
  onAddSourcesToProject,
  onBack,
  notify,
}) {
  const fileInput = useRef(null);
  const zipInput = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState('');
  const [pasting, setPasting] = useState(false);
  const [drag, setDrag] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);
  const [editingItem, setEditingItem] = useState(null);
  const [urlModal, setUrlModal] = useState(false);
  const [urlText, setUrlText] = useState('');
  const [fetchingUrl, setFetchingUrl] = useState(false);
  const [sendModalItems, setSendModalItems] = useState(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [confirmDeleteItems, setConfirmDeleteItems] = useState(null);
  const [confirmDeleteFolder, setConfirmDeleteFolder] = useState(false);
  const [busy, setBusy] = useState(false);

  const items = folder?.items || [];
  const selectedItems = useMemo(() => items.filter(item => selectedIds.includes(item.id)), [items, selectedIds]);

  // 삭제 등으로 사라진 항목은 선택 목록에서도 정리
  useEffect(() => {
    const valid = new Set(items.map(i => i.id));
    setSelectedIds(prev => {
      const next = prev.filter(id => valid.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [items]);

  const appendFiles = useCallback(async (files, origin = 'file') => {
    if (!folder) return;
    const list = [...files].filter(Boolean);
    const remaining = Math.max(0, MAX_FOLDER_ITEMS - (folder.items?.length || 0));
    if (remaining <= 0) {
      return notify(`폴더당 최대 ${MAX_FOLDER_ITEMS}장까지 보관할 수 있어요`, true);
    }

    const queue = [];
    const errors = [];
    let skippedByLimit = 0;

    setUploading(true);
    setUploadProgress('준비 중');
    try {
      for (const file of list) {
        if (isZipFile(file)) {
          try {
            const left = Math.max(0, remaining - queue.length);
            const extracted = await extractImagesFromZip(await file.arrayBuffer(), { maxCount: left });
            skippedByLimit += extracted.skippedByLimit;
            for (const imgFile of extracted.files) {
              queue.push({ file: imgFile, origin: 'zip' });
            }
          } catch (error) {
            errors.push(error.message);
          }
        } else if (file.type?.startsWith('image/') && file.type !== 'image/svg+xml') {
          if (queue.length < remaining) queue.push({ file, origin });
          else skippedByLimit++;
        }
      }

      if (!queue.length) {
        return notify(errors[0] || 'PNG, JPG, WebP 이미지 또는 ZIP 파일을 선택해 주세요', true);
      }

      setUploadProgress(`0/${queue.length}`);
      const { added, errors: failed } = await collectItems(queue, async entry => newSourceItem(await sourceImageFromFile(entry.file), entry.origin), done => setUploadProgress(`${done}/${queue.length}`));
      errors.push(...failed);
      if (added.length && !await onUpdateFolder(folder.id, withItems(added))) return;
      if (added.length) {
        notify(
          `${added.length}장의 소스 이미지를 등록했어요${skippedByLimit ? ` · 최대 ${MAX_FOLDER_ITEMS}장 제한으로 ${skippedByLimit}장 제외` : ''}${errors.length ? ` · ${errors.length}건 실패: ${errors[0]}` : ''}`,
          errors.length > 0,
        );
      } else if (errors.length) {
        notify(errors[0], true);
      }
    } finally {
      setUploading(false);
      setUploadProgress('');
      if (fileInput.current) fileInput.current.value = '';
      if (zipInput.current) zipInput.current.value = '';
    }
  }, [folder, onUpdateFolder, notify]);

  // 폴더 화면에서 Ctrl+V로 클립보드 이미지 바로 등록
  useEffect(() => {
    if (!folder) return undefined;
    const onPaste = async event => {
      const target = event.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const clipItems = [...(event.clipboardData?.items || [])];
      const files = clipItems
        .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
        .map(item => item.getAsFile())
        .filter(Boolean);
      if (files.length) {
        event.preventDefault();
        await appendFiles(files, 'clipboard');
        return;
      }
      const text = event.clipboardData?.getData('text/plain')?.trim();
      if (text && /^https?:\/\/\S+$/i.test(text)) {
        event.preventDefault();
        setFetchingUrl(true);
        try {
          const stored = await sourceImageFromUrl(text);
          if (await onUpdateFolder(folder.id, withItems([newSourceItem(stored, 'url')]))) notify('클립보드 URL에서 소스 이미지를 등록했어요');
        } catch (error) {
          notify(error.message, true);
        } finally {
          setFetchingUrl(false);
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [folder, appendFiles, onUpdateFolder, notify]);

  async function pasteFromClipboardButton() {
    if (!folder) return;
    if (!navigator.clipboard?.read) {
      return notify('브라우저에서 직접 읽기를 지원하지 않아요 · 이 화면에서 Ctrl+V로 붙여넣어 주세요', true);
    }
    setPasting(true);
    try {
      const clipItems = await navigator.clipboard.read();
      const added = [];
      for (const clipItem of clipItems) {
        const imgType = clipItem.types.find(type => type.startsWith('image/') && type !== 'image/svg+xml');
        if (imgType) {
          const blob = await clipItem.getType(imgType);
          const ext = imgType.split('/')[1]?.replace('jpeg', 'jpg') || 'png';
          const stored = await sourceImageFromBlob(blob, `clipboard_${Date.now()}.${ext}`);
          added.push(newSourceItem(stored, 'clipboard'));
        }
      }
      if (added.length) {
        if (await onUpdateFolder(folder.id, withItems(added))) notify(`클립보드에서 ${added.length}장을 등록했어요`);
      } else {
        const text = await navigator.clipboard.readText?.().catch(() => '');
        if (text && /^https?:\/\/\S+$/i.test(text.trim())) {
          const stored = await sourceImageFromUrl(text.trim());
          if (await onUpdateFolder(folder.id, withItems([newSourceItem(stored, 'url')]))) notify('클립보드 URL에서 소스 이미지를 등록했어요');
        } else {
          notify('클립보드에 이미지나 이미지 URL이 없어요', true);
        }
      }
    } catch (error) {
      notify(error?.name === 'NotAllowedError' ? '클립보드 권한이 필요해요 · Ctrl+V로 바로 붙여넣을 수 있어요' : (error.message || '클립보드 이미지를 읽지 못했어요'), true);
    } finally {
      setPasting(false);
    }
  }

  async function handleUrlImport(e) {
    e?.preventDefault();
    if (!folder) return;
    const urls = urlText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!urls.length) return notify('이미지 URL을 입력해 주세요', true);
    setFetchingUrl(true);
    const { added, errors } = await collectItems(urls, async url => newSourceItem(await sourceImageFromUrl(url), 'url'));
    const saved = added.length > 0 && await onUpdateFolder(folder.id, withItems(added));
    setFetchingUrl(false);
    if (added.length && !saved) return;
    if (added.length) {
      setUrlText('');
      setUrlModal(false);
      notify(`URL에서 ${added.length}장을 등록했어요${errors.length ? ` · ${errors.length}건 실패: ${errors[0]}` : ''}`, errors.length > 0);
    } else {
      notify(errors[0] || '이미지를 불러오지 못했어요', true);
    }
  }

  function toggleSelect(id) {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  }

  async function handleSaveReplace(itemId, stored) {
    await onUpdateFolder(folder.id, prev => ({
      ...prev,
      items: prev.items.map(item => (item.id === itemId ? { ...item, image: stored, origin: 'edit', updatedAt: Date.now() } : item)),
    }));
  }

  async function handleSaveCopy(stored) {
    const copy = newSourceItem(stored, 'edit');
    await onUpdateFolder(folder.id, withItems([copy]));
  }

  async function confirmRemoveItems() {
    if (!confirmDeleteItems?.length) return;
    const removeSet = new Set(confirmDeleteItems.map(i => i.id));
    setBusy(true);
    try {
      const saved = await onUpdateFolder(folder.id, prev => ({ ...prev, items: prev.items.filter(i => !removeSet.has(i.id)) }));
      setSelectedIds(prev => prev.filter(id => !removeSet.has(id)));
      setConfirmDeleteItems(null);
      if (saved) notify(`${removeSet.size}장의 소스 이미지를 삭제했어요`);
    } finally {
      setBusy(false);
    }
  }

  async function handleRenameFolder(e) {
    e?.preventDefault();
    const trimmed = folderName.trim();
    if (!trimmed) return notify('폴더 이름을 입력해 주세요', true);
    setBusy(true);
    try {
      const saved = await onUpdateFolder(folder.id, prev => ({ ...prev, name: trimmed }));
      setRenameOpen(false);
      if (saved) notify('폴더 이름을 변경했어요');
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCurrentFolder() {
    setBusy(true);
    try {
      if (await onDeleteFolder(folder.id)) {
        setConfirmDeleteFolder(false);
        onBack();
      }
    } finally {
      setBusy(false);
    }
  }

  if (!folder) {
    return <div className="page">
      <Empty icon={FolderOpen} title="캐릭터 폴더를 찾을 수 없어요">
        <Button variant="primary" onClick={onBack}>소스 보관함으로</Button>
      </Empty>
    </div>;
  }

  const allSelected = items.length > 0 && selectedIds.length === items.length;

  return <div className="page source-detail-page">
    <div className="toolbar" role="toolbar" aria-label="소스 이미지 등록 및 관리">
      <Button variant="primary" icon={Upload} busy={uploading} onClick={() => fileInput.current.click()}>
        {uploading && uploadProgress ? `등록 중 ${uploadProgress}` : '파일 추가'}
      </Button>
      <Button icon={FileArchive} disabled={uploading} onClick={() => zipInput.current.click()}>ZIP 추가</Button>
      <Button icon={ClipboardPaste} busy={pasting} disabled={uploading} onClick={pasteFromClipboardButton}>클립보드</Button>
      <Button icon={Link2} busy={fetchingUrl} disabled={uploading} onClick={() => { setUrlText(''); setUrlModal(true); }}>URL 추가</Button>
      <input ref={fileInput} hidden multiple type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,application/zip,.zip" onChange={e => appendFiles(e.target.files, 'file')}/>
      <input ref={zipInput} hidden multiple type="file" accept="application/zip,.zip" onChange={e => appendFiles(e.target.files, 'zip')}/>

      <div className="toolbar-end">
        {items.length > 0 && (
          <Button variant="ghost" onClick={() => setSelectedIds(allSelected ? [] : items.map(i => i.id))}>
            {allSelected ? '선택 해제' : '전체 선택'}
          </Button>
        )}
        {selectedItems.length > 0 ? <>
          <Button variant="primary" icon={Layers} onClick={() => setSendModalItems(selectedItems)}>
            학습 데이터 구성 ({selectedItems.length})
          </Button>
          <Button variant="danger" icon={Trash2} onClick={() => setConfirmDeleteItems(selectedItems)}>삭제</Button>
        </> : items.length > 0 && (
          <Button icon={Layers} onClick={() => setSendModalItems(items)}>전체로 학습 데이터 구성</Button>
        )}
        <button type="button" className="icon-button bordered" aria-label="폴더 이름 변경" data-tooltip="이름 변경" onClick={() => { setFolderName(folder.name); setRenameOpen(true); }}><Pencil size={16}/></button>
        <button type="button" className="icon-button danger bordered" aria-label="폴더 삭제" data-tooltip="폴더 삭제" onClick={() => setConfirmDeleteFolder(true)}><Trash2 size={16}/></button>
      </div>
    </div>

    <div
      className={`image-board${drag ? ' drag-active' : ''}`}
      onDragOver={e => { e.preventDefault(); setDrag(true); }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setDrag(false); }}
      onDrop={e => { e.preventDefault(); setDrag(false); appendFiles(e.dataTransfer.files, 'file'); }}
    >
      {drag && <div className="drop-overlay"><Upload size={34}/><strong>여기에 이미지나 ZIP 파일을 놓아 주세요</strong><span>{folder.name} 폴더에 바로 보관해요</span></div>}

      {items.length > 0 ? <div className="source-grid">
        {items.map(item => {
          const selected = selectedIds.includes(item.id);
          return <article key={item.id} className={`source-card${selected ? ' selected' : ''}`}>
            <div className="source-visual">
              <button type="button" className="source-thumb-btn" onClick={() => setEditingItem(item)} aria-label={`${item.image.name || '소스 이미지'} 편집`}>
                <SourceThumb image={item.image} alt={item.image.name || ''}/>
              </button>
              <button
                type="button"
                className={`source-select${selected ? ' active' : ''}`}
                aria-label={selected ? '선택 해제' : '선택'}
                aria-pressed={selected}
                onClick={() => toggleSelect(item.id)}
              >
                {selected && <Check size={14} strokeWidth={3}/>}
              </button>
              <span className="source-origin">{ORIGIN_LABELS[item.origin] || '파일'}</span>
            </div>
            <div className="source-foot">
              <span className="source-dim">{item.image.width}×{item.image.height}</span>
              <div className="source-foot-actions">
                <button type="button" className="icon-button compact" aria-label="자르기 및 회전 편집" data-tooltip="편집" onClick={() => setEditingItem(item)}><Crop size={15}/></button>
                <button type="button" className="icon-button compact danger" aria-label="이미지 삭제" data-tooltip="삭제" onClick={() => setConfirmDeleteItems([item])}><Trash2 size={15}/></button>
              </div>
            </div>
          </article>;
        })}
      </div> : (
        <Empty icon={Images} title="파일, ZIP, 클립보드(Ctrl+V), URL로 소스 이미지를 등록해 주세요">
          <div className="inline-actions">
            <Button variant="primary" icon={Plus} onClick={() => fileInput.current.click()}>파일 추가</Button>
            <Button icon={FileArchive} onClick={() => zipInput.current.click()}>ZIP 추가</Button>
            <Button icon={ClipboardPaste} onClick={pasteFromClipboardButton}>클립보드 붙여넣기</Button>
            <Button icon={Link2} onClick={() => { setUrlText(''); setUrlModal(true); }}>URL 추가</Button>
          </div>
        </Empty>
      )}
    </div>

    <p className="board-hint">Ctrl+V 클립보드 붙여넣기 · 이미지·ZIP 드래그 앤 드롭 · 클릭해 비율 자르기와 회전 편집</p>

    {editingItem && (
      <SourceImageEditor
        item={editingItem}
        onClose={() => setEditingItem(null)}
        onSaveReplace={handleSaveReplace}
        onSaveCopy={handleSaveCopy}
        notify={notify}
      />
    )}

    <SendToProjectModal
      isOpen={!!sendModalItems}
      onClose={() => setSendModalItems(null)}
      folder={folder}
      items={sendModalItems || []}
      projects={projects}
      onCreateProjectWithSources={onCreateProjectWithSources}
      onAddSourcesToProject={onAddSourcesToProject}
    />

    <Modal isOpen={urlModal} onClose={() => !fetchingUrl && setUrlModal(false)} title="URL에서 소스 이미지 등록" size="md" footer={<>
      <Button disabled={fetchingUrl} onClick={() => setUrlModal(false)}>취소</Button>
      <Button variant="primary" icon={Link2} busy={fetchingUrl} onClick={handleUrlImport}>이미지 가져오기</Button>
    </>}>
      <form onSubmit={handleUrlImport}>
        <Field label="이미지 주소 (URL)" hint="여러 장을 등록할 때는 줄바꿈으로 구분해 입력해 주세요">
          <textarea
            autoFocus
            rows={4}
            placeholder="https://example.com/character-1.png"
            value={urlText}
            onChange={e => setUrlText(e.target.value)}
          />
        </Field>
      </form>
    </Modal>

    <Modal isOpen={renameOpen} onClose={() => !busy && setRenameOpen(false)} title="폴더 이름 변경" size="sm" footer={<>
      <Button disabled={busy} onClick={() => setRenameOpen(false)}>취소</Button>
      <Button variant="primary" busy={busy} onClick={handleRenameFolder}>저장</Button>
    </>}>
      <form onSubmit={handleRenameFolder}>
        <Field label="폴더 이름">
          <input autoFocus maxLength={80} value={folderName} onChange={e => setFolderName(e.target.value)}/>
        </Field>
      </form>
    </Modal>

    <Modal isOpen={!!confirmDeleteItems} onClose={() => !busy && setConfirmDeleteItems(null)} title="소스 이미지 삭제" size="sm" footer={<>
      <Button disabled={busy} onClick={() => setConfirmDeleteItems(null)}>유지하기</Button>
      <Button variant="danger" busy={busy} onClick={confirmRemoveItems}>삭제</Button>
    </>}>
      <p>선택한 {confirmDeleteItems?.length || 0}장의 소스 이미지를 이 폴더에서 삭제해요 · 이미 프로젝트에 등록한 이미지는 유지돼요</p>
    </Modal>

    <Modal isOpen={confirmDeleteFolder} onClose={() => !busy && setConfirmDeleteFolder(false)} title="캐릭터 폴더 삭제" size="sm" footer={<>
      <Button disabled={busy} onClick={() => setConfirmDeleteFolder(false)}>유지하기</Button>
      <Button variant="danger" busy={busy} onClick={handleDeleteCurrentFolder}>폴더 삭제</Button>
    </>}>
      <p>{folder.name} 폴더와 보관된 소스 이미지 {items.length}장을 삭제해요</p>
    </Modal>
  </div>;
}
