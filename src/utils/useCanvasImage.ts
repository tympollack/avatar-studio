/**
 * @module utils/useCanvasImage
 *
 * Shared React hook for loading and pinning canvas HTMLImageElement textures.
 * Automatically retains the active URL in the bounded LRU image cache while
 * mounted and releases it on URL change or unmount so swapped-out textures can
 * be safely evicted and disposed.
 */

import { useEffect, useState } from 'react';
import {
  getCachedImage,
  loadImage,
  retainImage,
  releaseImage,
} from './imageLoader';

export function useCanvasImage(url: string | undefined): HTMLImageElement | null {
  const [img, setImg] = useState<HTMLImageElement | null>(() => getCachedImage(url));

  useEffect(() => {
    if (!url) {
      setImg(null);
      return;
    }

    retainImage(url);

    const cached = getCachedImage(url);
    if (cached) {
      setImg(cached);
    }

    let active = true;
    if (!cached) {
      loadImage(url)
        .then((loaded) => {
          if (active) setImg(loaded);
        })
        .catch(() => {
          if (active) setImg(null);
        });
    }

    return () => {
      active = false;
      releaseImage(url);
    };
  }, [url]);

  return img;
}
