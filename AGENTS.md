# AGENTS.md

Rules and gotchas for agents working in this repo. Human-oriented setup and usage live in `README.md`.

## Commands
- `npm ci`: install exactly what `package-lock.json` pins.
- `npm run lint`: ESLint (flat config in `eslint.config.js`).
- `npm test`: mocha, runs `test/**/*_spec.js` (see `.mocharc.json`).
- CI (`.github/workflows/ci.yml`) runs lint and tests on Node 24, plus OSV-Scanner on the lockfile. Check names `Test (Node 24)` and `OSV-Scanner` are required status checks on `master`; do not rename them without updating branch protection.
- Every `uses:` in the workflows is pinned to a full commit SHA with a `# vX.Y.Z` comment; Dependabot (`github-actions`) updates both. Keep new actions pinned the same way.
- `.github/workflows/fresh-deps.yml` (`Fresh dependencies (Node 24)`, weekly and on demand) deletes `package-lock.json`, runs `npm install`, lint and tests, to catch upstream breakage early. It is not a required check; do not add it to branch protection.

## Commits and releases
- A daily workflow (`.github/workflows/release.yml`, semantic-release) publishes to npm from `master`. Commit types decide the version: `fix` gives a patch, `feat` a minor, `!` after the type or a `BREAKING CHANGE:` footer a major. `chore`, `docs`, `test`, `ci` and the like release nothing. Use Conventional Commit messages.
- Dependabot messages follow this too: `fix(deps)` for runtime dependencies (patch release), `chore(deps-dev)` for dev dependencies and `ci(deps)` for GitHub Actions (no release).
- Never hand-bump the `version` in `package.json`. Git tags (`vX.Y.Z`) are the source of truth; the release does not commit back to `master` (it is protected).
- The workflow file name `release.yml` is registered on npmjs.com as the npm Trusted Publisher (OIDC, no environment, no npm token). Do not rename it, and do not add an `NPM_TOKEN`.
- Dry run (computes the next version, publishes nothing): `gh workflow run release.yml -f dry_run=true`. Runs from `master` only.
- semantic-release is pinned in `release.yml` and run via `npx`, not a devDependency. Version 26 requires Node 26.13+, so stay on 25.x while the job uses Node 24.

## npm via Docker (no local Node)
The dev machine has no Node or npm. Run every npm command in Docker from the repo root:

```sh
docker run --rm -v "$PWD":/app -v /app/node_modules -w /app node:24 sh -c "npm ci && <cmd>"
```

The anonymous `/app/node_modules` volume stops the container from reading or overwriting the host's `node_modules` (macOS binaries do not work on Linux and vice versa). Because that volume starts empty, every run must begin with `npm ci`.

## Tests
- `test/dreamhost-dns-updater_spec.js` loads the nodes in a real Node-RED runtime (`node-red-node-test-helper`). Flows include the `acc` config node (`credentials = {acc: {apiKey: KEY}}`), and helper nodes `done` and `pending` on the two outputs; `run()` resolves with `{payload, output}`.
- The DreamHost API is faked with `nock` (`require('nock').default`); network access is disabled, so any unmocked request fails the test.
- Always pass both `publicIPv4` and `publicIPv6` in `msg.payload`, so the node never tries a public IP lookup. The invalid-IP case is the exception and uses `ipLookupTimeout: 1`.
- Public IP lookups use `public-ip` with `onlyHttps: true` (never DNS, which some networks redirect). Tests that let the lookup run set `ipVersion` and mock `icanhazip.com` and `api.ipify.org` / `api6.ipify.org` with `.optionally()`, because the two race and the loser may go unused. Without `onlyHttps`, `public-ip` sends raw UDP DNS that nock cannot intercept.
- The updater setting `ipVersion` (`both` default, `v4`, `v6`; unknown means `both`) limits lookups and A/AAAA changes to that family.
- The v1 API is mocked with `nock(...).matchHeader('authorization', 'Bearer TESTKEY123')`. DreamHost errors have a body like `{code, message, correlationId}` with an HTTP error status; `Retry-After` is a response header.
- `beforeEach` collects nock `no match` events (`nock.emitter.on('no match', ...)`); `afterEach` asserts none occurred and no mock is left pending. Keep both.
- Any new behaviour needs a new `it` in the spec.
- `test/task-status_spec.js` covers the status node with the same harness (node `n1` of type `Dreamhost DNS Task Status`, `maxChecks: 3`).
- `test/end-to-end_spec.js` wires the updater's pending output straight to the status node (no delay) and checks a mixed run ends in exactly one done message.
- The example flow `examples/dreamhost-dns-updater.json` (Node-RED Import → Examples) is checked by `test/example-flow_spec.js` (8 nodes, one alert switch, no credentials); keep the README diagram matching its wires and keep it valid JSON. Examples must be `.json` flows, and eslint ignores `examples/**`.

## Architecture
- `index.js`: registrar; requires and registers each node in `lib/nodes/`.
- `lib/nodes/account.js`: the `dreamhost-account` config node (holds the API key as a credential).
- `lib/nodes/updater.js`: the update run node, two outputs (done, pending); keeps no state between messages (task state travels on the message). Always calls `send` once, on one output, then `done`.
- `lib/nodes/task-status.js`: the `Dreamhost DNS Task Status` node, two outputs (done, pending); one check per message, gives up at `maxChecks` (`gaveUp: true`); config errors and empty task lists always go to done, never pending. No state between messages.
- `lib/node-common.js`: shared glue (`accountKey`, `clientFor`, `reply`, `isObject`, `NO_ACCOUNT`, `NO_KEY`).
- `lib/dreamhost-api.js`: DreamHost v1 HTTP client (`createClient`, `DreamHostError`); redacts the key from error messages.
- `lib/records.js`: record name, canonical IPs, `planChange(records, type, ip, name)`, task status helpers.
- `lib/reply.js`: builds the reply payload (`errorMsg` format, `pending`, `error`) and the status badges (`badge` for both nodes; `updaterBadge`, a blue dot naming the scheduled record types, for the updater's clean handoff to pending).
- `lib/redact.js`: masks the API key in any text. Never log or output anything that has not passed through it.

## Packaging
`package.json` `files` limits the npm package to `index.js`, `index.html`, `lib/` and `examples/` (npm adds `package.json`, `README.md` and `LICENSE`). Check with `npm pack --dry-run` (in Docker) after adding files or directories the node needs at runtime.

## Supported versions
`package.json` declares `node-red.version` `>=5.0.0` (owner-tested on Node-RED 5.0.10) and `engines.node` `>=24.15.0`; keep the README's Requirements line in step. The Flow Library scorecard (`node-red-dev` check P07) compares `engines.node` with the minimum Node of the latest Node-RED (`>=22.9` for 5.0.10) and marks the Node.js row as failed while our floor is higher; that is expected.

## Lint
Flat config with `eslint-config-google` rules, filtered down to rules that ESLint built-ins still provide (the Google config lists rules ESLint 10 removed). Globals: `globals.node` everywhere, `globals.mocha` in `test/`.

## Dependencies
- The only runtime dependency is `public-ip`; the DreamHost client is `lib/dreamhost-api.js` on the built-in `fetch`, and IPs are validated with `node:net`. Runtime dependencies change only deliberately.
- CI and OSV-Scanner gate every dependency bump; do not merge a bump that fails them.

## Docs
Update `README.md` and `AGENTS.md` in the same change as the code they describe.

## Overrides and osv-scanner.toml
`package.json` `overrides` and `osv-scanner.toml` exist only to keep the OSV-Scanner check green for dev-only vulnerabilities pulled in by node-red and mocha. Runtime dependencies are unaffected.
- `tar` 8.1.3: `@node-red/registry` pins tar 7.5.22 exactly; 7.x still has advisories fixed only in 8.x.
- `ws@^7` 7.5.14: `@node-red/editor-api` and `@node-red/nodes` pin ws 7.5.13 (mqtt's ws 8 is untouched).
- `css-what` 8.1.0: `@node-red/nodes` pins cheerio 1.2.0, whose css-select 5 / cheerio-select pull css-what 6.x (GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942, GHSA-9j36-46c5-8qff, fixed only in 8.1.0). css-what 8 is ESM-only; Node 24 loads it through `require()`, and cheerio selectors were checked to still work (added 2026-12-15).
- `parse5` 8.1.1: cheerio 1.2.0 pulls parse5 7.x (GHSA-wp8c-jm64-5g84). `axios` 1.22.0 (GHSA-26pv-57r2-4g6r) and `semver@^7` 7.8.6 (GHSA-rfgr-cjwv-66j6): node-red packages pull older versions. Added 2026-12-25; cheerio and the core HTML node were checked to still work.
- Do NOT override `domutils` to 4.x: cheerio-select 2.1.0 / css-select 5 call functions it removed, so the core HTML node crashes (`adapter.isTag is not a function`). This repo's tests do not catch that; css-select 6 and 7 do not help either. Its six advisories (fixed only in 4.1.0) are ignored in `osv-scanner.toml` until node-red ships a cheerio that uses domutils 4.1.0 or later.
- `mocha` > `glob` 14.0.6 and `minimatch` 11.0.10: mocha 12 depends on glob 13 / minimatch 10, which have advisories.
- `osv-scanner.toml` ignores the advisories left on the copies of tar, glob, minimatch, postcss-selector-parser and promzard BUNDLED inside `npm` 11.21.3 (which `@node-red/registry` pins exactly; overrides cannot reach bundled deps). Entries use `effectiveUntil = 2027-03-06` (renewed 2026-12-06 for 90 days because `@node-red/registry` still pins a vulnerable npm), so they expire on that date and the check fails again; renew them only if node-red still pins a vulnerable npm, after re-scanning without the toml and dropping entries the scan no longer reports. The scanner reads the file from the directory of the scanned lockfile (repo root).
- Added 2026-12-15: GHSA-343g-5v7x-x325 and GHSA-5qxq-cgm8-6j7r on the bundled tar 7.5.22 (same expiry). GitHub's Dependabot alerts for them (#50, #51) were dismissed as tolerable risk for the same reason; reopen them if this changes.
- Re-checked 2026-12-06: removing `ws@^7` makes the scan report GHSA-37g9-w4hg-h9qr (ws 7.5.13), so it stays. Removing the `tar` or `mocha` overrides keeps the scan green, but only because the toml IDs match the same advisories on the resulting copies (tar 7.5.22, glob 13.0.6, minimatch 10.2.x) and mask them, so those overrides stay too.
- Do not remove the `tar` override while the `osv-scanner.toml` ignores exist: the ignored tar IDs would then also mask the vulnerable root tar 7.5.22.
- Run the OSV scan locally with: `docker run --rm -v "$PWD":/src ghcr.io/google/osv-scanner:latest scan source --lockfile=/src/package-lock.json`.
- Remove the overrides and the toml entries once node-red unpins these versions or ships a newer bundled npm. Re-run the OSV scan afterwards (see the command above) and re-run the tests, since tar 8 and glob 14 are major bumps over what those packages declare.
