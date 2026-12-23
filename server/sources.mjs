// 외부 이미지 URL을 SSRF 방어와 용량/형식 검증을 거쳐 안전하게 내려받는다
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { imageMime } from './db.mjs';

const MAX_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

// 공인 인터넷으로 라우팅되지 않는 IPv4 대역 (IANA 특수 목적 주소)
const PRIVATE_V4 = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
]) PRIVATE_V4.addSubnet(address, prefix, 'ipv4');

// IPv6는 공인 유니캐스트(2000::/3)만 허용하고, 그 안의 IPv4 터널과 문서용 대역은 제외한다
const PUBLIC_V6 = new net.BlockList();
PUBLIC_V6.addSubnet('2000::', 3, 'ipv6');
const EXCLUDED_V6 = new net.BlockList();
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) EXCLUDED_V6.addSubnet(address, prefix, 'ipv6');

// ::ffff:127.0.0.1과 URL 파서가 바꾼 ::ffff:7f00:1을 모두 IPv4로 되돌린다
function mappedIpv4(address) {
  const dotted = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) return dotted[1];
  const hex = address.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!hex) return null;
  const high = parseInt(hex[1], 16), low = parseInt(hex[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

export function isPrivateIp(address) {
  const lower = String(address || '').trim().toLowerCase();
  if (net.isIPv4(lower)) return PRIVATE_V4.check(lower, 'ipv4');
  if (!net.isIPv6(lower)) return true;
  const mapped = mappedIpv4(lower);
  if (mapped) return !net.isIPv4(mapped) || PRIVATE_V4.check(mapped, 'ipv4');
  return !PUBLIC_V6.check(lower, 'ipv6') || EXCLUDED_V6.check(lower, 'ipv6');
}

// 주소를 검사하고, 연결할 때 그대로 쓸 검증된 IP 목록을 함께 돌려준다
async function resolveSafeUrl(rawUrl, lookup) {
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
  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('내부 네트워크 주소에서는 이미지를 불러올 수 없어요');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw new Error('내부 네트워크 주소에서는 이미지를 불러올 수 없어요');
    return { url: parsed, addresses: [{ address: host, family: net.isIP(host) }] };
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
  return { url: parsed, addresses: records.map(r => ({ address: r.address, family: r.family || net.isIP(r.address) })) };
}

export async function assertSafeImageUrl(rawUrl, lookup = dns.lookup) {
  return (await resolveSafeUrl(rawUrl, lookup)).url;
}

// 검사한 IP로만 연결한다. 다시 조회하면 검사 뒤 내부 주소로 바뀐 DNS 응답(rebinding)을 따라갈 수 있다
export function pinnedFetch(href, { signal, headers, addresses }) {
  const url = new URL(href);
  const lookup = (host, options, callback) => {
    const list = options.family ? addresses.filter(entry => entry.family === options.family) : addresses;
    if (!list.length) return callback(new Error('이미지 서버 주소를 찾을 수 없어요'));
    if (options.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  };
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).get(url, { signal, headers: { ...headers, 'Accept-Encoding': 'identity' }, lookup, agent: false }, response => {
      const picked = new Headers();
      for (const name of ['content-type', 'content-length', 'location']) if (response.headers[name]) picked.set(name, response.headers[name]);
      const empty = [204, 205, 304].includes(response.statusCode);
      if (empty) response.resume();
      resolve(new Response(empty ? null : Readable.toWeb(response), { status: response.statusCode, headers: picked }));
    });
    request.on('error', error => reject(error.name === 'AbortError' ? error : new Error('이미지 서버에 연결하지 못했어요')));
  });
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
  let raw = path.posix.basename(parsed.pathname || '');
  try { raw = decodeURIComponent(raw); } catch {}
  const clean = raw.replace(/[^a-zA-Z0-9._\-\uAC00-\uD7A3 ]/g, '').trim().slice(0, 120);
  if (clean && /\.[a-zA-Z0-9]{2,5}$/.test(clean)) return clean;
  return (clean || 'source-image') + (extMap[mime] || '.png');
}

export async function fetchRemoteImage(rawUrl, { fetchImpl = pinnedFetch, lookup = dns.lookup, maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS } = {}) {
  let { url: current, addresses } = await resolveSafeUrl(rawUrl, lookup);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let response;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      response = await fetchImpl(current.href, {
        redirect: 'manual',
        signal: controller.signal,
        addresses,
        headers: {
          'User-Agent': 'PersonaStudio/1.0',
          Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8',
        },
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) throw new Error('이미지 리다이렉트가 너무 많아요');
        await response.body?.cancel().catch(() => {});
        ({ url: current, addresses } = await resolveSafeUrl(new URL(location, current).href, lookup));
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
