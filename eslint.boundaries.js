// Package boundaries (see .claude/rules/package-boundaries.md and docs/llm-driver/services.md).
// Each service package may import only @chq/shared; shared imports no other package.
// The advisor may import only the advisor surface of shared (@chq/shared/advisor).

const SERVICES = ['hub', 'agent', 'dashboard', 'advisor'];

function crossImports(pkg) {
  return SERVICES.filter((p) => p !== pkg).flatMap((p) => [
    `@chq/${p}`,
    `@chq/${p}/*`,
    `**/${p}/src`,
    `**/${p}/src/**`,
  ]);
}

function rule(patterns, paths = []) {
  return [
    'error',
    {
      paths,
      patterns: [
        {
          group: patterns,
          message: 'Packages depend only on @chq/shared (see docs/llm-driver/services.md).',
        },
      ],
    },
  ];
}

export default [
  ...['hub', 'agent', 'dashboard'].map((pkg) => ({
    files: [`packages/${pkg}/**/*.ts`],
    rules: { 'no-restricted-imports': rule(crossImports(pkg)) },
  })),
  {
    files: ['packages/advisor/**/*.ts'],
    rules: {
      'no-restricted-imports': rule(
        [...crossImports('advisor'), '**/shared/src', '**/shared/src/**', '@chq/shared/browser'],
        [{ name: '@chq/shared', message: 'The advisor imports only @chq/shared/advisor.' }],
      ),
    },
  },
  {
    files: ['packages/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': rule([
        '@chq/*',
        ...SERVICES.flatMap((p) => [`**/${p}/src`, `**/${p}/src/**`]),
      ]),
    },
  },
];
