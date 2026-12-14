import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import encodeWebp, { init as initWebp } from '@jsquash/webp/encode.js';
import { simd as detectWasmSimd } from 'wasm-feature-detect';
import type { CompositeManifest } from '../../src/types/avatar';

let wasmReady: Promise<void> | null = null;

async function ensureWasmReady(): Promise<void> {
  if (!wasmReady) {
    wasmReady = (async () => {
      const resvgWasmPath = path.resolve(
        process.cwd(),
        'node_modules/@resvg/resvg-wasm/index_bg.wasm'
      );
      const resvgWasmBuffer = fs.readFileSync(resvgWasmPath);
      try {
        await initWasm(resvgWasmBuffer);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/already initialized/i.test(msg)) {
          throw err;
        }
      }

      const simdSupported = await detectWasmSimd().catch(() => false);
      const webpWasmPath = path.resolve(
        process.cwd(),
        simdSupported
          ? 'node_modules/@jsquash/webp/codec/enc/webp_enc_simd.wasm'
          : 'node_modules/@jsquash/webp/codec/enc/webp_enc.wasm'
      );
      const webpModule = await WebAssembly.compile(fs.readFileSync(webpWasmPath));
      await (initWebp as (mod: WebAssembly.Module) => Promise<unknown>)(webpModule);
    })();
  }
  await wasmReady;
}

const LAYER_SVGS: Record<string, string> = {
  'e2e-bg-sunset': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#1e1b4b"/>
          <stop offset="55%" stop-color="#4338ca"/>
          <stop offset="100%" stop-color="#f97316"/>
        </linearGradient>
      </defs>
      <rect width="512" height="512" fill="url(#sky)"/>
      <circle cx="256" cy="210" r="68" fill="#fde047" opacity="0.92"/>
      <circle cx="96" cy="92" r="4" fill="#ffffff"/>
      <circle cx="412" cy="76" r="3" fill="#ffffff"/>
      <circle cx="364" cy="134" r="2.5" fill="#e0e7ff"/>
    </svg>
  `,
  'e2e-landscape-island': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <polygon points="256,318 424,386 256,456 88,386" fill="#22c55e"/>
      <polygon points="88,386 256,456 256,492 88,422" fill="#78350f"/>
      <polygon points="424,386 256,456 256,492 424,422" fill="#92400e"/>
      <ellipse cx="256" cy="382" rx="92" ry="26" fill="#16a34a" opacity="0.55"/>
    </svg>
  `,
  'e2e-char-skin-base': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <circle cx="256" cy="182" r="56" fill="#e2e8f0"/>
      <rect x="196" y="242" width="120" height="122" rx="28" fill="#e2e8f0"/>
      <rect x="164" y="250" width="28" height="92" rx="14" fill="#cbd5e1"/>
      <rect x="320" y="250" width="28" height="92" rx="14" fill="#cbd5e1"/>
    </svg>
  `,
  'e2e-char-pants-denim': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <rect x="202" y="346" width="46" height="92" rx="10" fill="#1d4ed8"/>
      <rect x="264" y="346" width="46" height="92" rx="10" fill="#1e40af"/>
      <rect x="202" y="338" width="108" height="24" rx="6" fill="#2563eb"/>
    </svg>
  `,
  'e2e-char-shirt-hoodie': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <rect x="192" y="242" width="128" height="104" rx="24" fill="#4f46e5"/>
      <path d="M226 244 L256 268 L286 244 Z" fill="#818cf8"/>
    </svg>
  `,
  'e2e-char-eyes-emerald': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <circle cx="236" cy="180" r="8" fill="#0f172a"/>
      <circle cx="276" cy="180" r="8" fill="#0f172a"/>
      <circle cx="236" cy="180" r="4" fill="#10b981"/>
      <circle cx="276" cy="180" r="4" fill="#10b981"/>
    </svg>
  `,
  'e2e-char-hair-spiky': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <path d="M196 170 L214 114 L242 134 L258 98 L280 134 L304 116 L316 170 Q256 142 196 170 Z" fill="#f59e0b"/>
    </svg>
  `,
  'e2e-char-hat-crown': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <polygon points="212,134 224,92 246,118 256,82 266,118 288,92 300,134" fill="#facc15" stroke="#ca8a04" stroke-width="4"/>
    </svg>
  `,
  'e2e-char-hand-staff': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <rect x="336" y="182" width="10" height="170" rx="5" fill="#92400e"/>
      <circle cx="341" cy="176" r="16" fill="#38bdf8"/>
      <circle cx="341" cy="176" r="8" fill="#e0f2fe"/>
    </svg>
  `,
  'e2e-critter-owl': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
      <ellipse cx="128" cy="144" rx="64" ry="72" fill="#a855f7"/>
      <circle cx="104" cy="112" r="20" fill="#fef08a"/>
      <circle cx="152" cy="112" r="20" fill="#fef08a"/>
      <circle cx="104" cy="112" r="8" fill="#0f172a"/>
      <circle cx="152" cy="112" r="8" fill="#0f172a"/>
      <polygon points="128,124 116,142 140,142" fill="#f97316"/>
    </svg>
  `,
  'e2e-frame-gold': `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
      <rect x="14" y="14" width="484" height="484" rx="28" fill="none" stroke="#eab308" stroke-width="14"/>
      <rect x="26" y="26" width="460" height="460" rx="22" fill="none" stroke="#fef08a" stroke-width="3" opacity="0.7"/>
    </svg>
  `,
};

const FALLBACK_TRANSPARENT_SVG = `
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
    <rect width="64" height="64" fill="none"/>
  </svg>
`;

const pngCache = new Map<string, Uint8Array>();

export async function getAssetPngBytes(assetId: string): Promise<Uint8Array> {
  const cached = pngCache.get(assetId);
  if (cached) return cached;

  await ensureWasmReady();
  const svg = LAYER_SVGS[assetId] ?? FALLBACK_TRANSPARENT_SVG;
  const resvg = new Resvg(svg);
  const rendered = resvg.render();
  const png = rendered.asPng();
  pngCache.set(assetId, png);
  return png;
}

export const E2E_CATALOG_ASSETS = [
  {
    id: 'e2e-char-skin-base',
    category: 'avatar_base',
    asset_key: 'e2e-char-skin-base',
    cdn_url: 'https://assets.sunshade.icu/e2e/e2e-char-skin-base.png',
    metadata: { name: 'E2E Base Silhouette', rarity: 'standard' },
  },
  {
    id: 'e2e-char-pants-denim',
    category: 'avatar_pants',
    asset_key: 'e2e-char-pants-denim',
    cdn_url: 'https://assets.sunshade.icu/e2e/e2e-char-pants-denim.png',
    metadata: { name: 'E2E Denim Pants', rarity: 'standard' },
  },
  {
    id: 'e2e-char-shirt-hoodie',
    category: 'avatar_clothing',
    asset_key: 'e2e-char-shirt-hoodie',
    cdn_url: 'https://assets.sunshade.icu/e2e/e2e-char-shirt-hoodie.png',
    metadata: { name: 'E2E Indigo Hoodie', rarity: 'rare' },
  },
  {
    id: 'e2e-char-eyes-emerald',
    category: 'avatar_eyes',
    asset_key: 'e2e-char-eyes-emerald',
    cdn_url: 'https://assets.sunshade.icu/e2e/e2e-char-eyes-emerald.png',
    metadata: { name: 'E2E Emerald Eyes', rarity: 'rare' },
  },
  {
    id: 'e2e-char-hair-spiky',
    category: 'avatar_hair',
    asset_key: 'e2e-char-hair-spiky',
    cdn_url: 'https://assets.sunshade.icu/e2e/e2e-char-hair-spiky.png',
    metadata: { name: 'E2E Amber Spikes', rarity: 'standard' },
  },
  {
    id: 'e2e-char-hat-crown',
    category: 'avatar_hat',
    asset_key: 'e2e-char-hat-crown',
    cdn_url: 'https://assets.sunshade.icu/e2e/e2e-char-hat-crown.png',
    metadata: { name: 'E2E Sun Crown', rarity: 'epic' },
  },
  {
    id: 'e2e-char-hand-staff',
    category: 'avatar_hand',
    asset_key: 'e2e-char-hand-staff',
    cdn_url: 'https://assets.sunshade.icu/e2e/e2e-char-hand-staff.png',
    metadata: { name: 'E2E Starlight Staff', rarity: 'legendary' },
  },
];

export const E2E_HUB_ITEMS = [
  {
    id: 'e2e-frame-gold',
    layer_type: 'avatar_frame',
    name: 'E2E Gold Frame',
    asset_url: 'https://assets.sunshade.icu/e2e/e2e-frame-gold.png',
    rarity: 'legendary',
    metadata: {},
  },
  {
    id: 'e2e-bg-sunset',
    layer_type: 'background',
    name: 'E2E Sunset Sky',
    asset_url: 'https://assets.sunshade.icu/e2e/e2e-bg-sunset.png',
    rarity: 'rare',
    metadata: {},
  },
  {
    id: 'e2e-landscape-island',
    layer_type: 'landscape',
    name: 'E2E Sky Island',
    asset_url: 'https://assets.sunshade.icu/e2e/e2e-landscape-island.png',
    rarity: 'epic',
    metadata: {},
  },
  {
    id: 'e2e-critter-owl',
    layer_type: 'critter',
    name: 'E2E Nebula Owl',
    asset_url: 'https://assets.sunshade.icu/e2e/e2e-critter-owl.png',
    rarity: 'legendary',
    metadata: {},
  },
];

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function buildSvgFromManifest(
  manifest: CompositeManifest,
  width: number,
  height: number,
  dataUris: Record<string, string>,
  circularClip = false
): string {
  const scaleX = width / (manifest.outputWidth || 1024);
  const scaleY = height / (manifest.outputHeight || 1024);
  const sorted = [...manifest.layers].sort((a, b) => a.zIndex - b.zIndex);

  const elements = sorted
    .map((layer) => {
      const uri = dataUris[layer.itemId];
      if (!uri) return '';
      const x = (layer.bounds?.x ?? 0) * scaleX;
      const y = (layer.bounds?.y ?? 0) * scaleY;
      const w = (layer.bounds?.width ?? manifest.outputWidth ?? 1024) * scaleX;
      const h = (layer.bounds?.height ?? manifest.outputHeight ?? 1024) * scaleY;
      const opacity = layer.opacity ?? 1;
      return `<image href="${uri}" x="${x}" y="${y}" width="${w}" height="${h}" opacity="${opacity}" preserveAspectRatio="xMidYMid meet" />`;
    })
    .filter(Boolean)
    .join('\n');

  const clipDef = circularClip
    ? `<defs><clipPath id="chip-clip"><circle cx="${width / 2}" cy="${height / 2}" r="${Math.min(width, height) / 2}" /></clipPath></defs>`
    : '';
  const groupOpen = circularClip ? `<g clip-path="url(#chip-clip)">` : '<g>';

  return `
    <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      ${clipDef}
      <rect width="${width}" height="${height}" fill="#0f172a"/>
      ${groupOpen}
        ${elements}
      </g>
    </svg>
  `;
}

async function renderManifestTargetToWebp(
  manifest: CompositeManifest,
  width: number,
  height: number,
  dataUris: Record<string, string>,
  circularClip = false
): Promise<Uint8Array> {
  await ensureWasmReady();
  const svg = buildSvgFromManifest(manifest, width, height, dataUris, circularClip);
  const resvg = new Resvg(svg);
  const rendered = resvg.render();
  const pixels = rendered.pixels;
  const imageData = {
    data: new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.byteLength),
    width: rendered.width,
    height: rendered.height,
    colorSpace: 'srgb' as const,
  };
  const webpBuffer = await encodeWebp(imageData, { quality: 88 });
  return new Uint8Array(webpBuffer);
}

export const E2E_USER_ID = '11111111-2222-4333-8444-555555555555';

export async function injectE2EAuthCookie(context: BrowserContext): Promise<void> {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub: E2E_USER_ID,
      email: 'e2e-tester@sunshade.icu',
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600,
    })
  ).toString('base64url');
  const accessToken = `${header}.${payload}.e2e-signature`;

  const sessionObj = {
    access_token: accessToken,
    refresh_token: 'e2e-refresh-token',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    token_type: 'bearer',
    user: {
      id: E2E_USER_ID,
      email: 'e2e-tester@sunshade.icu',
      aud: 'authenticated',
      role: 'authenticated',
    },
  };

  const encoded =
    'base64-' +
    Buffer.from(JSON.stringify(sessionObj), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

  await context.addCookies([
    {
      name: 'sb-db-stag-auth-token',
      value: encodeURIComponent(encoded),
      domain: 'localhost',
      path: '/',
    },
  ]);
}

export interface RecordedStudioTelemetry {
  prerenderRequests: Array<{ userId: string; version: number; manifest?: CompositeManifest }>;
  prerenderOutputs: Record<'chip' | 'profile' | 'landscape', Uint8Array | null>;
  persistedLoadouts: Array<Record<string, unknown>>;
}

export async function setupStudioMockRoutes(
  page: Page,
  options: { authenticated?: boolean } = {}
): Promise<RecordedStudioTelemetry> {
  const telemetry: RecordedStudioTelemetry = {
    prerenderRequests: [],
    prerenderOutputs: { chip: null, profile: null, landscape: null },
    persistedLoadouts: [],
  };

  // 1. Intercept R2 CDN assets with deterministic PNGs + CORS headers
  await page.route('https://assets.sunshade.icu/**', async (route) => {
    const url = route.request().url();
    const match = /\/(e2e-[a-z0-9-]+)\.png/i.exec(url);
    const assetId = match ? match[1] : 'unknown';
    const pngBytes = await getAssetPngBytes(assetId);

    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
      body: Buffer.from(pngBytes),
    });
  });

  // 2. Intercept Supabase Auth & REST endpoints
  await page.route('https://db-stag.sunshade.icu/auth/v1/**', async (route) => {
    if (options.authenticated) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: E2E_USER_ID,
          email: 'e2e-tester@sunshade.icu',
          aud: 'authenticated',
          role: 'authenticated',
        }),
      });
      return;
    }

    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'not_authenticated' }),
    });
  });

  await page.route('https://db-stag.sunshade.icu/rest/v1/assets*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(E2E_CATALOG_ASSETS),
    });
  });

  await page.route('https://db-stag.sunshade.icu/rest/v1/cosmetic_items*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(E2E_HUB_ITEMS),
    });
  });

  await page.route('https://db-stag.sunshade.icu/rest/v1/user_cosmetic_loadouts*', async (route) => {
    const method = route.request().method();
    if (method === 'OPTIONS') {
      await route.fulfill({ status: 204 });
      return;
    }
    if (method === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(null),
      });
      return;
    }

    const body = route.request().postDataJSON() as Record<string, unknown> | null;
    if (body) {
      telemetry.persistedLoadouts.push(body);
    }
    await route.fulfill({
      status: 201,
      contentType: 'application/json',
      body: JSON.stringify(body ? [body] : []),
    });
  });

  // 3. Intercept /api/prerender and run real multi-layer WASM compositing (Resvg + WebP)
  await page.route('**/api/prerender', async (route) => {
    const body = route.request().postDataJSON() as {
      userId: string;
      version: number;
      manifest?: CompositeManifest;
    };
    telemetry.prerenderRequests.push(body);

    const dataUris: Record<string, string> = {};
    if (body.manifest) {
      for (const layer of body.manifest.layers) {
        const png = await getAssetPngBytes(layer.itemId);
        dataUris[layer.itemId] = `data:image/png;base64,${bytesToBase64(png)}`;
      }

      telemetry.prerenderOutputs.chip = await renderManifestTargetToWebp(
        body.manifest,
        128,
        128,
        dataUris,
        true
      );
      telemetry.prerenderOutputs.profile = await renderManifestTargetToWebp(
        body.manifest,
        512,
        512,
        dataUris,
        false
      );
      telemetry.prerenderOutputs.landscape = await renderManifestTargetToWebp(
        body.manifest,
        1920,
        1080,
        dataUris,
        false
      );
    }

    const version = body.version || Date.now();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        userId: body.userId,
        version,
        renderUrls: {
          chip: `https://assets.sunshade.icu/renders/${body.userId}/${version}/chip.webp`,
          profile: `https://assets.sunshade.icu/renders/${body.userId}/${version}/profile.webp`,
          landscape: `https://assets.sunshade.icu/renders/${body.userId}/${version}/landscape.webp`,
          version,
        },
      }),
    });
  });

  return telemetry;
}
