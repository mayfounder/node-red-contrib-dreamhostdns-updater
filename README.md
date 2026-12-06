# DreamHost DNS Updater for Node Red
A Node-RED node that keeps the A and AAAA records of a sub-domain in DreamHost DNS pointed at your current public IP addresses, using the DreamHost v1 API.

## Setup
Create a DreamHost API key with the **`dns:read` and `dns:write` permissions** in the DreamHost panel and enter it in the node together with the domain and sub-domain. Leave the sub-domain empty (or `@`) to update the zone apex. Keys for the old DreamHost API do not work with the v1 API.

## Usage
The node handles two kinds of input message.

**Update run** (any `msg.topic` except `status`): the node resolves your public IPv4 and IPv6 addresses with [public-ip](https://github.com/sindresorhus/public-ip), lists the records of the sub-domain, and submits a create or update for each A/AAAA record that differs. DreamHost applies changes asynchronously: the node replies as soon as DreamHost accepts them, with the task IDs in `payload.tasks`. Records protected by DreamHost are never changed and are reported as `dns_record_protected`.

Optional `msg.payload` fields:

  - **payload.publicIPv4** — If set to a valid IPv4 string, it is used instead of auto-detection for the A record.
  - **payload.publicIPv6** — If set to a valid IPv6 string, it is used instead of auto-detection for the AAAA record.
  - **payload.ipLookupTimeout** — Milliseconds for public IP lookup (default `10000`). Ignored for addresses supplied manually above.
  - **payload.apiTimeout** — Milliseconds for each DreamHost request (default `30000`).

**Status check** (`msg.topic = "status"`): send the previous output of the node back in, with `msg.payload.tasks` as it was output. The node fetches every task that is still `scheduled`, updates its `status` and increments `payload.checks`. Finished tasks are not fetched again. The node stores nothing between messages, so the flow decides when and how often to check (for example with a delay node, up to a limit of `checks`).

Requires **Node.js 24.15 or newer** (see `package.json` `engines`). For local development with [nvm](https://github.com/nvm-sh/nvm), run `nvm use` in this repo; **`.nvmrc`** selects Node **24** (make sure the installed 24.x is 24.15 or newer).

Output in `msg.payload` (both kinds; other `msg` properties pass through):

| Field | Meaning |
| --- | --- |
| `error` | `true` if any request failed or any task ended badly. `false` on the first reply means DreamHost accepted the change, not that it is applied yet. |
| `errorMsg` | Human-readable error, empty string if none. Never contains the API key. |
| `errorCode` | DreamHost error `code` of the first error that has one, else `undefined`. |
| `retryAfter` | Seconds to wait when DreamHost answered 429, else `undefined`. |
| `pending` | `true` while any task is `scheduled`. |
| `updatedIPv4` / `updatedIPv6` | A change to that record was submitted in this update run. |
| `tasks` | One entry per submitted change: `{taskId, type, name, ip, status}`. `[]` if nothing changed. |
| `checks` | Number of status checks done so far. |
| `publicIPv4` / `publicIPv6` | The IPs used, so the message can be re-sent. |

A task ending in anything but `scheduled` or `success` (for example `failure`) sets `error` and names the record and status. If one record is accepted and the other rejected, `tasks` keeps the accepted one.

### Example Flow
The package ships an importable flow: in Node-RED open the menu, then Import, Examples, node-red-contrib-dreamhostdns-updater. After importing, set the domain, sub-domain and API key on the updater node.

```
inject --> updater --+--> switch(error?)   --> debug "error"
  ^           ^      |
  |           |      +--> switch(pending?) --> false: debug "result"
  |           |                            \-> true: switch(checks < 10?)
  |           |                                       |-- yes: delay 2 min --> change topic=status --+
  |           |                                       \-- no: debug "gave up"                        |
  |           +--------------------------------------------------------------------------------------+
  +-- every 10 min
```

Defaults: the inject node runs an update every 10 minutes (and once 5 seconds after deploy), the delay waits 2 minutes between status checks, and the flow gives up after 10 checks. Public IPs are resolved inside the node, so no separate IP discovery node is needed. If DreamHost tasks often take longer than the update interval, lower the give-up limit or raise the inject interval, so that a slow task is not resubmitted by the next update run.

A status-check reply's `error` covers only that check; errors from the update run are in its own (first) reply. The example flow sends every reply with `error: true`, from an update run or a status check, to the "error" debug node. Tasks that have already finished are not fetched again. A status message without a `tasks` list (or with an empty one) fails with `no tasks to check`.

## Development
Install dependencies and run the checks (Node.js 24.15 or newer):

```sh
npm ci
npm run lint
npm test
```

The tests start a real Node-RED runtime and fake the DreamHost API, so they need no network access or API key.

No Node.js on your machine? Run the same commands in Docker from the repo root (the anonymous `node_modules` volume keeps your local `node_modules` untouched):

```sh
docker run --rm -v "$PWD":/app -v /app/node_modules -w /app node:24 sh -c "npm ci && npm run lint && npm test"
```

### Continuous integration
Every pull request, and every push to `master`, runs these checks (`.github/workflows/ci.yml`):

  - **Test (Node 24)**: `npm ci`, `npm run lint`, `npm test`.
  - **OSV-Scanner**: scans `package-lock.json` for known vulnerabilities.

`master` requires both to pass before a pull request can be merged.

All GitHub Actions are pinned to full commit SHAs (Dependabot keeps them current). A weekly workflow, **Fresh dependencies (Node 24)** (`.github/workflows/fresh-deps.yml`), installs without the lockfile and runs lint and tests, to catch upstream breakage early. It is not a required check.

## Releases
Releases are automated. A scheduled GitHub Actions workflow (`.github/workflows/release.yml`) runs daily at 06:23 UTC. It re-runs lint and tests on `master`, then uses [semantic-release](https://semantic-release.org) to publish to npm if there are releasable commits. A day with nothing releasable publishes nothing.

- The next version comes from the commit messages since the last release tag (Conventional Commits): `fix:` gives a patch, `feat:` a minor, and `!` or a `BREAKING CHANGE:` footer a major. Other types (`chore`, `docs`, `test`, `ci`) do not release.
- Publishing uses npm trusted publishing (OIDC), so there is no npm token, and each package version carries npm provenance. Each release also gets a git tag (`vX.Y.Z`) and a GitHub release.
- The `version` field in `package.json` in the repository is not the published version. The release sets it only inside the published package. Check the git tags or npm for the current version.

## License
[MIT](LICENSE)
