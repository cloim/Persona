// API 접근 검사, 보안 헤더, 압축, 정적 파일과 오류 응답을 담당하는 공용 미들웨어
import express from 'express';
import compression from 'compression';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

// 개발 모드는 Vite가 인라인 스크립트와 웹소켓을 쓰므로 프레임 차단만 적용한다
export function securityHeaders({ production = true } = {}) {
  const policy = production ? CSP : "frame-ancestors 'none'";
  return (req, res, next) => {
    res.set({
      'Content-Security-Policy': policy,
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    next();
  };
}

// 실시간 알림(SSE)은 버퍼에 머물지 않도록 압축하지 않는다
export function compress() {
  return compression({
    filter: (req, res) => !String(res.getHeader('Content-Type') || '').startsWith('text/event-stream') && compression.filter(req, res),
  });
}

function sameToken(value, token) {
  if (typeof value !== 'string') return false;
  const given = Buffer.from(value), expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export function apiGuard(access, token) {
  return (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!access.hosts.has(req.headers.host)) return res.status(403).json({ error: '허용된 작업실 주소에서 연결해 주세요' });
    if (req.headers.origin && !access.origins.has(req.headers.origin)) return res.status(403).json({ error: '같은 작업실에서 요청해 주세요' });
    // 다른 사이트가 이미지 태그나 링크로 조회 API를 부르는 것도 막는다. 헤더가 없는 도구(curl)는 Host 검사만 적용한다
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return res.status(403).json({ error: '같은 작업실에서 요청해 주세요' });
    if (!['GET', 'HEAD'].includes(req.method) && !sameToken(req.headers['x-persona-token'], token) && !sameToken(req.headers['x-personas-token'], token)) {
      return res.status(403).json({ code: 'csrf', error: '작업실을 새로고침한 뒤 다시 시도해 주세요' });
    }
    next();
  };
}

// 해시가 붙은 자산은 오래 캐시하고, 화면 진입점과 서비스 워커는 매번 새 버전을 확인한다
export function staticApp(dist) {
  const router = express.Router();
  const sendIndex = res => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile('index.html', { root: dist, cacheControl: false });
  };
  // 잘못된 % 표기가 있는 주소도 앱에서 안내하도록 화면을 돌려준다
  router.use((req, res, next) => {
    try { decodeURIComponent(req.path); } catch { return req.method === 'GET' ? sendIndex(res) : res.sendStatus(400); }
    next();
  });
  router.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', index: false }));
  // 이전 버전의 자산 요청에 index.html을 돌려주면 잘못된 내용이 캐시되므로 404로 끝낸다
  router.use('/assets', (req, res) => res.status(404).set('Cache-Control', 'no-store').type('text/plain').send('Not found'));
  router.use(express.static(dist, { index: false, setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));
  router.get('/{*path}', (req, res) => sendIndex(res));
  return router;
}

export function errorHandler(log = console.error) {
  return (error, req, res, next) => {
    log('[API 에러]', error?.message || error);
    if (res.headersSent) return next(error);
    const status = error?.status || error?.statusCode || 500;
    const message = error?.type === 'entity.too.large'
      ? '요청 파일의 총 용량이 너무 큽니다. 사진 크기를 확인해 주세요'
      : status >= 500
        ? '작업실 서버에서 요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요'
        : '요청 형식과 파일 크기를 확인해 주세요';
    res.status(status).json({ error: message });
  };
}
