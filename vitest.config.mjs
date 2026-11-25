import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      thresholds: {
        // Every source file is measured. These floors sit just under today's coverage, so a drop fails the check.
        statements: 95,
        branches: 92,
        functions: 95,
        lines: 95,
        // The validator, budget and board already reach full branch coverage and must stay there.
        'src/{validate,budget,board}.ts': { branches: 100 },
      },
    },
  },
});
