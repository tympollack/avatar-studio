/**
 * @module functions/api/prerender
 *
 * Headless Edge Compositing Worker for Multi-Resolution WebP Generation.
 * Cloudflare Pages Function: POST /api/prerender
 *
 * Capabilities:
 * 1. Accepts authenticated user ID and loadout manifest (or CompositeManifest).
 * 2. Fetches source layer assets from Cloudflare R2 private asset prefix (env.AVATAR_BUCKET).
 * 3. Composites multi-layer vectors/rasters into 3 distinct targets using pure WebAssembly:
 *    - chip: 128×128 circular avatar for badges, chat bubbles, and compact HUD.
 *    - profile: 512×512 framed avatar for profile cards, banners, and settings.
 *    - landscape: 1920×1080 (1080p) flattened habitat scene with time-of-day theme.
 * 4. Encodes and writes optimized WebP binaries directly to R2 public paths:
 *    renders/{userId}/{version}/{target}.webp
 *    with immutable 1-year cache-control headers (`public, max-age=31536000, immutable`).
 * 5. Updates `hub.user_cosmetic_loadouts` with latest render URLs and version metadata.
 *
 * Runtime:
 * Runs purely on V8 WebAssembly isolates via @resvg/resvg-wasm and @jsquash/webp.
 * Zero node-canvas or native OS dependencies.
 */

import { initWasm, Resvg } from '@resvg/resvg-wasm';
import encodeWebp, { init as initWebp } from '@jsquash/webp/encode.js';
import decodeWebp, { init as initWebpDecode } from '@jsquash/webp/decode.js';
import { simd as detectWasmSimd } from 'wasm-feature-detect';
import resvgWasmModule from '@resvg/resvg-wasm/index_bg.wasm';
import webpEncSimdWasmModule from '@jsquash/webp/codec/enc/webp_enc_simd.wasm';
import webpEncWasmModule from '@jsquash/webp/codec/enc/webp_enc.wasm';
import webpDecWasmModule from '@jsquash/webp/codec/dec/webp_dec.wasm';
import { createClient } from '@supabase/supabase-js';
import type {
  UserCosmeticLoadout,
  RenderUrls,
  CompositeManifest,
  AvatarConfig,
  CritterConfig,
  LandscapeConfig,
  SpriteSheetCrop,
} from '../../src/types/avatar';
import { isOriginAllowed } from '../../scripts/assets-edge-worker';
import { AVATAR_LAYER_SLOTS, resolveManifestAssetUrl } from '../../src/utils/assetManifest';
import { clampNormalized, PERCH_SOCKETS, resolvePerchPixel } from '../../src/utils/coordinateMath';

// ──────────────────────────────────────────────
// Interfaces & Bindings
// ──────────────────────────────────────────────

export interface R2HttpMetadata {
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  [key: string]: unknown;
}

export interface R2PutOptions {
  httpMetadata?: R2HttpMetadata;
  customMetadata?: Record<string, string>;
}

export interface R2ObjectLike {
  key: string;
  size: number;
  httpEtag?: string;
  customMetadata?: Record<string, string>;
  writeHttpMetadata?: (headers: Headers) => void;
  body: ReadableStream | ArrayBuffer;
  arrayBuffer?: () => Promise<ArrayBuffer>;
}

export interface R2BucketLike {
  get: (key: string) => Promise<R2ObjectLike | null>;
  head: (key: string) => Promise<R2ObjectLike | null>;
  put: (
    key: string,
    value: ArrayBuffer | Uint8Array | ReadableStream | string,
    options?: R2PutOptions
  ) => Promise<unknown>;
  delete: (key: string | string[]) => Promise<void>;
}

export interface Env {
  AVATAR_BUCKET?: R2BucketLike;
  BUCKET?: R2BucketLike;
  SUPABASE_URL?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  SUPABASE_ANON_KEY?: string;
  PUBLIC_CDN_URL?: string;
  MEDIA_CDN_URL?: string;
  RESVG_WASM?: WebAssembly.Module | ArrayBuffer;
  WEBP_WASM?: WebAssembly.Module | ArrayBuffer;
  WEBP_DEC_WASM?: WebAssembly.Module | ArrayBuffer;
  ASSETS?: { fetch: (request: Request | string | URL) => Promise<Response> };
  SKIP_AUTH?: string;
}

export interface PrerenderRequestBody {
  userId: string;
  loadout?: Partial<UserCosmeticLoadout>;
  frameId?: string;
  backgroundId?: string;
  avatarConfig?: AvatarConfig;
  critters?: CritterConfig[];
  landscapeConfig?: LandscapeConfig;
  manifest?: CompositeManifest;
  assetUrls?: Record<string, string>;
  version?: number;
  quality?: number;
}

export interface TargetRenderResult {
  size: number;
  format: 'webp';
  width: number;
  height: number;
  r2Key: string;
  url: string;
}

export interface PrerenderResponseData {
  success: boolean;
  userId: string;
  version: number;
  renderUrls: RenderUrls;
  persisted?: boolean;
  targets: {
    chip: TargetRenderResult;
    profile: TargetRenderResult;
    landscape: TargetRenderResult;
  };
  durationMs: number;
}

// ──────────────────────────────────────────────
// CORS Headers Configuration
// ──────────────────────────────────────────────

export function getPrerenderCorsHeaders(
  requestOrigin: string | null | undefined
): Record<string, string> {
  const allowOrigin =
    requestOrigin && isOriginAllowed(requestOrigin) ? requestOrigin : 'https://avatar.sunshade.icu';

  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, *',
    'Access-Control-Expose-Headers': 'ETag, Content-Type, Cache-Control, X-Composite-Duration-Ms',
    'Access-Control-Max-Age': '86400',
  };
}

// ──────────────────────────────────────────────
// WebAssembly Runtime State
// ──────────────────────────────────────────────

let resvgInitialized = false;
let webpInitialized = false;
let wasmInitPromise: Promise<void> | null = null;

function getNodeProcessEnv(): NodeJS.ProcessEnv | undefined {
  return typeof process !== 'undefined' && process?.env ? process.env : undefined;
}

function isNodeRuntime(): boolean {
  return (
    typeof process !== 'undefined' &&
    typeof process.versions === 'object' &&
    typeof process.versions?.node === 'string'
  );
}

function ensureImageDataGlobal(): void {
  if (typeof globalThis.ImageData === 'undefined') {
    (globalThis as Record<string, unknown>).ImageData = class ImageDataPolyfill {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      colorSpace: PredefinedColorSpace = 'srgb';
      constructor(data: Uint8ClampedArray, width: number, height?: number) {
        this.data = data;
        this.width = width;
        this.height = height ?? Math.floor(data.length / (width * 4));
      }
    };
  }
}

async function toWasmModule(
  candidate: WebAssembly.Module | ArrayBuffer | null | undefined
): Promise<WebAssembly.Module | null> {
  if (!candidate) return null;
  if (candidate instanceof WebAssembly.Module) {
    return candidate;
  }
  if (candidate instanceof ArrayBuffer && isNodeRuntime()) {
    return WebAssembly.compile(candidate);
  }
  return null;
}

async function loadNodeWasmModule(relativeCandidates: string[]): Promise<WebAssembly.Module | null> {
  if (!isNodeRuntime()) return null;
  try {
    const fs = await import('node:fs');
    const path = await import('node:path');
    for (const rel of relativeCandidates) {
      const candidate = path.resolve(process.cwd(), rel);
      if (fs.existsSync(candidate)) {
        const buffer = fs.readFileSync(candidate);
        return await WebAssembly.compile(buffer);
      }
    }
  } catch {
    // Unavailable outside Node test runners
  }
  return null;
}

export async function ensureWasmInitialized(env?: Env, _requestUrl?: string): Promise<void> {
  if (resvgInitialized && webpInitialized) return;

  if (!wasmInitPromise) {
    wasmInitPromise = (async () => {
      ensureImageDataGlobal();

      if (!resvgInitialized) {
        const resvgModule =
          (await toWasmModule(env?.RESVG_WASM)) ||
          (await toWasmModule(resvgWasmModule)) ||
          (await loadNodeWasmModule([
            'node_modules/@resvg/resvg-wasm/index_bg.wasm',
            'public/wasm/index_bg.wasm',
            'dist/wasm/index_bg.wasm',
          ]));

        if (!resvgModule) {
          throw new Error('Failed to load precompiled Resvg WebAssembly module');
        }

        try {
          await initWasm(resvgModule);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          // @resvg/resvg-wasm throws if initWasm is called again after resetWasmState() in tests
          if (!/already initialized/i.test(msg)) {
            throw err;
          }
        }
        resvgInitialized = true;
      }

      if (!webpInitialized) {
        const simdSupported = await detectWasmSimd().catch(() => false);
        const bundledEncModule = simdSupported ? webpEncSimdWasmModule : webpEncWasmModule;
        const encCandidates = simdSupported
          ? [
              'node_modules/@jsquash/webp/codec/enc/webp_enc_simd.wasm',
              'public/wasm/webp_enc_simd.wasm',
              'dist/wasm/webp_enc_simd.wasm',
            ]
          : [
              'node_modules/@jsquash/webp/codec/enc/webp_enc.wasm',
              'node_modules/@jsquash/webp/codec/enc/webp_enc_simd.wasm',
            ];

        const webpEncModule =
          (await toWasmModule(env?.WEBP_WASM)) ||
          (await toWasmModule(bundledEncModule)) ||
          (await loadNodeWasmModule(encCandidates));

        if (!webpEncModule) {
          throw new Error('Failed to load precompiled WebP encoder WebAssembly module');
        }

        await (initWebp as (mod: WebAssembly.Module) => Promise<unknown>)(webpEncModule);

        const webpDecModule =
          (await toWasmModule(env?.WEBP_DEC_WASM)) ||
          (await toWasmModule(webpDecWasmModule)) ||
          (await loadNodeWasmModule(['node_modules/@jsquash/webp/codec/dec/webp_dec.wasm']));

        if (!webpDecModule) {
          throw new Error('Failed to load precompiled WebP decoder WebAssembly module');
        }

        await (initWebpDecode as (mod: WebAssembly.Module) => Promise<unknown>)(webpDecModule);
        webpInitialized = true;
      }
    })().catch((err) => {
      wasmInitPromise = null;
      throw err;
    });
  }

  await wasmInitPromise;
}

/** Allows unit tests to reset initialization state if required. */
export function resetWasmState(): void {
  resvgInitialized = false;
  webpInitialized = false;
  wasmInitPromise = null;
}

// ──────────────────────────────────────────────
// Authentication Helper
// ──────────────────────────────────────────────

export async function verifyAuth(
  request: Request,
  expectedUserId?: string,
  env?: Env
): Promise<{ authorized: boolean; userId?: string; error?: string }> {
  const nodeEnv = getNodeProcessEnv();

  // Allow skipping auth if explicitly configured (e.g. mock test harnesses)
  if (env?.SKIP_AUTH === 'true' || nodeEnv?.SKIP_AUTH === 'true') {
    return { authorized: true, userId: expectedUserId };
  }

  const authHeader = request.headers.get('Authorization');
  const cookieHeader = request.headers.get('Cookie');

  let token: string | null = null;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  } else if (cookieHeader) {
    const cookies = Object.fromEntries(
      cookieHeader
        .split(';')
        .map((c) => {
          const idx = c.indexOf('=');
          if (idx === -1) return [];
          return [c.slice(0, idx).trim(), c.slice(idx + 1).trim()];
        })
        .filter((pair) => pair.length === 2)
    );
    // Locate Supabase auth cookie: sb-<project>-auth-token or sb-access-token
    for (const [name, val] of Object.entries(cookies)) {
      if (name.includes('auth-token') || name === 'sb-access-token') {
        try {
          const valStr = typeof val === 'string' ? val : String(val);
          const decoded = decodeURIComponent(valStr);
          if (decoded.startsWith('[') || decoded.startsWith('{')) {
            const parsed = JSON.parse(decoded);
            const candidate = parsed.access_token || parsed[0] || decoded;
            token = typeof candidate === 'string' ? candidate : String(candidate);
          } else {
            token = decoded;
          }
        } catch {
          token = typeof val === 'string' ? val : String(val);
        }
        break;
      }
    }
  }

  if (!token) {
    return { authorized: false, error: 'Unauthorized: Missing authentication token or cookie' };
  }

  // If Supabase credentials exist, verify token against Supabase auth
  const supabaseUrl = env?.SUPABASE_URL || nodeEnv?.VITE_SUPABASE_URL;
  const supabaseAnon = env?.SUPABASE_ANON_KEY || nodeEnv?.VITE_SUPABASE_ANON_KEY;
  if (supabaseUrl && supabaseAnon) {
    try {
      const client = createClient(supabaseUrl, supabaseAnon, {
        auth: { persistSession: false },
      });
      const { data: { user }, error } = await client.auth.getUser(token);
      if (error || !user) {
        return { authorized: false, error: 'Unauthorized: Invalid authentication session' };
      }
      if (expectedUserId && user.id !== expectedUserId) {
        return {
          authorized: false,
          userId: user.id,
          error: `Forbidden: Authenticated user (${user.id}) does not match request userId (${expectedUserId})`,
        };
      }
      return { authorized: true, userId: user.id };
    } catch (err: unknown) {
      console.warn('[prerender] Supabase auth check error:', (err as Error).message);
    }
  }

  // Fallback: In automated test environment without live Supabase, validate JWT payload claims
  if (nodeEnv?.NODE_ENV === 'test') {
    try {
      const parts = token.split('.');
      if (parts.length === 3) {
        const payloadJson = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
        const payload = JSON.parse(payloadJson);
        const sub = typeof (payload.sub || payload.user_id) === 'string'
          ? (payload.sub || payload.user_id)
          : undefined;
        if (expectedUserId && sub && sub !== expectedUserId) {
          return {
            authorized: false,
            userId: sub,
            error: `Forbidden: Token sub (${sub}) does not match request userId (${expectedUserId})`,
          };
        }
        return { authorized: true, userId: sub };
      }
    } catch {
      return { authorized: false, error: 'Unauthorized: Invalid token format' };
    }
  }

  return { authorized: false, error: 'Unauthorized: Authentication service unconfigured' };
}

// ──────────────────────────────────────────────
// R2 Asset Retrieval & SVG Helpers
// ──────────────────────────────────────────────

const BLOCKED_ASSET_PATH_REGEX =
  /(?:^|\/)(?:\.|\.\.|draft|internal|unpublished|wip|temp|staging-assets|private|admin|secrets?|credentials?)(?:\/|$)/i;

const MAX_REMOTE_REDIRECT_HOPS = 5;
const MAX_ASSET_BYTES = 10 * 1024 * 1024;
const MAX_PRERENDER_BODY_BYTES = 512 * 1024;
const MAX_WEBP_DIMENSION = 2560;
const MAX_WEBP_LAYER_PIXELS = 2048 * 2048;
const MAX_TOTAL_WEBP_DECODED_BYTES = 24 * 1024 * 1024;
const ASSET_FETCH_CONCURRENCY = 4;

type SupportedRasterOrVectorFormat = 'svg' | 'png' | 'jpeg' | 'webp' | 'gif';

export interface WebpDecodeBudget {
  usedBytes: number;
  maxBytes: number;
  exceeded?: boolean;
}

/**
 * Validates that an asset ID, R2 key, or URL pathname does not contain traversal
 * sequences, malformed encoding, or blocked/unpublished directory segments.
 */
function isBlockedAssetPath(rawPath: string): boolean {
  if (!rawPath || rawPath.includes('\0') || rawPath.includes('\\') || rawPath.includes('..')) {
    return true;
  }
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    return true;
  }
  if (decoded.includes('\0') || decoded.includes('\\') || decoded.includes('..')) {
    return true;
  }
  const normalizedRaw = rawPath.replace(/^\/+/, '');
  const normalizedDecoded = decoded.replace(/^\/+/, '');
  return (
    BLOCKED_ASSET_PATH_REGEX.test(normalizedRaw) ||
    BLOCKED_ASSET_PATH_REGEX.test(normalizedDecoded)
  );
}

/**
 * Validates whether an outbound remote URL is safe from SSRF and targets public paths.
 */
function isAllowedRemoteUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    const isSunshade = host === 'sunshade.icu' || host.endsWith('.sunshade.icu');
    const isLocal = host === 'localhost' || host === '127.0.0.1';
    if (!isSunshade && !isLocal) return false;
    // Prohibit link-local or metadata addresses
    if (
      /^(?:169\.254\.|10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(host) &&
      !isLocal
    ) {
      return false;
    }
    if (isBlockedAssetPath(parsed.pathname)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.byteLength; i += CHUNK_SIZE) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.byteLength));
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

function detectImageFormat(bytes: Uint8Array, hint?: string): SupportedRasterOrVectorFormat {
  // 1. Magic-byte inspection (source of truth over extension / headers)
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 && // 'G'
    bytes[1] === 0x49 && // 'I'
    bytes[2] === 0x46 && // 'F'
    bytes[3] === 0x38 && // '8'
    (bytes[4] === 0x37 || bytes[4] === 0x39) && // '7' or '9'
    bytes[5] === 0x61 // 'a'
  ) {
    return 'gif';
  }
  if (bytes.length > 0) {
    try {
      const prefix = new TextDecoder('utf-8', { fatal: false })
        .decode(bytes.subarray(0, Math.min(bytes.length, 512)))
        .replace(/^\uFEFF/, '')
        .trimStart();
      if (/^(?:<\?xml[^>]*>\s*)*(?:<!DOCTYPE[^>]*>\s*)*<svg\b/i.test(prefix)) {
        return 'svg';
      }
    } catch {
      // Non-text binary
    }
  }

  // 2. Fallback to key extension or Content-Type hint
  const lower = (hint || '').toLowerCase();
  if (lower.includes('svg')) return 'svg';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpeg';
  return 'png';
}

/**
 * Parses canvas width and height from a WebP RIFF container header (VP8X, VP8, VP8L)
 * prior to WebAssembly decoding so decompression bombs are rejected without allocating RGBA buffers.
 */
export function parseWebpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (
    bytes.length < 21 ||
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null;
  }

  const chunkId = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  const payloadOffset = 20;

  if (chunkId === 'VP8X' && bytes.length >= 30) {
    const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
    const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
    return { width, height };
  }

  if (chunkId === 'VP8 ' && bytes.length >= payloadOffset + 10) {
    if (
      bytes[payloadOffset + 3] === 0x9d &&
      bytes[payloadOffset + 4] === 0x01 &&
      bytes[payloadOffset + 5] === 0x2a
    ) {
      const width = (bytes[payloadOffset + 6] | (bytes[payloadOffset + 7] << 8)) & 0x3fff;
      const height = (bytes[payloadOffset + 8] | (bytes[payloadOffset + 9] << 8)) & 0x3fff;
      return { width, height };
    }
  }

  if (chunkId === 'VP8L' && bytes.length >= payloadOffset + 5) {
    if (bytes[payloadOffset] === 0x2f) {
      const bits =
        (bytes[payloadOffset + 1] |
          (bytes[payloadOffset + 2] << 8) |
          (bytes[payloadOffset + 3] << 16) |
          (bytes[payloadOffset + 4] << 24)) >>>
        0;
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { width, height };
    }
  }

  return null;
}

let webpTranscodeQueue: Promise<void> = Promise.resolve();

function runSerializedWebpConversion<T>(task: () => Promise<T>): Promise<T> {
  const next = webpTranscodeQueue.then(task, task);
  webpTranscodeQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  for (let i = 0; i < bytes.length; i++) {
    s1 = (s1 + bytes[i]) % 65521;
    s2 = (s2 + s1) % 65521;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function wrapStoredZlib(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const numBlocks = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + numBlocks * 5 + 4);
  let offset = 0;
  // Zlib header: CM=8, CINFO=7, FCHECK so (0x78*256 + 0x01) % 31 === 0
  out[offset++] = 0x78;
  out[offset++] = 0x01;

  let pos = 0;
  for (let b = 0; b < numBlocks; b++) {
    const len = Math.min(maxBlock, raw.length - pos);
    const isFinal = b === numBlocks - 1 ? 1 : 0;
    const nlen = (~len) & 0xffff;
    out[offset++] = isFinal;
    out[offset++] = len & 0xff;
    out[offset++] = (len >>> 8) & 0xff;
    out[offset++] = nlen & 0xff;
    out[offset++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(raw.subarray(pos, pos + len), offset);
      offset += len;
      pos += len;
    }
  }

  const adler = adler32(raw);
  out[offset++] = (adler >>> 24) & 0xff;
  out[offset++] = (adler >>> 16) & 0xff;
  out[offset++] = (adler >>> 8) & 0xff;
  out[offset++] = adler & 0xff;
  return out;
}

async function compressZlib(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === 'function') {
    try {
      const stream = new Blob([raw.buffer as ArrayBuffer])
        .stream()
        .pipeThrough(new CompressionStream('deflate'));
      const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
      if (compressed.length > 0) {
        return compressed;
      }
    } catch {
      // Fallback to stored zlib blocks
    }
  }
  return wrapStoredZlib(raw);
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const crc = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc, false);
  return chunk;
}

/**
 * Encodes raw RGBA pixel data into a PNG byte buffer so raster formats unsupported
 * by `@resvg/resvg-wasm` (such as WebP) can be safely embedded in SVG `<image>` tags.
 */
async function encodeRgbaToPng(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number
): Promise<Uint8Array> {
  const rowStride = width * 4;
  const rawScanlines = new Uint8Array((1 + rowStride) * height);
  for (let y = 0; y < height; y++) {
    const dstOffset = y * (1 + rowStride);
    rawScanlines[dstOffset] = 0; // Filter type 0 (None)
    rawScanlines.set(rgba.subarray(y * rowStride, (y + 1) * rowStride), dstOffset + 1);
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressedIdat = await compressZlib(rawScanlines);
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrChunk = makePngChunk('IHDR', ihdr);
  const idatChunk = makePngChunk('IDAT', compressedIdat);
  const iendChunk = makePngChunk('IEND', new Uint8Array(0));

  const png = new Uint8Array(
    signature.length + ihdrChunk.length + idatChunk.length + iendChunk.length
  );
  let pos = 0;
  png.set(signature, pos);
  pos += signature.length;
  png.set(ihdrChunk, pos);
  pos += ihdrChunk.length;
  png.set(idatChunk, pos);
  pos += idatChunk.length;
  png.set(iendChunk, pos);
  return png;
}

async function encodeAssetToDataUri(
  buffer: ArrayBuffer,
  hint: string,
  env?: Env,
  webpBudget?: WebpDecodeBudget
): Promise<{ dataUri: string; format: string } | null> {
  if (buffer.byteLength > MAX_ASSET_BYTES) {
    return null;
  }

  const uint8 = new Uint8Array(buffer);
  const detected = detectImageFormat(uint8, hint);

  if (detected === 'webp') {
    const dims = parseWebpDimensions(uint8);
    if (
      !dims ||
      dims.width <= 0 ||
      dims.height <= 0 ||
      dims.width > MAX_WEBP_DIMENSION ||
      dims.height > MAX_WEBP_DIMENSION ||
      dims.width * dims.height > MAX_WEBP_LAYER_PIXELS
    ) {
      if (webpBudget) webpBudget.exceeded = true;
      return null;
    }

    const estimatedDecodedBytes = dims.width * dims.height * 4;
    if (webpBudget) {
      if (webpBudget.usedBytes + estimatedDecodedBytes > webpBudget.maxBytes) {
        webpBudget.exceeded = true;
        return null;
      }
      webpBudget.usedBytes += estimatedDecodedBytes;
    }

    const pngBytes = await runSerializedWebpConversion(async () => {
      await ensureWasmInitialized(env);
      const decoded = await decodeWebp(uint8.slice().buffer);
      if (
        decoded.width <= 0 ||
        decoded.height <= 0 ||
        decoded.width > MAX_WEBP_DIMENSION ||
        decoded.height > MAX_WEBP_DIMENSION ||
        decoded.width * decoded.height > MAX_WEBP_LAYER_PIXELS
      ) {
        return null;
      }
      return await encodeRgbaToPng(decoded.data, decoded.width, decoded.height);
    });

    if (!pngBytes) {
      if (webpBudget) webpBudget.exceeded = true;
      return null;
    }

    return {
      dataUri: `data:image/png;base64,${uint8ToBase64(pngBytes)}`,
      format: 'png',
    };
  }

  const mime =
    detected === 'svg'
      ? 'image/svg+xml'
      : detected === 'jpeg'
        ? 'image/jpeg'
        : detected === 'gif'
          ? 'image/gif'
          : 'image/png';

  return {
    dataUri: `data:${mime};base64,${uint8ToBase64(uint8)}`,
    format: detected,
  };
}

async function fetchRemoteWithValidatedRedirects(initialUrl: string): Promise<Response | null> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REMOTE_REDIRECT_HOPS; hop++) {
    if (!isAllowedRemoteUrl(currentUrl)) {
      return null;
    }
    const res = await fetch(currentUrl, { redirect: 'manual' });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || hop === MAX_REMOTE_REDIRECT_HOPS) {
        return null;
      }
      try {
        currentUrl = new URL(location, currentUrl).toString();
      } catch {
        return null;
      }
      continue;
    }
    return res;
  }
  return null;
}

/**
 * Normalizes an asset key or URI and resolves it from the R2 private asset prefix.
 */
export async function fetchLayerAsset(
  assetIdOrUrl: string | undefined | null,
  env?: Env,
  assetUrls?: Record<string, string>,
  webpBudget?: WebpDecodeBudget
): Promise<{ dataUri: string; format: string } | null> {
  if (!assetIdOrUrl) return null;

  const isRemoteInput =
    assetIdOrUrl.startsWith('http://') || assetIdOrUrl.startsWith('https://');
  if (isRemoteInput) {
    if (!isAllowedRemoteUrl(assetIdOrUrl)) {
      return null;
    }
  } else if (isBlockedAssetPath(assetIdOrUrl)) {
    return null;
  }

  const bucket = env?.AVATAR_BUCKET || env?.BUCKET;

  let candidateKey = assetIdOrUrl;
  let mappedPath: string | null = null;
  let manifestFallbackUrl: string | undefined;

  if (assetUrls?.[assetIdOrUrl]) {
    const clientUrl = assetUrls[assetIdOrUrl];
    const isClientRemote =
      clientUrl.startsWith('http://') || clientUrl.startsWith('https://');
    if (isClientRemote) {
      if (!isAllowedRemoteUrl(clientUrl)) {
        return null;
      }
      try {
        mappedPath = new URL(clientUrl).pathname.replace(/^\/+/, '');
      } catch {
        return null;
      }
      manifestFallbackUrl = clientUrl;
    } else {
      mappedPath = clientUrl.replace(/^\/+/, '');
    }

    if (isBlockedAssetPath(mappedPath)) {
      return null;
    }
  } else if (!isRemoteInput) {
    manifestFallbackUrl = resolveManifestAssetUrl(assetIdOrUrl);
    if (manifestFallbackUrl) {
      try {
        mappedPath = new URL(manifestFallbackUrl).pathname.replace(/^\/+/, '');
      } catch {
        mappedPath = manifestFallbackUrl.replace(/^\/+/, '');
      }
      if (isBlockedAssetPath(mappedPath)) {
        return null;
      }
    }
  }

  if (isRemoteInput) {
    try {
      const parsed = new URL(candidateKey);
      candidateKey = parsed.pathname.replace(/^\/+/, '');
    } catch {
      return null;
    }
    if (isBlockedAssetPath(candidateKey)) {
      return null;
    }
  }

  // Attempt resolving from R2 private and public asset prefixes in parallel
  if (bucket) {
    const candidateKeys: string[] = [];
    if (mappedPath && !isBlockedAssetPath(mappedPath)) {
      candidateKeys.push(mappedPath, `assets/${mappedPath}`, `private/assets/${mappedPath}`);
    }

    const hasExt = /\.(png|webp|svg|jpe?g|gif)$/i.test(candidateKey);
    if (hasExt) {
      candidateKeys.push(
        candidateKey,
        `private/assets/${candidateKey}`,
        `assets/${candidateKey}`
      );
    } else {
      candidateKeys.push(
        `private/assets/${candidateKey}.svg`,
        `private/assets/${candidateKey}.png`,
        `private/assets/${candidateKey}.webp`,
        `private/assets/${candidateKey}.jpg`,
        `private/assets/${candidateKey}.jpeg`,
        `private/assets/${candidateKey}.gif`,
        `assets/${candidateKey}.svg`,
        `assets/${candidateKey}.png`,
        `assets/${candidateKey}.webp`,
        `assets/${candidateKey}.jpg`,
        `assets/${candidateKey}.jpeg`,
        `assets/${candidateKey}.gif`,
        candidateKey
      );
    }

    const results = await Promise.all(
      candidateKeys.map(async (key) => {
        try {
          const obj = await bucket.get(key);
          if (!obj) return null;

          // Check publication status on object customMetadata (SEC_0003)
          const metadata = obj.customMetadata;
          if (
            metadata?.published === 'false' ||
            metadata?.visibility === 'private' ||
            metadata?.status === 'draft' ||
            metadata?.status === 'unpublished'
          ) {
            return null;
          }

          let buffer: ArrayBuffer;
          if (typeof obj.arrayBuffer === 'function') {
            buffer = await obj.arrayBuffer();
          } else if (obj.body instanceof ArrayBuffer) {
            buffer = obj.body;
          } else if (typeof (obj.body as any)?.getReader === 'function') {
            const response = new Response(obj.body as ReadableStream);
            buffer = await response.arrayBuffer();
          } else {
            return null;
          }

          return await encodeAssetToDataUri(buffer, key, env, webpBudget);
        } catch {
          return null;
        }
      })
    );

    const match = results.find(Boolean);
    if (match) return match;
  }

  // If remote URL and fetch is available, perform SSRF & redirect check before requesting
  const remoteTargetUrl = isRemoteInput ? assetIdOrUrl : manifestFallbackUrl;

  if (
    remoteTargetUrl &&
    (remoteTargetUrl.startsWith('http://') || remoteTargetUrl.startsWith('https://'))
  ) {
    try {
      const res = await fetchRemoteWithValidatedRedirects(remoteTargetUrl);
      if (res && res.ok) {
        const hint = res.headers.get('content-type') || remoteTargetUrl;
        const buffer = await res.arrayBuffer();
        return await encodeAssetToDataUri(buffer, hint, env, webpBudget);
      }
    } catch {
      // Fallback
    }
  }

  return null;
}

// ──────────────────────────────────────────────
// Target SVG Compositing Builders
// ──────────────────────────────────────────────

function escapeXml(unsafe: string): string {
  return unsafe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const clean = hex.replace('#', '');
  if (clean.length === 3) {
    return {
      r: parseInt(clean[0] + clean[0], 16),
      g: parseInt(clean[1] + clean[1], 16),
      b: parseInt(clean[2] + clean[2], 16),
    };
  }
  if (clean.length === 6) {
    return {
      r: parseInt(clean.substring(0, 2), 16),
      g: parseInt(clean.substring(2, 4), 16),
      b: parseInt(clean.substring(4, 6), 16),
    };
  }
  return null;
}

function buildTintFilterDef(filterId: string, tintColor?: string): string {
  if (!tintColor) return '';
  const rgb = hexToRgb(tintColor);
  if (!rgb) return '';
  const tr = rgb.r / 255;
  const tg = rgb.g / 255;
  const tb = rgb.b / 255;
  // Match Konva's RGB filter brightness weights: (0.34 * R + 0.50 * G + 0.16 * B) / 255
  // multiplied by each normalized tint channel, keeping alpha unchanged.
  const row = (channel: number) =>
    `${(0.34 * channel).toFixed(4)} ${(0.5 * channel).toFixed(4)} ${(0.16 * channel).toFixed(4)} 0 0`;
  return `
    <filter id="${filterId}" color-interpolation-filters="sRGB">
      <feColorMatrix type="matrix" values="
        ${row(tr)}
        ${row(tg)}
        ${row(tb)}
        0 0 0 1 0" />
    </filter>
  `.trim();
}

/**
 * Overlay slots in deterministic back-to-front z-order, derived from the shared
 * `AVATAR_LAYER_SLOTS` canvas assembler contract so edge prerendering can never
 * drift from the layer rules used by the React-Konva stage.
 */
const PRERENDER_OVERLAY_SLOTS: readonly (keyof AvatarConfig)[] = AVATAR_LAYER_SLOTS.filter(
  (spec) => spec.slot !== 'silhouetteId'
).map((spec) => spec.slot);

/** Per-item sprite-sheet crop metadata keyed by cosmetic item id. */
export type LayerCropLookup = Record<string, SpriteSheetCrop>;

/**
 * Emits an `<image>` tag for a layer, or — when the item is a packed sprite-sheet
 * frame — a nested `<svg>` viewport that scales the crop window into the target
 * bounds (mirrors Konva `crop` semantics used on the canvas stage).
 */
export function buildLayerImageTag(
  dataUri: string,
  x: number,
  y: number,
  width: number,
  height: number,
  crop?: SpriteSheetCrop,
  extraAttrs = ''
): string {
  const attrs = extraAttrs ? ` ${extraAttrs.trim()}` : '';
  if (!crop || crop.width <= 0 || crop.height <= 0 || crop.sheetWidth <= 0 || crop.sheetHeight <= 0) {
    return `<image href="${dataUri}" x="${x}" y="${y}" width="${width}" height="${height}"${attrs} />`;
  }
  return (
    `<svg x="${x}" y="${y}" width="${width}" height="${height}" ` +
    `viewBox="${crop.x} ${crop.y} ${crop.width} ${crop.height}" preserveAspectRatio="none">` +
    `<image href="${dataUri}" x="0" y="0" width="${crop.sheetWidth}" height="${crop.sheetHeight}"${attrs} />` +
    `</svg>`
  );
}

function renderAvatarOverlayImages(
  avatarConfig: AvatarConfig,
  resolvedImages: Record<string, string>,
  x: number,
  y: number,
  width: number,
  height: number,
  includeHandRig = false,
  layerCrops: LayerCropLookup = {}
): string {
  return PRERENDER_OVERLAY_SLOTS
    .filter((slot) => includeHandRig || slot !== 'handRigId')
    .map((slot) => {
      const id = avatarConfig[slot];
      const data = id ? resolvedImages[id] : null;
      return data && id ? buildLayerImageTag(data, x, y, width, height, layerCrops[id]) : '';
    })
    .filter(Boolean)
    .join('\n    ');
}

/**
 * Builds the 128×128 circular avatar badge SVG.
 */
export function buildChipSvg(
  avatarConfig: AvatarConfig,
  resolvedImages: Record<string, string>,
  _frameId?: string,
  _backgroundId?: string,
  layerCrops: LayerCropLookup = {}
): string {
  const tint = avatarConfig.tintColor || '#38bdf8';
  const silhouetteData = resolvedImages[avatarConfig.silhouetteId];

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
  <defs>
    <clipPath id="chip-circle">
      <circle cx="64" cy="64" r="60"/>
    </clipPath>
    <linearGradient id="chip-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
    ${avatarConfig.tintColor ? buildTintFilterDef('chip-tint', avatarConfig.tintColor) : ''}
  </defs>

  <g clip-path="url(#chip-circle)">
    <!-- Base background circle -->
    <rect width="128" height="128" fill="url(#chip-bg)"/>

    <!-- Avatar Layer Stack -->
    ${
      silhouetteData
        ? buildLayerImageTag(
            silhouetteData,
            16,
            16,
            96,
            96,
            layerCrops[avatarConfig.silhouetteId],
            avatarConfig.tintColor ? 'filter="url(#chip-tint)"' : ''
          )
        : `<!-- Neutral Silhouette Fallback -->
           <circle cx="64" cy="50" r="22" fill="${escapeXml(tint)}"/>
           <ellipse cx="64" cy="94" rx="34" ry="24" fill="${escapeXml(tint)}"/>`
    }
    ${renderAvatarOverlayImages(avatarConfig, resolvedImages, 16, 16, 96, 96, false, layerCrops)}
  </g>

  <!-- Circular Badge Border -->
  <circle cx="64" cy="64" r="60" fill="none" stroke="${escapeXml(tint)}" stroke-width="4" stroke-opacity="0.8"/>
</svg>`.trim();
}

/**
 * Builds the 512×512 framed avatar profile card SVG.
 */
export function buildProfileSvg(
  avatarConfig: AvatarConfig,
  frameId: string,
  backgroundId: string,
  critters: CritterConfig[],
  resolvedImages: Record<string, string>,
  layerCrops: LayerCropLookup = {}
): string {
  const tint = avatarConfig.tintColor || '#38bdf8';
  const bgData = backgroundId ? resolvedImages[backgroundId] : null;
  const frameData = frameId ? resolvedImages[frameId] : null;
  const silhouetteData = resolvedImages[avatarConfig.silhouetteId];

  // Critter placement logic
  const critterSvgs = critters
    .map((c) => {
      const cData = resolvedImages[c.critterId];
      if (!cData) return '';
      let cx = 350;
      let cy = 180;
      let cw = 110;
      let ch = 110;

      switch (c.perchLocation) {
        case 'shoulder':
          cx = 330;
          cy = 200;
          break;
        case 'pocket':
          cx = 320;
          cy = 320;
          cw = 85;
          ch = 85;
          break;
        case 'hover':
          cx = 80;
          cy = 120;
          break;
        case 'ground':
          cx = 360;
          cy = 380;
          break;
      }
      return buildLayerImageTag(cData, cx, cy, cw, ch, layerCrops[c.critterId]);
    })
    .join('\n');

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="profile-bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0b0f19"/>
      <stop offset="100%" stop-color="#1a2234"/>
    </linearGradient>
    ${avatarConfig.tintColor ? buildTintFilterDef('profile-tint', avatarConfig.tintColor) : ''}
  </defs>

  <!-- Background Layer -->
  ${
    bgData
      ? buildLayerImageTag(bgData, 0, 0, 512, 512, layerCrops[backgroundId], 'preserveAspectRatio="xMidYMid slice"')
      : `<rect width="512" height="512" fill="url(#profile-bg)"/>`
  }

  <!-- Avatar Silhouette & Garments -->
  <g id="avatar-rig">
    ${
      silhouetteData
        ? buildLayerImageTag(
            silhouetteData,
            56,
            56,
            400,
            400,
            layerCrops[avatarConfig.silhouetteId],
            avatarConfig.tintColor ? 'filter="url(#profile-tint)"' : ''
          )
        : `<!-- Vector Silhouette Fallback -->
           <circle cx="256" cy="200" r="88" fill="${escapeXml(tint)}"/>
           <ellipse cx="256" cy="380" rx="140" ry="100" fill="${escapeXml(tint)}"/>`
    }
    ${renderAvatarOverlayImages(avatarConfig, resolvedImages, 56, 56, 400, 400, true, layerCrops)}
  </g>

  <!-- Attached Critters -->
  ${critterSvgs}

  <!-- Rarity Frame HUD Overlay -->
  ${
    frameData
      ? buildLayerImageTag(frameData, 0, 0, 512, 512, layerCrops[frameId])
      : `<rect x="8" y="8" width="496" height="496" rx="24" fill="none" stroke="rgba(99, 102, 241, 0.4)" stroke-width="8"/>`
  }
</svg>`.trim();
}

/**
 * Builds the 1920×1080 (1080p) flattened habitat scene SVG.
 */
export function buildLandscapeSvg(
  avatarConfig: AvatarConfig,
  landscapeConfig: LandscapeConfig,
  critters: CritterConfig[],
  resolvedImages: Record<string, string>,
  layerCrops: LayerCropLookup = {}
): string {
  const landscapeData = landscapeConfig.landscapeId
    ? resolvedImages[landscapeConfig.landscapeId]
    : null;
  const isNight = landscapeConfig.theme === 'night';
  const coords = clampNormalized(landscapeConfig.anchorCoordinates || { x: 0.5, y: 0.75 });

  // Calculate pixel anchor in 1920×1080 space
  const avatarWidth = 480;
  const avatarHeight = 480;
  const posX = Math.round(coords.x * 1920 - avatarWidth / 2);
  const posY = Math.round(coords.y * 1080 - avatarHeight * 0.85);
  const critterSize = Math.round(avatarWidth * 0.25);

  const tint = avatarConfig.tintColor || '#38bdf8';
  const silhouetteData = resolvedImages[avatarConfig.silhouetteId];

  const critterSvgs = critters
    .map((c, i) => {
      const cData = resolvedImages[c.critterId];
      if (!cData) return '';
      const perch = PERCH_SOCKETS[c.perchLocation] ? c.perchLocation : 'shoulder';
      // Derive companion position in avatar-local 480x480 space via coordinateMath
      const perchPixel = resolvePerchPixel(perch, { x: 0.5, y: 0.75 }, avatarWidth);
      const samePerchPrior = critters
        .slice(0, i)
        .filter(
          (prior) =>
            (PERCH_SOCKETS[prior.perchLocation] ? prior.perchLocation : 'shoulder') === perch
        ).length;
      const collisionShiftX = samePerchPrior * (critterSize * 0.4);
      const cx = Math.round(perchPixel.x - critterSize / 2 + collisionShiftX);
      const cy = Math.round(perchPixel.y - critterSize / 2);
      return buildLayerImageTag(cData, cx, cy, critterSize, critterSize, layerCrops[c.critterId]);
    })
    .filter(Boolean)
    .join('\n    ');

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
  <defs>
    <linearGradient id="landscape-day-sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#38bdf8"/>
      <stop offset="50%" stop-color="#bae6fd"/>
      <stop offset="100%" stop-color="#0284c7"/>
    </linearGradient>
    <linearGradient id="landscape-night-sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#020617"/>
      <stop offset="60%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>
    ${avatarConfig.tintColor ? buildTintFilterDef('landscape-tint', avatarConfig.tintColor) : ''}
  </defs>

  <!-- Habitat Landscape Scene -->
  ${
    landscapeData
      ? buildLayerImageTag(landscapeData, 0, 0, 1920, 1080, layerCrops[landscapeConfig.landscapeId], 'preserveAspectRatio="xMidYMid slice"')
      : `<rect width="1920" height="1080" fill="url(${isNight ? '#landscape-night-sky' : '#landscape-day-sky'})"/>
         <ellipse cx="960" cy="980" rx="900" ry="240" fill="${isNight ? '#064e3b' : '#15803d'}"/>`
  }

  <!-- Time of Day Atmospheric Overlay -->
  ${
    isNight
      ? `<rect width="1920" height="1080" fill="#020617" opacity="0.38"/>`
      : `<rect width="1920" height="1080" fill="#fef08a" opacity="0.06"/>`
  }

  <!-- Anchored Avatar Composite in Habitat -->
  <g transform="translate(${posX}, ${posY})">
    ${
      silhouetteData
        ? buildLayerImageTag(
            silhouetteData,
            0,
            0,
            avatarWidth,
            avatarHeight,
            layerCrops[avatarConfig.silhouetteId],
            avatarConfig.tintColor ? 'filter="url(#landscape-tint)"' : ''
          )
        : `<circle cx="${avatarWidth / 2}" cy="${avatarHeight * 0.4}" r="${avatarWidth * 0.18}" fill="${escapeXml(tint)}"/>
           <ellipse cx="${avatarWidth / 2}" cy="${avatarHeight * 0.8}" rx="${avatarWidth * 0.28}" ry="${avatarHeight * 0.22}" fill="${escapeXml(tint)}"/>`
    }
    ${renderAvatarOverlayImages(avatarConfig, resolvedImages, 0, 0, avatarWidth, avatarHeight, false, layerCrops)}

    <!-- Critters on Scene -->
    ${critterSvgs}
  </g>
</svg>`.trim();
}

/**
 * Builds an SVG from an explicit CompositeManifest.
 */
export function buildCustomManifestSvg(
  manifest: CompositeManifest,
  resolvedImages: Record<string, string>,
  targetWidth?: number,
  targetHeight?: number
): string {
  const sortedLayers = [...manifest.layers].sort((a, b) => a.zIndex - b.zIndex);
  const width = targetWidth || manifest.outputWidth || 512;
  const height = targetHeight || manifest.outputHeight || 512;
  const viewBox = `0 0 ${manifest.outputWidth || width} ${manifest.outputHeight || height}`;

  const layerSvgs = sortedLayers
    .map((layer) => {
      const imgData = resolvedImages[layer.itemId];
      if (!imgData) return '';
      return buildLayerImageTag(
        imgData,
        layer.bounds.x,
        layer.bounds.y,
        layer.bounds.width,
        layer.bounds.height,
        layer.crop,
        `opacity="${layer.opacity ?? 1}"`
      );
    })
    .join('\n');

  return `
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${viewBox}">
  ${layerSvgs}
</svg>`.trim();
}

// ──────────────────────────────────────────────
// Target Rasterization & WebP Encoding
// ──────────────────────────────────────────────

export async function renderSvgToWebp(
  svg: string,
  width: number,
  _height?: number,
  quality = 90,
  env?: Env
): Promise<{ buffer: ArrayBuffer; width: number; height: number }> {
  await ensureWasmInitialized(env);

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    shapeRendering: 0,
    textRendering: 0,
    imageRendering: 1,
  });

  const rendered = resvg.render();
  const pixels = rendered.pixels;
  const outWidth = rendered.width;
  const outHeight = rendered.height;

  // Encode raw RGBA pixels into WebP via WebAssembly with fast method 0 (<800ms edge SLA)
  const imageDataLike = {
    data: new Uint8ClampedArray(pixels),
    width: outWidth,
    height: outHeight,
    colorSpace: 'srgb' as PredefinedColorSpace,
  } as ImageData;

  const webpBuffer = await encodeWebp(imageDataLike, {
    quality: Math.min(quality, 85),
    method: 0,
    segments: 1,
    filter_strength: 0,
  });

  return {
    buffer: webpBuffer,
    width: outWidth,
    height: outHeight,
  };
}

// ──────────────────────────────────────────────
// Hub Database Sync Helper
// ──────────────────────────────────────────────

function getSupabaseConfig(env?: Env): { url: string; key: string } | null {
  const nodeEnv = getNodeProcessEnv();
  const url = env?.SUPABASE_URL || nodeEnv?.VITE_SUPABASE_URL;
  const key =
    env?.SUPABASE_SERVICE_ROLE_KEY ||
    env?.SUPABASE_ANON_KEY ||
    nodeEnv?.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return { url, key };
}

async function fetchExistingHubLoadoutRow(
  supabase: ReturnType<typeof createClient<any, any, any>>,
  userId: string
): Promise<{
  row: { loadout?: Partial<UserCosmeticLoadout> | null; updated_at?: string | null } | null;
  error?: string;
}> {
  const { data, error } = await supabase
    .schema('hub')
    .from('user_cosmetic_loadouts')
    .select('loadout, updated_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    return { row: null, error: error.message };
  }
  return {
    row: data as { loadout?: Partial<UserCosmeticLoadout> | null; updated_at?: string | null } | null,
  };
}

export async function updateHubUserLoadout(
  userId: string,
  renderUrls: RenderUrls,
  loadoutPayload: Partial<UserCosmeticLoadout> | null,
  env?: Env,
  options?: { mergeExisting?: boolean }
): Promise<{ success: boolean; persisted?: boolean; error?: string }> {
  const cfg = getSupabaseConfig(env);
  if (!cfg) {
    return {
      success: false,
      persisted: false,
      error: 'Supabase credentials not configured in environment',
    };
  }

  try {
    const supabase = createClient(cfg.url, cfg.key, {
      auth: { persistSession: false },
    });

    const nowIso = new Date().toISOString();
    const MAX_CAS_ATTEMPTS = 3;

    // 1. Manifest-only render OR partial cosmetic update:
    //    Use optimistic concurrency (updated_at CAS) so we never overwrite a
    //    concurrent cosmetic save or erase saved selections with empty defaults.
    if (loadoutPayload === null || options?.mergeExisting) {
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        const { row: existingRow, error: fetchError } = await fetchExistingHubLoadoutRow(
          supabase,
          userId
        );
        if (fetchError) {
          console.warn('[prerender] Failed to read existing hub.user_cosmetic_loadouts:', fetchError);
          return { success: false, persisted: false, error: fetchError };
        }

        if (!existingRow) {
          if (loadoutPayload === null) {
            // No saved loadout row exists yet for a first-time manifest-only render:
            // distinguish zero-row update from persisted DB writes.
            return { success: true, persisted: false };
          }

          // Brand-new row for a partial cosmetic save: populate defaults only on initial insert.
          const initialLoadout: UserCosmeticLoadout = {
            userId,
            frameId: '',
            backgroundId: '',
            avatarConfig: { silhouetteId: '' },
            critters: [],
            landscapeConfig: {
              landscapeId: '',
              anchorCoordinates: { x: 0.5, y: 0.75 },
              theme: 'day',
            },
            ...loadoutPayload,
            renderUrls,
          };

          const { error: insertError } = await supabase
            .schema('hub')
            .from('user_cosmetic_loadouts')
            .insert({
              user_id: userId,
              loadout: initialLoadout,
              render_chip_url: renderUrls.chip,
              render_profile_url: renderUrls.profile,
              render_landscape_url: renderUrls.landscape,
              updated_at: nowIso,
            })
            .select('user_id');

          if (insertError) {
            if (insertError.code === '23505') {
              continue;
            }
            console.warn('[prerender] Failed to insert hub.user_cosmetic_loadouts:', insertError.message);
            return { success: false, persisted: false, error: insertError.message };
          }

          return { success: true, persisted: true };
        }

        const existingLoadout =
          existingRow.loadout && typeof existingRow.loadout === 'object' ? existingRow.loadout : {};

        const nextLoadout =
          loadoutPayload === null
            ? {
                ...existingLoadout,
                userId,
                renderUrls,
              }
            : {
                ...existingLoadout,
                ...loadoutPayload,
                userId,
                renderUrls,
              };

        let updateQuery = supabase
          .schema('hub')
          .from('user_cosmetic_loadouts')
          .update({
            loadout: nextLoadout,
            render_chip_url: renderUrls.chip,
            render_profile_url: renderUrls.profile,
            render_landscape_url: renderUrls.landscape,
            updated_at: nowIso,
          })
          .eq('user_id', userId);

        if (typeof existingRow.updated_at === 'string' && existingRow.updated_at.length > 0) {
          updateQuery = updateQuery.eq('updated_at', existingRow.updated_at);
        }

        const { data: updatedRows, error: updateError } = await updateQuery.select('user_id');

        if (updateError) {
          console.warn(
            '[prerender] Failed to update hub.user_cosmetic_loadouts:',
            updateError.message
          );
          return { success: false, persisted: false, error: updateError.message };
        }

        if (Array.isArray(updatedRows) && updatedRows.length > 0) {
          return { success: true, persisted: true };
        }
      }

      return {
        success: false,
        persisted: false,
        error: 'Concurrent loadout modification conflict while updating hub.user_cosmetic_loadouts',
      };
    }

    // 2. Full Studio save: atomic upsert of complete loadout + render URLs
    const fullLoadout = {
      ...loadoutPayload,
      userId,
      renderUrls,
    };

    const { error } = await supabase
      .schema('hub')
      .from('user_cosmetic_loadouts')
      .upsert({
        user_id: userId,
        loadout: fullLoadout,
        render_chip_url: renderUrls.chip,
        render_profile_url: renderUrls.profile,
        render_landscape_url: renderUrls.landscape,
        updated_at: nowIso,
      })
      .select('user_id');

    if (error) {
      console.warn('[prerender] Failed to upsert hub.user_cosmetic_loadouts:', error.message);
      return { success: false, persisted: false, error: error.message };
    }

    return { success: true, persisted: true };
  } catch (err: unknown) {
    const msg = (err as Error).message;
    console.warn('[prerender] Supabase error during loadout sync:', msg);
    return { success: false, persisted: false, error: msg };
  }
}

async function readBoundedJsonBody(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; body: PrerenderRequestBody } | { ok: false; status: number; error: string }> {
  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      return { ok: false, status: 413, error: 'Payload Too Large: Request body exceeds size limit' };
    }
  }

  let rawText: string;
  try {
    if (request.body && typeof request.body.getReader === 'function') {
      const reader = request.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          totalBytes += value.byteLength;
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {});
            return {
              ok: false,
              status: 413,
              error: 'Payload Too Large: Request body exceeds size limit',
            };
          }
          chunks.push(value);
        }
      }
      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      rawText = new TextDecoder('utf-8', { fatal: false }).decode(combined);
    } else {
      const buffer = await request.arrayBuffer();
      if (buffer.byteLength > maxBytes) {
        return {
          ok: false,
          status: 413,
          error: 'Payload Too Large: Request body exceeds size limit',
        };
      }
      rawText = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
    }
  } catch {
    return { ok: false, status: 400, error: 'Bad Request: Failed to read request body' };
  }

  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: 'Bad Request: JSON payload must be an object' };
    }
    return { ok: true, body: parsed as PrerenderRequestBody };
  } catch {
    return { ok: false, status: 400, error: 'Bad Request: Malformed JSON payload' };
  }
}

// ──────────────────────────────────────────────
// Main Prerender HTTP Handler
// ──────────────────────────────────────────────

export async function handlePrerenderRequest(request: Request, env?: Env): Promise<Response> {
  const origin = request.headers.get('Origin');
  const corsHeaders = getPrerenderCorsHeaders(origin);

  // Handle preflight OPTIONS
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  if (request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Method Not Allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const startTime = performance.now();

  // 1. Authenticate caller BEFORE reading or parsing JSON body (SEC_0003)
  const authResult = await verifyAuth(request, undefined, env);
  if (!authResult.authorized) {
    return new Response(JSON.stringify({ error: authResult.error }), {
      status: 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // 2. Parse Request Body with size ceiling
  const bodyResult = await readBoundedJsonBody(request, MAX_PRERENDER_BODY_BYTES);
  if (!bodyResult.ok) {
    return new Response(JSON.stringify({ error: bodyResult.error }), {
      status: bodyResult.status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
  const body = bodyResult.body;

  const userId = body.userId;
  if (!userId || typeof userId !== 'string' || userId.trim() === '') {
    return new Response(JSON.stringify({ error: 'Bad Request: Missing or invalid userId' }), {
      status: 400,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // 3. Enforce userId ownership against authenticated identity
  if (authResult.userId && authResult.userId !== userId) {
    return new Response(
      JSON.stringify({
        error: `Forbidden: Authenticated user (${authResult.userId}) does not match request userId (${userId})`,
      }),
      {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  }

  const bucket = env?.AVATAR_BUCKET || env?.BUCKET;
  if (!bucket) {
    return new Response(
      JSON.stringify({ error: 'Service Unavailable: R2 AVATAR_BUCKET binding missing' }),
      {
        status: 503,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  }

  const version = body.version && body.version > 0 ? body.version : Date.now();
  const quality = body.quality || 90;
  const cdnBase = (env?.PUBLIC_CDN_URL || 'https://assets.sunshade.icu').replace(/\/+$/, '');

  // Extract caller-supplied cosmetic fields (preserving omitted fields for partial saves)
  const rawLoadout = body.loadout || {};
  const suppliedFrameId = body.frameId !== undefined ? body.frameId : rawLoadout.frameId;
  const suppliedBackgroundId =
    body.backgroundId !== undefined ? body.backgroundId : rawLoadout.backgroundId;
  const suppliedAvatarConfig =
    body.avatarConfig !== undefined ? body.avatarConfig : rawLoadout.avatarConfig;
  const suppliedCritters =
    body.critters !== undefined ? body.critters : rawLoadout.critters;
  const suppliedLandscapeConfig =
    body.landscapeConfig !== undefined ? body.landscapeConfig : rawLoadout.landscapeConfig;

  const partialLoadoutPatch: Partial<UserCosmeticLoadout> = {};
  if (suppliedFrameId !== undefined) partialLoadoutPatch.frameId = suppliedFrameId;
  if (suppliedBackgroundId !== undefined) partialLoadoutPatch.backgroundId = suppliedBackgroundId;
  if (suppliedAvatarConfig !== undefined) partialLoadoutPatch.avatarConfig = suppliedAvatarConfig;
  if (suppliedCritters !== undefined) {
    partialLoadoutPatch.critters = suppliedCritters.slice(0, 8);
  }
  if (suppliedLandscapeConfig !== undefined) {
    partialLoadoutPatch.landscapeConfig = suppliedLandscapeConfig;
  }

  const hasExplicitCosmeticChanges = Object.keys(partialLoadoutPatch).length > 0;
  const isFullStudioSave =
    suppliedFrameId !== undefined &&
    suppliedBackgroundId !== undefined &&
    suppliedAvatarConfig !== undefined &&
    suppliedCritters !== undefined &&
    suppliedLandscapeConfig !== undefined;

  // For partial cosmetic saves (e.g. frameId-only), hydrate omitted fields from the saved
  // loadout when Supabase is configured so renders reflect the complete character.
  let savedExistingLoadout: Partial<UserCosmeticLoadout> | null = null;
  if (hasExplicitCosmeticChanges && !isFullStudioSave) {
    const cfg = getSupabaseConfig(env);
    if (cfg) {
      try {
        const supabase = createClient(cfg.url, cfg.key, {
          auth: { persistSession: false },
        });
        const { row } = await fetchExistingHubLoadoutRow(supabase, userId);
        if (row?.loadout && typeof row.loadout === 'object') {
          savedExistingLoadout = row.loadout;
        }
      } catch {
        // Fallback to caller-supplied fields if prefetch fails
      }
    }
  }

  const avatarConfig: AvatarConfig =
    suppliedAvatarConfig || savedExistingLoadout?.avatarConfig || { silhouetteId: '' };
  const frameId: string =
    suppliedFrameId !== undefined ? suppliedFrameId : (savedExistingLoadout?.frameId ?? '');
  const backgroundId: string =
    suppliedBackgroundId !== undefined
      ? suppliedBackgroundId
      : (savedExistingLoadout?.backgroundId ?? '');
  // Clamp critters to reasonable ceiling (SEC_0004)
  const critters: CritterConfig[] = (
    suppliedCritters ??
    savedExistingLoadout?.critters ??
    []
  ).slice(0, 8);
  const landscapeConfig: LandscapeConfig = suppliedLandscapeConfig ||
    savedExistingLoadout?.landscapeConfig || {
      landscapeId: '',
      anchorCoordinates: { x: 0.5, y: 0.75 },
      theme: 'day',
    };

  // 3. Collect & Fetch source layer assets from R2 private asset prefix
  const assetIdsToFetch = new Set<string>();
  if (avatarConfig.silhouetteId) assetIdsToFetch.add(avatarConfig.silhouetteId);
  for (const slot of PRERENDER_OVERLAY_SLOTS) {
    const slotId = avatarConfig[slot];
    if (slotId) assetIdsToFetch.add(slotId);
  }
  if (frameId) assetIdsToFetch.add(frameId);
  if (backgroundId) assetIdsToFetch.add(backgroundId);
  if (landscapeConfig.landscapeId) assetIdsToFetch.add(landscapeConfig.landscapeId);
  for (const c of critters) {
    if (c.critterId) assetIdsToFetch.add(c.critterId);
  }

  if (body.manifest?.layers) {
    body.manifest.layers = body.manifest.layers.slice(0, 25);
    for (const layer of body.manifest.layers) {
      if (layer.itemId) assetIdsToFetch.add(layer.itemId);
    }
  }

  // Guard against resource exhaustion (SEC_0004)
  if (assetIdsToFetch.size > 25) {
    return new Response(
      JSON.stringify({ error: 'Bad Request: Maximum number of cosmetic assets exceeded (limit: 25)' }),
      {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  }

  const resolvedImages: Record<string, string> = {};
  const webpBudget: WebpDecodeBudget = {
    usedBytes: 0,
    maxBytes: MAX_TOTAL_WEBP_DECODED_BYTES,
  };
  const assetIdQueue = Array.from(assetIdsToFetch);
  const workerCount = Math.min(ASSET_FETCH_CONCURRENCY, assetIdQueue.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (assetIdQueue.length > 0) {
        const id = assetIdQueue.shift();
        if (!id) break;
        const asset = await fetchLayerAsset(id, env, body.assetUrls, webpBudget);
        if (asset) {
          resolvedImages[id] = asset.dataUri;
        }
      }
    })
  );

  if (webpBudget.exceeded) {
    return new Response(
      JSON.stringify({
        error: 'Payload Too Large: Decoded WebP layer dimensions or total memory budget exceeded',
      }),
      {
        status: 413,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  }

  // 4. Flatten and composite images into 3 distinct targets using WebAssembly
  // Studio saves ship both the specialized loadout config and the shared composite
  // manifest: the manifest supplies per-layer sprite-sheet crop metadata while the
  // specialized builders own target layout (chip circle, profile card, habitat scene).
  // Manifest-only requests (external consumers) render via the custom path (BUG_0004).
  const layerCrops: LayerCropLookup = {};
  for (const layer of body.manifest?.layers ?? []) {
    if (layer.itemId && layer.crop) {
      layerCrops[layer.itemId] = layer.crop;
    }
  }

  const hasStudioConfig = Boolean(body.avatarConfig || rawLoadout.avatarConfig);
  const useCustomManifest = Boolean(body.manifest?.layers?.length) && !hasStudioConfig;

  const chipSvg = useCustomManifest
    ? buildCustomManifestSvg(body.manifest!, resolvedImages, 128, 128)
    : buildChipSvg(avatarConfig, resolvedImages, frameId, backgroundId, layerCrops);

  const profileSvg = useCustomManifest
    ? buildCustomManifestSvg(body.manifest!, resolvedImages, 512, 512)
    : buildProfileSvg(avatarConfig, frameId, backgroundId, critters, resolvedImages, layerCrops);

  const landscapeSvg = useCustomManifest
    ? buildCustomManifestSvg(body.manifest!, resolvedImages, 1920, 1080)
    : buildLandscapeSvg(avatarConfig, landscapeConfig, critters, resolvedImages, layerCrops);

  const [chipWebp, profileWebp, landscapeWebp] = await Promise.all([
    renderSvgToWebp(chipSvg, 128, 128, quality, env),
    renderSvgToWebp(profileSvg, 512, 512, quality, env),
    renderSvgToWebp(landscapeSvg, 1920, 1080, quality, env),
  ]);

  // 5. Write composites to R2 public paths: renders/{userId}/{version}/{target}.webp
  const chipKey = `renders/${userId}/${version}/chip.webp`;
  const profileKey = `renders/${userId}/${version}/profile.webp`;
  const landscapeKey = `renders/${userId}/${version}/landscape.webp`;

  const r2PutOptions = (target: string): R2PutOptions => ({
    httpMetadata: {
      contentType: 'image/webp',
      cacheControl: 'public, max-age=31536000, immutable',
    },
    customMetadata: {
      userId,
      version: String(version),
      target,
      published: 'true',
      visibility: 'public',
    },
  });

  await Promise.all([
    bucket.put(chipKey, chipWebp.buffer, r2PutOptions('chip')),
    bucket.put(profileKey, profileWebp.buffer, r2PutOptions('profile')),
    bucket.put(landscapeKey, landscapeWebp.buffer, r2PutOptions('landscape')),
  ]);

  const renderUrls: RenderUrls = {
    chip: `${cdnBase}/${chipKey}`,
    profile: `${cdnBase}/${profileKey}`,
    landscape: `${cdnBase}/${landscapeKey}`,
    version,
  };

  // 6. Update hub.user_cosmetic_loadouts preserving saved cosmetics and partial updates
  const loadoutWritePayload: Partial<UserCosmeticLoadout> | null = hasExplicitCosmeticChanges
    ? partialLoadoutPatch
    : null;

  const syncResult = await updateHubUserLoadout(
    userId,
    renderUrls,
    loadoutWritePayload,
    env,
    hasExplicitCosmeticChanges && !isFullStudioSave ? { mergeExisting: true } : undefined
  );

  if (env?.SUPABASE_URL && !syncResult.success) {
    return new Response(
      JSON.stringify({
        error: `Failed to synchronize loadout in hub.user_cosmetic_loadouts: ${syncResult.error}`,
        userId,
        version,
        renderUrls,
        persisted: false,
      }),
      {
        status: 502,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    );
  }

  const durationMs = Math.round(performance.now() - startTime);

  const responsePayload: PrerenderResponseData = {
    success: true,
    userId,
    version,
    renderUrls,
    persisted: syncResult.persisted ?? syncResult.success,
    targets: {
      chip: {
        size: chipWebp.buffer.byteLength,
        format: 'webp',
        width: chipWebp.width,
        height: chipWebp.height,
        r2Key: chipKey,
        url: renderUrls.chip,
      },
      profile: {
        size: profileWebp.buffer.byteLength,
        format: 'webp',
        width: profileWebp.width,
        height: profileWebp.height,
        r2Key: profileKey,
        url: renderUrls.profile,
      },
      landscape: {
        size: landscapeWebp.buffer.byteLength,
        format: 'webp',
        width: landscapeWebp.width,
        height: landscapeWebp.height,
        r2Key: landscapeKey,
        url: renderUrls.landscape,
      },
    },
    durationMs,
  };

  return new Response(JSON.stringify(responsePayload), {
    status: 200,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
      'X-Composite-Duration-Ms': String(durationMs),
    },
  });
}

// ──────────────────────────────────────────────
// Cloudflare Pages Functions Standard Exports
// ──────────────────────────────────────────────

export async function onRequestPost(context: {
  request: Request;
  env: Env;
}): Promise<Response> {
  return handlePrerenderRequest(context.request, context.env);
}

export async function onRequestOptions(context: {
  request: Request;
}): Promise<Response> {
  const origin = context.request.headers.get('Origin');
  return new Response(null, {
    status: 204,
    headers: getPrerenderCorsHeaders(origin),
  });
}
