import type { Config } from 'tailwindcss';

const config: Config = {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- preset ships CJS-only by design
  presets: [require('@digitalcanopy/ui/tailwind.preset')],
  content: [
    './index.html',
    './src/**/*.{ts,tsx}',
    './node_modules/@digitalcanopy/ui/src/**/*.{ts,tsx}',
  ],
  theme: {
    extend: {
      colors: {
        brand: {
          DEFAULT: '#0f172a',
          accent: '#6366f1',
        },
      },
    },
  },
  plugins: [],
};

export default config;
