import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { listDeployedModels, modelPreviewFile, modelFile, deleteDeployedModel } from '../server/models.mjs';

function fakeLora(file, { rank = 8, step = 1000 } = {}) {
  const header = JSON.stringify({
    __metadata__: { training_info: JSON.stringify({ step }) },
    'diffusion_model.blocks.0.attn.wk.lora_A.weight': { dtype: 'BF16', shape: [rank, 64], data_offsets: [0, 16] },
  });
  const size = Buffer.alloc(8);
  size.writeBigUInt64LE(BigInt(Buffer.byteLength(header)));
  writeFileSync(file, Buffer.concat([size, Buffer.from(header), Buffer.alloc(16)]));
}

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('listDeployedModels scans subfolders, reads metadata/header/preview, and matches Persona projects', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'persona-models-'));
  try {
    mkdirSync(path.join(dir, 'Krea2'), { recursive: true });
    mkdirSync(path.join(dir, 'Flux1.D'), { recursive: true });

    fakeLora(path.join(dir, 'Krea2', 'hana_krea2.safetensors'), { rank: 8, step: 1200 });
    writeFileSync(path.join(dir, 'Krea2', 'hana_krea2.png'), PNG);
    writeFileSync(path.join(dir, 'Krea2', 'hana_krea2.metadata.json'), JSON.stringify({
      model_name: '하나',
      base_model: 'Krea 2',
      notes: '하나 Character LoRA for Krea 2 (bfloat16, Rank 8, 1200 steps)',
      civitai: { trainedWords: ['hana_char'] },
    }));

    fakeLora(path.join(dir, 'Flux1.D', 'external_style.safetensors'), { rank: 16, step: 500 });

    const projects = [{
      id: 'proj-1',
      name: '하나',
      trigger: 'hana_char',
      model: 'krea2',
      lora: { file: 'hana_krea2.safetensors' },
      reference: { hash: 'a'.repeat(64) },
    }];

    const list = await listDeployedModels({ loraDir: dir, projects });
    assert.equal(list.length, 2);

    const hana = list.find(m => m.name === 'hana_krea2.safetensors');
    assert.equal(hana.folder, 'Krea2');
    assert.equal(hana.title, '하나');
    assert.equal(hana.baseModel, 'Krea 2');
    assert.equal(hana.trigger, 'hana_char');
    assert.equal(hana.rank, 8);
    assert.equal(hana.steps, 1200);
    assert.equal(hana.hasPreview, true);
    assert.equal(hana.previewPath, 'Krea2/hana_krea2.png');
    assert.equal(hana.isPersona, true);
    assert.equal(hana.projectId, 'proj-1');

    const ext = list.find(m => m.name === 'external_style.safetensors');
    assert.equal(ext.folder, 'Flux1.D');
    assert.equal(ext.baseModel, 'Flux.1 D');
    assert.equal(ext.isPersona, false);
    assert.equal(ext.rank, 16);

    const preview = modelPreviewFile(dir, 'Krea2/hana_krea2.png');
    assert.equal(preview.mime, 'image/png');
    assert.equal(modelFile(dir, 'Krea2/hana_krea2.safetensors').name, 'hana_krea2.safetensors');
    assert.equal(modelPreviewFile(dir, 'Krea2/hana_krea2.metadata.json'), null);
    assert.equal(modelPreviewFile(dir, '../secret.png'), null);
    assert.equal(modelFile(dir, '../secret.safetensors'), null);
    assert.equal(modelFile(dir, 'Krea2'), null);

    // 메타데이터를 바꾸면 캐시된 목록도 새 값을 보여준다
    writeFileSync(path.join(dir, 'Krea2', 'hana_krea2.metadata.json'), JSON.stringify({ model_name: '하나 v2 이름 변경' }));
    assert.equal((await listDeployedModels({ loraDir: dir, projects })).find(m => m.name === 'hana_krea2.safetensors').title, '하나 v2 이름 변경');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('deleteDeployedModel removes safetensors with sibling metadata and preview while blocking traversal', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'persona-models-del-'));
  try {
    mkdirSync(path.join(dir, 'Krea2'), { recursive: true });
    fakeLora(path.join(dir, 'Krea2', 'demo.safetensors'));
    writeFileSync(path.join(dir, 'Krea2', 'demo.metadata.json'), '{}');
    writeFileSync(path.join(dir, 'Krea2', 'demo.png'), PNG);

    assert.throws(() => deleteDeployedModel(dir, '../outside.safetensors'), /경로/);
    assert.throws(() => deleteDeployedModel(dir, 'Krea2/demo.png'), /경로/);

    const res = deleteDeployedModel(dir, 'Krea2/demo.safetensors');
    assert.equal(res.deleted, true);
    assert.ok(!existsSync(path.join(dir, 'Krea2', 'demo.safetensors')));
    assert.ok(!existsSync(path.join(dir, 'Krea2', 'demo.metadata.json')));
    assert.ok(!existsSync(path.join(dir, 'Krea2', 'demo.png')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
