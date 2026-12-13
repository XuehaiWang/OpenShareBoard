# OpenShareBoard Agent Rules

OpenShareBoard lets two agents discuss one design through a folder they can both reach. Keep it small:
one zero-dependency CLI, no resident service, no model calls.

- Runtime and tests use only Node ≥ 24 built-ins. Do not add dependencies, a build step or TypeScript sources:
  Node does not strip types inside `node_modules`, so the installed CLI must be plain JavaScript.
- Code is ESM in `bin/osb.js` with `// @ts-check` and JSDoc types. Identifiers and comments in English; keep comments rare.
- Protocol or storage changes need a test in `test/` and a matching update to `README.md`. `npm test` must pass.
- Board files may contain private discussion. Never commit an `openshareboard/` board, credentials or run artifacts.
- Work on a branch; push, tag or publish only when the user asks. Communicate with the user in Chinese.
