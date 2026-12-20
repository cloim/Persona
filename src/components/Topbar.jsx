import React, { useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { CheckCircle2, ChevronRight, CloudOff, Download, LoaderCircle, Menu, Settings2, TriangleAlert, UserRound } from 'lucide-react';
import { Popover } from './ui';

const ROOT_TITLES = {
  '/projects': '프로젝트',
  '/training': '학습',
  '/models': '모델',
  '/sources': '소스 보관함',
  '/settings': '설정',
};

export default function Topbar({ activeProject, activeFolder, saveState, online, onMenu, installed, installEvent, installing, installApp }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const avatar = useRef(null);
  const [menu, setMenu] = useState(false);

  const isProjectDetail = pathname.startsWith('/projects/') && activeProject;
  const isSourceDetail = pathname.startsWith('/sources/') && activeFolder;
  const rootTitle = ROOT_TITLES[pathname]
    || (pathname.startsWith('/projects') ? '프로젝트'
      : pathname.startsWith('/sources') ? '소스 보관함'
      : '프로젝트');

  const save = saveState === 'saving' ? { icon: <LoaderCircle size={14} className="spin"/>, text: '저장 중' }
    : saveState === 'error' ? { icon: <TriangleAlert size={14}/>, text: '저장 실패' }
    : !online ? { icon: <CloudOff size={14}/>, text: '서버 연결 확인 중' }
    : { icon: <CheckCircle2 size={14}/>, text: '자동 저장됨' };
  const close = () => setMenu(false);

  return <header className="topbar">
    <button type="button" className="icon-button menu-button" aria-label="메뉴 열기" onClick={onMenu}><Menu size={20}/></button>
    <div className="page-heading">
      {isProjectDetail ? <nav className="breadcrumb" aria-label="현재 위치">
        <Link to="/projects" className="breadcrumb-parent">프로젝트</Link>
        <ChevronRight size={16} aria-hidden="true" className="breadcrumb-sep"/>
        <h1 className="breadcrumb-current">{activeProject.name || '이름 없는 프로젝트'}</h1>
      </nav> : isSourceDetail ? <nav className="breadcrumb" aria-label="현재 위치">
        <Link to="/sources" className="breadcrumb-parent">소스 보관함</Link>
        <ChevronRight size={16} aria-hidden="true" className="breadcrumb-sep"/>
        <h1 className="breadcrumb-current">{activeFolder.name}</h1>
      </nav> : <h1>{rootTitle}</h1>}
    </div>
    <div className="topbar-actions">
      <span className={`save-status${saveState === 'error' ? ' error' : ''}`} role="status">{save.icon}<span>{save.text}</span></span>
      <button ref={avatar} type="button" className="avatar" aria-label="작업실 메뉴" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(open => !open)}>
        <UserRound size={18}/>
      </button>
      <Popover anchorRef={avatar} open={menu} onClose={close} label="작업실 메뉴">
        <button type="button" role="menuitem" className="menu-item" onClick={() => { close(); navigate('/settings'); }}><Settings2 size={16}/>연결 설정</button>
        {!installed && <button type="button" role="menuitem" className="menu-item" disabled={installing} onClick={() => { close(); installApp(); }}><Download size={16}/>{installEvent ? '앱으로 설치' : '홈 화면 추가 안내'}</button>}
      </Popover>
    </div>
  </header>;
}
