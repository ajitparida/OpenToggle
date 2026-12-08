import react from '@vitejs/plugin-react';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    clearMocks: true,
    restoreMocks: true,
    mockReset: true,
    testTimeout: 15000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'html', 'json-summary'],
      reportsDirectory: './coverage',
      include: ['api/**/*.ts', 'src/**/*.{ts,tsx}'],
      exclude: [
        'src/main.tsx',
        'src/types/**',
        '**/*.d.ts',
        'tests/**',
        'dist/**',
      ],
      thresholds: {
        // Tier 1: Core backend & frontend logic >= 90%
        'api/**/*.ts': {
          statements: 90,
          lines: 90,
          functions: 90,
        },
        'src/utils/**/*.ts': {
          statements: 90,
          lines: 90,
          functions: 90,
        },
        'src/config/**/*.ts': {
          statements: 90,
          lines: 90,
          functions: 90,
        },
        'src/services/**/*.ts': {
          statements: 90,
          lines: 90,
          functions: 90,
        },
        'src/context/**/*.{ts,tsx}': {
          statements: 90,
          lines: 90,
          functions: 90,
        },
        // Tier 2: React UI components >= 75%
        'src/components/**/*.{ts,tsx}': {
          statements: 75,
          lines: 75,
          functions: 75,
        },
        'src/App.tsx': {
          statements: 75,
          lines: 75,
          functions: 75,
        },
      },
    },
  },
});
