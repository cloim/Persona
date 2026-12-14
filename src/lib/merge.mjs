// 같은 프로젝트를 여러 화면에서 고쳤을 때 마지막으로 함께 본 버전(base)을 기준으로 합친다.
// 이 화면에서 바꾼 항목은 이 화면의 값을, 바꾸지 않은 항목은 서버 값을 쓴다.
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function mergeFields(base, local, server, skip = []) {
  const result = { ...server };
  for (const key of new Set([...Object.keys(local || {}), ...Object.keys(base || {})])) {
    if (skip.includes(key) || same(local?.[key], base?.[key])) continue;
    if (local && key in local) result[key] = local[key];
    else delete result[key];
  }
  return result;
}

export const sameProject = same;

export function mergeProject(base, local, server) {
  if (!server) return local;
  if (base && same(base, local)) return server;
  if (!base) return { ...local, updatedAt: Math.max(local.updatedAt || 0, server.updatedAt || 0) + 1 };
  const merged = mergeFields(base, local, server, ['slots', 'updatedAt']);
  const ids = list => (list || []).map(slot => slot.id).join('\n');
  const order = ids(local.slots) !== ids(base.slots) ? local.slots : server.slots;
  const find = (list, id) => (list || []).find(slot => slot.id === id);
  merged.slots = order.map(slot => {
    const local_ = find(local.slots, slot.id), server_ = find(server.slots, slot.id), base_ = find(base.slots, slot.id);
    if (!local_ || !server_) return local_ || server_;
    return mergeFields(base_, local_, server_);
  });
  merged.updatedAt = Math.max(local.updatedAt || 0, server.updatedAt || 0, Date.now());
  return merged;
}
