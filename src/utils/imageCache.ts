/**
 * @module utils/imageCache
 *
 * In-memory bounded LRU HTMLImageElement cache for preloading and canvas stage synchronization.
 * Backed by utils/imageLoader with strict crossOrigin = 'anonymous' enforcement.
 */

export {
  DEFAULT_MAX_CACHED_IMAGES,
  createAnonymousImage,
  getCachedImage,
  loadImage,
  preloadImages,
  clearImageCache,
  retainImage,
  releaseImage,
  evictUnusedImages,
  disposeImageElement,
  setImageCacheMaxSize,
  getImageCacheStats,
  type ImageCacheStats,
} from './imageLoader';
