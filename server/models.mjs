// ComfyUI loras 폴더에 배포된 LoRA 모델 조회, 미리보기/다운로드 제공 및 삭제
import path from 'node:path';
import { existsSync, rmSync, statSync } from 'node:fs';
import { readdir, readFile, stat as statFile } from 'node:fs/promises';
import { LORA_TARGETS, readLoraHeader } from './deploy.mjs';

const PREVIEW_EXTS = ['.webp', '.preview.webp', '.preview.png', '.preview.jpeg', '.preview.jpg', '.png', '.jpeg', '.jpg'];
const PREVIEW_MIMES = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

const FOLDER_TO_MODEL = Object.fromEntries(
  Object.entries(LORA_TARGETS).map(([id, info]) => [info.folder.toLowerCase(), { id, baseModel: info.baseModel }])
);

function resolveInside(rootDir, relPath) {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.split('/').some(part => !part || part === '.' || part === '..')) return null;
  const resolvedRoot = path.resolve(rootDir);
  const full = path.resolve(resolvedRoot, clean);
  if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) return null;
  return { full, rel: clean };
}

// 파일이 그대로면 safetensors 헤더와 메타데이터를 다시 읽지 않는다
const detailCache = new Map();
async function readDetails(file, info, metaPath) {
  const metaInfo = await statFile(metaPath).catch(() => null);
  const version = `${info.size}:${info.mtimeMs}:${metaInfo?.size ?? ''}:${metaInfo?.mtimeMs ?? ''}`;
  const cached = detailCache.get(file);
  if (cached?.version === version) return cached;
  let meta = {}, header = {};
  if (metaInfo) try { meta = JSON.parse(await readFile(metaPath, 'utf-8')) || {}; } catch {}
  try { header = readLoraHeader(file); } catch {}
  const details = { version, meta, header };
  detailCache.set(file, details);
  return details;
}

function parseNotesDetails(notes) {
  const text = String(notes || '');
  const rankMatch = text.match(/Rank\s+(\d+)/i);
  const stepMatch = text.match(/(\d+)\s+steps/i);
  return {
    rank: rankMatch ? Number(rankMatch[1]) : null,
    steps: stepMatch ? Number(stepMatch[1]) : null,
  };
}

export async function listDeployedModels({ loraDir, projects = [] }) {
  if (!loraDir || !existsSync(loraDir)) return [];
  const entries = [];
  const rootResolved = path.resolve(loraDir);

  const seen = new Set();
  async function scan(dir) {
    let items;
    try { items = await readdir(dir, { withFileTypes: true }); } catch { return; }
    const names = new Set(items.map(item => item.name));
    for (const item of items) {
      if (item.name.startsWith('.')) continue;
      const fullPath = path.join(dir, item.name);
      if (item.isDirectory()) {
        await scan(fullPath);
        continue;
      }
      if (!item.isFile() || !item.name.endsWith('.safetensors')) continue;
      let stat;
      try { stat = await statFile(fullPath); } catch { continue; }
      const rel = path.relative(rootResolved, fullPath).replace(/\\/g, '/');
      const dirRel = path.relative(rootResolved, dir).replace(/\\/g, '/');
      const folder = dirRel === '.' ? '' : dirRel;
      const base = item.name.slice(0, -'.safetensors'.length);

      seen.add(fullPath);
      const { meta, header } = await readDetails(fullPath, stat, path.join(dir, `${base}.metadata.json`));
      const fromNotes = parseNotesDetails(meta.notes);
      const previewExt = PREVIEW_EXTS.find(ext => names.has(base + ext));
      const previewFile = previewExt ? base + previewExt : null;
      const previewPath = previewFile ? (folder ? `${folder}/${previewFile}` : previewFile) : null;

      const matchedProject = projects.find(p => p?.lora?.file === item.name)
        || projects.find(p => p?.trigger && meta.civitai?.trainedWords?.includes(p.trigger) && p?.lora?.file)
        || null;

      const folderGuess = FOLDER_TO_MODEL[folder.split('/')[0]?.toLowerCase() || ''];
      const trigger = (Array.isArray(meta.civitai?.trainedWords) && meta.civitai.trainedWords[0])
        || matchedProject?.trigger
        || '';

      entries.push({
        id: rel,
        path: rel,
        name: item.name,
        folder,
        title: String(meta.model_name || matchedProject?.name || base).trim(),
        baseModel: meta.base_model || (matchedProject?.model && LORA_TARGETS[matchedProject.model]?.baseModel) || folderGuess?.baseModel || '',
        modelId: matchedProject?.model || folderGuess?.id || null,
        trigger,
        size: stat.size,
        modifiedAt: Math.round(stat.mtimeMs),
        rank: header.rank || fromNotes.rank || (matchedProject?.training?.rank ? Number(matchedProject.training.rank) : null),
        dtype: header.dtype || null,
        steps: header.step || fromNotes.steps || (matchedProject?.training?.steps ? Number(matchedProject.training.steps) : null),
        notes: typeof meta.notes === 'string' ? meta.notes : '',
        description: typeof meta.modelDescription === 'string' ? meta.modelDescription : '',
        tags: Array.isArray(meta.tags) ? meta.tags.filter(t => typeof t === 'string') : [],
        hasPreview: Boolean(previewPath),
        previewPath,
        projectId: matchedProject?.id || null,
        projectName: matchedProject?.name || null,
        projectReferenceHash: matchedProject?.reference?.hash || null,
        isPersona: Boolean(matchedProject || (typeof meta.notes === 'string' && meta.notes.includes('Character LoRA for'))),
      });
    }
  }

  await scan(rootResolved);
  for (const file of detailCache.keys()) if (file.startsWith(rootResolved + path.sep) && !seen.has(file)) detailCache.delete(file);
  return entries.sort((a, b) => b.modifiedAt - a.modifiedAt);
}

const isFile = full => { try { return statSync(full).isFile(); } catch { return false; } };

export function modelPreviewFile(loraDir, relPath) {
  const resolved = resolveInside(loraDir, relPath);
  const mime = resolved && PREVIEW_MIMES[path.extname(resolved.full).toLowerCase()];
  return mime && isFile(resolved.full) ? { path: resolved.full, mime } : null;
}

export function modelFile(loraDir, relPath) {
  const resolved = resolveInside(loraDir, relPath);
  if (!resolved?.full.endsWith('.safetensors') || !isFile(resolved.full)) return null;
  return { path: resolved.full, name: path.basename(resolved.full) };
}

export function deleteDeployedModel(loraDir, relPath) {
  const resolved = resolveInside(loraDir, relPath);
  if (!resolved || !resolved.full.endsWith('.safetensors')) {
    throw new Error('삭제할 모델 경로를 확인해 주세요');
  }
  if (!existsSync(resolved.full)) {
    throw new Error('모델 파일을 찾을 수 없어요');
  }
  const dir = path.dirname(resolved.full);
  const name = path.basename(resolved.full);
  const base = name.slice(0, -'.safetensors'.length);
  rmSync(resolved.full, { force: true });
  rmSync(path.join(dir, `${base}.metadata.json`), { force: true });
  for (const ext of PREVIEW_EXTS) {
    rmSync(path.join(dir, base + ext), { force: true });
  }
  return { deleted: true, name, path: resolved.rel };
}
