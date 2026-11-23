#!/bin/bash
set -e

# Fix ownership of mounted/named volumes (they mount as root) then drop privileges.
if [ "$(id -u)" = "0" ]; then
  mkdir -p /app/.state/continia
  # continia's Azure AD session (~/.continia/auth.json, from `continia auth login`) lives on the
  # state volume, so a rebuilt container keeps it.
  if [ ! -L /home/claude/.continia ]; then
    rm -rf /home/claude/.continia
    ln -s /app/.state/continia /home/claude/.continia
  fi
  chown -R claude:claude /app/output /app/.state
  chown -h claude:claude /home/claude/.continia
  chown -R claude:claude /home/claude/.claude 2>/dev/null || true

  # Product repos are mounted READ-ONLY under one folder. At least one must be there;
  # the watcher itself warns about each product whose repo is missing.
  REPOS="${PRODUCT_REPOS_DIR:-/repos}"
  found=0
  if [ -n "${CONTINIA_BANKING_PATH:-}" ] && [ -d "$CONTINIA_BANKING_PATH/.git" ]; then
    found=1
  fi
  for repo in "$REPOS"/*/; do
    if [ -d "${repo}.git" ]; then
      found=1
    fi
  done
  if [ "$found" = "0" ]; then
    echo "ERROR: no product repo found under $REPOS"
    echo "Mount each one read-only from the host, e.g.: ~/repos/continia-banking:$REPOS/continia-banking:ro"
    exit 1
  fi

  # The continia CLI must resolve on PATH (skills call it as a bare `continia`).
  if ! command -v continia >/dev/null 2>&1; then
    echo "ERROR: continia CLI not found on PATH (expected /opt/continia/continia)"
    echo "Mount the linux build: ~/tools/continia-linux:/opt/continia/continia:ro (and chmod +x on the host)"
    exit 1
  fi

  exec su claude -c "export HOME=/home/claude && cd /app && bun run start"
fi

exec bun run start
