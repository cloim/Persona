import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { newProject, createSlots, captionFor } from './lib/dataset.mjs';
import { imageFromFile, projectImageFromSource } from './lib/storage.mjs';
import { download, validateBackup, importTrainingPackage } from './lib/export.mjs';
import { externalizeImages, imageUrl, inlineImages } from './lib/images.mjs';
import { discardBrowserStorage } from './lib/legacy-storage.mjs';
import { mergeProject, sameProject } from './lib/merge.mjs';
import { newSourceFolder, mergeSourceFolder, sameFolder } from './lib/sources.mjs';
import { Button, Toast } from './components/ui';
import ProjectsPage from './pages/ProjectsPage';
import ErrorBoundary from './components/ErrorBoundary';
import Sidebar, { BottomTabBar } from './components/Sidebar';
import Topbar from './components/Topbar';
import './components/SelectControl/select-control.css';
import './components/Modal/modal.css';
import './styles.css';
import { migrateTraining } from './lib/training.mjs';
import { trainingPercent, uniqueTrigger } from './lib/steps.mjs';
import { api, CLIENT_ID } from './lib/api.mjs';
import { captionImageData } from './lib/captions.mjs';
import { mapLimit } from './lib/pool.mjs';
import useTrainingJob from './hooks/useTrainingJob';

// 첫 화면에 필요 없는 화면과 편집기는 열 때 내려받는다
const ProjectDetailPage = lazy(() => import('./pages/ProjectDetailPage'));
const TrainingPage = lazy(() => import('./pages/TrainingPage'));
const ModelsPage = lazy(() => import('./pages/ModelsPage'));
const SourcesPage = lazy(() => import('./pages/SourcesPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const ShotEditor = lazy(() => import('./components/ShotEditor'));
const SourcePickerModal = lazy(() => import('./components/SourcePickerModal'));
const InstallHelp = lazy(() => import('./components/InstallHelp'));

const initialSettings = {
  provider: 'comfy',
  comfyUrl: 'http://127.0.0.1:8188',
  workflow: '',
  apiBase: 'https://api.openai.com/v1',
  apiModel: 'gpt-image-2',
  apiKey: '',
  captionProvider: 'codex',
  captionFormat: 'natural',
  captionApiBase: 'https://api.openai.com/v1',
  captionModel: '',
  captionApiKey: '',
  autoCaption: false,
};
const SECRET_SETTINGS = ['apiKey', 'captionApiKey'];
const withoutSecrets = value => Object.fromEntries(Object.entries(value).filter(([key]) => !SECRET_SETTINGS.includes(key)));
const byUpdated = list => [...list].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
const upsertById = (list, item) => byUpdated([item, ...list.filter(p => p.id !== item.id)]);
const PROMOTE_LIMIT = 4;
// 주소창에 잘못 입력한 % 표기 때문에 화면 전체가 멈추지 않게 한다
const decodeId = value => { try { return decodeURIComponent(value); } catch { return value; } };

function App() {
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [sourceFolders, setSourceFolders] = useState([]);
  const [settings, setSettings] = useState(initialSettings);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saveState, setSaveState] = useState('saved');
  const [toast, setToast] = useState(null);
  const toastSequence = useRef(0);
  const closeToast = useCallback(() => setToast(null), []);
  const [mobileNav, setMobileNav] = useState(false);
  const [selectedShot, setSelectedShot] = useState(null);
  const [sourcePicker, setSourcePicker] = useState(null);
  const [generation, setGeneration] = useState(null);
  const [captionTask, setCaptionTask] = useState(null);
  const captionAbort = useRef();
  const captionLock = useRef(false);
  const autoAttempted = useRef(new Set());
  const mainScroll = useRef(null);
  const location = useLocation();
  const navigate = useNavigate();

  const projectRef = useRef(project);
  projectRef.current = project;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const foldersRef = useRef(sourceFolders);

  const writeChain = useRef(Promise.resolve());
  const folderWriteChain = useRef(Promise.resolve());
  const saveRevision = useRef(0);
  const synced = useRef(new Map());
  const syncedFolders = useRef(new Map());
  const retryTimer = useRef(null);
  const settingsTimer = useRef(null);
  const settingsDraft = useRef(null);
  // 저장하지 못한 채 다른 프로젝트로 옮긴 편집. 연결되면 flush가 저장한다
  const unsaved = useRef(new Map());
  const [connected, setConnected] = useState(true);

  const notify = useCallback((message, error = false) => setToast({ id: ++toastSequence.current, message, error }), []);
  const { job, cliInfo, refresh: refreshJob, start: startTraining, cancel: cancelTraining } = useTrainingJob(notify, project?.trigger);
  const refreshJobRef = useRef(refreshJob);
  refreshJobRef.current = refreshJob;

  const [installEvent, setInstallEvent] = useState(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [showInstallHelp, setShowInstallHelp] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [installed, setInstalled] = useState(() => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true);

  async function installApp() {
    if (!installEvent) { setShowInstallHelp(true); return; }
    setInstalling(true);
    try {
      await installEvent.prompt();
      const choice = await installEvent.userChoice;
      if (choice.outcome !== 'accepted') setShowInstallHelp(true);
    } catch {
      setShowInstallHelp(true);
    } finally {
      setInstallEvent(null);
      setInstalling(false);
    }
  }

  // 소스 폴더는 항상 최신 목록(foldersRef)에서 고쳐, 연달아 바꿔도 앞의 변경이 사라지지 않게 한다
  function commitFolders(change) {
    foldersRef.current = change(foldersRef.current);
    setSourceFolders(foldersRef.current);
  }

  function applySettings(value) {
    if (value && !settingsDraft.current) setSettings(previous => ({ ...initialSettings, ...value, apiKey: previous.apiKey, captionApiKey: previous.captionApiKey }));
  }

  function applyRemoteProject(remote, revision) {
    const known = synced.current.get(remote.id);
    if (known && known.revision >= revision) return;
    synced.current.set(remote.id, { revision, project: remote, remote: true });
    let migrated = migrateTraining(remote);
    if (known && unsaved.current.has(remote.id)) {
      migrated = mergeProject(known.project, unsaved.current.get(remote.id), remote);
      unsaved.current.set(remote.id, migrated);
    }
    setProjects(previous => upsertById(previous, migrated));
    setProject(previous => {
      if (previous?.id !== remote.id) return previous;
      if (!known || sameProject(known.project, previous)) return migrated;
      return mergeProject(known.project, previous, remote);
    });
  }

  function forgetProject(id) {
    synced.current.delete(id);
    unsaved.current.delete(id);
    setProjects(previous => previous.filter(p => p.id !== id));
    if (projectRef.current?.id === id) {
      const next = [...synced.current.values()].map(entry => migrateTraining(entry.project)).sort((a, b) => b.updatedAt - a.updatedAt)[0] || null;
      setProject(next);
      notify('다른 화면에서 이 프로젝트를 삭제했어요', true);
    }
  }

  function applyRemoteFolder(remote, revision) {
    const known = syncedFolders.current.get(remote.id);
    if (known && known.revision >= revision) return;
    syncedFolders.current.set(remote.id, { revision, folder: remote });
    commitFolders(previous => {
      const local = previous.find(f => f.id === remote.id);
      if (!local || !known || sameFolder(known.folder, local)) return upsertById(previous, remote);
      return upsertById(previous, mergeSourceFolder(known.folder, local, remote));
    });
  }

  function forgetFolder(id) {
    syncedFolders.current.delete(id);
    commitFolders(previous => previous.filter(f => f.id !== id));
  }

  async function syncFromServer() {
    const state = await api('/api/state');
    const ids = new Set(state.projects.map(entry => entry.project.id));
    for (const entry of state.projects) applyRemoteProject(entry.project, entry.revision);
    for (const id of [...synced.current.keys()]) if (!ids.has(id)) forgetProject(id);
    const folderEntries = Array.isArray(state.sourceFolders) ? state.sourceFolders : [];
    const folderIds = new Set(folderEntries.map(entry => entry.folder.id));
    for (const entry of folderEntries) applyRemoteFolder(entry.folder, entry.revision);
    for (const id of [...syncedFolders.current.keys()]) if (!folderIds.has(id)) forgetFolder(id);
    applySettings(state.settings.value);
    return state;
  }

  // base는 이 편집을 시작할 때의 서버 상태다. 순서를 기다리는 동안 다른 화면의 변경을 받았다면 먼저 합친다
  function queueProject(local) {
    const base = synced.current.get(local.id);
    writeChain.current = writeChain.current.catch(() => {}).then(() => persist(local, base));
    return writeChain.current;
  }

  async function persist(local, base = synced.current.get(local.id)) {
    let entry = synced.current.get(local.id);
    let next = entry?.remote && base && entry !== base ? mergeProject(base.project, local, entry.project) : local;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const { revision } = await api(`/api/projects/${encodeURIComponent(local.id)}`, { project: next, revision: entry?.revision ?? 0 }, { method: 'PUT' });
        synced.current.set(local.id, { revision, project: next, remote: next !== local });
        setProjects(previous => upsertById(previous, next));
        if (next !== local) setProject(previous => previous?.id === local.id ? mergeProject(local, previous, next) : previous);
        return next;
      } catch (error) {
        if (error.status === 409 && error.data?.project) {
          next = mergeProject(entry?.project, next, error.data.project);
          entry = { revision: error.data.revision, project: error.data.project };
          entry.remote = true;
          synced.current.set(local.id, entry);
          continue;
        }
        if (error.status === 410) { forgetProject(local.id); return null; }
        throw error;
      }
    }
    throw new Error('다른 화면의 변경과 계속 겹치고 있어요. 잠시 후 다시 시도해 주세요');
  }

  // 실행 시점의 최신 폴더를 저장하므로, 기다리는 동안 쌓인 변경도 함께 나간다
  async function persistFolder(id) {
    const local = foldersRef.current.find(f => f.id === id);
    let entry = syncedFolders.current.get(id);
    if (!local) return null;
    if (entry && sameFolder(entry.folder, local)) return local;
    let next = local;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const { revision } = await api(`/api/sources/${encodeURIComponent(id)}`, { folder: next, revision: entry?.revision ?? 0 }, { method: 'PUT' });
        syncedFolders.current.set(id, { revision, folder: next });
        if (next !== local) commitFolders(previous => {
          const current = previous.find(f => f.id === id);
          return current ? upsertById(previous, current === local ? next : mergeSourceFolder(local, current, next)) : previous;
        });
        return next;
      } catch (error) {
        if (error.status === 409 && error.data?.folder) {
          next = mergeSourceFolder(entry?.folder, next, error.data.folder);
          entry = { revision: error.data.revision, folder: error.data.folder };
          syncedFolders.current.set(id, entry);
          continue;
        }
        if (error.status === 410) { forgetFolder(id); return null; }
        throw error;
      }
    }
    throw new Error('다른 화면의 변경과 계속 겹치고 있어요. 잠시 후 다시 시도해 주세요');
  }

  function queueFolder(id) {
    folderWriteChain.current = folderWriteChain.current.catch(() => {}).then(() => persistFolder(id));
    return folderWriteChain.current;
  }

  const isUnsaved = target => {
    const entry = target && synced.current.get(target.id);
    return Boolean(target) && (!entry || !sameProject(entry.project, target));
  };

  async function flush() {
    for (const [id, draft] of [...unsaved.current]) {
      await queueProject(draft);
      if (unsaved.current.get(id) === draft) unsaved.current.delete(id);
    }
    // 저장하는 동안 이어서 고친 내용까지 저장한다
    let last = null;
    for (let round = 0; round < 5; round++) {
      const current = projectRef.current;
      if (current === last || !isUnsaved(current)) break;
      last = current;
      await queueProject(current);
    }
    await writeChain.current;
    for (const folder of foldersRef.current) {
      const entry = syncedFolders.current.get(folder.id);
      if (entry && !sameFolder(entry.folder, folder)) await queueFolder(folder.id);
    }
    if (settingsDraft.current) await saveSettings();
  }

  function scheduleRetry() {
    if (retryTimer.current) return;
    retryTimer.current = setTimeout(async () => {
      retryTimer.current = null;
      try { await flush(); setSaveState('saved'); } catch { setSaveState('error'); scheduleRetry(); }
    }, 5000);
  }

  // 저장하지 못한 편집을 목록에 남기고 프로젝트를 바꾼다
  function switchProject(next) {
    const current = projectRef.current;
    if (current && current.id !== next?.id && synced.current.has(current.id) && isUnsaved(current)) {
      unsaved.current.set(current.id, current);
      setProjects(previous => upsertById(previous, current));
      scheduleRetry();
    }
    if (next) unsaved.current.delete(next.id);
    setProject(next);
  }

  function rememberCurrent(id) {
    api('/api/state/current-project', { value: id }, { method: 'PUT' }).catch(() => {});
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      discardBrowserStorage().catch(() => {});
      try {
        const state = await api('/api/state');
        if (cancelled) return;
        for (const entry of state.projects) synced.current.set(entry.project.id, { revision: entry.revision, project: entry.project });
        const list = byUpdated(state.projects.map(entry => migrateTraining(entry.project)));
        setProjects(list);
        setProject(list.find(p => p.id === state.currentProject) || list[0] || null);
        const folderEntries = Array.isArray(state.sourceFolders) ? state.sourceFolders : [];
        for (const entry of folderEntries) syncedFolders.current.set(entry.folder.id, { revision: entry.revision, folder: entry.folder });
        commitFolders(() => byUpdated(folderEntries.map(entry => entry.folder)));
        applySettings(state.settings.value);
        setLoaded(true);
      } catch (error) {
        setLoadError(`작업실 서버에서 데이터를 불러오지 못했어요 · ${error.message}`);
      }
    })();
    const install = e => { e.preventDefault(); setInstallEvent(e); };
    const connection = () => setOnline(navigator.onLine);
    const appInstalled = () => { setInstalled(true); setInstallEvent(null); setShowInstallHelp(false); };
    window.addEventListener('beforeinstallprompt', install);
    window.addEventListener('online', connection);
    window.addEventListener('offline', connection);
    window.addEventListener('appinstalled', appInstalled);
    if (import.meta.env.PROD && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    return () => {
      cancelled = true;
      window.removeEventListener('beforeinstallprompt', install);
      window.removeEventListener('online', connection);
      window.removeEventListener('offline', connection);
      window.removeEventListener('appinstalled', appInstalled);
    };
  }, []);

  useEffect(() => {
    if (!loaded) return undefined;
    const events = new EventSource('/api/events');
    let opened = false;
    const resync = () => syncFromServer().then(() => flush()).then(() => setSaveState('saved')).catch(() => {});
    events.onopen = () => {
      setConnected(true);
      if (opened) resync();
      opened = true;
    };
    events.onerror = () => setConnected(false);
    events.onmessage = async message => {
      let event;
      try { event = JSON.parse(message.data); } catch { return; }
      if (event.source === CLIENT_ID) return;
      try {
        if (event.type === 'project') {
          if ((synced.current.get(event.id)?.revision ?? 0) >= event.revision) return;
          const remote = await api(`/api/projects/${encodeURIComponent(event.id)}`);
          applyRemoteProject(remote.project, remote.revision);
        } else if (event.type === 'project-deleted') {
          forgetProject(event.id);
        } else if (event.type === 'source-folder') {
          if ((syncedFolders.current.get(event.id)?.revision ?? 0) >= event.revision) return;
          const remote = await api(`/api/sources/${encodeURIComponent(event.id)}`);
          applyRemoteFolder(remote.folder, remote.revision);
        } else if (event.type === 'source-folder-deleted') {
          forgetFolder(event.id);
        } else if (event.type === 'state' && event.key === 'settings') {
          applySettings((await api('/api/state/settings')).value);
        } else if (event.type === 'training') {
          refreshJobRef.current();
        } else if (event.type === 'resync') {
          resync();
        }
      } catch {}
    };
    return () => events.close();
  }, [loaded]);

  useEffect(() => {
    if (!loaded || !project) return;
    const base = synced.current.get(project.id);
    if (base && sameProject(base.project, project)) return;
    setSaveState('saving');
    const revision = ++saveRevision.current;
    const id = setTimeout(() => {
      queueProject(project).then(() => {
        if (saveRevision.current === revision) setSaveState('saved');
      }).catch(error => {
        if (saveRevision.current === revision) setSaveState('error');
        if (!retryTimer.current) notify(`작업실 서버에 저장하지 못했어요. 연결되면 다시 저장해요 · ${error.message}`, true);
        scheduleRetry();
      });
    }, 450);
    return () => clearTimeout(id);
  }, [project, loaded]);

  useEffect(() => {
    const handler = e => { if (saveState !== 'saved' || generation || captionTask) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [saveState, generation, captionTask]);

  useEffect(() => {
    setMobileNav(false);
    mainScroll.current?.scrollTo(0, 0);
  }, [location.pathname]);

  const selectProjectById = useCallback(async id => {
    if (projectRef.current?.id === id || !projectsRef.current.some(p => p.id === id)) return;
    try { await flush(); } catch {}
    const found = projectsRef.current.find(p => p.id === id);
    if (!found) return;
    switchProject(found);
    rememberCurrent(found.id);
  }, []);

  const updateProject = useCallback(patch => setProject(prev => {
    if (!prev) return prev;
    const changes = typeof patch === 'function' ? patch(prev) : patch;
    if (!changes || !Object.keys(changes).length) return prev;
    const next = { ...prev, ...changes, updatedAt: Date.now() };
    if (next.trigger !== prev.trigger || next.style !== prev.style) {
      next.slots = next.slots.map(s => s.image ? { ...s, reviewed: false, caption: next.trigger !== prev.trigger && s.caption.startsWith(prev.trigger + ',') ? next.trigger + s.caption.slice(prev.trigger.length) : s.caption } : s);
    }
    return next;
  }), []);

  const updateProjectById = useCallback(async (id, patch) => {
    const target = projectsRef.current.find(p => p.id === id);
    if (!target) return null;
    if (projectRef.current?.id === id) {
      updateProject(patch);
      return null;
    }
    const changes = typeof patch === 'function' ? patch(target) : patch;
    const next = { ...target, ...changes, updatedAt: Date.now() };
    // 이어지는 변경이 저장을 기다리지 않고 이 내용 위에 쌓이도록 목록에 먼저 반영한다
    projectsRef.current = upsertById(projectsRef.current, next);
    setProjects(previous => upsertById(previous, next));
    setSaveState('saving');
    try {
      const saved = await queueProject(next);
      setSaveState('saved');
      return saved;
    } catch (error) {
      unsaved.current.set(id, projectsRef.current.find(p => p.id === id) || next);
      setSaveState('error');
      notify(`작업실 서버에 저장하지 못했어요. 연결되면 다시 저장해요 · ${error.message}`, true);
      scheduleRetry();
      return null;
    }
  }, [updateProject, notify]);

  const updateSlot = useCallback((id, patch) => updateProject(prev => ({
    slots: prev.slots.map(s => s.id === id ? { ...s, ...('caption' in patch && !patch.captionSource ? { captionSource: 'manual' } : {}), ...patch } : s),
  })), [updateProject]);

  async function saveSettings() {
    const draft = settingsDraft.current;
    const settle = () => { if (settingsDraft.current === draft) settingsDraft.current = null; };
    try {
      await api('/api/state/settings', { value: withoutSecrets(draft) }, { method: 'PUT' });
      settle();
    } catch (error) {
      // 서버가 거절한 값은 다시 보내도 같으므로, 프로젝트 저장까지 막지 않게 보류하지 않는다
      if (error.status >= 400 && error.status < 500) settle();
      throw error;
    }
  }

  const updateSettings = next => {
    setSettings(next);
    settingsDraft.current = next;
    clearTimeout(settingsTimer.current);
    settingsTimer.current = setTimeout(() => saveSettings().catch(error => {
      notify(`연결 설정을 저장하지 못했어요 · ${error.message}`, true);
      if (!(error.status >= 400 && error.status < 500)) scheduleRetry();
    }), 400);
  };

  // 업로드나 생성을 기다리는 동안 다른 프로젝트를 열어도 시작한 프로젝트에 등록한다
  const registerImage = async (id, fileOrImage, source = 'upload', projectId = projectRef.current?.id) => {
    const image = fileOrImage instanceof File ? await imageFromFile(fileOrImage) : fileOrImage;
    await updateProjectById(projectId, prev => ({
      slots: prev.slots.map(s => s.id === id ? { ...s, image: { ...image, source }, caption: s.caption || captionFor(prev, s), captionSource: 'guide', reviewed: false } : s),
    }));
    return image;
  };

  async function runCaptions(ids, { includeReviewed = false } = {}) {
    if (captionLock.current) return;
    const snapshot = projectRef.current;
    if (!snapshot) return;
    const targets = snapshot.slots.filter(s => ids.includes(s.id) && s.image && (includeReviewed || !s.reviewed));
    if (!targets.length) return notify('AI 캡션을 작성할 등록 이미지를 선택해 주세요');
    captionLock.current = true;
    const abort = new AbortController();
    captionAbort.current = abort;
    let done = 0, failed = 0, skipped = 0;
    let lastError = '';
    setCaptionTask({ done: 0, total: targets.length, slotId: targets[0].id });
    try {
      for (const slot of targets) {
        if (abort.signal.aborted) break;
        setCaptionTask({ done, total: targets.length, slotId: slot.id });
        try {
          const image = await captionImageData(imageUrl(slot.image));
          const result = await api('/api/caption', { settings, image, trigger: snapshot.trigger, style: snapshot.style, format: settings.captionFormat }, { signal: abort.signal });
          const current = projectRef.current, now = current?.slots.find(s => s.id === slot.id);
          if (!current || current.id !== snapshot.id || current.trigger !== snapshot.trigger || now?.image?.hash !== slot.image.hash || now.caption !== slot.caption || now.reviewed !== slot.reviewed) { skipped++; continue; }
          updateProject(prev => prev.id === snapshot.id ? { slots: prev.slots.map(s => s.id === slot.id && s.image?.hash === slot.image.hash && s.caption === slot.caption ? { ...s, caption: result.caption, captionSource: 'ai:' + result.provider, captionAt: new Date().toISOString(), reviewed: false } : s) } : {});
          done++;
        } catch (error) { if (abort.signal.aborted) break; failed++; lastError = error.message; break; }
      }
      notify(abort.signal.aborted ? 'AI 캡션 작성을 중단했어요' : `${done}장의 AI 캡션을 작성했어요${failed ? ` · ${failed}장 확인 필요: ${lastError}` : ''}${skipped ? ` · 수정된 ${skipped}장은 유지했어요` : ''}`, failed > 0);
    } finally { captionLock.current = false; captionAbort.current = null; setCaptionTask(null); }
  }

  useEffect(() => {
    if (!loaded || !project || !settings.autoCaption || captionLock.current) return;
    const target = project.slots.find(s => s.image && !s.reviewed && s.captionSource === 'guide' && !autoAttempted.current.has(`${project.id}:${s.id}:${s.image.hash}`));
    if (target) { autoAttempted.current.add(`${project.id}:${target.id}:${target.image.hash}`); runCaptions([target.id]); }
  }, [loaded, project, settings.autoCaption, captionTask]);

  // 학습 완료 결과를 해당 프로젝트의 LoRA 정보로 연결한다
  useEffect(() => {
    if (!loaded || job.status !== 'completed' || !job.outputFile) return;
    const target = (job.projectId && projectsRef.current.find(p => p.id === job.projectId))
      || (job.trigger && projectsRef.current.find(p => p.trigger === job.trigger))
      || null;
    if (!target || target.lora?.file === job.outputFile) return;
    updateProjectById(target.id, {
      lora: { file: job.outputFile, size: job.outputSize, completedAt: job.completedAt || Date.now(), model: job.modelId },
    });
  }, [job, loaded, updateProjectById]);

  async function importProject(restored) {
    if (generation || captionTask) throw Error('진행 중인 이미지 생성과 캡션 작성을 마친 뒤 불러와 주세요');
    await flush();
    const stored = await externalizeImages(restored);
    await persist(stored);
    switchProject(stored);
    rememberCurrent(stored.id);
    navigate(`/projects/${encodeURIComponent(stored.id)}`);
  }

  async function backupProject(target) {
    try {
      const full = await inlineImages(target);
      download(new Blob([JSON.stringify({ format: 'persona-project-v1', project: full }, null, 2)], { type: 'application/json' }), `${target.trigger || 'character'}-project.json`);
      notify('이미지와 설정을 담은 프로젝트 백업을 내려받았어요');
    } catch (error) { notify(error.message, true); }
  }

  async function importBackup(file) {
    try {
      if (file.size > 400 * 1024 * 1024) throw new Error('백업 파일은 400MB 이내로 선택해 주세요');
      const restored = validateBackup(JSON.parse(await file.text()));
      await importProject(restored);
      notify('프로젝트를 새 사본으로 가져왔어요');
    } catch (error) { notify(error.message, true); }
  }

  async function importPackage(file) {
    try {
      if (file.size > 450 * 1024 * 1024) throw new Error('학습 ZIP은 450MB 이내로 선택해 주세요');
      const result = await importTrainingPackage(await file.arrayBuffer(), imageFromFile);
      await importProject(result.project);
      notify(result.legacy ? '이미지와 캡션을 새 프로젝트로 불러왔어요. 기본 정보와 참조 이미지는 프로젝트에서 보완해 주세요' : '학습 ZIP을 새 프로젝트로 불러왔어요');
    } catch (error) { notify(error.message, true); }
  }

  async function openProject(target) {
    try {
      await flush();
      switchProject(projectsRef.current.find(p => p.id === target.id) || target);
      rememberCurrent(target.id);
      navigate(`/projects/${encodeURIComponent(target.id)}`);
    } catch { notify('현재 프로젝트를 저장한 뒤 열어 주세요', true); }
  }

  async function createProject() {
    try {
      await flush();
      const draft = newProject();
      const next = { ...draft, trigger: uniqueTrigger(projectsRef.current, draft.trigger) };
      await persist(next);
      switchProject(next);
      rememberCurrent(next.id);
      navigate(`/projects/${encodeURIComponent(next.id)}?tab=info`, { state: { focusName: true } });
    } catch { notify('새 프로젝트를 작업실 서버에 저장하지 못했어요', true); }
  }

  async function removeProject(target) {
    try {
      await writeChain.current.catch(() => {});
      await api(`/api/projects/${encodeURIComponent(target.id)}`, undefined, { method: 'DELETE' });
      synced.current.delete(target.id);
      unsaved.current.delete(target.id);
      setProjects(prev => prev.filter(p => p.id !== target.id));
      if (projectRef.current?.id === target.id) {
        const next = projectsRef.current.find(p => p.id !== target.id) || null;
        setProject(next);
        rememberCurrent(next?.id || null);
      }
      notify('선택한 프로젝트를 삭제했어요');
      return true;
    } catch {
      notify('프로젝트를 삭제하지 못했어요. 다시 시도해 주세요', true);
      return false;
    }
  }

  // 소스 보관함 폴더 CRUD
  async function createFolder(name) {
    const folder = newSourceFolder(name);
    setSaveState('saving');
    try {
      commitFolders(previous => upsertById(previous, folder));
      const saved = await queueFolder(folder.id);
      setSaveState('saved');
      notify(`'${folder.name}' 캐릭터 폴더를 만들었어요`);
      return saved;
    } catch (error) {
      commitFolders(previous => previous.filter(f => f.id !== folder.id));
      setSaveState('error');
      notify(error.message, true);
      return null;
    }
  }

  const updateFolder = useCallback(async (id, updater) => {
    const current = foldersRef.current.find(f => f.id === id);
    if (!current) return null;
    commitFolders(previous => upsertById(previous, { ...updater(current), updatedAt: Date.now() }));
    setSaveState('saving');
    try {
      const saved = await queueFolder(id);
      setSaveState('saved');
      return saved;
    } catch (error) {
      setSaveState('error');
      notify(`작업실 서버에 저장하지 못했어요. 연결되면 다시 저장해요 · ${error.message}`, true);
      scheduleRetry();
      return null;
    }
  }, [notify]);

  async function deleteFolder(id) {
    try {
      await folderWriteChain.current.catch(() => {});
      await api(`/api/sources/${encodeURIComponent(id)}`, undefined, { method: 'DELETE' });
      forgetFolder(id);
      notify('캐릭터 폴더를 삭제했어요');
      return true;
    } catch {
      notify('폴더를 삭제하지 못했어요. 다시 시도해 주세요', true);
      return false;
    }
  }

  // 소스 보관함 -> 새 프로젝트 생성
  async function createProjectWithSources({ name, trigger, style, size, setReference, items }) {
    try {
      await flush();
      const promoted = await mapLimit(items.slice(0, size), PROMOTE_LIMIT, item => projectImageFromSource(item.image));
      const next = {
        ...newProject(),
        name,
        trigger,
        style,
        size,
        slots: createSlots(size),
        reference: setReference && promoted[0] ? { ...promoted[0], source: 'library' } : null,
      };
      next.slots = next.slots.map((slot, index) => {
        const img = promoted[index];
        if (!img) return slot;
        return { ...slot, image: { ...img, source: 'library' }, caption: captionFor(next, slot), captionSource: 'guide', reviewed: false };
      });
      await persist(next);
      switchProject(next);
      rememberCurrent(next.id);
      const count = Math.min(promoted.length, next.slots.length);
      notify(`'${name}' 프로젝트에 소스 이미지 ${count}장을 배치했어요`);
      navigate(`/projects/${encodeURIComponent(next.id)}`);
    } catch (error) {
      notify(error.message || '프로젝트를 만들지 못했어요', true);
    }
  }

  // 소스 보관함 -> 기존 프로젝트에 추가
  async function addSourcesToProject({ projectId, assignMode, items }) {
    try {
      await flush();
      const findTarget = () => (projectRef.current?.id === projectId ? projectRef.current : projectsRef.current.find(p => p.id === projectId));
      if (!findTarget()) throw new Error('대상 프로젝트를 찾을 수 없어요');
      const wanted = assignMode === 'reference' ? 1 : findTarget().slots.filter(s => !s.image).length;
      const promoted = await mapLimit(items.slice(0, wanted), PROMOTE_LIMIT, item => projectImageFromSource(item.image));
      // 이미지를 옮기는 동안 바뀐 내용까지 반영한 상태에 추가한다
      const target = findTarget();
      if (!target) throw new Error('대상 프로젝트를 찾을 수 없어요');
      let next;
      let count = 0;
      if (assignMode === 'reference') {
        next = { ...target, reference: { ...promoted[0], source: 'library' }, updatedAt: Date.now() };
        count = 1;
      } else {
        let cursor = 0;
        const slots = target.slots.map(slot => {
          if (slot.image || cursor >= promoted.length) return slot;
          const img = promoted[cursor++];
          count++;
          return { ...slot, image: { ...img, source: 'library' }, caption: slot.caption || captionFor(target, slot), captionSource: 'guide', reviewed: false };
        });
        next = { ...target, slots, updatedAt: Date.now() };
      }
      await persist(next);
      switchProject(next);
      rememberCurrent(next.id);
      notify(assignMode === 'reference'
        ? `'${target.name}'의 참조 이미지를 등록했어요`
        : `'${target.name}'의 빈 슬롯에 ${count}장을 추가했어요`);
      navigate(`/projects/${encodeURIComponent(target.id)}`);
    } catch (error) {
      notify(error.message || '프로젝트에 이미지를 추가하지 못했어요', true);
    }
  }

  // 프로젝트 화면에서 소스 보관함 모달 선택 처리
  async function handleSourcePickerSelect(pickedItems) {
    if (!sourcePicker || !project || !pickedItems.length) return;
    try {
      if (sourcePicker.mode === 'reference') {
        const promoted = await projectImageFromSource(pickedItems[0].image);
        updateProject({ reference: { ...promoted, source: 'library' } });
        notify('소스 보관함에서 참조 이미지를 등록했어요');
      } else if (sourcePicker.mode === 'shot' && sourcePicker.slotId) {
        const promoted = await projectImageFromSource(pickedItems[0].image);
        await registerImage(sourcePicker.slotId, promoted, 'library');
        notify('소스 보관함에서 이미지를 등록했어요');
      } else if (sourcePicker.mode === 'slots') {
        const emptySlots = project.slots.filter(s => !s.image);
        const count = Math.min(pickedItems.length, emptySlots.length);
        const promoted = await mapLimit(pickedItems.slice(0, count), PROMOTE_LIMIT, item => projectImageFromSource(item.image));
        updateProject(prev => {
          let cursor = 0;
          return {
            slots: prev.slots.map(slot => {
              if (slot.image || cursor >= promoted.length) return slot;
              const img = promoted[cursor++];
              return { ...slot, image: { ...img, source: 'library' }, caption: slot.caption || captionFor(prev, slot), captionSource: 'guide', reviewed: false };
            }),
          };
        });
        notify(`소스 보관함에서 ${count}장을 빈 슬롯에 등록했어요`);
      }
    } catch (error) {
      notify(error.message || '소스 이미지를 가져오지 못했어요', true);
    }
  }

  if (!loaded) {
    return <div className="boot">
      <div className="brand-mark"><img src="/logo-white.svg" alt="Persona"/></div>
      <h1>Persona</h1>
      <p>{loadError || '작업실 서버에서 데이터를 불러오고 있어요'}</p>
      {loadError && <Button onClick={() => window.location.reload()}>새로고침</Button>}
    </div>;
  }

  const running = job.status === 'running' || job.status === 'cancelling';
  const runningProject = projects.find(p => p.id === job.projectId) || projects.find(p => job.trigger && p.trigger === job.trigger) || project;
  const trainingDetail = running ? `학습 중 ${trainingPercent(runningProject, job)}%` : '';
  const busy = !!generation || !!captionTask;
  const openShot = (id, tab = 'image') => setSelectedShot({ id, tab });
  const trainingActions = {
    start: async target => {
      try { await flush(); } catch (error) { notify(error.message, true); return false; }
      return startTraining(target);
    },
    cancel: cancelTraining,
    refresh: refreshJob,
  };

  // 상단바 breadcrumb용 활성 리소스 매칭
  const projectMatch = location.pathname.match(/^\/projects\/([^/]+)/);
  const activeRouteProject = projectMatch ? projects.find(p => p.id === decodeId(projectMatch[1])) || (project?.id === decodeId(projectMatch[1]) ? project : null) : null;
  const folderMatch = location.pathname.match(/^\/sources\/([^/]+)/);
  const activeRouteFolder = folderMatch ? sourceFolders.find(f => f.id === decodeId(folderMatch[1])) || null : null;

  const common = {
    project,
    settings,
    updateProject,
    updateSlot,
    updateSettings,
    notify,
    openShot,
    generation,
    setGeneration,
    projectRef,
    registerImage,
    captionTask,
    runCaptions,
    cancelCaptions: () => captionAbort.current?.abort(),
    importProject,
    job,
    cliInfo,
    trainingActions,
  };

  const legacyProjectPath = project ? `/projects/${encodeURIComponent(project.id)}` : '/projects';
  const emptySlotCount = project ? project.slots.filter(s => !s.image).length : 0;

  return <div className="app-shell">
    <Sidebar
      projectCount={projects.length}
      folderCount={sourceFolders.length}
      running={running}
      trainingDetail={trainingDetail}
      open={mobileNav}
      onClose={() => setMobileNav(false)}
    />
    <div className="app-main">
      <Topbar
        activeProject={activeRouteProject}
        activeFolder={activeRouteFolder}
        saveState={saveState}
        online={online && connected}
        onMenu={() => setMobileNav(true)}
        installed={installed}
        installEvent={installEvent}
        installing={installing}
        installApp={installApp}
      />
      <main className="page-scroll" ref={mainScroll}>
        <ErrorBoundary resetKey={location.pathname}><Suspense fallback={<div className="page" role="status"><p className="card-note">화면을 불러오고 있어요</p></div>}><Routes>
          <Route path="/projects" element={
            <ProjectsPage
              projects={projects}
              busy={busy}
              onOpenProject={openProject}
              onCreate={createProject}
              onDelete={removeProject}
              onBackup={backupProject}
              onImportFile={importBackup}
              onImportPackage={importPackage}
            />
          }/>
          <Route path="/projects/:id" element={
            <ProjectDetailPage
              {...common}
              projects={projects}
              onSelectProjectById={selectProjectById}
              onBackup={backupProject}
              onOpenSourcePicker={setSourcePicker}
            />
          }/>
          <Route path="/training" element={
            <TrainingPage
              {...common}
              projects={projects}
              onSelectProjectById={selectProjectById}
            />
          }/>
          <Route path="/models" element={
            <ModelsPage
              projects={projects}
              settings={settings}
              updateProjectById={updateProjectById}
              onModelsChanged={refreshJob}
              notify={notify}
            />
          }/>
          <Route path="/sources" element={
            <SourcesPage
              folders={sourceFolders}
              projects={projects}
              onCreateFolder={createFolder}
              onUpdateFolder={updateFolder}
              onDeleteFolder={deleteFolder}
              onCreateProjectWithSources={createProjectWithSources}
              onAddSourcesToProject={addSourcesToProject}
              notify={notify}
            />
          }/>
          <Route path="/sources/:folderId" element={
            <SourcesPage
              folders={sourceFolders}
              projects={projects}
              onCreateFolder={createFolder}
              onUpdateFolder={updateFolder}
              onDeleteFolder={deleteFolder}
              onCreateProjectWithSources={createProjectWithSources}
              onAddSourcesToProject={addSourcesToProject}
              notify={notify}
            />
          }/>
          <Route path="/settings" element={<SettingsPage {...common}/>}/>
          <Route path="/setup" element={<Navigate to={`${legacyProjectPath}?tab=info`} replace/>}/>
          <Route path="/dataset" element={<Navigate to={legacyProjectPath} replace/>}/>
          <Route path="/captions" element={<Navigate to={`${legacyProjectPath}?tab=captions`} replace/>}/>
          <Route path="/deploy" element={<Navigate to="/models" replace/>}/>
          <Route path="/cloud" element={<Navigate to="/models" replace/>}/>
          <Route path="/connections" element={<Navigate to="/settings" replace/>}/>
          <Route path="/guide" element={<Navigate to="/projects" replace/>}/>
          <Route path="*" element={<Navigate to="/projects" replace/>}/>
        </Routes></Suspense></ErrorBoundary>
      </main>
    </div>
    <BottomTabBar running={running}/>
    {toast && <Toast notification={toast} onClose={closeToast}/>}
    <ErrorBoundary resetKey={selectedShot?.id || ''}><Suspense fallback={null}>
    {selectedShot && project && (
      <ShotEditor
        {...common}
        id={selectedShot.id}
        tab={selectedShot.tab}
        onClose={() => setSelectedShot(null)}
        onPickFromSources={slotId => setSourcePicker({ mode: 'shot', slotId })}
      />
    )}
    {sourcePicker && <SourcePickerModal
      isOpen
      onClose={() => setSourcePicker(null)}
      folders={sourceFolders}
      multiple={sourcePicker?.mode === 'slots'}
      maxSelect={sourcePicker?.mode === 'slots' ? emptySlotCount : 1}
      title={sourcePicker?.mode === 'reference' ? '참조 이미지 선택' : sourcePicker?.mode === 'shot' ? '슬롯 이미지 선택' : '소스 보관함에서 가져오기'}
      confirmLabel={sourcePicker?.mode === 'slots' ? '빈 슬롯에 등록' : '선택한 이미지 적용'}
      onSelect={handleSourcePickerSelect}
    />}
    {showInstallHelp && <InstallHelp onClose={() => setShowInstallHelp(false)} notify={notify}/>}
    </Suspense></ErrorBoundary>
  </div>;
}

// 개발 중 핫 업데이트가 이 파일을 다시 실행해도 루트를 하나만 둔다.
// 루트가 둘이면 이전 코드의 앱이 남아 서버 알림을 받고 따로 저장한다
const root = globalThis.__personaRoot ??= createRoot(document.getElementById('root'));
root.render(<BrowserRouter><ErrorBoundary><App/></ErrorBoundary></BrowserRouter>);
