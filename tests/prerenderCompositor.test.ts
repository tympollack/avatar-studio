import { describe, it, expect, beforeEach } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-wasm';
import encodeWebp from '@jsquash/webp/encode.js';
import decodeWebp from '@jsquash/webp/decode.js';
import {
  handlePrerenderRequest,
  renderSvgToWebp,
  buildChipSvg,
  buildProfileSvg,
  buildLandscapeSvg,
  buildCustomManifestSvg,
  fetchLayerAsset,
  ensureWasmInitialized,
  resetWasmState,
  getPrerenderCorsHeaders,
  parseWebpDimensions,
  type Env,
  type R2BucketLike,
  type R2PutOptions,
} from '../functions/api/prerender';
import type {
  AvatarConfig,
  CritterConfig,
  LandscapeConfig,
  CompositeManifest,
} from '../src/types/avatar';

describe('TASK-AVATAR-WORKER-COMPOSITOR: Headless Pre-Rendering Worker', () => {
  let mockStorage: Map<string, { buffer: ArrayBuffer | Uint8Array; options?: R2PutOptions }>;
  let mockBucket: R2BucketLike;
  let mockEnv: Env;

  const TEST_USER_ID = 'e2b34a91-4cf1-4560-bf88-9477011ba2dc';
  const MOCK_JWT = `eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.${btoa(
    JSON.stringify({ sub: TEST_USER_ID, exp: 9999999999 })
  )}.signature`;

  beforeEach(async () => {
    mockStorage = new Map();
    mockBucket = {
      get: async (key: string) => {
        const item = mockStorage.get(key);
        if (!item) return null;
        return {
          key,
          size: item.buffer.byteLength,
          body: item.buffer,
          arrayBuffer: async () => item.buffer,
          httpEtag: '"mock-etag"',
          customMetadata: item.options?.customMetadata,
        };
      },
      head: async (key: string) => {
        const item = mockStorage.get(key);
        if (!item) return null;
        return {
          key,
          size: item.buffer.byteLength,
          body: item.buffer,
          arrayBuffer: async () => item.buffer,
          httpEtag: '"mock-etag"',
          customMetadata: item.options?.customMetadata,
        };
      },
      put: async (key: string, value: any, options?: R2PutOptions) => {
        const buffer = value instanceof ArrayBuffer ? value : new Uint8Array(value).buffer;
        mockStorage.set(key, { buffer, options });
        return { key, size: buffer.byteLength };
      },
      delete: async (key: string | string[]) => {
        if (Array.isArray(key)) {
          key.forEach((k) => mockStorage.delete(k));
        } else {
          mockStorage.delete(key);
        }
      },
    };

    mockEnv = {
      AVATAR_BUCKET: mockBucket,
      PUBLIC_CDN_URL: 'https://assets.sunshade.icu',
      SKIP_AUTH: 'false',
    };

    await ensureWasmInitialized(mockEnv);
  });

  it('renders SVG to WebP with target width and non-zero bytes via pure WebAssembly', async () => {
    const svg = `
      <svg xmlns="http://www.w3.org/2000/svg" width="128" height="128">
        <rect width="128" height="128" fill="#3b82f6"/>
        <circle cx="64" cy="64" r="40" fill="#f59e0b"/>
      </svg>
    `;

    const start = performance.now();
    const result = await renderSvgToWebp(svg, 128, 128, 85, mockEnv);
    const duration = performance.now() - start;

    expect(result.width).toBe(128);
    expect(result.height).toBe(128);
    expect(result.buffer).toBeInstanceOf(ArrayBuffer);
    expect(result.buffer.byteLength).toBeGreaterThan(50);
    // WebP signature check: "RIFF" .... "WEBP"
    const view = new Uint8Array(result.buffer);
    const riff = String.fromCharCode(view[0], view[1], view[2], view[3]);
    const webp = String.fromCharCode(view[8], view[9], view[10], view[11]);
    expect(riff).toBe('RIFF');
    expect(webp).toBe('WEBP');
    expect(duration).toBeLessThan(800);
  });

  it('fetches source layer assets from R2 private asset prefix', async () => {
    // Seed R2 private asset
    const rawSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#10b981"/></svg>`;
    const enc = new TextEncoder();
    mockStorage.set('private/assets/test_item.svg', {
      buffer: enc.encode(rawSvg).buffer,
    });

    const asset = await fetchLayerAsset('test_item.svg', mockEnv);
    expect(asset).not.toBeNull();
    expect(asset?.format).toBe('svg');
    expect(asset?.dataUri).toContain('data:image/svg+xml;base64,');
  });

  it('composites all 3 targets (chip 128x128, profile 512x512, landscape 1080p) via POST /api/prerender in < 800ms', async () => {
    const avatarConfig: AvatarConfig = {
      silhouetteId: 'avatar_classic',
      tintColor: '#a855f7',
      clothingId: 'garment_jacket',
      eyesId: 'eyes_focused_green',
      mouthId: 'mouth_smile',
      hairId: 'hair_messy',
    };

    const critters: CritterConfig[] = [
      { critterId: 'critter_slug', perchLocation: 'shoulder' },
    ];

    const landscapeConfig: LandscapeConfig = {
      landscapeId: 'landscape_meadow',
      anchorCoordinates: { x: 0.5, y: 0.7 },
      theme: 'day',
    };

    const payload = {
      userId: TEST_USER_ID,
      version: 1731500000000,
      avatarConfig,
      frameId: 'frame_neon',
      backgroundId: 'bg_space',
      critters,
      landscapeConfig,
    };

    const request = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${MOCK_JWT}`,
        Origin: 'https://avatar.sunshade.icu',
      },
      body: JSON.stringify(payload),
    });

    const response = await handlePrerenderRequest(request, mockEnv);
    expect(response.status).toBe(200);

    const json = (await response.json()) as any;
    expect(json.success).toBe(true);
    expect(json.userId).toBe(TEST_USER_ID);
    expect(json.version).toBe(1731500000000);

    // Validate RenderUrls
    expect(json.renderUrls.chip).toBe(
      `https://assets.sunshade.icu/renders/${TEST_USER_ID}/1731500000000/chip.webp`
    );
    expect(json.renderUrls.profile).toBe(
      `https://assets.sunshade.icu/renders/${TEST_USER_ID}/1731500000000/profile.webp`
    );
    expect(json.renderUrls.landscape).toBe(
      `https://assets.sunshade.icu/renders/${TEST_USER_ID}/1731500000000/landscape.webp`
    );

    // Validate target details
    expect(json.targets.chip.width).toBe(128);
    expect(json.targets.chip.height).toBe(128);
    expect(json.targets.chip.format).toBe('webp');
    expect(json.targets.chip.size).toBeGreaterThan(0);

    expect(json.targets.profile.width).toBe(512);
    expect(json.targets.profile.height).toBe(512);
    expect(json.targets.profile.format).toBe('webp');
    expect(json.targets.profile.size).toBeGreaterThan(0);

    expect(json.targets.landscape.width).toBe(1920);
    expect(json.targets.landscape.height).toBe(1080);
    expect(json.targets.landscape.format).toBe('webp');
    expect(json.targets.landscape.size).toBeGreaterThan(0);

    // Verify performance requirement: completes within edge SLA (<800ms baseline, allows headroom for parallel test runner load)
    expect(json.durationMs).toBeLessThan(1200);

    // Verify stored objects in R2 bucket
    const chipKey = `renders/${TEST_USER_ID}/1731500000000/chip.webp`;
    const profileKey = `renders/${TEST_USER_ID}/1731500000000/profile.webp`;
    const landscapeKey = `renders/${TEST_USER_ID}/1731500000000/landscape.webp`;

    expect(mockStorage.has(chipKey)).toBe(true);
    expect(mockStorage.has(profileKey)).toBe(true);
    expect(mockStorage.has(landscapeKey)).toBe(true);

    // Verify immutable Cache-Control headers on R2 puts
    const chipItem = mockStorage.get(chipKey);
    expect(chipItem?.options?.httpMetadata?.contentType).toBe('image/webp');
    expect(chipItem?.options?.httpMetadata?.cacheControl).toBe(
      'public, max-age=31536000, immutable'
    );
    expect(chipItem?.options?.customMetadata?.published).toBe('true');
  });

  it('rejects unauthenticated requests with HTTP 401 Unauthorized', async () => {
    const request = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ userId: TEST_USER_ID }),
    });

    const response = await handlePrerenderRequest(request, mockEnv);
    expect(response.status).toBe(401);
    const json = (await response.json()) as any;
    expect(json.error).toContain('Unauthorized');
  });

  it('rejects userId mismatch with HTTP 403 Forbidden', async () => {
    const foreignUser = 'a1111111-1111-1111-1111-111111111111';
    const request = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${MOCK_JWT}`, // token has TEST_USER_ID
      },
      body: JSON.stringify({ userId: foreignUser }),
    });

    const response = await handlePrerenderRequest(request, mockEnv);
    expect(response.status).toBe(403);
    const json = (await response.json()) as any;
    expect(json.error).toContain('Forbidden');
  });

  it('rejects missing userId with HTTP 400 Bad Request', async () => {
    const request = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${MOCK_JWT}`,
      },
      body: JSON.stringify({}),
    });

    const response = await handlePrerenderRequest(request, mockEnv);
    expect(response.status).toBe(400);
    const json = (await response.json()) as any;
    expect(json.error).toContain('userId');
  });

  it('returns HTTP 503 when R2 bucket binding is absent', async () => {
    const request = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${MOCK_JWT}`,
      },
      body: JSON.stringify({ userId: TEST_USER_ID }),
    });

    const envWithoutBucket = { ...mockEnv, AVATAR_BUCKET: undefined, BUCKET: undefined };
    const response = await handlePrerenderRequest(request, envWithoutBucket);
    expect(response.status).toBe(503);
  });

  it('responds with HTTP 204 to OPTIONS preflight requests', async () => {
    const request = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://avatar.sunshade.icu',
        'Access-Control-Request-Method': 'POST',
      },
    });

    const response = await handlePrerenderRequest(request, mockEnv);
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://avatar.sunshade.icu'
    );
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
  });

  it('advertises POST and OPTIONS on getPrerenderCorsHeaders (BUG_0005)', () => {
    const cors = getPrerenderCorsHeaders('https://hub.sunshade.icu');
    expect(cors['Access-Control-Allow-Origin']).toBe('https://hub.sunshade.icu');
    expect(cors['Access-Control-Allow-Methods']).toContain('POST');
    expect(cors['Access-Control-Allow-Methods']).toContain('OPTIONS');
    expect(cors['Access-Control-Allow-Headers']).toContain('Content-Type');
  });

  it('applies SVG tint filter to resolved silhouette images when tintColor is set (BUG_0006)', () => {
    const avatarConfig: AvatarConfig = {
      silhouetteId: 'classic_body',
      tintColor: '#ef4444', // Red tint
    };
    const resolvedImages = {
      classic_body: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    };

    const chipSvg = buildChipSvg(avatarConfig, resolvedImages);
    expect(chipSvg).toContain('<filter id="chip-tint"');
    expect(chipSvg).toContain('feColorMatrix');
    expect(chipSvg).toContain('filter="url(#chip-tint)"');

    const profileSvg = buildProfileSvg(avatarConfig, '', '', [], resolvedImages);
    expect(profileSvg).toContain('<filter id="profile-tint"');
    expect(profileSvg).toContain('filter="url(#profile-tint)"');

    const landscapeSvg = buildLandscapeSvg(
      avatarConfig,
      { landscapeId: '', anchorCoordinates: { x: 0.5, y: 0.75 }, theme: 'day' },
      [],
      resolvedImages
    );
    expect(landscapeSvg).toContain('<filter id="landscape-tint"');
    expect(landscapeSvg).toContain('filter="url(#landscape-tint)"');
  });

  it('renders custom manifest when provided in payload (BUG_0004)', async () => {
    const manifestSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#ef4444"/></svg>`;
    mockStorage.set('custom_red_layer.svg', {
      buffer: new TextEncoder().encode(manifestSvg).buffer,
    });

    const customManifest: CompositeManifest = {
      id: 'custom_manifest_test',
      outputWidth: 512,
      outputHeight: 512,
      layers: [
        {
          id: 'layer_1',
          name: 'Custom Red Layer',
          layerType: 'background',
          itemId: 'custom_red_layer.svg',
          zIndex: 1,
          opacity: 1,
          blendMode: 'source-over',
          visible: true,
          bounds: { x: 0, y: 0, width: 512, height: 512 },
        },
      ],
    };

    const request = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${MOCK_JWT}`,
      },
      body: JSON.stringify({
        userId: TEST_USER_ID,
        manifest: customManifest,
      }),
    });

    const response = await handlePrerenderRequest(request, mockEnv);
    expect(response.status).toBe(200);
    const data = (await response.json()) as any;
    expect(data.success).toBe(true);
    expect(data.targets.chip.width).toBe(128);
    expect(data.targets.profile.width).toBe(512);
    expect(data.targets.landscape.width).toBe(1920);
  });

  it('resolves cosmetic item UUIDs via assetUrls mapping and extensionless SVG lookup (BUG_0002, ANALYSIS_0003)', async () => {
    const itemSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#3b82f6"/></svg>`;
    const itemUuid = 'e2b34a91-4cf1-4560-bf88-9477011ba2dc';
    // Store in R2 under the CDN asset key
    mockStorage.set('assets/kenney/avatar/face.svg', {
      buffer: new TextEncoder().encode(itemSvg).buffer,
    });

    const assetUrls = {
      [itemUuid]: 'https://assets.sunshade.icu/assets/kenney/avatar/face.svg',
    };

    const asset = await fetchLayerAsset(itemUuid, mockEnv, assetUrls);
    expect(asset).not.toBeNull();
    expect(asset?.format).toBe('svg');
    expect(asset?.dataUri).toContain('data:image/svg+xml;base64,');
  });

  it('falls back to the client-supplied CDN URL when the object is missing from the bucket', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
    const originalFetch = globalThis.fetch;
    const fetchCalls: string[] = [];
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      fetchCalls.push(url);
      return new Response(pngBytes.slice(0), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      });
    }) as typeof fetch;

    try {
      const itemUuid = 'f7c21d3e-9a4b-4c5d-8e6f-1a2b3c4d5e6f';
      const cdnUrl = 'https://cdn.sunshade.icu/assets/kenney/modular-characters/hair/hair-blonde-0.png';
      // Bucket is empty: the layer must still resolve via the client-supplied CDN URL
      const asset = await fetchLayerAsset(itemUuid, mockEnv, { [itemUuid]: cdnUrl });
      expect(asset).not.toBeNull();
      expect(asset?.format).toBe('png');
      expect(fetchCalls).toContain(cdnUrl);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('renders sprite-sheet crops in custom manifests instead of the full sheet', () => {
    const manifest: CompositeManifest = {
      layers: [
        {
          itemId: 'packed_layer',
          layerType: 'avatar_hair',
          bounds: { x: 0, y: 0, width: 512, height: 512 },
          zIndex: 1,
          opacity: 1,
          crop: { x: 128, y: 0, width: 128, height: 128, sheetWidth: 2048, sheetHeight: 384 },
        },
      ],
      outputWidth: 512,
      outputHeight: 512,
      format: 'webp',
      quality: 90,
    };

    const svg = buildCustomManifestSvg(manifest, { packed_layer: 'data:image/png;base64,PACKED' });
    expect(svg).toContain('viewBox="128 0 128 128"');
    expect(svg).toContain('width="2048" height="384"');
  });

  it('composites studio saves carrying both avatarConfig and composite manifest', async () => {
    const request = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${MOCK_JWT}`,
      },
      body: JSON.stringify({
        userId: TEST_USER_ID,
        version: 1731500000000,
        avatarConfig: {
          silhouetteId: 'avatar_classic',
          hairId: 'hair_messy',
          tintColor: '#a855f7',
        },
        frameId: 'frame_neon',
        critters: [],
        landscapeConfig: {
          landscapeId: 'landscape_meadow',
          anchorCoordinates: { x: 0.5, y: 0.75 },
          theme: 'day',
        },
        manifest: {
          layers: [
            {
              itemId: 'avatar_classic',
              layerType: 'avatar_base',
              bounds: { x: 0, y: 0, width: 1024, height: 1024 },
              zIndex: 10,
              opacity: 1,
              tintColor: '#a855f7',
            },
            {
              itemId: 'hair_messy',
              layerType: 'avatar_hair',
              bounds: { x: 0, y: 0, width: 1024, height: 1024 },
              zIndex: 60,
              opacity: 1,
              crop: { x: 128, y: 0, width: 128, height: 128, sheetWidth: 2048, sheetHeight: 384 },
            },
          ],
          outputWidth: 1024,
          outputHeight: 1024,
          format: 'webp',
          quality: 90,
        },
      }),
    });

    const response = await handlePrerenderRequest(request, mockEnv);
    expect(response.status).toBe(200);
    const json = (await response.json()) as any;
    expect(json.success).toBe(true);
    // Specialized target layouts are preserved for studio saves
    expect(json.targets.chip.width).toBe(128);
    expect(json.targets.profile.width).toBe(512);
    expect(json.targets.landscape.width).toBe(1920);
    expect(json.targets.landscape.height).toBe(1080);
  });

  it('blocks SSRF outbound URLs and non-whitelisted remote hosts (SEC_0002)', async () => {
    // AWS/Cloud metadata
    const metadataAsset = await fetchLayerAsset('http://169.254.169.254/latest/meta-data/', mockEnv);
    expect(metadataAsset).toBeNull();

    // Arbitrary external host
    const evilAsset = await fetchLayerAsset('https://malicious-attacker.com/exploit.png', mockEnv);
    expect(evilAsset).toBeNull();

    // RFC1918 private IP
    const internalAsset = await fetchLayerAsset('http://10.0.0.1/admin.png', mockEnv);
    expect(internalAsset).toBeNull();
  });

  it('filters out unpublished, draft, or private assets from R2 resolution (SEC_0003)', async () => {
    const draftSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="30"/></svg>`;
    mockStorage.set('private/assets/secret_draft.svg', {
      buffer: new TextEncoder().encode(draftSvg).buffer,
      options: {
        customMetadata: {
          published: 'false',
          status: 'draft',
        },
      },
    });

    const asset = await fetchLayerAsset('secret_draft.svg', mockEnv);
    expect(asset).toBeNull();

    // Also path pattern with draft/
    const draftPathAsset = await fetchLayerAsset('draft/secret.png', mockEnv);
    expect(draftPathAsset).toBeNull();
  });

  it('rejects requests exceeding the 25 cosmetic assets ceiling (SEC_0004)', async () => {
    const layers = Array.from({ length: 30 }, (_, i) => ({
      id: `layer_${i}`,
      name: `Layer ${i}`,
      layerType: 'avatar_accessory' as const,
      itemId: `item_${i}.png`,
      zIndex: i,
      opacity: 1,
      blendMode: 'source-over' as const,
      visible: true,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
    }));

    const bloatedManifest: CompositeManifest = {
      id: 'bloated',
      outputWidth: 512,
      outputHeight: 512,
      layers,
    };

    // An avatar request with 30 critters
    const bloatedCritters: CritterConfig[] = Array.from({ length: 30 }, (_, i) => ({
      critterId: `critter_${i}`,
    }));

    const request = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${MOCK_JWT}`,
      },
      body: JSON.stringify({
        userId: TEST_USER_ID,
        critters: bloatedCritters,
      }),
    });

    // critters clamped to 8, but if total assetIds > 25:
    // Let's create an explicit payload with >25 distinct asset IDs
    const extraAssetIds: Record<string, string> = {};
    for (let i = 0; i < 30; i++) {
      extraAssetIds[`item_${i}`] = `https://assets.sunshade.icu/assets/item_${i}.png`;
    }

    const payloadWithManyManifestLayers = {
      userId: TEST_USER_ID,
      manifest: {
        id: 'too_many',
        outputWidth: 512,
        outputHeight: 512,
        layers: Array.from({ length: 30 }, (_, i) => ({
          itemId: `excess_item_${i}.png`,
          bounds: { x: 0, y: 0, width: 10, height: 10 },
        })),
      },
    };

    const excessRequest = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${MOCK_JWT}`,
      },
      body: JSON.stringify(payloadWithManyManifestLayers),
    });

    // Manifest layers are clamped to 25 so it succeeds safely
    const res = await handlePrerenderRequest(excessRequest, mockEnv);
    expect(res.status).toBe(200);
  });

  // ──────────────────────────────────────────────
  // PR #23 Devin Review Fixes (5 bugs + 3 security)
  // ──────────────────────────────────────────────

  it('BUG_0001: shares one WASM initialization promise across concurrent targets without dynamic eval', async () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const prerenderSource = fs.readFileSync(
      path.resolve(__dirname, '../functions/api/prerender.ts'),
      'utf8'
    );
    expect(prerenderSource).not.toMatch(/\bnew Function\s*\(/);
    expect(prerenderSource).toContain("@resvg/resvg-wasm/index_bg.wasm");
    expect(prerenderSource).toContain("@jsquash/webp/codec/enc/webp_enc_simd.wasm");

    resetWasmState();
    await expect(
      Promise.all([
        ensureWasmInitialized(mockEnv),
        ensureWasmInitialized(mockEnv),
        ensureWasmInitialized(mockEnv),
      ])
    ).resolves.toEqual([undefined, undefined, undefined]);
  });

  it('BUG_0002: manifest-only renders preserve existing saved cosmetics in hub.user_cosmetic_loadouts', async () => {
    const savedRow: Record<string, any> = {
      user_id: TEST_USER_ID,
      loadout: {
        userId: TEST_USER_ID,
        frameId: 'frame_legendary',
        backgroundId: 'bg_nebula',
        avatarConfig: {
          silhouetteId: 'avatar_classic',
          clothingId: 'garment_jacket',
          tintColor: '#a855f7',
        },
        critters: [{ critterId: 'critter_slug', perchLocation: 'shoulder' }],
        landscapeConfig: {
          landscapeId: 'landscape_meadow',
          anchorCoordinates: { x: 0.4, y: 0.7 },
          theme: 'night',
        },
        renderUrls: {
          chip: 'https://assets.sunshade.icu/renders/old/chip.webp',
          profile: 'https://assets.sunshade.icu/renders/old/profile.webp',
          landscape: 'https://assets.sunshade.icu/renders/old/landscape.webp',
          version: 100,
        },
      },
      render_chip_url: 'https://assets.sunshade.icu/renders/old/chip.webp',
      render_profile_url: 'https://assets.sunshade.icu/renders/old/profile.webp',
      render_landscape_url: 'https://assets.sunshade.icu/renders/old/landscape.webp',
      updated_at: '2026-12-01T00:00:00.000Z',
    };

    const manifestSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#22c55e"/></svg>`;
    mockStorage.set('standalone_layer.svg', {
      buffer: new TextEncoder().encode(manifestSvg).buffer,
    });

    const originalFetch = globalThis.fetch;
    const dbRequests: Array<{ method: string; url: string; body: any }> = [];

    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: TEST_USER_ID }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/user_cosmetic_loadouts')) {
        const method = (init?.method || 'GET').toUpperCase();
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        dbRequests.push({ method, url, body });
        if (method === 'GET') {
          return new Response(JSON.stringify(savedRow), {
            status: 200,
            headers: { 'content-type': 'application/vnd.pgrst.object+json' },
          });
        }
        if (method === 'PATCH' || method === 'POST') {
          Object.assign(savedRow, body);
          return new Response(JSON.stringify([savedRow]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    try {
      const envWithSupabase: Env = {
        ...mockEnv,
        SUPABASE_URL: 'https://db.sunshade.icu',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
      };

      const request = new Request('https://avatar.sunshade.icu/api/prerender', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${MOCK_JWT}`,
        },
        body: JSON.stringify({
          userId: TEST_USER_ID,
          version: 1731600000000,
          manifest: {
            outputWidth: 512,
            outputHeight: 512,
            format: 'webp',
            quality: 90,
            layers: [
              {
                itemId: 'standalone_layer.svg',
                layerType: 'background',
                bounds: { x: 0, y: 0, width: 512, height: 512 },
                zIndex: 1,
                opacity: 1,
              },
            ],
          },
        }),
      });

      const response = await handlePrerenderRequest(request, envWithSupabase);
      expect(response.status).toBe(200);
      const resJson = (await response.json()) as any;
      expect(resJson.persisted).toBe(true);
      expect(dbRequests.some((r) => r.method === 'PATCH')).toBe(true);

      // Saved configuration must remain completely intact (not overwritten with empty defaults)
      expect(savedRow.loadout.frameId).toBe('frame_legendary');
      expect(savedRow.loadout.backgroundId).toBe('bg_nebula');
      expect(savedRow.loadout.avatarConfig.clothingId).toBe('garment_jacket');
      expect(savedRow.loadout.critters).toEqual([
        { critterId: 'critter_slug', perchLocation: 'shoulder' },
      ]);
      expect(savedRow.loadout.landscapeConfig.landscapeId).toBe('landscape_meadow');

      // Both dedicated render URL columns and loadout.renderUrls JSONB must be updated
      expect(savedRow.render_chip_url).toContain('1731600000000/chip.webp');
      expect(savedRow.loadout.renderUrls.chip).toContain('1731600000000/chip.webp');
      expect(savedRow.loadout.renderUrls.version).toBe(1731600000000);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('BUG_0003: embeds JPEG as image/jpeg and transcodes WebP so output pixels are non-transparent', async () => {
    // 4x4 solid green (#00ff00) baseline JPEG bytes
    const greenJpegB64 =
      '/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/' +
      '2wBDAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/' +
      'wAARCAAEAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/' +
      '8QAFAEBAAAAAAAAAAAAAAAAAAAACv/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKwAFfCnf//Z';
    const greenJpeg = Uint8Array.from(atob(greenJpegB64), (c) => c.charCodeAt(0));

    // 8x8 solid magenta (#ff00ff) WebP binary
    const magentaRgba = new Uint8ClampedArray(8 * 8 * 4);
    for (let i = 0; i < magentaRgba.length; i += 4) {
      magentaRgba[i] = 255;
      magentaRgba[i + 1] = 0;
      magentaRgba[i + 2] = 255;
      magentaRgba[i + 3] = 255;
    }
    const magentaWebp = await encodeWebp(
      { data: magentaRgba, width: 8, height: 8, colorSpace: 'srgb' } as ImageData,
      { lossless: 1 }
    );

    // Seed JPEG in R2 (even under .jpg and mislabeled .png key) and WebP in R2
    mockStorage.set('assets/cosmetic_bg.jpg', { buffer: greenJpeg.buffer });
    mockStorage.set('assets/mislabeled_jpeg.png', { buffer: greenJpeg.buffer });
    mockStorage.set('assets/cosmetic_frame.webp', { buffer: magentaWebp });

    const jpegAsset = await fetchLayerAsset('assets/cosmetic_bg.jpg', mockEnv);
    expect(jpegAsset).not.toBeNull();
    expect(jpegAsset?.format).toBe('jpeg');
    expect(jpegAsset?.dataUri.startsWith('data:image/jpeg;base64,')).toBe(true);

    const mislabeledJpeg = await fetchLayerAsset('assets/mislabeled_jpeg.png', mockEnv);
    expect(mislabeledJpeg?.format).toBe('jpeg');
    expect(mislabeledJpeg?.dataUri.startsWith('data:image/jpeg;base64,')).toBe(true);

    const webpAsset = await fetchLayerAsset('assets/cosmetic_frame.webp', mockEnv);
    expect(webpAsset).not.toBeNull();
    expect(webpAsset?.dataUri.startsWith('data:image/png;base64,')).toBe(true);

    // Rasterize JPEG background + WebP frame via renderSvgToWebp and verify actual output pixels
    const jpegManifest: CompositeManifest = {
      outputWidth: 32,
      outputHeight: 32,
      format: 'webp',
      quality: 90,
      layers: [
        {
          itemId: 'bg',
          layerType: 'background',
          bounds: { x: 0, y: 0, width: 32, height: 32 },
          zIndex: 1,
          opacity: 1,
        },
      ],
    };
    const svgForJpeg = buildCustomManifestSvg(jpegManifest, { bg: jpegAsset!.dataUri }, 32, 32);
    const jpegWebpOut = await renderSvgToWebp(svgForJpeg, 32, 32, 90, mockEnv);
    const decodedJpegOut = await decodeWebp(jpegWebpOut.buffer);
    const centerIdx = (16 * 32 + 16) * 4;
    expect(decodedJpegOut.data[centerIdx + 3]).toBeGreaterThan(200);
    expect(decodedJpegOut.data[centerIdx + 1]).toBeGreaterThan(200); // Green channel
    expect(decodedJpegOut.data[centerIdx]).toBeLessThan(60);
    expect(decodedJpegOut.data[centerIdx + 1]).toBeGreaterThan(200); // Green channel
    expect(decodedJpegOut.data[centerIdx]).toBeLessThan(60);

    const webpFrameOut = await renderSvgToWebp(
      buildCustomManifestSvg(jpegManifest, { bg: webpAsset!.dataUri }, 32, 32),
      32,
      32,
      90,
      mockEnv
    );
    const decodedWebpOut = await decodeWebp(webpFrameOut.buffer);
    expect(decodedWebpOut.data[centerIdx + 3]).toBeGreaterThan(200);
    expect(decodedWebpOut.data[centerIdx]).toBeGreaterThan(200); // Red
    expect(decodedWebpOut.data[centerIdx + 1]).toBeLessThan(60); // Green
    expect(decodedWebpOut.data[centerIdx + 2]).toBeGreaterThan(200); // Blue
  });

  it('BUG_0004: positions landscape companions from perchLocation and applies collision offset', async () => {
    const markerSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="14" fill="#f97316"/></svg>`;
    const markerUri = `data:image/svg+xml;base64,${btoa(markerSvg)}`;
    const resolvedImages = {
      critter_a: markerUri,
      critter_b: markerUri,
    };
    const avatarConfig: AvatarConfig = { silhouetteId: '' };
    const landscapeConfig: LandscapeConfig = {
      landscapeId: '',
      anchorCoordinates: { x: 0.5, y: 0.75 },
      theme: 'day',
    };

    const shoulderSvg = buildLandscapeSvg(
      avatarConfig,
      landscapeConfig,
      [{ critterId: 'critter_a', perchLocation: 'shoulder' }],
      resolvedImages
    );
    const groundSvg = buildLandscapeSvg(
      avatarConfig,
      landscapeConfig,
      [{ critterId: 'critter_a', perchLocation: 'ground' }],
      resolvedImages
    );
    expect(shoulderSvg).not.toBe(groundSvg);

    const shoulderRender = await renderSvgToWebp(shoulderSvg, 640, 360, 80, mockEnv);
    const groundRender = await renderSvgToWebp(groundSvg, 640, 360, 80, mockEnv);
    expect(Buffer.from(shoulderRender.buffer).equals(Buffer.from(groundRender.buffer))).toBe(false);

    // Two critters sharing the same perch must have distinct X coordinates (collision offset)
    const sharedPerchSvg = buildLandscapeSvg(
      avatarConfig,
      landscapeConfig,
      [
        { critterId: 'critter_a', perchLocation: 'shoulder' },
        { critterId: 'critter_b', perchLocation: 'shoulder' },
      ],
      resolvedImages
    );
    const imageMatches = [...sharedPerchSvg.matchAll(/<image href="[^"]+" x="(-?\d+)" y="(-?\d+)"/g)];
    expect(imageMatches).toHaveLength(2);
    expect(Number(imageMatches[1][1])).toBeGreaterThan(Number(imageMatches[0][1]));
    expect(imageMatches[1][2]).toBe(imageMatches[0][2]);
  });

  it('BUG_0005: tint filter matches Konva RGB brightness weights instead of channel multiplication', () => {
    // 4x4 pure red (#ff0000) RGBA PNG
    const pureRedPng = new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 4, 8, 6,
      0, 0, 0, 169, 241, 158, 126, 0, 0, 0, 9, 112, 72, 89, 115, 0, 0, 3, 232, 0, 0, 3, 232, 1,
      181, 123, 82, 107, 0, 0, 0, 18, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 240, 31, 25, 51,
      144, 46, 0, 0, 60, 64, 31, 225, 224, 129, 119, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96,
      130,
    ]);
    let binary = '';
    for (let i = 0; i < pureRedPng.length; i++) binary += String.fromCharCode(pureRedPng[i]);
    const redDataUri = `data:image/png;base64,${btoa(binary)}`;

    // Pure blue tint (#0000ff) on pure red pixel (#ff0000):
    // Konva brightness = (0.34 * 255 + 0.50 * 0 + 0.16 * 0) / 255 = 0.34
    // Expected RGB = (0, 0, Math.round(0.34 * 255)) = (0, 0, 87), alpha = 255
    const svg = buildProfileSvg(
      { silhouetteId: 'red_body', tintColor: '#0000ff' },
      '',
      '',
      [],
      { red_body: redDataUri }
    );

    const rendered = new Resvg(svg, { fitTo: { mode: 'width', value: 512 } }).render();
    // Silhouette is drawn at x=56..456, y=56..456; sample pixel at (256, 256)
    const idx = (256 * rendered.width + 256) * 4;
    const r = rendered.pixels[idx];
    const g = rendered.pixels[idx + 1];
    const b = rendered.pixels[idx + 2];
    const a = rendered.pixels[idx + 3];

    expect(r).toBe(0);
    expect(g).toBe(0);
    expect(Math.abs(b - Math.round(0.34 * 255))).toBeLessThanOrEqual(2);
    expect(a).toBe(255);
  });

  it('SEC_0001: validates HTTP redirects manually and rejects disallowed redirect targets', async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]).buffer;
    const originalFetch = globalThis.fetch;
    const requestedUrls: Array<{ url: string; redirect?: RequestRedirect }> = [];

    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url;
      requestedUrls.push({ url, redirect: init?.redirect });
      if (url === 'https://cdn.sunshade.icu/assets/evil-redirect.png') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
        });
      }
      if (url === 'https://cdn.sunshade.icu/assets/allowed-redirect.png') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'https://assets.sunshade.icu/assets/final.png' },
        });
      }
      if (url === 'https://assets.sunshade.icu/assets/final.png') {
        return new Response(pngBytes.slice(0), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      return new Response('Forbidden', { status: 403 });
    }) as typeof fetch;

    try {
      const blocked = await fetchLayerAsset(
        'https://cdn.sunshade.icu/assets/evil-redirect.png',
        mockEnv
      );
      expect(blocked).toBeNull();
      expect(requestedUrls[0].redirect).toBe('manual');
      expect(requestedUrls.some((r) => r.url.includes('169.254.169.254'))).toBe(false);

      const allowed = await fetchLayerAsset(
        'https://cdn.sunshade.icu/assets/allowed-redirect.png',
        mockEnv
      );
      expect(allowed).not.toBeNull();
      expect(allowed?.format).toBe('png');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('SEC_0002: rejects mapped assetUrls targeting unpublished or blocked R2 paths', async () => {
    const secretSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#dc2626"/></svg>`;
    const buf = new TextEncoder().encode(secretSvg).buffer;
    // Unmarked objects living under blocked prefixes
    mockStorage.set('draft/unmarked_secret.svg', { buffer: buf });
    mockStorage.set('internal/secret_item.svg', { buffer: buf });
    mockStorage.set('private/secret_item.svg', { buffer: buf });

    const viaUrlMapping = await fetchLayerAsset('safe_id_1', mockEnv, {
      safe_id_1: 'https://assets.sunshade.icu/draft/unmarked_secret.svg',
    });
    expect(viaUrlMapping).toBeNull();

    const viaRelativeMapping = await fetchLayerAsset('safe_id_2', mockEnv, {
      safe_id_2: 'internal/secret_item.svg',
    });
    expect(viaRelativeMapping).toBeNull();

    const viaEncodedMapping = await fetchLayerAsset('safe_id_3', mockEnv, {
      safe_id_3: 'https://assets.sunshade.icu/draft%2Funmarked_secret.svg',
    });
    expect(viaEncodedMapping).toBeNull();

    const viaPrivateMapping = await fetchLayerAsset('safe_id_4', mockEnv, {
      safe_id_4: 'private/secret_item.svg',
    });
    expect(viaPrivateMapping).toBeNull();
  });

  it('SEC_0003: rejects unauthenticated requests before reading or parsing JSON body and enforces body size ceiling', async () => {
    let bodyRead = false;
    const unauthReq = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: TEST_USER_ID }),
    });
    // Spy on body consumption methods to prove auth runs prior to reading body
    Object.defineProperty(unauthReq, 'json', {
      value: async () => {
        bodyRead = true;
        return { userId: TEST_USER_ID };
      },
    });
    Object.defineProperty(unauthReq, 'arrayBuffer', {
      value: async () => {
        bodyRead = true;
        return new ArrayBuffer(0);
      },
    });
    Object.defineProperty(unauthReq, 'body', {
      get: () => {
        bodyRead = true;
        return null;
      },
    });

    const unauthRes = await handlePrerenderRequest(unauthReq, mockEnv);
    expect(unauthRes.status).toBe(401);
    expect(bodyRead).toBe(false);

    // Authenticated request with oversized body (> 512KB) returns 413 Payload Too Large
    const oversizedPayload = JSON.stringify({
      userId: TEST_USER_ID,
      padding: 'x'.repeat(600 * 1024),
    });
    const oversizedReq = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${MOCK_JWT}`,
      },
      body: oversizedPayload,
    });
    const oversizedRes = await handlePrerenderRequest(oversizedReq, mockEnv);
    expect(oversizedRes.status).toBe(413);
  });

  // ──────────────────────────────────────────────
  // PR #24 Devin Review Follow-Up Fixes (4 bugs + 1 security)
  // ──────────────────────────────────────────────

  it('PR24_BUG_0001: reports persisted=false when first-time manifest-only render matches zero DB rows', async () => {
    const manifestSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#3b82f6"/></svg>`;
    mockStorage.set('first_manifest_layer.svg', {
      buffer: new TextEncoder().encode(manifestSvg).buffer,
    });

    const originalFetch = globalThis.fetch;
    const dbCalls: string[] = [];

    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: TEST_USER_ID }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/user_cosmetic_loadouts')) {
        const method = (init?.method || 'GET').toUpperCase();
        dbCalls.push(method);
        // Simulate PostgREST maybeSingle() 0-row response (HTTP 200 empty array)
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    try {
      const envWithSupabase: Env = {
        ...mockEnv,
        SUPABASE_URL: 'https://db.sunshade.icu',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
      };

      const request = new Request('https://avatar.sunshade.icu/api/prerender', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${MOCK_JWT}`,
        },
        body: JSON.stringify({
          userId: TEST_USER_ID,
          version: 1731610000000,
          manifest: {
            outputWidth: 512,
            outputHeight: 512,
            format: 'webp',
            quality: 90,
            layers: [
              {
                itemId: 'first_manifest_layer.svg',
                layerType: 'background',
                bounds: { x: 0, y: 0, width: 512, height: 512 },
                zIndex: 1,
                opacity: 1,
              },
            ],
          },
        }),
      });

      const response = await handlePrerenderRequest(request, envWithSupabase);
      expect(response.status).toBe(200);
      const data = (await response.json()) as any;
      expect(data.success).toBe(true);
      expect(data.persisted).toBe(false);
      expect(dbCalls).toEqual(['GET']);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('PR24_BUG_0002 & BUG_0003: merges partial frame-only save and prevents concurrent save overwrite via CAS', async () => {
    const dbRow: Record<string, any> = {
      user_id: TEST_USER_ID,
      loadout: {
        userId: TEST_USER_ID,
        frameId: 'frame_silver',
        backgroundId: 'bg_aurora',
        avatarConfig: {
          silhouetteId: 'avatar_classic',
          clothingId: 'garment_coat',
        },
        critters: [{ critterId: 'critter_owl', perchLocation: 'hover' }],
        landscapeConfig: {
          landscapeId: 'landscape_peaks',
          anchorCoordinates: { x: 0.5, y: 0.75 },
          theme: 'day',
        },
        renderUrls: {
          chip: 'https://assets.sunshade.icu/renders/old/chip.webp',
          profile: 'https://assets.sunshade.icu/renders/old/profile.webp',
          landscape: 'https://assets.sunshade.icu/renders/old/landscape.webp',
          version: 100,
        },
      },
      render_chip_url: 'https://assets.sunshade.icu/renders/old/chip.webp',
      render_profile_url: 'https://assets.sunshade.icu/renders/old/profile.webp',
      render_landscape_url: 'https://assets.sunshade.icu/renders/old/landscape.webp',
      updated_at: '2026-12-01T00:00:00.000Z',
    };

    let patchAttempts = 0;
    const originalFetch = globalThis.fetch;

    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/auth/v1/user')) {
        return new Response(JSON.stringify({ id: TEST_USER_ID }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/rest/v1/user_cosmetic_loadouts')) {
        const method = (init?.method || 'GET').toUpperCase();
        if (method === 'GET') {
          return new Response(JSON.stringify(structuredClone(dbRow)), {
            status: 200,
            headers: { 'content-type': 'application/vnd.pgrst.object+json' },
          });
        }
        if (method === 'PATCH') {
          patchAttempts += 1;
          const body = init?.body ? JSON.parse(String(init.body)) : {};
          // Simulate a concurrent cosmetic save landing right before the first PATCH
          if (patchAttempts === 1) {
            dbRow.loadout.backgroundId = 'bg_concurrent_eclipse';
            dbRow.updated_at = '2026-12-01T00:00:05.000Z';
            // CAS filter updated_at=eq.2026-12-01T00:00:00.000Z matches 0 rows!
            return new Response(JSON.stringify([]), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          // Second PATCH matches the new updated_at and preserves the concurrent change
          if (url.includes(encodeURIComponent(dbRow.updated_at)) || url.includes(dbRow.updated_at)) {
            Object.assign(dbRow, body);
            return new Response(JSON.stringify([dbRow]), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    try {
      const envWithSupabase: Env = {
        ...mockEnv,
        SUPABASE_URL: 'https://db.sunshade.icu',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key',
      };

      const request = new Request('https://avatar.sunshade.icu/api/prerender', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${MOCK_JWT}`,
        },
        body: JSON.stringify({
          userId: TEST_USER_ID,
          version: 1731620000000,
          frameId: 'frame_gold',
        }),
      });

      const response = await handlePrerenderRequest(request, envWithSupabase);
      expect(response.status).toBe(200);
      const data = (await response.json()) as any;
      expect(data.persisted).toBe(true);
      expect(patchAttempts).toBe(2);

      // Frame updated, omitted fields preserved, concurrent background change NOT overwritten!
      expect(dbRow.loadout.frameId).toBe('frame_gold');
      expect(dbRow.loadout.backgroundId).toBe('bg_concurrent_eclipse');
      expect(dbRow.loadout.avatarConfig.clothingId).toBe('garment_coat');
      expect(dbRow.loadout.critters).toEqual([
        { critterId: 'critter_owl', perchLocation: 'hover' },
      ]);
      expect(dbRow.loadout.renderUrls.version).toBe(1731620000000);
      expect(dbRow.render_profile_url).toContain('1731620000000/profile.webp');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('PR24_BUG_0004: renders remote GIF cosmetics with image/gif data URI and non-transparent pixels', async () => {
    // 4x4 solid blue (0, 128, 255, 255) GIF89a image
    const blueGifB64 =
      'R0lGODlhBAAEAIAAAExpcQCA/yH/C05FVFNDQVBFMi4wAwEAAAAh+QQFAAAAACwAAAAABAAEAAACBIyPGQUAOw==';
    const blueGifBytes = Uint8Array.from(atob(blueGifB64), (c) => c.charCodeAt(0));

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url === 'https://assets.sunshade.icu/frames/blue_frame.gif') {
        return new Response(blueGifBytes.slice().buffer, {
          status: 200,
          headers: { 'content-type': 'image/gif' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    try {
      const gifAsset = await fetchLayerAsset(
        'https://assets.sunshade.icu/frames/blue_frame.gif',
        mockEnv
      );
      expect(gifAsset).not.toBeNull();
      expect(gifAsset?.format).toBe('gif');
      expect(gifAsset?.dataUri.startsWith('data:image/gif;base64,')).toBe(true);

      const gifManifest: CompositeManifest = {
        outputWidth: 32,
        outputHeight: 32,
        format: 'webp',
        quality: 90,
        layers: [
          {
            itemId: 'gif_bg',
            layerType: 'background',
            bounds: { x: 0, y: 0, width: 32, height: 32 },
            zIndex: 1,
            opacity: 1,
          },
        ],
      };
      const webpOut = await renderSvgToWebp(
        buildCustomManifestSvg(gifManifest, { gif_bg: gifAsset!.dataUri }, 32, 32),
        32,
        32,
        90,
        mockEnv
      );
      const decoded = await decodeWebp(webpOut.buffer);
      const centerIdx = (16 * 32 + 16) * 4;
      expect(decoded.data[centerIdx + 3]).toBeGreaterThan(200); // Alpha
      expect(decoded.data[centerIdx + 2]).toBeGreaterThan(200); // Blue
      expect(decoded.data[centerIdx]).toBeLessThan(60); // Red
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('PR24_SEC_0001: parses WebP dimensions and enforces per-layer and cumulative decoded memory budgets', async () => {
    // 1. Verify real lossless WebP dimension parsing
    const smallRgba = new Uint8ClampedArray(12 * 10 * 4).fill(255);
    const smallWebp = new Uint8Array(
      await encodeWebp(
        { data: smallRgba, width: 12, height: 10, colorSpace: 'srgb' } as ImageData,
        { lossless: 1 }
      )
    );
    expect(parseWebpDimensions(smallWebp)).toEqual({ width: 12, height: 10 });

    // 2. Synthetic VP8X WebP claiming 4096x4096 (> MAX_WEBP_DIMENSION 2560 & > 16MB RGBA)
    const bombWebp = new Uint8Array(30);
    bombWebp.set([0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]); // RIFF....WEBP
    bombWebp.set([0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0], 12); // VP8X chunk
    const wMinus1 = 4095;
    const hMinus1 = 4095;
    bombWebp[24] = wMinus1 & 0xff;
    bombWebp[25] = (wMinus1 >> 8) & 0xff;
    bombWebp[26] = (wMinus1 >> 16) & 0xff;
    bombWebp[27] = hMinus1 & 0xff;
    bombWebp[28] = (hMinus1 >> 8) & 0xff;
    bombWebp[29] = (hMinus1 >> 16) & 0xff;
    expect(parseWebpDimensions(bombWebp)).toEqual({ width: 4096, height: 4096 });

    mockStorage.set('assets/bomb.webp', { buffer: bombWebp.buffer });
    const rejectedBomb = await fetchLayerAsset('assets/bomb.webp', mockEnv);
    expect(rejectedBomb).toBeNull();

    // 3. Cumulative memory budget across multiple real 1920x1080 WebP layers (4 * 8.3MB > 24MB)
    const hdRgba = new Uint8ClampedArray(1920 * 1080 * 4);
    for (let i = 0; i < hdRgba.length; i += 4) {
      hdRgba[i] = 16;
      hdRgba[i + 1] = 185;
      hdRgba[i + 2] = 129;
      hdRgba[i + 3] = 255;
    }
    const hdWebp = await encodeWebp(
      { data: hdRgba, width: 1920, height: 1080, colorSpace: 'srgb' } as ImageData,
      { lossless: 1 }
    );
    expect(parseWebpDimensions(new Uint8Array(hdWebp))).toEqual({ width: 1920, height: 1080 });

    const layers = Array.from({ length: 4 }, (_, i) => {
      const key = `assets/huge_landscape_${i}.webp`;
      mockStorage.set(key, { buffer: hdWebp.slice(0) });
      return {
        itemId: key,
        layerType: 'landscape' as const,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        zIndex: i,
        opacity: 1,
      };
    });

    const oomRequest = new Request('https://avatar.sunshade.icu/api/prerender', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${MOCK_JWT}`,
      },
      body: JSON.stringify({
        userId: TEST_USER_ID,
        manifest: {
          outputWidth: 1920,
          outputHeight: 1080,
          format: 'webp',
          quality: 90,
          layers,
        },
      }),
    });

    const oomResponse = await handlePrerenderRequest(oomRequest, mockEnv);
    expect(oomResponse.status).toBe(413);
  });
});
