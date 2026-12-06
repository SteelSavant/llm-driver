---
globs: "packages/**"
---
# Monorepo Import Boundaries

## Allowed Imports

```
packages/agent     → packages/shared   ✓
packages/hub       → packages/shared   ✓
packages/dashboard → packages/shared   ✓
packages/advisor   → packages/shared   ✓
```

## Forbidden Imports

```
packages/agent     → packages/hub         ✗
packages/agent     → packages/dashboard   ✗
packages/hub       → packages/agent       ✗
packages/hub       → packages/dashboard   ✗
packages/dashboard → packages/agent       ✗
packages/dashboard → packages/hub         ✗
packages/advisor   → packages/*  (except shared) ✗
packages/*         → packages/advisor     ✗
packages/shared    → packages/*           ✗
```

- `packages/advisor` imports only the `@chq/shared/advisor` subpath, never bare `@chq/shared`
- These rules are enforced by ESLint (`eslint.boundaries.js`); see `docs/llm-driver/services.md`
- No circular dependencies between packages
- All shared types, schemas, and protocol definitions go in `packages/shared`
- If hub and agent need the same type, it belongs in shared
- Dashboard must never import backend types directly — use shared protocol types
