import React from 'react';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { Button, Empty } from './ui';

// 화면 하나의 오류가 앱 전체를 비우지 않게 한다. 새 버전 배포로 이전 화면 파일이 사라진 경우도 여기서 안내한다
export default class ErrorBoundary extends React.Component {
  state = { error: null };

  static getDerivedStateFromError(error) { return { error }; }

  componentDidUpdate(previous) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const outdated = /dynamically imported module|Importing a module script|preload CSS/i.test(error.message || '');
    return <div className="page">
      <Empty icon={TriangleAlert} title={outdated ? '앱이 새 버전으로 바뀌었어요' : '이 화면을 표시하지 못했어요'}>
        <p>{outdated ? '새로고침하면 최신 화면으로 이어서 작업할 수 있어요' : '새로고침해도 반복되면 서버 로그를 확인해 주세요 · 저장된 데이터는 그대로 있어요'}</p>
        <Button variant="primary" icon={RefreshCw} onClick={() => window.location.reload()}>새로고침</Button>
      </Empty>
    </div>;
  }
}
