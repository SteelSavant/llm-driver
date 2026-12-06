import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      'packages/*',
      {
        test: {
          name: 'claude-hooks',
          include: ['.claude/hooks/__tests__/**/*.test.ts'],
          environment: 'node',
        },
      },
    ],
  },
});
