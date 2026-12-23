import React, { useEffect, useState } from 'react';
import { imageThumbUrl, imageUrl, sourceImageUrl, sourceThumbUrl, warmThumb } from '../lib/images.mjs';

const URLS = {
  images: { thumb: imageThumbUrl, full: imageUrl },
  'source-images': { thumb: sourceThumbUrl, full: sourceImageUrl },
};

// 목록용 작은 이미지. 썸네일을 받지 못하면 원본으로 바꾸고, 원본이 왔다면 썸네일을 만들어 서버 캐시를 채운다
export default function Thumb({ image, alt = '', className, store = 'images' }) {
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    setFallback(false);
  }, [image?.hash, image?.data]);

  if (!image) return null;
  const stored = !image.data && Boolean(image.hash);

  return (
    <img
      src={fallback ? URLS[store].full(image) : URLS[store].thumb(image)}
      alt={alt}
      className={className}
      loading="lazy"
      decoding="async"
      onError={() => { if (stored && !fallback) setFallback(true); }}
      onLoad={event => { if (stored) warmThumb(image.hash, event.currentTarget, store); }}
    />
  );
}
