# AGENTS.md

Rules and gotchas for agents working in this repo. Human-oriented setup and usage live in `README.md`.

## Commands
- `npm ci`: install exactly what `package-lock.json` pins.
- `npm run lint`: ESLint (flat config in `eslint.config.js`).
- `npm test`: mocha, runs `test/**/*_spec.js` (see `.mocharc.json`).
- CI (`.github/workflows/ci.yml`) runs lint and tests on Node 22 and 24, plus OSV-Scanner on the lockfile. Check names `Test (Node 22)`, `Test (Node 24)` and `OSV-Scanner` are required status checks on `master`; do not rename them without updating branch protection.

## npm via Docker (no local Node)
The dev machine has no Node or npm. Run every npm command in Docker from the repo root:

```sh
docker run --rm -v "$PWD":/app -v /app/node_modules -w /app node:22 sh -c "npm ci && <cmd>"
```

The anonymous `/app/node_modules` volume stops the container from reading or overwriting the host's `node_modules` (macOS binaries do not work on Linux and vice versa). Because that volume starts empty, every run must begin with `npm ci`.

## Tests
- `test/dreamhost-dns-updater_spec.js` loads the node in a real Node-RED runtime (`node-red-node-test-helper`).
- The DreamHost API is faked with `nock` (`require('nock').default`); network access is disabled, so any unmocked request fails the test.
- Always pass both `publicIPv4` and `publicIPv6` in `msg.payload`, so the node never tries a public IP lookup. The invalid-IP case is the exception and uses `ipLookupTimeout: 1`.
- DreamHost errors are returned as a body like `{result: 'error', data: 'invalid_api_key', reason: '...'}`; mock them in that shape.
- Any new behaviour needs a new `it` in the spec.

## Lint
Flat config with `eslint-config-google` rules, filtered down to rules that ESLint built-ins still provide (the Google config lists rules ESLint 10 removed). Globals: `globals.node` everywhere, `globals.mocha` in `test/`.

## Dependencies
- Runtime dependencies (`dreamhost`, `is-ip`, `public-ip`) change only deliberately.
- CI and OSV-Scanner gate every dependency bump; do not merge a bump that fails them.

## Docs
Update `README.md` and `AGENTS.md` in the same change as the code they describe.
