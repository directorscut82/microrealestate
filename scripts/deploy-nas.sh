#!/usr/bin/env bash
###############################################################################
# deploy-nas.sh — one-command deploy to NAS
#
# What it does:
#   1. Asks upfront about CI wait and NAS redeploy
#   2. Validates local state (clean tree, nas branch exists, compose file OK)
#   3. Merges master -> nas (skipped when no local master exists — the normal case)
#   4. Pushes nas to GitHub (CI builds the :nas images whose sources changed)
#   5. Compares the NAS containers with the pushed commit: which ones are behind
#   6. Waits until CI has published the images of those (if requested)
#   7. Pulls them and updates the Portainer stack (if requested). Only the
#      containers that are behind are replaced: one for a change in the landlord
#      app, none for a commit of documents or specs
#
# Note: upstream sync is NOT automated. This fork has rewritten commit history
# (authorship rewrite), so upstream and this fork have unrelated git histories.
# To pull specific upstream fixes, use git cherry-pick manually.
#
# Requirements on your Mac:
#   - .secrets/github-pat     (GitHub PAT with repo+workflow+write:packages)
#   - .secrets/portainer-token  (Portainer API key from Portainer > My account)
#   - docker-compose.nas.yml  (local, gitignored)
#
# Usage:
#   yarn deploy:nas
###############################################################################

set -euo pipefail

# ---- colors ----
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'; NC='\033[0m'
err() { echo -e "${RED}[ERR] $*${NC}" >&2; }
ok()  { echo -e "${GREEN}[OK]  $*${NC}"; }
warn(){ echo -e "${YELLOW}[--]  $*${NC}"; }
info(){ echo -e "${CYAN}[**]  $*${NC}"; }

# ---- config ----
REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

NAS_IP="192.168.0.96"
PORTAINER_URL="http://${NAS_IP}:9000"
PORTAINER_ENDPOINT_ID=3       # "local" docker endpoint inside Portainer
PORTAINER_STACK_NAME="mre"
FORK="directorscut82/microrealestate"
COMPOSE_FILE="docker-compose.nas.yml"
GH_PAT_FILE=".secrets/github-pat"
PORTAINER_TOKEN_FILE=".secrets/portainer-token"
# The nine app containers of the NAS stack (container mre-<app>-1, image <app>:nas).
# resetservice is intentionally absent (dev/CI only — see CLAUDE.md).
APPS=(authenticator api gateway emailer pdfgenerator tenantapi voiceasr landlord-frontend tenant-frontend)

# ---- sanity: required tools ----
for cmd in git curl jq python3 node; do
  command -v "$cmd" >/dev/null || { err "missing required tool: $cmd"; exit 1; }
done

# ---- sanity: token files exist ----
if [[ ! -f "$GH_PAT_FILE" ]]; then
  err "Missing $GH_PAT_FILE"
  echo "  Create it with: echo 'your-github-pat' > $GH_PAT_FILE && chmod 600 $GH_PAT_FILE"
  echo "  Needed scopes: repo, workflow, write:packages"
  exit 1
fi
if [[ ! -f "$PORTAINER_TOKEN_FILE" ]]; then
  err "Missing $PORTAINER_TOKEN_FILE"
  echo "  Create it with: echo 'ptr_...' > $PORTAINER_TOKEN_FILE && chmod 600 $PORTAINER_TOKEN_FILE"
  echo "  Get it from: $PORTAINER_URL > My account > Access tokens"
  exit 1
fi
GH_PAT="$(cat "$GH_PAT_FILE" | tr -d '\n\r ')"
PORTAINER_TOKEN="$(cat "$PORTAINER_TOKEN_FILE" | tr -d '\n\r ')"

# ---- ask all questions upfront ----
echo
info "============================================"
info "   NAS DEPLOY — $FORK"
info "============================================"
echo

read -r -p "1/2  Wait for GitHub Actions to finish building images? [Y/n] " answer_wait_ci
read -r -p "2/2  Redeploy the NAS stack after images are ready? [Y/n] " answer_redeploy
echo

# normalise answers (use tr for bash 3 compat on macOS)
to_lower() { echo "$1" | tr '[:upper:]' '[:lower:]'; }
wait_ci="yes"; a="$(to_lower "${answer_wait_ci:-}")"; [[ "$a" == "n" || "$a" == "no" ]] && wait_ci="no"
redeploy="yes"; a="$(to_lower "${answer_redeploy:-}")"; [[ "$a" == "n" || "$a" == "no" ]] && redeploy="no"

info "Plan:"
echo "  - Wait for CI:     $wait_ci"
echo "  - Redeploy NAS:    $redeploy"
echo

# ---- validate working tree is clean ----
current_branch="$(git rev-parse --abbrev-ref HEAD)"
if ! git diff --quiet || ! git diff --cached --quiet; then
  err "Working tree has uncommitted changes. Commit or stash first."
  git status --short
  exit 1
fi
ok "Working tree is clean (current branch: $current_branch)"

# ---- validate nas branch exists ----
if ! git show-ref --quiet refs/heads/nas; then
  err "nas branch doesn't exist locally. Create it first: git checkout -b nas origin/nas"
  exit 1
fi
ok "nas branch exists"

# ---- validate compose file exists ----
if [[ ! -f "$COMPOSE_FILE" ]]; then
  err "Missing $COMPOSE_FILE. This file should exist locally (gitignored)."
  exit 1
fi
ok "Compose file present: $COMPOSE_FILE"

# ---- validate compose file has what we expect (no checked-in secrets etc.) ----
info "Validating $COMPOSE_FILE..."
bash scripts/validate-nas-deploy.sh || {
  err "Compose validation failed. Fix $COMPOSE_FILE and retry."
  exit 1
}
ok "Compose file validated"

# ---- merge master -> nas (only if a local master still exists) ----
# All work lands directly on `nas`; local `master` was deleted 2026-08-02 as stale
# (it had zero unique commits vs nas). This step is kept for the case where someone
# re-creates a local master and lands work there, but its ABSENCE is the normal
# state and must not abort the deploy. `git merge master` with no such ref fails
# with "not something we can merge", which the old handler mis-reported as a
# merge conflict.
info "Switching to nas branch..."
git checkout nas
if git show-ref --quiet refs/heads/master; then
  info "Local master exists — merging master into nas..."
  git merge --no-edit master || {
    err "Merge conflict merging master into nas. Resolve and re-run."
    exit 1
  }
  ok "master merged into nas"
else
  warn "No local master branch — skipping merge (nas is the only branch; this is expected)"
fi

# ---- push nas branch ----
info "Pushing nas to fork..."
git -c credential.helper='!f() { echo "username=directorscut82"; echo "password='"$GH_PAT"'"; }; f' push origin nas 2>&1 | tail -5
NEW_SHA="$(git rev-parse HEAD)"
ok "Pushed nas at commit $NEW_SHA"

# ---- what does this commit change on the NAS? ----
# Since 2026-11-28 a push builds only the images whose sources changed
# (scripts/ci-images.mjs reads them from each Dockerfile), so a deploy waits for,
# pulls and replaces only those. A container is up to date when no source of its
# image differs between the commit it was built from and $NEW_SHA; it does not have
# to carry $NEW_SHA itself any more.

# Sets STALE to the apps whose container is not built from the sources of $NEW_SHA.
# (ci-images.mjs asks Portainer for the revision each container was built from and
# answers one "<app> <revision> fresh|behind" line per app; exit 0 = none behind,
# 1 = some behind, anything else = it could not tell.)
STALE=()
find_stale() {
  local verdicts status app revision state
  verdicts="$(PORTAINER_URL="$PORTAINER_URL" PORTAINER_ENDPOINT_ID="$PORTAINER_ENDPOINT_ID" \
    PORTAINER_TOKEN="$PORTAINER_TOKEN" node scripts/ci-images.mjs nas --at "$NEW_SHA" 2>/tmp/mre-deploy-nas.err)" \
    && status=0 || status=$?
  if (( status > 1 )) || [[ "$(echo "$verdicts" | grep -c .)" -ne ${#APPS[@]} ]]; then
    err "Could not compare the containers of the NAS with ${NEW_SHA:0:8}:"
    cat /tmp/mre-deploy-nas.err >&2
    exit 1
  fi
  STALE=()
  while read -r app revision state; do
    [[ -n "$app" ]] || continue
    if [[ "$state" == "fresh" ]]; then
      printf "  %-20s ✓ %s\n" "$app" "${revision:0:8}"
    else
      printf "  %-20s ✗ %s is behind\n" "$app" "${revision:0:8}"
      STALE+=("$app")
    fi
  done <<< "$verdicts"
}

info "Comparing the NAS containers with ${NEW_SHA:0:8}..."
find_stale
if (( ${#STALE[@]} == 0 )); then
  ok "Every container is already built from these sources: nothing to build or replace"
fi

# ---- optional: wait for CI ----
if (( ${#STALE[@]} > 0 )); then
  if [[ "$wait_ci" == "yes" ]]; then
    info "Waiting for GitHub Actions to publish: ${STALE[*]}"
    GH_PAT="$GH_PAT" node scripts/ci-images.mjs wait --at "$NEW_SHA" "${STALE[@]}" || {
      err "The images are not ready. Nothing was changed on the NAS."
      exit 1
    }
    ok "Images published ✓"
  else
    warn "Skipping CI wait. Check status manually at:"
    echo "  https://github.com/${FORK}/actions"
  fi
fi

# ---- optional: redeploy NAS stack ----
if [[ "$redeploy" == "yes" ]]; then
  if (( ${#STALE[@]} > 0 )); then
    info "Redeploying NAS stack '$PORTAINER_STACK_NAME': ${STALE[*]}"

    # Find stack ID
    stack_json=$(curl -sS -H "X-API-Key: $PORTAINER_TOKEN" "$PORTAINER_URL/api/stacks")
    stack_id=$(echo "$stack_json" | jq -r ".[] | select(.Name == \"$PORTAINER_STACK_NAME\") | .Id")
    if [[ -z "$stack_id" || "$stack_id" == "null" ]]; then
      err "Stack '$PORTAINER_STACK_NAME' not found in Portainer. Check name and try again."
      exit 1
    fi
    ok "Found stack id=$stack_id"

    # ---- explicit image pulls ----
    # Portainer's PullImage:true flag is unreliable with mutable tags like :nas.
    # The local Docker daemon may consider an existing :nas image "up to date"
    # even when the remote SHA has changed, leaving the stack on a stale image.
    # We pull each image explicitly via the Docker API to guarantee freshness:
    # the ones that are behind, side by side.
    info "Pulling ${#STALE[@]} :nas image(s) via Docker API..."
    pull_dir="$(mktemp -d)"
    for img in "${STALE[@]}"; do
      (
        curl -sS -X POST \
          -H "X-API-Key: $PORTAINER_TOKEN" \
          "$PORTAINER_URL/api/endpoints/$PORTAINER_ENDPOINT_ID/docker/images/create?fromImage=ghcr.io/${FORK}/${img}&tag=nas" \
          --max-time 600 2>&1 | tail -1 > "$pull_dir/$img"
      ) &
    done
    wait
    for img in "${STALE[@]}"; do
      if grep -qE 'Downloaded newer image|Image is up to date' "$pull_dir/$img"; then
        printf "  %-20s ✓\n" "$img"
      else
        err "Failed to pull $img:nas"
        cat "$pull_dir/$img"
        exit 1
      fi
    done
    rm -rf "$pull_dir"
    ok "${#STALE[@]} image(s) pulled"

    # ---- Update the stack — Portainer recreates the containers whose image changed ----
    # PullImage is false on purpose: the images that are behind were pulled just
    # above, and `true` has Portainer pull every image of the stack once more
    # (mongo and redis included) before it compares anything.
    info "Updating stack (replaces ${#STALE[@]} container(s))..."
    compose_content=$(jq -Rs . < "$COMPOSE_FILE")
    update_payload=$(jq -n --argjson content "$compose_content" \
      '{StackFileContent: $content, Env: [], Prune: false, PullImage: false}')

    http_code=$(curl -sS -o /tmp/portainer-update.json -w "%{http_code}" -X PUT \
      -H "X-API-Key: $PORTAINER_TOKEN" \
      -H "Content-Type: application/json" \
      "$PORTAINER_URL/api/stacks/${stack_id}?endpointId=$PORTAINER_ENDPOINT_ID" \
      -d "$update_payload" --max-time 240)
    if [[ "$http_code" != "200" ]]; then
      err "Portainer update failed (HTTP $http_code)"
      cat /tmp/portainer-update.json 2>/dev/null
      exit 1
    fi
    ok "Stack updated"

    # Poll container status
    info "Waiting for containers to be running..."
    for i in {1..30}; do
      sleep 3
      containers=$(curl -sS -H "X-API-Key: $PORTAINER_TOKEN" \
        "$PORTAINER_URL/api/endpoints/$PORTAINER_ENDPOINT_ID/docker/containers/json?all=true")
      total=$(echo "$containers" | jq -r '[.[] | select(.Names[] | test("mre-"))] | length')
      running=$(echo "$containers" | jq -r '[.[] | select(.Names[] | test("mre-")) | select(.State == "running")] | length')
      printf "\r  %d/%d containers running (try %d/30)...      " "$running" "$total" "$i"
      if [[ "$running" -eq 11 ]]; then
        echo
        ok "All 11 containers running"
        break
      fi
    done
    echo

    # ---- VERIFY: the containers really run what this commit builds ----
    # Without this check, Portainer happily reports "running" even when a
    # container still runs a stale image. Ask again which containers are behind:
    # the answer has to be none.
    info "Verifying the containers against ${NEW_SHA:0:8}..."
    find_stale
    if (( ${#STALE[@]} > 0 )); then
      err "${#STALE[@]} container(s) still run an older build: ${STALE[*]}"
      err "This usually means the local Docker image cache is stale despite a successful pull."
      err "To recover, force-recreate the affected containers in Portainer UI, or re-run this script."
      exit 1
    fi
    ok "All ${#APPS[@]} app containers are built from the sources of ${NEW_SHA:0:8}"
  fi

  # Final sanity check: the landlord app AND the API answer through the gateway.
  # A deploy can replace the API alone now, and the sign-in page comes from the
  # frontend: it says nothing about the API (401 = it is up and wants a token).
  # Either one silent after its tries FAILS the deploy; this used to print
  # "Deploy complete!" whatever the answer was.
  check_answers() {
    local what="$1" url="$2" expected="$3" code="" i
    for i in {1..18}; do
      code=$(curl -sS -o /dev/null -w "%{http_code}" --max-time 10 "$url" 2>/dev/null || true)
      if [[ "$code" == "$expected" ]]; then
        ok "$what answers $code ✓"
        return 0
      fi
      printf "\r  %s still booting (status=%s, try %d/18)...      " "$what" "$code" "$i"
      sleep 5
    done
    echo
    err "$what does not answer $expected at $url (last status: $code)"
    return 1
  }
  info "Checking the app answers..."
  check_answers "Landlord app" "http://${NAS_IP}:1350/landlord/en/signin" 200 || exit 1
  check_answers "API" "http://${NAS_IP}:1350/api/v2/realms" 401 || exit 1

  echo
  ok "Deploy complete!"
  echo "  LAN:       http://${NAS_IP}:1350/landlord"
  echo "  Tailscale: http://100.121.85.7:1350/landlord"
  echo
  warn "Remind users to hard-reload (Ctrl+Shift+R) — Next.js chunks are cached"
  warn "for 1 year. Browsers may show old design until then."
else
  warn "Skipping NAS redeploy. Go to Portainer and 'Pull and redeploy' manually when ready."
fi

# return to original branch
git checkout "$current_branch" >/dev/null 2>&1 || true

echo
ok "All done."
