// 순서를 지키면서 최대 limit개씩 동시에 처리한다. 하나라도 실패하면 새 작업을 시작하지 않고 그 오류를 던진다
export async function mapLimit(list, limit, work) {
  const items = [...list];
  const results = new Array(items.length);
  let next = 0, failed = false;
  async function worker() {
    while (next < items.length && !failed) {
      const index = next++;
      try { results[index] = await work(items[index], index); } catch (error) { failed = true; throw error; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
