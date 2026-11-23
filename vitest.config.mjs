import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/validate.ts', 'src/budget.ts', 'src/board.ts'],
      thresholds: { branches: 100, perFile: true },
    },
  },
});
