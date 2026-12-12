#!/bin/bash
# SessionStart hook: prepares a Claude Code cloud session (claude.ai/code).
# Does nothing locally. Scraping itself still runs in GitHub Actions
# (Max needs the home Tailscale exit node).
set -euo pipefail
[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
cd "$CLAUDE_PROJECT_DIR"

if [ ! -d node_modules ]; then
  PUPPETEER_SKIP_DOWNLOAD=true npm ci --no-audit --no-fund
fi
npm run build >/dev/null

# Optional: the full moneyman JSON config from 1Password, for test:config
if [ -n "${OP_SERVICE_ACCOUNT_TOKEN:-}" ] && command -v op >/dev/null && [ -n "${CLAUDE_ENV_FILE:-}" ]; then
  if CONFIG=$(op read "op://Claude Cloud/moneyman-config/notesPlain" 2>/dev/null); then
    printf 'export MONEYMAN_CONFIG=%q\n' "$CONFIG" >> "$CLAUDE_ENV_FILE"
  fi
fi
echo "cloud-setup: moneyman built"
