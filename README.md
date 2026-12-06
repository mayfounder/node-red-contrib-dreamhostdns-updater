# DreamHost DNS Updater for Node Red
A Node to call Dreamhost DNS APIs based on [DreamHost API Client for Node.js](https://www.npmjs.com/package/dreamhost) to update DNS entries of subdomain based on current ip address.

## Usage
On each input message, the node resolves your current public IPv4 and IPv6 addresses using [public-ip](https://github.com/sindresorhus/public-ip), then updates the DreamHost DNS records if they differ.

Optional `msg.payload` fields:

  - **payload.publicIPv4** — If set to a valid IPv4 string, it is used instead of auto-detection for the A record.
  - **payload.publicIPv6** — If set to a valid IPv6 string, it is used instead of auto-detection for the AAAA record.
  - **payload.ipLookupTimeout** — Milliseconds for public IP lookup (default `10000`). Ignored for addresses supplied manually above.

Requires **Node.js 22.x** (LTS; see `package.json` `engines`). For local development with [nvm](https://github.com/nvm-sh/nvm), run `nvm use` in this repo; **`.nvmrc`** pins **22.22.2**.

Output provides the following information in `msg.payload` 
  - **payload.error** : Boolean value to inform if there was an error
  - **payload.errorMsg** : If there was an error, the error Message, else empty string
  - **payload.updatedIPv4** : If IPv4 was updated
  - **payload.updatedIPv6** : If IPv6 was updated

### Example Flow
![A Sample Flow](examples/DreamhostDNSUpdater.png?raw=true)

The example flow triggers the Dreamhost node on a timer; public IPs are resolved inside the node (no separate IP discovery node required).

## Development
Install dependencies and run the checks (Node.js 22 or newer):

```sh
npm ci
npm run lint
npm test
```

The tests start a real Node-RED runtime and fake the DreamHost API, so they need no network access or API key.

No Node.js on your machine? Run the same commands in Docker from the repo root (the anonymous `node_modules` volume keeps your local `node_modules` untouched):

```sh
docker run --rm -v "$PWD":/app -v /app/node_modules -w /app node:22 sh -c "npm ci && npm run lint && npm test"
```

### Continuous integration
Every pull request, and every push to `master`, runs these checks (`.github/workflows/ci.yml`):

  - **Test (Node 22)** and **Test (Node 24)**: `npm ci`, `npm run lint`, `npm test`.
  - **OSV-Scanner**: scans `package-lock.json` for known vulnerabilities.

`master` requires all three to pass before a pull request can be merged.

## Releases
Releases are automated. A scheduled GitHub Actions workflow (`.github/workflows/release.yml`) runs daily at 06:23 UTC. It re-runs lint and tests on `master`, then uses [semantic-release](https://semantic-release.org) to publish to npm if there are releasable commits. A day with nothing releasable publishes nothing.

- The next version comes from the commit messages since the last release tag (Conventional Commits): `fix:` gives a patch, `feat:` a minor, and `!` or a `BREAKING CHANGE:` footer a major. Other types (`chore`, `docs`, `test`, `ci`) do not release.
- Publishing uses npm trusted publishing (OIDC), so there is no npm token, and each package version carries npm provenance. Each release also gets a git tag (`vX.Y.Z`) and a GitHub release.
- The `version` field in `package.json` in the repository is not the published version. The release sets it only inside the published package. Check the git tags or npm for the current version.
