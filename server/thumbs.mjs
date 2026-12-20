// 소스 보관함 목록용 썸네일 디스크 캐시 (SHA-256 해시 단위, 원자적 쓰기)
import path from 'node:path';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { IMAGE_HASH, imageMime } from './db.mjs';

export const MAX_THUMB_BYTES = 1024 * 1024; // 1MB

const EXTS = ['.webp', '.jpg', '.png'];
const MIME_TO_EXT = {
  'image/webp': '.webp',
  'image/jpeg': '.jpg',
  'image/png': '.png',
};

export function createThumbCache(dir) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  function findPath(hash) {
    if (!IMAGE_HASH.test(hash)) return null;
    for (const ext of EXTS) {
      const full = path.join(dir, hash + ext);
      if (existsSync(full)) return full;
    }
    return null;
  }

  return {
    dir,
    get(hash) {
      const full = findPath(hash);
      if (!full) return null;
      try {
        const data = readFileSync(full);
        const mime = imageMime(data);
        if (!mime) return null;
        return { data, mime };
      } catch {
        return null;
      }
    },
    put(hash, buffer) {
      if (!IMAGE_HASH.test(hash)) throw new Error('이미지 해시를 확인해 주세요');
      if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_THUMB_BYTES) {
        throw new Error('썸네일 크기를 확인해 주세요');
      }
      const mime = imageMime(buffer);
      const ext = MIME_TO_EXT[mime];
      if (!ext) throw new Error('PNG, JPG, WebP 썸네일만 저장할 수 있어요');

      if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
      const target = path.join(dir, hash + ext);
      const tmp = path.join(dir, `.${hash}.${process.pid}.${Date.now()}.tmp`);
      writeFileSync(tmp, buffer);
      renameSync(tmp, target);
      for (const other of EXTS) {
        if (other !== ext) rmSync(path.join(dir, hash + other), { force: true });
      }
      return { hash, mime, size: buffer.length };
    },
    remove(hash) {
      if (!IMAGE_HASH.test(hash)) return;
      for (const ext of EXTS) rmSync(path.join(dir, hash + ext), { force: true });
    },
    prune(validHashes) {
      if (!existsSync(dir)) return 0;
      const keep = validHashes instanceof Set ? validHashes : new Set(validHashes || []);
      let removed = 0;
      for (const name of readdirSync(dir)) {
        const match = name.match(/^([a-f0-9]{64})\.(?:webp|jpg|png)$/);
        if (!match) continue;
        if (!keep.has(match[1])) {
          rmSync(path.join(dir, name), { force: true });
          removed++;
        }
      }
      return removed;
    },
  };
}
