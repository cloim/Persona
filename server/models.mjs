// ComfyUI loras 폴더에 배포된 LoRA 모델 조회, 미리보기/다운로드 제공 및 삭제
import path from 'node:path';
import { createReadStream, existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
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

function findPreview(dir, base) {
  for (const ext of PREVIEW_EXTS) {
    const candidate = path.join(dir, base + ext);
    if (existsSync(candidate)) return base + ext;
  }
  return null;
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

export function listDeployedModels({ loraDir, projects = [] }) {
  if (!loraDir || !existsSync(loraDir)) return [];
  const entries = [];
  const rootResolved = path.resolve(loraDir);

  function scan(dir) {
    let items;
    try { items = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (item.name.startsWith('.')) continue;
      const fullPath = path.join(dir, item.name);
      if (item.isDirectory()) {
        scan(fullPath);
        continue;
      }
      if (!item.isFile() || !item.name.endsWith('.safetensors')) continue;
      let stat;
      try { stat = statSync(fullPath); } catch { continue; }
      const rel = path.relative(rootResolved, fullPath).replace(/\\/g, '/');
      const dirRel = path.relative(rootResolved, dir).replace(/\\/g, '/');
      const folder = dirRel === '.' ? '' : dirRel;
      const base = item.name.slice(0, -'.safetensors'.length);

      let meta = {};
      try { meta = JSON.parse(readFileSync(path.join(dir, `${base}.metadata.json`), 'utf-8')); } catch {}
      const header = readLoraHeader(fullPath);
      const fromNotes = parseNotesDetails(meta.notes);
      const previewFile = findPreview(dir, base);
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

  scan(rootResolved);
  return entries.sort((a, b) => b.modifiedAt - a.modifiedAt);
}

export function getModelPreviewStream(loraDir, relPath) {
  const resolved = resolveInside(loraDir, relPath);
  if (!resolved || !existsSync(resolved.full)) return null;
  const ext = path.extname(resolved.full).toLowerCase();
  const mime = PREVIEW_MIMES[ext];
  if (!mime) return null;
  const stat = statSync(resolved.full);
  if (!stat.isFile()) return null;
  return { stream: createReadStream(resolved.full), mime, size: stat.size };
}

export function getModelDownloadStream(loraDir, relPath) {
  const resolved = resolveInside(loraDir, relPath);
  if (!resolved || !resolved.full.endsWith('.safetensors') || !existsSync(resolved.full)) return null;
  const stat = statSync(resolved.full);
  if (!stat.isFile()) return null;
  return { stream: createReadStream(resolved.full), size: stat.size, name: path.basename(resolved.full) };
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
