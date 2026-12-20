import React, { useEffect, useState } from 'react';
import { sourceImageUrl, sourceThumbUrl, warmSourceThumb } from '../lib/images.mjs';

export default function SourceThumb({ image, alt = '', className }) {
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    setFallback(false);
  }, [image?.hash, image?.data]);

  if (!image) return null;
  const src = fallback ? sourceImageUrl(image) : sourceThumbUrl(image);

  return (
    <img
      src={src}
      alt={alt}
      className={className}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (!fallback && !image.data && image.hash) setFallback(true);
      }}
      onLoad={event => {
        if (!image.data && image.hash) warmSourceThumb(image.hash, event.currentTarget);
      }}
    />
  );
}
