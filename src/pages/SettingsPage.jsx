import React from 'react';
import GenerationSettings from '../components/GenerationSettings';
import CaptionSettings from '../components/CaptionSettings';

export default function SettingsPage({ settings, updateSettings, notify }) {
  return <div className="page settings-page">
    <section className="card">
      <h2 className="card-title">이미지 생성 연결</h2>
      <GenerationSettings settings={settings} updateSettings={updateSettings} notify={notify}/>
    </section>
    <section className="card">
      <h2 className="card-title">캡션 AI</h2>
      <CaptionSettings settings={settings} updateSettings={updateSettings}/>
    </section>
    <p className="privacy-note">연결 설정과 프로젝트는 작업실 서버의 DB에 저장돼 어느 브라우저에서 접속해도 같은 상태로 보여요 · API 키는 이 탭의 메모리에서만 쓰고 서버와 백업에 저장하지 않아요 · 외부 생성 연결을 실행하면 프롬프트와 선택한 참조 이미지가 해당 서비스로 전송돼요</p>
  </div>;
}
