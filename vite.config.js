import { defineConfig } from 'vite';
import { configDefaults } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    env: { TZ: 'UTC' }, // auto currency reads the time zone (#252): tests must not depend on where they run
    setupFiles: ['src/_tests_/setup.js'],
    exclude: [...configDefaults.exclude, '.claude/**', 'e2e/**', 'e2e-live/**'],
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/main.jsx', 'src/**/_tests_/**', 'src/**/*.test.{js,jsx}'],
      // Blake's decision: 100% lines and branches; only the main.jsx bootstrap is excluded.
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
    },
  },
});
