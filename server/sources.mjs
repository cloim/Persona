// 외부 이미지 URL을 SSRF 방어와 용량/형식 검증을 거쳐 안전하게 내려받는다
import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import { imageMime } from './db.mjs';

const MAX_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateIp(address) {
  const lower = String(address || '').trim().toLowerCase();
  if (!lower) return true;
  if (net.isIPv4(lower)) return isPrivateIpv4(lower);
  if (net.isIPv6(lower)) {
    if (lower === '::' || lower === '::1') return true;
    const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIpv4(mapped[1]);
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
    if (/^fe[89ab]/.test(lower)) return true;
    if (lower.startsWith('ff')) return true;
    return false;
  }
  return true;
}

export async function assertSafeImageUrl(rawUrl, lookup = dns.lookup) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('올바른 이미지 URL을 입력해 주세요');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('http 또는 https 이미지 주소만 불러올 수 있어요');
  }
  if (parsed.username || parsed.password) {
    throw new Error('인증 정보가 포함된 URL은 사용할 수 없어요');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('내부 네트워크 주소에서는 이미지를 불러올 수 없어요');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('내부 네트워크 주소에서는 이미지를 불러올 수 없어요');
    return parsed;
  }
  let records;
  try {
    records = await lookup(host, { all: true });
  } catch {
    throw new Error('이미지 서버 주소를 찾을 수 없어요');
  }
  if (!records?.length || records.some(r => isPrivateIp(r.address))) {
    throw new Error('내부 네트워크 주소에서는 이미지를 불러올 수 없어요');
  }
  return parsed;
}

// 추가 raster 형식(GIF, BMP, AVIF 등)은 브라우저 디코딩이 가능하므로 SVG/HTML만 차단하고 매직바이트를 검증한다
export function detectRasterMime(buffer) {
  const standard = imageMime(buffer);
  if (standard) return standard;
  if (buffer.length > 6 && (buffer.toString('ascii', 0, 6) === 'GIF87a' || buffer.toString('ascii', 0, 6) === 'GIF89a')) return 'image/gif';
  if (buffer.length > 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) return 'image/bmp';
  if (buffer.length > 12 && buffer.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buffer.toString('ascii', 8, 12);
    if (['avif', 'avis', 'mif1'].includes(brand)) return 'image/avif';
  }
  return null;
}

function filenameFromUrl(parsed, mime) {
  const extMap = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/bmp': '.bmp', 'image/avif': '.avif' };
  const raw = decodeURIComponent(path.posix.basename(parsed.pathname || '') || '');
  const clean = raw.replace(/[^a-zA-Z0-9._\-\uAC00-\uD7A3 ]/g, '').trim().slice(0, 120);
  if (clean && /\.[a-zA-Z0-9]{2,5}$/.test(clean)) return clean;
  return (clean || 'source-image') + (extMap[mime] || '.png');
}

export async function fetchRemoteImage(rawUrl, { fetchImpl = fetch, lookup = dns.lookup, maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS } = {}) {
  let current = await assertSafeImageUrl(rawUrl, lookup);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      response = await fetchImpl(current.href, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'PersonaStudio/1.0',
          Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8',
        },
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) throw new Error('이미지 리다이렉트가 너무 많아요');
        current = await assertSafeImageUrl(new URL(location, current).href, lookup);
        continue;
      }
      break;
    }
    if (!response.ok) throw new Error(`이미지를 내려받지 못했어요 (HTTP ${response.status})`);
    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > maxBytes) throw new Error('이미지 한 장은 25MB까지 등록할 수 있어요');

    const reader = response.body?.getReader?.();
    const chunks = [];
    let total = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) {
          controller.abort();
          throw new Error('이미지 한 장은 25MB까지 등록할 수 있어요');
        }
        chunks.push(Buffer.from(value));
      }
    } else {
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.length > maxBytes) throw new Error('이미지 한 장은 25MB까지 등록할 수 있어요');
      chunks.push(buf);
    }
    const buffer = Buffer.concat(chunks);
    const mime = detectRasterMime(buffer);
    if (!mime) throw new Error('지원하는 이미지 형식(PNG, JPG, WebP 등)이 아니에요');
    return { buffer, mime, name: filenameFromUrl(current, mime) };
  } catch (error) {
    if (error.name === 'AbortError') throw new Error('이미지 다운로드 제한 시간을 초과했어요');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
