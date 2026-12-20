#!/usr/bin/env bash
# Compares the pages with web/e2e-visual/baselines/ inside Playwright's container, or with
# --update writes new ones. CI runs this too, so both see the same fonts and rendering.
# See web/e2e-visual/README.md.
set -euo pipefail
cd "$(dirname "$0")/.."

# The tag is the version of @playwright/test in web/package-lock.json; the digest pins it.
version=1.64.1
digest=sha256:2f05f8a734509a7b3f26a912639488ee08f58a7b292d14d62271bcff9038768f
image=mcr.microsoft.com/playwright:v$version-noble@$digest

locked=$(sed -n '\#"node_modules/@playwright/test": {#{n;s/.*"version": "\(.*\)".*/\1/p;}' web/package-lock.json)
if [[ $locked != "$version" ]]; then
  echo "web/package-lock.json has @playwright/test $locked, but $0 pins the $version image." >&2
  echo "Set version and digest there, then run make e2e-visual-update." >&2
  exit 1
fi

update=none
case ${1-} in
  --update) update=changed && shift ;;
esac

mkdir -p web/e2e-visual/baselines web/test-results-visual
# The source is read-only and copied without node_modules, which stay the host's. Only the
# baselines and the results are written back, as the caller.
docker run --rm --init --ipc=host --platform linux/amd64 --user "$(id -u):$(id -g)" \
  -e HOME=/tmp -e CI="${CI-}" -e ZAAL_VISUAL_CONTAINER=1 \
  -v "$PWD":/src:ro \
  -v "$PWD/web/e2e-visual/baselines":/out/baselines \
  -v "$PWD/web/test-results-visual":/out/results \
  "$image" bash -euc '
    mkdir /tmp/work && cd /src
    tar -c --exclude=node_modules --exclude="test-results*" --exclude=baselines web site |
      tar -x -C /tmp/work
    cd /tmp/work/web
    ln -s /out/baselines e2e-visual/baselines
    ln -s /out/results test-results-visual
    npm ci --no-audit --no-fund
    npm run e2e:visual -- --update-snapshots="$0" "$@"
  ' "$update" "$@"
