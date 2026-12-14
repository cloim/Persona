import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { newProject, readiness, captionFor } from './lib/dataset.mjs';
import { imageFromFile } from './lib/storage.mjs';
import { download, validateBackup, importTrainingPackage } from './lib/export.mjs';
import { externalizeImages, imageUrl, inlineImages } from './lib/images.mjs';
import { discardBrowserStorage } from './lib/legacy-storage.mjs';
import { mergeProject, sameProject } from './lib/merge.mjs';
import { Button, Toast } from './components/ui';
import SetupPage from './pages/SetupPage';
import DatasetPage from './pages/DatasetPage';
import CaptionsPage from './pages/CaptionsPage';
import TrainingPage from './pages/TrainingPage';
import DeployPage from './pages/DeployPage';
import SettingsPage from './pages/SettingsPage';
import ShotEditor from './components/ShotEditor';
import Sidebar, { StepTabBar } from './components/Sidebar';
import Topbar from './components/Topbar';
import ProjectsModal from './components/ProjectsModal';
import InstallHelp from './components/InstallHelp';
import './components/SelectControl/select-control.css';
import './components/Modal/modal.css';
import './styles.css';
import { migrateTraining } from './lib/training.mjs';
import { stepStatus, firstIncompleteStep } from './lib/steps.mjs';
import { api, CLIENT_ID } from './lib/api.mjs';
import { captionImageData } from './lib/captions.mjs';
import useTrainingJob from './hooks/useTrainingJob';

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
const upsertProject = (list, project) => byUpdated([project, ...list.filter(p => p.id !== project.id)]);

function App() {
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [settings, setSettings] = useState(initialSettings);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saveState, setSaveState] = useState('saved');
  const [toast, setToast] = useState(null);
  const toastSequence = useRef(0);
  const closeToast = useCallback(() => setToast(null), []);
  const [showProjects, setShowProjects] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [selectedShot, setSelectedShot] = useState(null);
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
  const writeChain = useRef(Promise.resolve());
  const saveRevision = useRef(0);
  // 서버에서 마지막으로 확인한 프로젝트와 리비전. 병합 기준이다
  const synced = useRef(new Map());
  const retryTimer = useRef(null);
  const settingsTimer = useRef(null);
  const [connected, setConnected] = useState(true);
  // 서버에 프로젝트가 없어 화면에서 만든 기본 프로젝트. 손대기 전에는 저장하지 않는다
  const pristine = useRef(null);
  const draftProject = () => { const draft = newProject(); pristine.current = draft; return draft; };
  const notify = useCallback((message, error = false) => setToast({ id: ++toastSequence.current, message, error }), []);
  const { job, cliInfo, refresh: refreshJob, start: startTraining, cancel: cancelTraining } = useTrainingJob(notify, project?.trigger);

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

  function applySettings(value) {
    if (value) setSettings(previous => ({ ...initialSettings, ...value, apiKey: previous.apiKey, captionApiKey: previous.captionApiKey }));
  }

  // 다른 화면이 바꾼 프로젝트를 반영한다. 아직 저장 전인 이 화면의 수정은 그 위에 다시 얹는다
  function applyRemoteProject(remote, revision) {
    const known = synced.current.get(remote.id);
    if (known && known.revision >= revision) return;
    synced.current.set(remote.id, { revision, project: remote });
    const migrated = migrateTraining(remote);
    setProjects(previous => upsertProject(previous, migrated));
    setProject(previous => {
      if (previous?.id !== remote.id) return previous;
      if (!known || sameProject(known.project, previous)) return migrated;
      return mergeProject(known.project, previous, remote);
    });
  }

  function forgetProject(id) {
    synced.current.delete(id);
    setProjects(previous => previous.filter(p => p.id !== id));
    if (projectRef.current?.id === id) {
      const next = [...synced.current.values()].map(entry => migrateTraining(entry.project)).sort((a, b) => b.updatedAt - a.updatedAt)[0] || draftProject();
      setProject(next);
      notify('다른 화면에서 이 프로젝트를 삭제해 다른 프로젝트를 열었어요', true);
    }
  }

  async function syncFromServer() {
    const state = await api('/api/state');
    const ids = new Set(state.projects.map(entry => entry.project.id));
    for (const entry of state.projects) applyRemoteProject(entry.project, entry.revision);
    for (const id of [...synced.current.keys()]) if (!ids.has(id)) forgetProject(id);
    applySettings(state.settings.value);
    return state;
  }

  // 같은 리비전일 때만 서버에 쓴다. 다른 화면의 변경과 겹치면 합친 뒤 다시 쓴다
  async function persist(local) {
    let entry = synced.current.get(local.id);
    let next = local;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const { revision } = await api(`/api/projects/${encodeURIComponent(local.id)}`, { project: next, revision: entry?.revision ?? 0 }, { method: 'PUT' });
        synced.current.set(local.id, { revision, project: next });
        setProjects(previous => upsertProject(previous, next));
        if (next !== local) setProject(previous => previous?.id === local.id ? mergeProject(local, previous, next) : previous);
        return;
      } catch (error) {
        if (error.status === 409 && error.data?.project) {
          next = mergeProject(entry?.project, next, error.data.project);
          entry = { revision: error.data.revision, project: error.data.project };
          synced.current.set(local.id, entry);
          continue;
        }
        if (error.status === 410) { forgetProject(local.id); return; }
        throw error;
      }
    }
    throw new Error('다른 화면의 변경과 계속 겹치고 있어요. 잠시 후 다시 시도해 주세요');
  }

  // 대기 중인 저장을 바로 실행하고 끝날 때까지 기다린다
  async function flush() {
    const current = projectRef.current;
    const base = current && synced.current.get(current.id);
    if (current && current !== pristine.current && (!base || !sameProject(base.project, current))) writeChain.current = writeChain.current.catch(() => {}).then(() => persist(current));
    await writeChain.current;
  }

  function scheduleRetry() {
    if (retryTimer.current) return;
    retryTimer.current = setTimeout(async () => {
      retryTimer.current = null;
      try { await flush(); setSaveState('saved'); } catch { setSaveState('error'); scheduleRetry(); }
    }, 5000);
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
        setProject(list.find(p => p.id === state.currentProject) || list[0] || draftProject());
        applySettings(state.settings.value);
        setLoaded(true);
      } catch (error) {
        setLoadError(`작업실 서버에서 프로젝트를 불러오지 못했어요 · ${error.message}`);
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

  // 다른 브라우저와 탭의 변경을 서버 알림으로 받는다
  useEffect(() => {
    if (!loaded) return undefined;
    const events = new EventSource('/api/events');
    let opened = false;
    events.onopen = () => {
      setConnected(true);
      if (opened) syncFromServer().then(() => flush()).then(() => setSaveState('saved')).catch(() => {});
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
        } else if (event.type === 'project-deleted') forgetProject(event.id);
        else if (event.type === 'state' && event.key === 'settings') applySettings((await api('/api/state')).settings.value);
      } catch {}
    };
    return () => events.close();
  }, [loaded]);

  useEffect(() => {
    if (!loaded || !project || project === pristine.current) return;
    const base = synced.current.get(project.id);
    if (base && sameProject(base.project, project)) return;
    setSaveState('saving');
    const revision = ++saveRevision.current;
    const id = setTimeout(() => {
      writeChain.current = writeChain.current.catch(() => {}).then(() => persist(project)).then(() => {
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

  const updateProject = patch => setProject(prev => {
    const changes = typeof patch === 'function' ? patch(prev) : patch;
    const next = { ...prev, ...changes, updatedAt: Date.now() };
    if (next.trigger !== prev.trigger || next.style !== prev.style) {
      next.slots = next.slots.map(s => s.image ? { ...s, reviewed: false, caption: next.trigger !== prev.trigger && s.caption.startsWith(prev.trigger + ',') ? next.trigger + s.caption.slice(prev.trigger.length) : s.caption } : s);
    }
    return next;
  });
  const updateSlot = (id, patch) => updateProject(prev => ({ slots: prev.slots.map(s => s.id === id ? { ...s, ...('caption' in patch && !patch.captionSource ? { captionSource: 'manual' } : {}), ...patch } : s) }));
  const updateSettings = next => {
    setSettings(next);
    clearTimeout(settingsTimer.current);
    settingsTimer.current = setTimeout(() => api('/api/state/settings', { value: withoutSecrets(next) }, { method: 'PUT' }).catch(() => notify('연결 설정을 저장하지 못했어요', true)), 400);
  };
  const registerImage = async (id, fileOrImage, source = 'upload') => {
    const image = fileOrImage instanceof File ? await imageFromFile(fileOrImage) : fileOrImage;
    updateProject(prev => ({ slots: prev.slots.map(s => s.id === id ? { ...s, image: { ...image, source }, caption: s.caption || captionFor(prev, s), captionSource: 'guide', reviewed: false } : s) }));
    return image;
  };

  async function runCaptions(ids, { includeReviewed = false } = {}) {
    if (captionLock.current) return;
    const snapshot = projectRef.current;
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
          const current = projectRef.current, now = current.slots.find(s => s.id === slot.id);
          if (current.id !== snapshot.id || current.trigger !== snapshot.trigger || now?.image?.hash !== slot.image.hash || now.caption !== slot.caption || now.reviewed !== slot.reviewed) { skipped++; continue; }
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

  // 학습 완료 결과를 현재 프로젝트의 LoRA 정보로 연결한다
  useEffect(() => {
    if (!loaded || !project) return;
    const owner = job.projectId;
    if (job.status === 'completed' && job.outputFile && (!job.trigger || job.trigger === project.trigger) && (!owner || owner === project.id) && project.lora?.file !== job.outputFile) {
      updateProject({ lora: { file: job.outputFile, size: job.outputSize, completedAt: job.completedAt || Date.now(), model: job.modelId } });
    }
  }, [job, project, loaded]);

  async function importProject(restored) {
    if (generation || captionTask) throw Error('진행 중인 이미지 생성과 캡션 작성을 마친 뒤 불러와 주세요');
    await flush();
    const stored = await externalizeImages(restored);
    await persist(stored);
    setProject(stored);
    rememberCurrent(stored.id);
    setShowProjects(false);
    navigate('/');
  }

  async function backupProject(target) {
    try {
      const project = await inlineImages(target);
      download(new Blob([JSON.stringify({ format: 'persona-project-v1', project }, null, 2)], { type: 'application/json' }), `${target.trigger || 'character'}-project.json`);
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
      notify(result.legacy ? '이미지와 캡션을 새 프로젝트로 불러왔어요. 캐릭터 설명, 스타일과 참조 이미지는 프로젝트 설정에서 보완해 주세요' : '학습 ZIP을 새 프로젝트로 불러왔어요');
    } catch (error) { notify(error.message, true); }
  }

  async function switchProject(target) {
    try {
      await flush();
      setProject(target);
      rememberCurrent(target.id);
      setShowProjects(false);
      navigate('/');
    } catch { notify('현재 프로젝트를 저장한 뒤 전환해 주세요', true); }
  }

  async function createProject() {
    try {
      await flush();
      const next = newProject();
      await persist(next);
      setProject(next);
      rememberCurrent(next.id);
      setShowProjects(false);
      navigate('/setup', { state: { focusName: true } });
    } catch { notify('새 프로젝트를 작업실 서버에 저장하지 못했어요', true); }
  }

  async function removeProject(target) {
    try {
      await writeChain.current.catch(() => {});
      await api(`/api/projects/${encodeURIComponent(target.id)}`, undefined, { method: 'DELETE' });
      synced.current.delete(target.id);
      setProjects(prev => prev.filter(p => p.id !== target.id));
      notify('선택한 프로젝트를 삭제했어요');
      return true;
    } catch {
      notify('프로젝트를 삭제하지 못했어요. 다시 시도해 주세요', true);
      return false;
    }
  }

  if (!loaded) return <div className="boot"><div className="brand-mark"><img src="/logo-white.svg" alt="Persona"/></div><h1>Persona</h1><p>{loadError || '작업실 서버에서 프로젝트를 불러오고 있어요'}</p>{loadError && <Button onClick={() => window.location.reload()}>새로고침</Button>}</div>;

  const status = stepStatus(project, job);
  const running = job.status === 'running' || job.status === 'cancelling';
  const busy = !!generation || !!captionTask;
  const openShot = (id, tab = 'image') => setSelectedShot({ id, tab });
  const trainingActions = { start: async target => { try { await flush(); } catch (error) { notify(error.message, true); return false; } return startTraining(target); }, cancel: cancelTraining, refresh: refreshJob };
  const common = { project, settings, updateProject, updateSlot, updateSettings, notify, openShot, generation, setGeneration, projectRef, registerImage, captionTask, runCaptions, cancelCaptions: () => captionAbort.current?.abort(), importProject, job, cliInfo, trainingActions, status };
  const home = <Navigate to={firstIncompleteStep(status)} replace/>;

  return <div className="app-shell">
    <Sidebar project={project} status={status} running={running} open={mobileNav} onClose={() => setMobileNav(false)} onOpenProjects={() => { setMobileNav(false); setShowProjects(true); }}/>
    <div className="app-main">
      <Topbar project={project} status={status} saveState={saveState} online={online && connected} notify={notify} onMenu={() => setMobileNav(true)} installed={installed} installEvent={installEvent} installing={installing} installApp={installApp}/>
      <main className="page-scroll" ref={mainScroll}>
        <Routes>
          <Route path="/setup" element={<SetupPage {...common}/>}/>
          <Route path="/dataset" element={<DatasetPage {...common}/>}/>
          <Route path="/captions" element={<CaptionsPage {...common}/>}/>
          <Route path="/training" element={<TrainingPage {...common}/>}/>
          <Route path="/deploy" element={<DeployPage {...common}/>}/>
          <Route path="/settings" element={<SettingsPage {...common}/>}/>
          <Route path="/connections" element={<Navigate to="/settings" replace/>}/>
          <Route path="/cloud" element={<Navigate to="/deploy" replace/>}/>
          <Route path="/guide" element={home}/>
          <Route path="*" element={home}/>
        </Routes>
      </main>
    </div>
    <StepTabBar status={status} running={running}/>
    <ProjectsModal isOpen={showProjects} onClose={() => setShowProjects(false)} project={project} projects={projects} busy={busy} onSwitch={switchProject} onCreate={createProject} onDelete={removeProject} onBackup={backupProject} onImportFile={importBackup} onImportPackage={importPackage}/>
    {selectedShot && <ShotEditor {...common} id={selectedShot.id} tab={selectedShot.tab} onClose={() => setSelectedShot(null)}/>}
    {toast && <Toast notification={toast} onClose={closeToast}/>}
    {showInstallHelp && <InstallHelp onClose={() => setShowInstallHelp(false)} notify={notify}/>}
  </div>;
}

// 개발 중 핫 업데이트가 이 파일을 다시 실행해도 루트를 하나만 둔다.
// 루트가 둘이면 이전 코드의 앱이 남아 서버 알림을 받고 따로 저장한다
const root = globalThis.__personaRoot ??= createRoot(document.getElementById('root'));
root.render(<BrowserRouter><App/></BrowserRouter>);
