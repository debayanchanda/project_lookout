import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@contract': path.resolve(__dirname, 'contract'),
      '@': path.resolve(__dirname, 'src'),
    },
  },
  test: {
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
    environment: 'jsdom',
    setupFiles: ['./vitest.setup.ts'],
    include: ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.ts'],
    environmentMatchGlobs: [
      ['tests/**', 'node'],
    ],
  },
});
