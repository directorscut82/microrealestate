# Dev and Deploy Workflow

**`nas` is the working trunk for this fork.** All active development lives on
`nas`; `master` has not advanced since June 2026 and lags `nas` by hundreds of
commits. Do all work directly on `nas`.

## Branches at a glance

| Branch | Purpose | Who pulls it |
|--------|---------|--------------|
| `nas` | The fork's trunk. All feature work + the NAS production stack. | You, locally via `yarn dev`. NAS CI builds `:nas` images; Portainer on the NAS pulls them. |
| `master` | **Frozen** at `9de4b64b` (2026-06-07). Kept only as the upstream-shaped baseline; do NOT develop here. | CI builds `:latest` but nothing deploys it. |

> Historically `nas` began as a thin CORS/cookie/fetch layer over `master`
> (multi-origin CORS in `services/gateway/src/index.ts`, host-only cookies in
> `services/authenticator/src/index.ts`, `window.location.origin` API base in
> `webapps/landlord/src/utils/fetch.js`). That model no longer reflects reality:
> `nas` is ~327 commits and ~130 source files ahead of `master` (owner-debt
> ledger, repair per-unit allocation, third-party services, Telegram, etc. all
> live only on `nas`). Those three original files are now even identical between
> the branches.

The NAS pipeline:
- `.github/workflows/nas-ci.yml` — CI that builds `:nas` and `:nas-<sha>` images on push to `nas`
- `scripts/deploy-nas.sh` + `scripts/validate-nas-deploy.sh` — the deploy tool

## Daily dev workflow

Work on `nas` (the trunk).

```bash
git checkout nas
# edit files
yarn dev                  # starts the full dev stack via Finch
# app at http://localhost:8080/landlord
```

Commit, push to `nas`; NAS CI builds the `:nas` images the deploy pulls.

## Deploying to the NAS

When you want your latest master changes live on the NAS, run:

```bash
yarn deploy:nas
```

The script asks two questions up-front and then does the rest:

1. **Wait for CI to finish?** — waits until GitHub Actions has published the
   images this commit changes (lint has its own workflow and nothing waits for it).
2. **Redeploy the NAS stack?** — calls Portainer API to pull those images and
   replace their containers. The other containers are not touched.

After you answer, the script:

- Validates the working tree is clean (no uncommitted changes)
- Runs `scripts/validate-nas-deploy.sh` against `docker-compose.nas.yml`
  (catches common mistakes — wrong image tags, missing secrets, dev-only
  services, etc.)
- Merges `master` → `nas`
- Pushes `nas` to GitHub. CI builds only the images whose sources changed
  (`scripts/ci-images.mjs` reads the sources of each image from its Dockerfile):
  one image for a change in the landlord app, none for documents or specs
- Asks the NAS which containers are behind the pushed commit
- Waits until CI has published the images of those (if you said yes)
- Calls Portainer API to pull them and replace those containers (if you said yes)
- Verifies that no container is behind any more, that the landlord endpoint
  returns 200 and that the API answers (401 without a token). Either one silent
  fails the deploy
- Prints access URLs

Before a ship, refresh the list of the organisation's real money figures that the
commit and push guards check: `node scripts/refresh-real-figures.mjs` (GET requests only,
apart from its sign-in; it writes `.secrets/real-figures.tsv` and prints counts, never a
figure). The guards warn when the list is older than 35 days.

To ask at any time whether the NAS runs what your checkout builds:
`node scripts/ci-images.mjs nas` (exit 0 = it does). The containers do not all
carry the same revision label any more, and that is correct.

> **About upstream updates.** The script does **not** pull from the upstream
> `microrealestate/microrealestate` repo. This fork's git history was rewritten
> (authorship change) so git sees no common ancestor with upstream and refuses
> to merge. If you ever want to pull a specific upstream fix, use
> `git cherry-pick <sha>` manually — it's a rare, deliberate action that
> doesn't belong in a routine deploy.

## Prerequisites (one-time)

Create two files that the deploy script reads (both gitignored):

```bash
mkdir -p .secrets
chmod 700 .secrets

# GitHub PAT with scopes: repo, workflow, write:packages
echo 'github_pat_...' > .secrets/github-pat
chmod 600 .secrets/github-pat

# Portainer API token from Portainer > My account > Access tokens
echo 'ptr_...' > .secrets/portainer-token
chmod 600 .secrets/portainer-token
```

Also make sure you have a local `docker-compose.nas.yml` with your real secrets
inlined. This file is gitignored — it never leaves your Mac.

## Validation checks that run before every deploy

Defined in `scripts/validate-nas-deploy.sh`. All 23 must pass before the push
happens (13 standalone `check`s plus a per-service loop over 10 services).
Highlights:

- Images come from `ghcr.io/directorscut82/microrealestate/*` (your fork)
- All images pin to `:nas` tag (not `:latest`)
- `APP_DOMAIN` contains both LAN IP and Tailscale IP
- Gateway exposes port 1350 to host
- No `resetservice` container (dev/CI only)
- No Node debug ports exposed
- All 10 expected services present (now includes `tenant-frontend`)
- `mem_limit` on every service
- `restart: unless-stopped` on every service
- No placeholder `change_this_*` secrets
- Volumes use `/volume1/docker/mre/` paths

If any check fails, the script aborts with a clear error.

## Environment variables of note

A few env vars caused us pain over time and are worth calling out:

| Var | Purpose | Notes |
|-----|---------|-------|
| `APP_DOMAIN` | Host (and optional `:port`) seen by the browser. Used by the gateway to compute allowed CORS origins and by the authenticator to scope cookies. | Now defaulted in `base.env` to `localhost:8080`. Pass it explicitly in production compose so it includes the public hostname (and Tailscale IP if applicable). |
| `AUTHENTICATOR_APPCREDZ_TOKEN_SECRET` | JWT secret for application credential tokens (M2M / API access). Distinct from access/refresh/reset secrets. | Now persisted by the CLI's `writeDotEnv()` (it used to be silently dropped between runs, which caused signed app tokens to be rejected after every config rewrite). Default placeholder added to `base.env`. |
| `RESETSERVICE` OTP behaviour | `POST /reset/otp` returns the OTP in its HTTP response (`{ success, otp, email }`) **only** when `NODE_ENV` is `development` or `test` (`services/resetservice/src/routes.ts:291-297`); in any other env it returns just `{ success: true }`. So E2E/test code may scrape the OTP from the response in dev/test. | `resetservice` is never deployed to the NAS. Matches `documentation/FINCH_SETUP.md`. |

## Rolling back a bad deploy

Every deploy produces both `:nas` (floating) and `:nas-<sha>` (pinned) image
tags. If a deploy breaks the NAS:

1. Edit `docker-compose.nas.yml` locally
2. Change image tags from `:nas` to `:nas-<previous-sha>`
3. Run `yarn deploy:nas` and answer `n` to "wait for CI" (there's no code
   change, but the script still pushes the merge to origin — this will
   trigger a CI rebuild of the `:nas` tag that you're ignoring for this
   rollback; that's fine, it's just wasted CI time).
4. The script re-uploads the compose file to Portainer and tells it to
   pull the pinned `:nas-<previous-sha>` images.

Find previous SHAs at https://github.com/directorscut82/microrealestate/actions.

## Backups on the NAS

Once a day (the organisation's day, Greek time) the api writes a dump of the whole database
(`services/api/src/jobs/dailyBackup.ts`, started by the hourly tick; the first tick, 30 s after
the api boots, counts, so a deploy at noon writes the day's file if there is none yet — a restart
never adds a second one).

- **Where:** `/volume1/docker/mre/backup` on the NAS (`/usr/app/backup` in the api container,
  `/backup` in the mongo container). One file per day, `<db>-<YYYYMMDDHHmm>.dump` (a gzip archive).
- **How many:** the newest 14 files, plus the newest file of each of the last 6 calendar months.
  Other files in the folder are never touched. A failed run deletes nothing.
- **When it fails:** the bell (and Telegram) of every organisation shows «Το αντίγραφο ασφαλείας
  της βάσης δεν δημιουργήθηκε σήμερα.» once that day, and the api log has one line,
  `daily-backup: failed: …`, with the exit code or an error class name (never the connection
  string). A failed day is tried again at the next hourly tick.
- **Restore one** (in the mongo container of the NAS):

  ```
  mongorestore --gzip --archive=/backup/<file> --drop
  ```

  **This replaces the whole database** with the file's content: everything written since the file
  was taken is lost. Take a fresh dump first if in doubt.
- **What it protects against:** the folder is on the same disk as the data, so it protects against
  a bad change or a mistake, not against a disk failure.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| `Missing $GH_PAT_FILE` | You haven't set up `.secrets/github-pat` | See Prerequisites above |
| `Compose validation failed` | `docker-compose.nas.yml` doesn't match expected pattern | Read the FAIL messages, fix the file |
| `refusing to merge unrelated histories` | You tried `git merge upstream/main` manually. This fork's master was rewritten (authorship change) so git sees no common ancestor with upstream | Use `git cherry-pick <sha>` to apply specific upstream commits instead of merging — the deploy script no longer tries to merge from upstream |
| `Merge conflict` | nas and master diverged | Fix conflicts on nas, commit, re-run |
| `CI timeout after 1800s` | Build stuck (very rare) | Check GitHub Actions page, retry |
| `Stack 'mre' not found in Portainer` | Stack was deleted or renamed | Recreate it via Portainer UI first, then re-run |
| `Connection timed out` calling Portainer | NAS is asleep or you're off LAN | Wake the NAS (open `http://<nas-ip>:5000`), or connect to the LAN Wi-Fi, or use Tailscale |
| Dev gateway crashes with `[HPM] Missing "target" option` | `API_URL` missing from `.env` | Already fixed in `cli/src/commands.js` on master. If it ever comes back: `echo 'API_URL=http://api:8200/api/v2' >> .env` |
| Sign-in works on LAN but fails from phone via Tailscale | `APP_DOMAIN` in compose doesn't include the Tailscale IP | Edit `docker-compose.nas.yml`, add the IP to the comma-list in both gateway and authenticator services, redeploy |
| NAS CI fails on a single image with `ERROR: failed to build: unknown blob` while pushing to GHCR | Transient registry/CDN error on GitHub's side. The blob was uploaded but not yet visible when the manifest write looked it up. Fail-fast cancels the other 7 image builds. | Push an empty commit and the next CI run usually succeeds: `git commit --allow-empty -m "ci: retry NAS image build (transient GHCR unknown blob)" && git push origin nas`. No code change required. |
| After a NAS redeploy, browsers show the old design (Incognito too) | **Stale Docker image cache on the NAS.** Portainer's `PullImage: true` flag is unreliable with mutable tags like `:nas` — the Synology Docker daemon may consider the existing local image "up to date" even when GHCR has a new digest, leaving the stack on the previous image. Containers report "Up X minutes" but are running stale code. | The deploy script (since `c2245673` / `d0d0e160`) now force-pulls each `:nas` image explicitly via the Docker API and verifies each container's `org.opencontainers.image.revision` label matches the just-pushed `$NEW_SHA` before declaring success. If you ever see this manually: `curl -X POST -H "X-API-Key: $TOKEN" "$PORTAINER/api/endpoints/3/docker/images/create?fromImage=ghcr.io/.../landlord-frontend&tag=nas"` for each image, then trigger a stack update. |
| Even after a verified-fresh redeploy, browsers still show old design | Stale browser cache. The landlord HTML uses `cache-control: s-maxage=31536000, stale-while-revalidate`; `_next/static/*` chunks are `immutable, max-age=31536000` (1 year). | Hard reload (`Ctrl+Shift+R` / `Cmd+Shift+R`), or open the URL in an Incognito/Private window. The deploy script prints a reminder at the end of every redeploy. |

## Historical gotchas (already fixed, here for context)

These tripped us up during initial setup. They're all fixed now but kept for
reference if they ever resurface.

### `.env` kept losing `API_URL`
The CLI's `writeDotEnv()` runs on every `mre dev`/`mre start` call and
regenerates `.env` from a template. The template didn't include `API_URL`,
and the cleanup phase explicitly deleted it from the carry-over env. So the
gateway started every time with an empty `API_URL`, causing
`[HPM] Missing "target" option`. Fixed by adding `API_URL=http://api:8200/api/v2`
to the template and removing the `delete envConfig.API_URL;` line.

### Cross-origin login silently failed
With `APP_DOMAIN=192.168.0.96`, the gateway's CORS regex only allowed that one
hostname. When a family member hit the app via Tailscale IP `100.121.85.7`,
the preflight `OPTIONS` returned without an `Access-Control-Allow-Origin`
matching the phone's origin, so the browser silently refused to send the
actual sign-in POST. The gateway logs showed only `OPTIONS 204` with no
follow-up `POST`. Fixed by making APP_DOMAIN accept a comma-separated list of
allowed domains.

### Cookies bound to one domain
Authenticator set `domain: APP_DOMAIN` on session cookies. Even if CORS
allowed multiple origins, the browser wouldn't send a cookie set for
`192.168.0.96` when visiting `100.121.85.7`. Fixed by removing the `domain`
attribute entirely — cookies become host-only, each origin gets its own
session cookie automatically.

### Frontend hardcoded GATEWAY_URL at build time
`webapps/landlord/src/utils/fetch.js` used `config.GATEWAY_URL` as the axios
`baseURL` in the browser. Even with CORS and cookies fixed, the frontend was
still trying to talk back to the baked-in hostname. Fixed by using
`window.location.origin` on the client so the frontend always calls back to
whichever origin served the page.

### Portainer-managed stack vs "limited" stack
Initially we created the NAS stack by pasting into Portainer's web editor,
and Synology Container Manager raced to register the containers first. The
stack showed up as "created outside of Portainer — control is limited" with
no Editor tab. Fixed by removing the stack + containers + network and
redeploying via Portainer's REST API (what `scripts/deploy-nas.sh` now does).
