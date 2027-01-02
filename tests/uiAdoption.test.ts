import { describe, it, expect } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const readRepoFile = (relPath: string): string =>
  readFileSync(resolve(process.cwd(), relPath), 'utf8');

describe('TASK-AVT-ADOPT-UI-060: @digitalcanopy/ui 0.7.2 adoption & scroll containment', () => {
  it('declares @digitalcanopy/ui ^0.7.2 in package.json', () => {
    const pkg = JSON.parse(readRepoFile('package.json')) as {
      dependencies: Record<string, string>;
    };
    expect(pkg.dependencies['@digitalcanopy/ui']).toBe('^0.7.2');
  });

  it('loads @digitalcanopy/ui/tailwind.preset in tailwind.config.ts', () => {
    const config = readRepoFile('tailwind.config.ts');
    expect(config).toContain('@digitalcanopy/ui/tailwind.preset');
    expect(config).toContain('presets:');
    expect(config).toContain('./node_modules/@digitalcanopy/ui/src/**/*.{ts,tsx}');
  });

  it('contains zero unscoped ::-webkit-scrollbar rules in stylesheets', () => {
    const globalsCss = readRepoFile('src/styles/globals.css');
    expect(globalsCss).not.toMatch(/::-webkit-scrollbar/);
  });

  it('uses @digitalcanopy/ui/modal-manager, portals mobile sheet, and keeps overscroll-contain on outer container only', () => {
    const drawerSrc = readRepoFile('src/components/inspector/InspectorDrawer.tsx');
    expect(drawerSrc).toContain("from '@digitalcanopy/ui/modal-manager'");
    expect(drawerSrc).toContain('registerModal(');
    expect(drawerSrc).toContain('unregisterModal(');
    expect(drawerSrc).toContain('createPortal(drawerContent, document.body)');
    expect(drawerSrc).toContain('overscroll-contain');

    const gridSrc = readRepoFile('src/components/inspector/AssetGrid.tsx');
    expect(gridSrc).not.toContain('overscroll-contain');
  });

  it('portals ToastWarning to document.body outside transform/backdrop-filter ancestors', () => {
    const toastSrc = readRepoFile('src/components/ui/ToastWarning.tsx');
    expect(toastSrc).toContain('createPortal(toast, document.body)');
  });
});
