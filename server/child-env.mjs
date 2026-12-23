// 외부 CLI(modal, codex)에 넘길 환경변수. DB 접속 정보 등 그 도구가 쓰지 않는 비밀값은 제외한다
const PRIVATE = /^(?:DATABASE_URL|PG[A-Z]+|GOOGLE_.*|PERSONAS?_.*)$/i;

export function childEnv(extra = {}, source = process.env) {
  return { ...Object.fromEntries(Object.entries(source).filter(([key]) => !PRIVATE.test(key))), ...extra };
}
