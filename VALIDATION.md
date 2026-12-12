# Public export validation

The export is intended for a clean clone with Bun 1.3.10 or Node.js 24+. Validation performed before publication:

- Bun checked the frozen lockfile with `--dry-run --ignore-scripts`. The examples ran against existing local dependencies. A fresh installation was not performed for this revision.
- direct OIDC: `bun run --cwd examples/direct-oidc check`, `bun run --cwd examples/direct-oidc verify`
- management agent: `bun run --cwd examples/management-agent check`, `bun run --cwd examples/management-agent test`
- REST management: `bun run --cwd examples/rest-management-api verify`
- signed webhook: `bun test` and local `tsc --noEmit` in the example directory
- hosted SvelteKit sign-in: `bun run --cwd examples/sveltekit-hosted-sign-in check`, `build`, `verify`

Checks use synthetic credentials and disposable in-memory boundaries. They do not contact hosted databases or publish credentials. The SvelteKit and signed-webhook example type checks use `skipLibCheck` for ambient dependency declarations; application code remains checked. Public package metadata and this repository are licensed under MIT, Copyright (c) 2026 LabDotSA. The private application repository remains proprietary and is excluded.
