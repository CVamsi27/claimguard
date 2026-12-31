# ClaimGuard release checklist

## Package verification for v0.4.0

Use the checks below to verify the CLI and library. The new `operationId` field scopes evidence to one operation. Run the repeated-refund example and confirm that the earlier receipt cannot support a later claim. For batch input, check `--expect-count` against a complete file and one with a missing record. The service and browser checks below record the earlier deployment review.

## Previous verification (v0.3.2 · 2026-12-20)

Run from a clean checkout with Node 24 or 26 and npm. The verification command stops at the first failed gate. Rerun after changing code or the lockfile.

```sh
npm ci --ignore-scripts
npm run verify
```

- [x] Type checking, unit tests and production build on Node 24 and 26.
- [x] Compatibility runtime verification (`npm run build:lib && npm run smoke:package`) on Node 20 LTS and Node 22 LTS for the CLI & npm library.
- [x] Full npm audit at the moderate threshold.
- [x] Isolated startup from the service bundle, missing credential rejection, operator login, database write, live snapshot and restore, clean shutdown.
- [x] Chromium at 360 and 1366 pixels behind a local TLS proxy with a test certificate.
- [x] Exact tarball contents, isolated install, CLI exit codes 0, 1 and 2, `--format text` / `--format sarif`, ESM import and TypeScript consumer.
- [x] Static browser playground build (`npm run build:playground`) deployed via [`.github/workflows/pages.yml`](.github/workflows/pages.yml).

The [verification workflow](.github/workflows/verify.yml) uses a read-only token, pinned actions and a [Node version matrix](https://docs.github.com/en/actions/tutorials/build-and-test-code/nodejs) (`24`/`26` full verification + `20`/`22` compiled package runtime compatibility). It also validates SARIF 2.1.0 output, the static playground build, [release.yml](.github/workflows/release.yml), and [pages.yml](.github/workflows/pages.yml).

## Single-operator service

Deploy one instance per operator and database. This build has no tenant separation or self-service accounts. Copy `dist/server` and `dist/client` together into a fresh release directory, keeping the `dist` parent. Use a non-root service account. No dependency install is needed on the target. Inject environment variables at runtime through your secret manager.

| Variable | Value |
| --- | --- |
| `CLAIMGUARD_ORIGIN` | Exact external HTTPS origin with no path or trailing slash |
| `CLAIMGUARD_OPERATOR_PASSWORD` | Unique random password of 32–256 visible ASCII characters, for example 32 random bytes encoded as hex |
| `CLAIMGUARD_DB_PATH` | Absolute path to a file on a persistent local volume, for example `/var/lib/claimguard/service.db` |
| `HOST`, `PORT` | Defaults are `127.0.0.1` and `4631` |

Run `node dist/server/index.mjs` under a process supervisor. The bundle always enforces production configuration. Bind to loopback behind an HTTPS reverse proxy. Block access to the upstream port. Preserve Origin and Authorization headers. Restrict hosts and request rates at the proxy. Disable caching of authenticated responses and omit credentials, query strings and bodies from logs. Sign in with HTTP Basic username `operator`. Rotate secrets by updating the service configuration and restarting. The API body limit is 1 MiB.

Monitor `GET /healthz` for liveness and `GET /readyz` for database reads. Alert on sustained 503 or 5xx responses, repeated authentication failures, low disk space and failed snapshots. Probes do not test external providers or write access. Verify an authenticated write before admitting users.

Use a separate random `CLAIMGUARD_DECISION_TOKEN` for `POST /api/guard`. Send it as an Authorization Bearer token. Generate 32 random bytes encoded as hex. This token cannot read history or change rules. Verify tool evidence in your own trusted backend. Route uncertain decisions and failed checks to human review.

The API accepts up to 100 transcripts per request, 500 turns and 500 tool calls per transcript. Policies allow at most 100 forbidden phrases of up to 256 characters each. The private browser worker accepts up to 10 MiB locally. The single audit API returns detailed results immediately and stores only summary fields. Policy text is stored. Earlier versions saved inputs, conversation IDs and finding excerpts. Review retention for existing SQLite files, WAL files and historical backups before cutover. This upgrade leaves historical data intact.

## Backup and rollback

Use a private destination on a filesystem supporting hard links. Schedule snapshots before upgrades and according to your recovery objective. The command uses SQLite online backup, checks integrity and foreign keys and refuses existing destinations or sidecars. Use a fresh filename for each snapshot.

```sh
node dist/server/snapshot.mjs "$CLAIMGUARD_DB_PATH" "$NEW_BACKUP_PATH"
node dist/server/snapshot.mjs "$NEW_BACKUP_PATH" "$NEW_RESTORE_PATH"
```

To physically scrub legacy raw transcripts and conversation IDs from an existing pre-summary database while retaining summary statistics, stop writes (or run on a restored copy) and execute:

```sh
node dist/server/scrub-historical-transcripts.mjs "$CLAIMGUARD_DB_PATH"
```

Keep encrypted copies off the service host. Rehearse a restore with outbound actions disabled. To roll back, drain requests, stop the process with SIGTERM and preserve the current database and sidecars. Select the last verified bundle and a compatible database. If restoring, point `CLAIMGUARD_DB_PATH` to the verified new file and reconcile writes since the backup. Check readiness and known records before reopening traffic.

## Container & reverse proxy

- [Dockerfile](Dockerfile) builds a multi-stage `node:24-slim` runtime image exposing port `4631` as non-root `node` with a persistent volume at `/var/lib/claimguard`.
- [deploy/Caddyfile.example](deploy/Caddyfile.example) configures TLS termination with `no-store` API caching and strips `Authorization` and `Cookie` headers from logs.
- [.env.example](.env.example) documents local and production runtime environment variables.

## npm release & Trusted Publishing

[`.github/workflows/release.yml`](.github/workflows/release.yml) publishes via npm OIDC Trusted Publishing (`id-token: write` + `npm publish --provenance --access public`) when a GitHub Release matching `"v" + package.json.version` is published. Before first use, add GitHub Actions Trusted Publisher (`CVamsi27` / `claimguard` / `release.yml`) on npmjs.com package access settings. For manual dry-run verification, use `npm publish --access public --dry-run` or `workflow_dispatch` with `dry_run=true`.

From the verified checkout run `npm pack --dry-run` and `npm pack --pack-destination "$RELEASE_DIRECTORY"` using a private staging directory. Inspect the exact version and integrity hash. Confirm registry ownership and the intended public package name before authorizing publication. Pin the verified version in consumers. Roll back by restoring the last known-good dependency and lockfile. For a first release, disable the new integration until a fixed version passes verification.

## Required before going live

- [ ] Configure the project remote and verify both hosted CI jobs for the exact release revision.
- [ ] Provision the real host, TLS, secrets, persistent storage, alerts and off-host backups. Verify restart and restore with the target permissions.
- [ ] Review retained historical data and test the selected policy against approved, redacted examples. Validate escalation with the support team.
- [ ] Approve the npm release, publish from the verified tarball and confirm a fresh install from the registry.
