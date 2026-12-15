import { test, expect } from '@playwright/test';
import {
  injectE2EAuthCookie,
  setupStudioMockRoutes,
  E2E_USER_ID,
} from './fixtures/mockAssets';

test.describe('TASK-AVATAR-E2E-TESTS: Multi-Layer Pre-Rendering Visual Regression Suite', () => {
  test('renders initial studio stage cleanly without text ghosting or runtime errors', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await setupStudioMockRoutes(page, { authenticated: false });
    await page.goto('/');

    const stageContainer = page.getByLabel('Avatar canvas stage');
    const stageCanvas = stageContainer.locator('canvas').first();
    await expect(stageContainer).toBeVisible();
    await expect(stageCanvas).toBeVisible();

    // Verify clean canvas stage visual baseline (canvas-only avoids cross-OS header font wrapping diffs)
    await expect(stageCanvas).toHaveScreenshot('studio-initial.png');
    expect(errors).toEqual([]);
  });

  test('composes all 5 z-ordered layers with RGBA tinting and passes visual regression', async ({
    page,
  }) => {
    await setupStudioMockRoutes(page, { authenticated: false });
    await page.goto('/');

    const isMobile = (page.viewportSize()?.width ?? 1280) < 768;
    const ensureDrawerOpen = async () => {
      if (isMobile) {
        const panel = page.getByLabel('Customization inspector');
        const box = await panel.boundingBox();
        if (!box || box.y >= (page.viewportSize()?.height ?? 844) - 10) {
          await page.getByLabel('Toggle inspector').click();
        }
      }
    };

    await ensureDrawerOpen();

    // 1. Frame layer
    await page.getByRole('tab', { name: 'Frame' }).click();
    await page.getByRole('button', { name: /E2E Gold Frame/i }).click();

    // 2. Background layer
    await page.getByRole('tab', { name: 'Background' }).click();
    await page.getByRole('button', { name: /E2E Sunset Sky/i }).click();

    // 3. Landscape layer
    await page.getByRole('tab', { name: 'Landscape' }).click();
    await page.getByRole('button', { name: /E2E Sky Island/i }).click();

    // 4. Modular Avatar layers + tint
    await page.getByRole('tab', { name: 'Avatar' }).click();
    await page.getByRole('button', { name: /E2E Base Silhouette/i }).click();
    await page.getByRole('button', { name: /E2E Denim Pants/i }).click();
    await page.getByRole('button', { name: /E2E Indigo Hoodie/i }).click();
    await page.getByRole('button', { name: /E2E Emerald Eyes/i }).click();
    await page.getByRole('button', { name: /E2E Amber Spikes/i }).click();
    await page.getByRole('button', { name: /E2E Sun Crown/i }).click();
    await page.getByRole('button', { name: /E2E Starlight Staff/i }).click();

    // Apply tint color
    await page.getByTitle('Crimson').click();

    // 5. Companion critter layer (use ground perch so animation doesn't fluctuate snapshot wildly)
    await page.getByRole('tab', { name: 'Companion' }).click();
    await page.getByRole('button', { name: /E2E Nebula Owl/i }).click();
    await page.getByLabel('Perch position').selectOption('ground');

    if (isMobile) {
      // Close mobile drawer to inspect the full composed stage
      await page.mouse.click(20, 80);
    }

    const stageContainer = page.getByLabel('Avatar canvas stage');
    const stageCanvas = stageContainer.locator('canvas').first();
    // Allow images to decode and Konva layers to draw
    await page.waitForTimeout(350);

    await expect(stageCanvas).toHaveScreenshot('studio-multilayer-composed.png', {
      maxDiffPixelRatio: 0.03,
    });
  });

  test('executes multi-layer pre-rendering pipeline and verifies WebP output dimensions & visuals', async ({
    page,
    context,
  }, testInfo) => {
    // Only run full WASM prerender output check once on desktop to keep suite fast
    test.skip(testInfo.project.name !== 'desktop-chromium', 'Runs on desktop-chromium');

    await injectE2EAuthCookie(context);
    const telemetry = await setupStudioMockRoutes(page, { authenticated: true });
    await page.goto('/');

    // Wait for authenticated session header
    await expect(page.getByText('e2e-tester@sunshade.icu')).toBeVisible();

    // Equip representative multi-layer loadout
    await page.getByRole('tab', { name: 'Frame' }).click();
    await page.getByRole('button', { name: /E2E Gold Frame/i }).click();

    await page.getByRole('tab', { name: 'Background' }).click();
    await page.getByRole('button', { name: /E2E Sunset Sky/i }).click();

    await page.getByRole('tab', { name: 'Landscape' }).click();
    await page.getByRole('button', { name: /E2E Sky Island/i }).click();

    await page.getByRole('tab', { name: 'Avatar' }).click();
    await page.getByRole('button', { name: /E2E Base Silhouette/i }).click();
    await page.getByRole('button', { name: /E2E Indigo Hoodie/i }).click();
    await page.getByRole('button', { name: /E2E Sun Crown/i }).click();

    await page.getByRole('tab', { name: 'Companion' }).click();
    await page.getByRole('button', { name: /E2E Nebula Owl/i }).click();

    // Trigger Save & Pre-Render
    const saveButton = page.getByRole('button', { name: /Save & Pre-Render/i });
    await expect(saveButton).toBeVisible();
    await saveButton.click();

    // Wait until saving completes and both "Saving…" and "Save & Pre-Render" disappear
    await expect(page.getByRole('button', { name: /Saving/i })).toBeHidden({ timeout: 15_000 });
    await expect(saveButton).toBeHidden({ timeout: 15_000 });

    // Assert POST /api/prerender received complete z-ordered CompositeManifest
    expect(telemetry.prerenderRequests).toHaveLength(1);
    const req = telemetry.prerenderRequests[0];
    expect(req.userId).toBe(E2E_USER_ID);
    expect(req.manifest).toBeDefined();

    const layerOrder = req.manifest!.layers.map((l) => l.layerType);
    expect(layerOrder[0]).toBe('background');
    expect(layerOrder[1]).toBe('landscape');
    expect(layerOrder[layerOrder.length - 1]).toBe('avatar_frame');
    expect(layerOrder).toContain('critter');

    // Assert real WebP binaries were generated for all 3 targets
    expect(telemetry.prerenderOutputs.chip?.byteLength).toBeGreaterThan(100);
    expect(telemetry.prerenderOutputs.profile?.byteLength).toBeGreaterThan(100);
    expect(telemetry.prerenderOutputs.landscape?.byteLength).toBeGreaterThan(100);

    // Assert Supabase loadout persistence received the prerender URLs
    expect(telemetry.persistedLoadouts).toHaveLength(1);
    const persisted = telemetry.persistedLoadouts[0];
    expect(String(persisted.render_chip_url)).toContain('/chip.webp');
    expect(String(persisted.render_profile_url)).toContain('/profile.webp');
    expect(String(persisted.render_landscape_url)).toContain('/landscape.webp');

    // Render all 3 WebP pre-render outputs in an isolated inspection grid and verify visually
    const chipB64 = Buffer.from(telemetry.prerenderOutputs.chip!).toString('base64');
    const profileB64 = Buffer.from(telemetry.prerenderOutputs.profile!).toString('base64');
    const landscapeB64 = Buffer.from(telemetry.prerenderOutputs.landscape!).toString('base64');

    await page.setContent(`
      <!doctype html>
      <html>
        <body style="margin:0;padding:16px;background:#020617;display:flex;gap:16px;align-items:flex-start;">
          <img id="chip" src="data:image/webp;base64,${chipB64}" width="128" height="128" />
          <img id="profile" src="data:image/webp;base64,${profileB64}" width="256" height="256" />
          <img id="landscape" src="data:image/webp;base64,${landscapeB64}" width="320" height="180" />
        </body>
      </html>
    `);

    const dims = await page.evaluate(() => {
      const chip = document.getElementById('chip') as HTMLImageElement;
      const profile = document.getElementById('profile') as HTMLImageElement;
      const landscape = document.getElementById('landscape') as HTMLImageElement;
      return {
        chip: [chip.naturalWidth, chip.naturalHeight],
        profile: [profile.naturalWidth, profile.naturalHeight],
        landscape: [landscape.naturalWidth, landscape.naturalHeight],
      };
    });

    expect(dims.chip).toEqual([128, 128]);
    expect(dims.profile).toEqual([512, 512]);
    expect(dims.landscape).toEqual([1920, 1080]);

    await expect(page.locator('body')).toHaveScreenshot('prerender-outputs.png');
  });

  test('supports mobile drawer interaction and Reset View calibration', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile-chromium', 'Runs on mobile-chromium');

    await setupStudioMockRoutes(page, { authenticated: false });
    await page.goto('/');

    // Open mobile inspector drawer
    await page.getByLabel('Toggle inspector').click();
    const drawer = page.getByLabel('Customization inspector');
    await expect(drawer).toBeVisible();

    await page.getByRole('tab', { name: 'Avatar' }).click();
    await page.getByRole('button', { name: /E2E Base Silhouette/i }).click();

    await expect(page).toHaveScreenshot('studio-mobile-drawer.png', {
      maxDiffPixelRatio: 0.05,
    });

    // Dismiss mobile drawer via backdrop tap and test double-tap / wheel zoom + Reset View calibration
    await page.touchscreen.tap(20, 90);
    await page.waitForTimeout(350);

    const stage = page.getByLabel('Avatar canvas stage');
    const box = await stage.boundingBox();
    expect(box).not.toBeNull();

    const cx = box!.x + box!.width / 2;
    const cy = box!.y + box!.height / 2;

    // 1. Short pan (6px > Konva 3px drag threshold, < 10px tap tolerance) within 300ms of a tap
    //    must pan at 1x instead of triggering double-tap 2x zoom
    await page.touchscreen.tap(cx, cy);
    await page.waitForTimeout(50);
    await stage.evaluate((el, coords) => {
      const target = el.querySelector('canvas') || el;
      const makeTouch = (x: number, y: number) =>
        new Touch({ identifier: 1, target, clientX: x, clientY: y });
      target.dispatchEvent(
        new TouchEvent('touchstart', {
          bubbles: true,
          cancelable: true,
          touches: [makeTouch(coords.cx, coords.cy)],
          changedTouches: [makeTouch(coords.cx, coords.cy)],
        })
      );
      target.dispatchEvent(
        new TouchEvent('touchmove', {
          bubbles: true,
          cancelable: true,
          touches: [makeTouch(coords.cx + 6, coords.cy)],
          changedTouches: [makeTouch(coords.cx + 6, coords.cy)],
        })
      );
      target.dispatchEvent(
        new TouchEvent('touchend', {
          bubbles: true,
          cancelable: true,
          touches: [],
          changedTouches: [makeTouch(coords.cx + 6, coords.cy)],
        })
      );
    }, { cx, cy });
    await expect(stage).toHaveAttribute('data-zoom', '1.00');
    await expect(stage).toHaveAttribute('data-pan-x', '6');
    const resetBtn = page.getByTestId('reset-view-button');
    await expect(resetBtn).toBeVisible();

    // 2. Reset via Reset View button, then test 2-finger pinch -> 1-finger surviving pan
    await resetBtn.click();
    await expect(resetBtn).toBeHidden();
    await expect(stage).toHaveAttribute('data-zoom', '1.00');

    await stage.evaluate((el, coords) => {
      const target = el.querySelector('canvas') || el;
      const makeTouch = (id: number, x: number, y: number) =>
        new Touch({ identifier: id, target, clientX: x, clientY: y });
      const t1Start = makeTouch(10, coords.cx - 40, coords.cy);
      const t2Start = makeTouch(11, coords.cx + 40, coords.cy);
      target.dispatchEvent(
        new TouchEvent('touchstart', {
          bubbles: true,
          cancelable: true,
          touches: [t1Start, t2Start],
          changedTouches: [t1Start, t2Start],
        })
      );
      const t1Move = makeTouch(10, coords.cx - 80, coords.cy);
      const t2Move = makeTouch(11, coords.cx + 80, coords.cy);
      target.dispatchEvent(
        new TouchEvent('touchmove', {
          bubbles: true,
          cancelable: true,
          touches: [t1Move, t2Move],
          changedTouches: [t1Move, t2Move],
        })
      );
      // Lift finger 10, leaving finger 11 on screen (2-to-1 transition)
      target.dispatchEvent(
        new TouchEvent('touchend', {
          bubbles: true,
          cancelable: true,
          touches: [t2Move],
          changedTouches: [t1Move],
        })
      );
      // Slide surviving finger 11 by (+40, +30) without lifting
      const t2Slide = makeTouch(11, coords.cx + 120, coords.cy + 30);
      target.dispatchEvent(
        new TouchEvent('touchmove', {
          bubbles: true,
          cancelable: true,
          touches: [t2Slide],
          changedTouches: [t2Slide],
        })
      );
      // Lift surviving finger 11
      target.dispatchEvent(
        new TouchEvent('touchend', {
          bubbles: true,
          cancelable: true,
          touches: [],
          changedTouches: [t2Slide],
        })
      );
    }, { cx, cy });

    await expect(stage).toHaveAttribute('data-zoom', '2.00');
    // At 2x around (195, 195), pinch pan is (-195, -195), plus surviving pan (+40, +30) => (-155, -165)
    await expect(stage).toHaveAttribute('data-pan-x', '-155');
    await expect(stage).toHaveAttribute('data-pan-y', '-165');

    // 3. Double-tap while zoomed/panned resets cleanly back to 1x centered
    await page.touchscreen.tap(cx, cy);
    await page.waitForTimeout(60);
    await page.touchscreen.tap(cx, cy);
    await expect(stage).toHaveAttribute('data-zoom', '1.00');
    await expect(resetBtn).toBeHidden();

    // 4. Genuine double-tap from centered view engages 2x zoom and Reset View resets cleanly
    await page.waitForTimeout(350);
    await page.touchscreen.tap(cx, cy);
    await page.waitForTimeout(60);
    await page.touchscreen.tap(cx, cy);
    await expect(stage).toHaveAttribute('data-zoom', '2.00');

    await expect(resetBtn).toBeVisible();
    await resetBtn.click();
    await expect(resetBtn).toBeHidden();
    await expect(stage).toHaveAttribute('data-zoom', '1.00');
  });
});
