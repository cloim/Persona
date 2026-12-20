import React, { useEffect } from 'react';
import { NavLink } from 'react-router-dom';
import { Box, FolderKanban, Images, LoaderCircle, Settings2, Sprout } from 'lucide-react';
import { NAV_ITEMS } from '../lib/steps.mjs';

const ICONS = { FolderKanban, Sprout, Box, Images, Settings2 };

export default function Sidebar({ projectCount, folderCount, running, trainingDetail, open, onClose }) {
  useEffect(() => {
    if (!open) return undefined;
    const key = event => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open, onClose]);

  const primaryItems = NAV_ITEMS.filter(item => item.key !== 'settings');
  const settingsItem = NAV_ITEMS.find(item => item.key === 'settings');

  function metaFor(key) {
    if (key === 'projects') return `${projectCount}개`;
    if (key === 'training') return running ? trainingDetail : '';
    if (key === 'sources') return `${folderCount}개 폴더`;
    return '';
  }

  return <>
    {open && <div className="nav-scrim" onClick={onClose}/>}
    <aside className={`sidebar${open ? ' open' : ''}`}>
      <NavLink to="/projects" className="brand" aria-label="Persona 홈">
        <span className="brand-mark"><img src="/logo-white.svg" alt=""/></span>
        <span className="brand-name">persona</span>
      </NavLink>
      <nav aria-label="주 메뉴" className="step-nav">
        {primaryItems.map(item => {
          const Icon = ICONS[item.icon];
          const meta = metaFor(item.key);
          const isTrainingRunning = item.key === 'training' && running;
          return <NavLink key={item.key} to={item.path} className={({ isActive }) => `step-item${isActive ? ' active' : ''}`}>
            <span className={`step-icon${isTrainingRunning ? ' running' : ''}`}>
              {isTrainingRunning ? <LoaderCircle size={18} className="spin"/> : <Icon size={18}/>}
            </span>
            <span className="step-text">
              <strong>{item.label}</strong>
              {meta && <small>{meta}</small>}
            </span>
          </NavLink>;
        })}
      </nav>
      {settingsItem && <NavLink to={settingsItem.path} className={({ isActive }) => `step-item settings-item${isActive ? ' active' : ''}`}>
        <span className="step-icon"><Settings2 size={18}/></span>
        <span className="step-text"><strong>{settingsItem.label}</strong></span>
      </NavLink>}
    </aside>
  </>;
}

export function BottomTabBar({ running }) {
  return <nav className="tab-bar" aria-label="하단 메뉴">
    {NAV_ITEMS.map(item => {
      const Icon = ICONS[item.icon];
      const isTrainingRunning = item.key === 'training' && running;
      return <NavLink key={item.key} to={item.path} className={({ isActive }) => `tab-item${isActive ? ' active' : ''}`}>
        <span className="tab-icon">
          {isTrainingRunning ? <LoaderCircle size={20} className="spin"/> : <Icon size={20}/>}
          {isTrainingRunning && <i className="tab-dot" aria-label="학습 중"/>}
        </span>
        <span>{item.short}</span>
      </NavLink>;
    })}
  </nav>;
}
