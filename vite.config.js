import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 서비스 워커에 빌드 버전과 앱 파일 목록을 넣는다. 파일이 바뀌면 버전도 바뀌어 이전 캐시를 정리한다
function serviceWorker() {
  let outDir, files = [];
  return {
    name: 'persona-service-worker',
    apply: 'build',
    configResolved(config) { outDir = path.resolve(config.root, config.build.outDir); },
    writeBundle(_, bundle) { files = Object.keys(bundle).filter(name => name.startsWith('assets/')).sort().map(name => `/${name}`); },
    closeBundle() {
      const target = path.join(outDir, 'sw.js');
      const source = readFileSync(target, 'utf-8');
      const html = readFileSync(path.join(outDir, 'index.html'), 'utf-8');
      const version = createHash('sha256').update(source).update(html).update(files.join()).digest('hex').slice(0, 12);
      writeFileSync(target, source.replace('__BUILD_ID__', version).replace('/* __PRECACHE__ */', files.map(file => JSON.stringify(file)).join(', ')));
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  build: {
    rollupOptions: {
      output: {
        // 앱을 고쳐도 자주 바뀌지 않는 React는 다시 내려받지 않게 따로 둔다
        manualChunks: id => (/node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id) ? 'react' : undefined),
      },
    },
  },
});
