/**
 * @module utils/imageLoader
 *
 * Safe image loading, bounded LRU texture caching, and active reference counting
 * for HTML5 Canvas and Konva Stage.
 * Strictly enforces `crossOrigin = 'anonymous'` on all HTMLImageElement instances
 * prior to assigning `src` to prevent canvas tainting during export and badge generation.
 */

export const DEFAULT_MAX_CACHED_IMAGES = 64;

const imageCache = new Map<string, HTMLImageElement>();
const loadingPromises = new Map<string, Promise<HTMLImageElement>>();
const pinCounts = new Map<string, number>();

let maxCachedImages = DEFAULT_MAX_CACHED_IMAGES;

export interface ImageCacheStats {
  size: number;
  pinnedCount: number;
  maxSize: number;
}

/**
 * Releases decoded image bitmap resources from an unpinned HTMLImageElement.
 */
export function disposeImageElement(img: HTMLImageElement | null | undefined): void {
  if (!img) return;
  try {
    img.onload = null;
    img.onerror = null;
    if (typeof img.src === 'string' && img.src !== '') {
      img.src = '';
    }
  } catch {
    // Ignore errors from mock or frozen image objects in tests
  }
}

/**
 * Updates the maximum number of cached HTMLImageElements before LRU eviction triggers.
 */
export function setImageCacheMaxSize(maxSize: number): void {
  maxCachedImages = Math.max(1, Math.floor(maxSize));
  evictUnusedImages(maxCachedImages);
}

/**
 * Returns current cache occupancy and active pin statistics.
 */
export function getImageCacheStats(): ImageCacheStats {
  let pinnedCount = 0;
  for (const count of pinCounts.values()) {
    if (count > 0) pinnedCount++;
  }
  return {
    size: imageCache.size,
    pinnedCount,
    maxSize: maxCachedImages,
  };
}

/**
 * Marks an image URL as actively mounted by a canvas layer so LRU eviction
 * will not dispose its texture while rendered.
 */
export function retainImage(url: string | undefined): void {
  if (!url) return;
  pinCounts.set(url, (pinCounts.get(url) ?? 0) + 1);
  // Promote in LRU order if already cached
  const existing = imageCache.get(url);
  if (existing) {
    imageCache.delete(url);
    imageCache.set(url, existing);
  }
}

/**
 * Decrements the active mount reference count for an image URL and optionally
 * evicts/disposes it when no longer used and the cache exceeds capacity.
 */
export function releaseImage(
  url: string | undefined,
  options: { disposeIfUnused?: boolean } = {}
): void {
  if (!url) return;
  const current = pinCounts.get(url) ?? 0;
  if (current <= 1) {
    pinCounts.delete(url);
    if (options.disposeIfUnused) {
      const cached = imageCache.get(url);
      if (cached) {
        imageCache.delete(url);
        disposeImageElement(cached);
      }
    } else if (imageCache.size > maxCachedImages) {
      evictUnusedImages(maxCachedImages);
    }
  } else {
    pinCounts.set(url, current - 1);
  }
}

/**
 * Evicts oldest unpinned images from the cache until `imageCache.size <= targetMax`
 * (or no more unpinned entries remain).
 */
export function evictUnusedImages(targetMax = maxCachedImages): number {
  let evicted = 0;
  for (const [url, img] of imageCache.entries()) {
    if (imageCache.size <= targetMax) break;
    if ((pinCounts.get(url) ?? 0) > 0) continue;
    imageCache.delete(url);
    disposeImageElement(img);
    evicted++;
  }
  return evicted;
}

/**
 * Creates an HTMLImageElement configured with crossOrigin = 'anonymous'.
 */
export function createAnonymousImage(): HTMLImageElement {
  const ImageConstructor =
    typeof window !== 'undefined' && window.Image
      ? window.Image
      : (globalThis as unknown as { Image: new () => HTMLImageElement }).Image;

  if (!ImageConstructor) {
    return {
      crossOrigin: 'anonymous',
      complete: true,
      naturalWidth: 128,
      naturalHeight: 128,
      src: '',
    } as HTMLImageElement;
  }

  const img = new ImageConstructor();
  // Enforce crossOrigin = 'anonymous' BEFORE src assignment
  img.crossOrigin = 'anonymous';
  return img;
}

/**
 * Returns a completed HTMLImageElement from cache, or null if not yet loaded.
 * Promotes the entry to most-recently-used on hit.
 */
export function getCachedImage(url: string | undefined): HTMLImageElement | null {
  if (!url) return null;
  const cached = imageCache.get(url);
  if (cached && cached.complete && cached.naturalWidth > 0) {
    // Promote to MRU
    imageCache.delete(url);
    imageCache.set(url, cached);
    return cached;
  }
  return null;
}

/**
 * Loads an image URL into memory with crossOrigin = 'anonymous' and resolves with
 * the loaded HTMLImageElement. De-duplicates in-flight requests for the same URL.
 */
export function loadImage(url: string): Promise<HTMLImageElement> {
  const cached = getCachedImage(url);
  if (cached) return Promise.resolve(cached);

  const existingPromise = loadingPromises.get(url);
  if (existingPromise) return existingPromise;

  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = createAnonymousImage();

    // Verify crossOrigin is explicitly set before assigning src
    if (!img.crossOrigin) {
      img.crossOrigin = 'anonymous';
    }

    img.onload = () => {
      img.onload = null;
      img.onerror = null;
      imageCache.delete(url);
      imageCache.set(url, img);
      loadingPromises.delete(url);
      evictUnusedImages(maxCachedImages);
      resolve(img);
    };

    img.onerror = () => {
      img.onload = null;
      img.onerror = null;
      loadingPromises.delete(url);
      disposeImageElement(img);
      reject(new Error(`Failed to load asset image: ${url}`));
    };

    // Assign src strictly after crossOrigin is set
    img.src = url;
  });

  loadingPromises.set(url, promise);
  return promise;
}

/**
 * Preloads all requested URLs into memory cache before canvas capture.
 */
export async function preloadImages(urls: (string | undefined)[]): Promise<HTMLImageElement[]> {
  const validUrls = Array.from(new Set(urls.filter((url): url is string => Boolean(url))));
  return Promise.all(validUrls.map(loadImage));
}

/**
 * Clears the image cache and optionally disposes cached HTMLImageElement bitmaps.
 */
export function clearImageCache(options: { dispose?: boolean } = {}): void {
  if (options.dispose) {
    for (const img of imageCache.values()) {
      disposeImageElement(img);
    }
  }
  imageCache.clear();
  loadingPromises.clear();
  pinCounts.clear();
}
