import { defaultTraining } from './training.mjs';

export const DEFAULT_SIZE = 32;

export const PRESETS = [
  { value: 12, label: '12장 · 빠른 실험', description: '핵심 각도와 반신·전신을 빠르게 확인해요', counts: [5, 4, 3] },
  { value: 15, label: '15장 · 클로즈업 전체', description: '얼굴 5방향 × 상하 3각도 모든 조합에 집중해요', counts: [15, 0, 0] },
  { value: 24, label: '24장 · 균형 구성', description: '클로즈업과 반신, 전신을 균형 있게 담아요', counts: [10, 8, 6] },
  { value: 32, label: '32장 · 기본 구성 (권장)', description: '클로즈업 15각도 전 조합에 다양한 표정·의상의 반신과 전신을 담아요', counts: [15, 9, 8] },
  { value: 48, label: '48장 · 풍부한 데이터', description: '조명과 각도 변주를 더해 세밀하게 구성해요', counts: [20, 16, 12] },
];

export const GROUPS = [
  { key: 'portrait', label: '클로즈업', color: '#b6cdb8', tag: '클로즈업', en: 'close-up portrait' },
  { key: 'half', label: '반신', color: '#e2bd99', tag: '반신', en: 'upper body' },
  { key: 'body', label: '전신', color: '#b6c5dc', tag: '전신', en: 'full body' },
];

const LEGACY_GROUPS = [
  { key: 'expression', label: '표정과 감정', color: '#e2bd99', tag: '표정', en: 'upper body' },
  { key: 'variation', label: '의상과 배경', color: '#c9bad6', tag: '변화', en: 'medium shot' },
];

export const VALID_GROUPS = [...GROUPS, ...LEGACY_GROUPS].map(g => g.key);
export const VALID_SIZES = [12, 15, 24, 32, 36, 48];

export function groupInfo(key) {
  return GROUPS.find(g => g.key === key) || LEGACY_GROUPS.find(g => g.key === key) || GROUPS[0];
}

const LIGHTS = [
  'soft diffused studio lighting, simple off-white background',
  'soft natural daylight, pale neutral gray background',
  'gentle warm indoor light, clean light beige background',
];

// [title, view, expression, outfit, tip]
const recipes = {
  portrait: [
    ['정면', 'front view, level head', 'neutral expression', 'wearing a plain white crew-neck t-shirt', '정면 무표정 기준 · 화이트 티셔츠'],
    ['왼쪽 45°', 'left 45-degree three-quarter view, level head', 'gentle smile', 'wearing a light beige knit sweater', '왼쪽 45° 부드러운 미소 · 베이지 니트'],
    ['오른쪽 45°', 'right 45-degree three-quarter view, level head', 'calm relaxed expression', 'wearing a crisp light blue collared shirt', '오른쪽 45° 편안한 표정 · 라이트블루 셔츠'],
    ['왼쪽 90° 측면', 'left 90-degree side profile, level head', 'focused serious expression', 'wearing a charcoal turtleneck sweater', '왼쪽 90° 측면 진지한 인상 · 차콜 터틀넥'],
    ['오른쪽 90° 측면', 'right 90-degree side profile, level head', 'subtle warm smile', 'wearing a navy pullover hoodie', '오른쪽 90° 측면 옅은 미소 · 네이비 후디'],
    ['정면 · 15° 들기', 'front view, head tilted 15 degrees up', 'confident subtle smile', 'wearing a black tailored blazer over a white tee', '정면 15° 고개 들기, 자신감 있는 미소 · 블랙 블레이저'],
    ['왼쪽 45° · 15° 들기', 'left 45-degree three-quarter view, head tilted 15 degrees up', 'curious bright expression', 'wearing a washed denim jacket over a gray shirt', '왼쪽 45° 15° 고개 들기, 호기심 어린 표정 · 데님 재킷'],
    ['오른쪽 45° · 15° 들기', 'right 45-degree three-quarter view, head tilted 15 degrees up', 'cheerful open smile', 'wearing an oatmeal knit cardigan over a plain tee', '오른쪽 45° 15° 고개 들기, 환한 웃음 · 오트밀 가디건'],
    ['왼쪽 90° · 15° 들기', 'left 90-degree side profile, head tilted 15 degrees up', 'thoughtful serene expression', 'wearing an olive collared overshirt', '왼쪽 90° 15° 고개 들기, 사색하는 표정 · 올리브 오버셔츠'],
    ['오른쪽 90° · 15° 들기', 'right 90-degree side profile, head tilted 15 degrees up', 'peaceful gentle expression', 'wearing a cream linen shirt', '오른쪽 90° 15° 고개 들기, 평온한 표정 · 크림 린넨 셔츠'],
    ['정면 · 15° 숙이기', 'front view, head tilted 15 degrees down', 'playful slight smirk, eyes looking up', 'wearing a burgundy crewneck sweatshirt', '정면 15° 고개 숙이기, 장난스러운 미소 · 버건디 맨투맨'],
    ['왼쪽 45° · 15° 숙이기', 'left 45-degree three-quarter view, head tilted 15 degrees down', 'shy soft smile', 'wearing a pastel striped cotton shirt', '왼쪽 45° 15° 고개 숙이기, 수줍은 미소 · 스트라이프 셔츠'],
    ['오른쪽 45° · 15° 숙이기', 'right 45-degree three-quarter view, head tilted 15 degrees down', 'mildly surprised expression', 'wearing a tan trench coat collar over a dark knit', '오른쪽 45° 15° 고개 숙이기, 살짝 놀란 표정 · 탄 트렌치코트'],
    ['왼쪽 90° · 15° 숙이기', 'left 90-degree side profile, head tilted 15 degrees down', 'quiet contemplative expression', 'wearing a heather gray zip-up hoodie', '왼쪽 90° 15° 고개 숙이기, 차분히 집중한 옆선 · 그레이 집업'],
    ['오른쪽 90° · 15° 숙이기', 'right 90-degree side profile, head tilted 15 degrees down', 'calm composed expression', 'wearing a dark green knit polo shirt', '오른쪽 90° 15° 고개 숙이기, 담담한 옆모습 · 다크그린 폴로 니트'],
  ],
  half: [
    ['반신 · 정면', 'front view, relaxed posture', 'warm friendly smile', 'wearing a crisp white oxford shirt with rolled-up sleeves', '정면 상체 비율과 따뜻한 미소 · 화이트 옥스포드 셔츠'],
    ['반신 · 왼쪽 45°', 'left 45-degree three-quarter view', 'gentle calm smile', 'wearing a camel knit cardigan over a plain ivory tee', '왼쪽 45° 상체 라인과 부드러운 미소 · 카멜 가디건'],
    ['반신 · 오른쪽 45°', 'right 45-degree three-quarter view', 'neutral composed expression', 'wearing a tailored navy blazer over a white crew-neck top', '오른쪽 45° 상체 균형과 차분한 표정 · 네이비 블레이저'],
    ['반신 · 왼쪽 90° 측면', 'left 90-degree side profile', 'thoughtful quiet expression', 'wearing a dark charcoal wool turtleneck sweater', '왼쪽 90° 측면 목·어깨·등 실루엣 · 차콜 울 터틀넥'],
    ['반신 · 오른쪽 90° 측면', 'right 90-degree side profile', 'soft relaxed smile', 'wearing an indigo denim jacket over a striped cotton shirt', '오른쪽 90° 측면 상체 비율과 미소 · 인디고 데님 재킷'],
    ['반신 · 뒤돌아보기', 'back three-quarter view, looking over shoulder', 'slight intriguing smile', 'wearing an olive utility field jacket', '뒷머리와 어깨 너머 시선 연결 · 올리브 필드 재킷'],
    ['반신 · 활짝 웃기', 'front view, shoulders slightly angled', 'bright laughing smile', 'wearing a warm mustard crewneck sweatshirt', '입을 열고 환하게 웃는 표정 · 머스타드 맨투맨'],
    ['반신 · 진지한 표정', 'left 45-degree three-quarter view, arms loosely crossed', 'serious determined expression', 'wearing a black leather bomber jacket over a gray tee', '진지한 눈빛과 팔짱 낀 상체 포즈 · 블랙 보머 재킷'],
    ['반신 · 손 제스처', 'right 45-degree three-quarter view, one hand lightly near chin', 'playful curious smile', 'wearing a light sage linen shirt with open collar', '손 디테일과 호기심 어린 표정 · 세이지 린넨 셔츠'],
  ],
  body: [
    ['전신 · 정면', 'front view, standing naturally', 'neutral relaxed expression', 'wearing a plain white t-shirt, straight blue jeans, and clean white sneakers', '머리부터 발끝까지 정면 등신 비율 기준 · 티셔츠와 데님'],
    ['전신 · 왼쪽 45°', 'left 45-degree three-quarter view, standing naturally', 'gentle warm smile', 'wearing a beige trench coat over a dark knit, charcoal trousers, and loafers', '왼쪽 45° 전신 실루엣과 미소 · 베이지 트렌치코트'],
    ['전신 · 오른쪽 45°', 'right 45-degree three-quarter view, standing naturally', 'confident calm expression', 'wearing a dark gray tailored blazer, white shirt, black slacks, and dress shoes', '오른쪽 45° 전신 균형과 단정한 인상 · 포멀 블레이저'],
    ['전신 · 왼쪽 90° 측면', 'left 90-degree side profile, standing', 'calm focused expression', 'wearing a relaxed gray hoodie, black joggers, and athletic sneakers', '왼쪽 90° 측면 신체 두께와 자세 비율 · 그레이 후디와 조거팬츠'],
    ['전신 · 오른쪽 90° 측면', 'right 90-degree side profile, standing', 'subtle pleasant smile', 'wearing a navy knit sweater, khaki chino pants, and brown boots', '오른쪽 90° 측면 전신 라인과 균형 · 네이비 니트와 치노'],
    ['전신 · 뒷모습', 'back view, standing', 'looking slightly away', 'wearing a forest green utility parka, dark denim jeans, and casual boots', '뒷머리·등·하체 후면 실루엣 전체 · 포레스트 그린 파카'],
    ['전신 · 걷는 모습', 'three-quarter view, walking naturally', 'cheerful bright smile', 'wearing a striped long-sleeve top, light denim overshirt, beige chinos, and canvas shoes', '팔·다리가 교차하는 자연스러운 보행 포즈 · 데님 오버셔츠 레이어드'],
    ['전신 · 앉은 모습', 'three-quarter view, sitting comfortably on a simple wooden stool', 'relaxed thoughtful smile', 'wearing a brown corduroy jacket over a cream tee, dark trousers, and minimalist sneakers', '무릎·골반 관절과 앉은 자세 비율 · 브라운 코듀로이 재킷'],
  ],
};

export function createSlots(size = DEFAULT_SIZE) {
  const preset = PRESETS.find(p => p.value === Number(size)) || PRESETS.find(p => p.value === DEFAULT_SIZE);
  return GROUPS.flatMap((g, gi) => Array.from({ length: preset.counts[gi] }, (_, i) => {
    const r = recipes[g.key][i % recipes[g.key].length];
    const cycle = Math.floor(i / recipes[g.key].length);
    const light = LIGHTS[(i + cycle) % LIGHTS.length];
    return {
      id: `${g.key}-${i}`,
      group: g.key,
      title: r[0] + (cycle ? ` ${cycle + 1}` : ''),
      view: r[1],
      expression: r[2],
      outfit: r[3],
      tip: r[4],
      light,
      image: null,
      caption: '',
      prompt: '',
      reviewed: false,
    };
  }));
}

export function newProject() {
  return {
    id: crypto.randomUUID(),
    name: '나의 첫 캐릭터',
    trigger: 'my_persona',
    identity: '',
    style: 'illustration',
    model: 'flux1dev',
    size: DEFAULT_SIZE,
    reference: null,
    slots: createSlots(DEFAULT_SIZE),
    training: defaultTraining(),
    updatedAt: Date.now(),
  };
}

export function captionFor(project, slot) {
  const group = groupInfo(slot.group);
  return [
    project.trigger,
    project.style === 'photo' ? 'photo' : project.style === 'anime' ? 'anime illustration' : 'illustration',
    group.en,
    slot.view,
    slot.expression,
    slot.outfit,
    slot.light,
  ].filter(Boolean).join(', ');
}

export function promptFor(project, slot) {
  const group = groupInfo(slot.group);
  const outfitLine = slot.outfit ? `\nOutfit: ${slot.outfit}.` : '';
  return `Create one high-quality ${project.style === 'photo' ? 'photograph' : project.style === 'anime' ? 'anime illustration' : 'character illustration'} for a character LoRA training dataset.\nCharacter identity: ${project.identity || 'Use the attached reference character and preserve its identity exactly'}.\nComposition: ${group.en}, ${slot.view}.\nExpression: ${slot.expression}.${outfitLine}\nLighting and background: ${slot.light}.\nPreserve facial structure, eye color, hairstyle, body proportions and all defining features of the reference. Only change the requested angle, pose, expression or outfit. One subject, clean anatomy, sharp details. No text, watermark, collage or multiple views.\nTraining trigger (metadata only, do not render as text): ${project.trigger}.`;
}

export function resizeSlots(project, size) {
  const next = createSlots(size).map(s => project.slots.find(old => old.id === s.id) || s);
  const removed = project.slots.filter(s => s.image && !next.some(n => n.id === s.id));
  return { next, removed };
}

export function squareCropRect(width, height, align = 'center') {
  const size = Math.min(width, height);
  const sx = (width - size) / 2;
  const sy = align === 'top' ? 0 : align === 'bottom' ? height - size : (height - size) / 2;
  return { sx, sy, size };
}

export function readiness(project) {
  const filled = project.slots.filter(s => s.image);
  const reviewed = filled.filter(s => s.reviewed && s.caption.trim());
  const warnings = filled.flatMap(s => {
    const list = [];
    if (Math.min(s.image.width, s.image.height) < 768) list.push({ id: s.id, title: s.title, message: '해상도를 확인해 주세요' });
    if (filled.some(other => other.id !== s.id && other.image.hash === s.image.hash)) list.push({ id: s.id, title: s.title, message: '동일한 이미지가 포함되어 있어요' });
    return list;
  });
  return {
    filled: filled.length,
    reviewed: reviewed.length,
    total: project.slots.length,
    warnings,
    complete: filled.length === project.slots.length,
    ready: reviewed.length === project.slots.length && /^[a-zA-Z0-9_-]{2,64}$/.test(project.trigger),
  };
}
