import React from 'react';

const COLORS = {
  portrait: ['#eaf0e7', '#73977d', '#c7d6be'],
  half: ['#faf0e3', '#b68e69', '#ead2b1'],
  expression: ['#faf0e3', '#b68e69', '#ead2b1'],
  body: ['#eaf0f6', '#7a96b5', '#c8d7e6'],
  variation: ['#f1ecf6', '#9b87ae', '#d9cbe3'],
};

export default function Pose({ index = 0, group = 'portrait', view = '', className = '' }) {
  const [bg, line, fill] = COLORS[group] || COLORS.portrait;
  const v = String(view || '').toLowerCase();
  const full = group === 'body';
  const upper = group === 'half' || group === 'expression';
  const isBack = v.includes('back view');
  const isSide = v ? v.includes('side profile') : (index % 5 === 3 || index % 5 === 4);
  const isLeft = v ? v.includes('left') : (index % 5 === 1 || index % 5 === 3);
  const isRight = v ? v.includes('right') : (index % 5 === 2 || index % 5 === 4);
  const turn = !isSide && !isBack ? (isLeft ? -9 : isRight ? 9 : 0) : 0;
  const pitch = v.includes('15 degrees up') ? -5 : v.includes('15 degrees down') ? 5 : 0;
  const frameTransform = full
    ? 'translate(61 11) scale(.5)'
    : upper
      ? 'translate(14 8) scale(.88)'
      : 'translate(0 0)';
  const headTransform = isSide && isLeft
    ? `translate(240 ${pitch}) scale(-1 1)`
    : `translate(0 ${pitch})`;

  return <svg className={`pose ${className}`} viewBox="0 0 240 180" fill="none" aria-hidden="true">
    <rect width="240" height="180" fill={bg}/>
    <path d="M24 24h17M24 24v17M216 24h-17M216 24v17M24 156h17M24 156v-17M216 156h-17M216 156v-17" stroke={line} opacity=".25" strokeWidth="1.5"/>
    <circle cx="120" cy="91" r="66" fill="white" opacity=".35"/>
    <g stroke={line} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" transform={frameTransform}>
      <path d="M81 147c2-22 15-31 26-34v-16h26v16c19 5 28 14 30 34" fill={fill}/>
      <path d="M107 111c5 8 20 9 26 0M95 126l-3 20M146 126l3 20"/>
      <g transform={headTransform}>
        {isBack ? <>
          <path d="M94 65c0-34 52-34 52 0v20c0 17-12 28-26 28S94 102 94 85z" fill={fill}/>
          <path d="M98 62c8-10 36-10 44 0M102 82c10 4 26 4 36 0" opacity=".45"/>
        </> : isSide ? <>
          <path d="M106 47c27-5 41 12 38 29l9 12-10 4c-2 17-13 25-25 21l-12-12-6-40z" fill={bg}/>
          <path d="M105 77c-9-3-13 8-5 13M136 76l5 1M139 98h-8M103 75c-10-17-6-32 11-34 19-3 28 9 30 21l-20-3-12 12" fill={fill}/>
        </> : <>
          <path d="M94 65c0-34 52-34 52 0v17c0 21-14 33-26 33S94 103 94 82z" fill={bg}/>
          <path d="M94 79c-9-5-10 9 0 14M146 79c9-5 10 9 0 14"/>
          <path d="M92 77c-9-26 2-41 28-41s36 18 28 41l-7-19c-11 2-24-4-29-11-1 12-11 16-17 17z" fill={fill}/>
          <path d={`M${105 + turn} ${78 + pitch * 0.5}h5m20 0h5M${121 + turn / 2} ${78 + pitch * 0.5}l-2 12h4`}/>
          <path d={`M${112 + turn / 3} ${98 + pitch * 0.4}q8 5 16 0`}/>
        </>}
      </g>
      {full && <>
        <path d="M82 143l-8 83 11 2 16-70M160 143l8 83-11 2-16-70" fill={fill}/>
        <path d="M94 147l4 92-8 77h20l11-78 10 78h20l-9-78 4-92" fill={bg}/>
        <path d="M90 316l-8 10h28v-10M131 316v10h28l-8-10" fill={fill}/>
      </>}
    </g>
    <path d="M70 157h100" stroke={line} opacity=".18"/>
  </svg>;
}
