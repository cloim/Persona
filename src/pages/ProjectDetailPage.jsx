import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowDownToLine, ArrowRight, Check, Download, FolderKanban, MoreHorizontal, Sprout } from 'lucide-react';
import { Button, Empty, Popover } from '../components/ui';
import SetupPage from './SetupPage';
import DatasetPage from './DatasetPage';
import CaptionsPage from './CaptionsPage';
import { readiness } from '../lib/dataset.mjs';
import { stepStatus } from '../lib/steps.mjs';
import { exportDataset, download, safeName } from '../lib/export.mjs';
import { trainingValid } from '../lib/training.mjs';

const TABS = [
  { key: 'info', label: '기본 정보' },
  { key: 'dataset', label: '이미지셋' },
  { key: 'captions', label: '캡셔닝' },
];

export default function ProjectDetailPage({
  projects,
  project,
  onSelectProjectById,
  onBackup,
  onOpenSourcePicker,
  notify,
  ...common
}) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [menu, setMenu] = useState(false);
  const [exporting, setExporting] = useState(false);
  const menuButton = useRef(null);

  const requestedTab = searchParams.get('tab');
  const activeTab = TABS.some(t => t.key === requestedTab) ? requestedTab : 'dataset';

  useEffect(() => {
    if (id && project?.id !== id) {
      onSelectProjectById(id);
    }
  }, [id, project?.id, onSelectProjectById]);

  const exists = projects.some(p => p.id === id) || project?.id === id;
  if (!exists || !project || project.id !== id) {
    return <div className="page">
      <Empty icon={FolderKanban} title="프로젝트를 찾을 수 없어요">
        <Link className="button primary" to="/projects">프로젝트 목록으로</Link>
      </Empty>
    </div>;
  }

  const progress = readiness(project);
  const status = stepStatus(project, common.job);
  const exportReady = progress.ready && trainingValid(project);

  function setTab(key) {
    setSearchParams(key === 'dataset' ? {} : { tab: key }, { replace: true });
  }

  async function handleExportZip() {
    setMenu(false);
    setExporting(true);
    try {
      download(await exportDataset(project), `${safeName(project.trigger)}-dataset.zip`);
      notify('이미지, 캡션과 train.yaml을 담은 데이터셋 ZIP을 내려받았어요');
    } catch (error) {
      notify(error.message, true);
    } finally {
      setExporting(false);
    }
  }

  function tabBadge(key) {
    if (key === 'info') return status.setup.done ? <Check size={14} strokeWidth={2.75}/> : null;
    if (key === 'dataset') return <span className="tab-count">{progress.filled}/{progress.total}</span>;
    if (key === 'captions') return <span className="tab-count">{progress.reviewed}/{progress.total}</span>;
    return null;
  }

  return <div className="page project-detail-page">
    <div className="workspace-bar">
      <div className="workspace-tabs" role="tablist" aria-label="프로젝트 데이터 구성">
        {TABS.map(tab => (
          <button
            key={tab.key}
            id={`project-tab-${tab.key}`}
            type="button"
            role="tab"
            className="workspace-tab"
            aria-selected={activeTab === tab.key}
            onClick={() => setTab(tab.key)}
          >
            <span>{tab.label}</span>
            {tabBadge(tab.key)}
          </button>
        ))}
      </div>
      <div className="toolbar-end">
        <Button
          variant={progress.ready ? 'primary' : 'secondary'}
          icon={Sprout}
          onClick={() => navigate(`/training?project=${encodeURIComponent(project.id)}`)}
        >
          학습 실행<ArrowRight size={15}/>
        </Button>
        <button
          ref={menuButton}
          type="button"
          className="icon-button bordered"
          aria-label="프로젝트 더보기"
          aria-haspopup="menu"
          aria-expanded={menu}
          onClick={() => setMenu(open => !open)}
        >
          <MoreHorizontal size={18}/>
        </button>
        <Popover anchorRef={menuButton} open={menu} onClose={() => setMenu(false)} label="프로젝트 작업">
          <button type="button" role="menuitem" className="menu-item" disabled={!exportReady || exporting} onClick={handleExportZip}>
            <Download size={16}/>데이터셋 ZIP 내보내기
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={() => { setMenu(false); onBackup(project); }}>
            <ArrowDownToLine size={16}/>프로젝트 백업 (.json)
          </button>
        </Popover>
      </div>
    </div>

    <div role="tabpanel" aria-labelledby={`project-tab-${activeTab}`} className="workspace-panel">
      {activeTab === 'info' && (
        <SetupPage
          project={project}
          projects={projects}
          updateProject={common.updateProject}
          notify={notify}
          onPickReferenceFromSources={() => onOpenSourcePicker({ mode: 'reference' })}
        />
      )}
      {activeTab === 'dataset' && (
        <DatasetPage
          project={project}
          updateProject={common.updateProject}
          openShot={common.openShot}
          registerImage={common.registerImage}
          notify={notify}
          generation={common.generation}
          onPickFromSources={() => onOpenSourcePicker({ mode: 'slots' })}
        />
      )}
      {activeTab === 'captions' && (
        <CaptionsPage
          project={project}
          settings={common.settings}
          updateSettings={common.updateSettings}
          updateProject={common.updateProject}
          updateSlot={common.updateSlot}
          openShot={common.openShot}
          notify={notify}
          captionTask={common.captionTask}
          runCaptions={common.runCaptions}
          cancelCaptions={common.cancelCaptions}
          onGoDataset={() => setTab('dataset')}
          onGoTraining={() => navigate(`/training?project=${encodeURIComponent(project.id)}`)}
        />
      )}
    </div>
  </div>;
}
