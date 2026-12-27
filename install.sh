#!/bin/sh
# Installs pi if it's missing, then adds pi-freehand to it.
set -eu

main() {
  if ! command -v pi >/dev/null 2>&1; then
    # Through cat so pi's installer doesn't offer to start pi before we're done.
    { curl -fsSL https://pi.dev/install.sh || echo 'exit 1'; } | sh | cat
    PATH=$PATH:${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/bin
    if ! command -v pi >/dev/null 2>&1; then
      echo "pi was not installed, so pi-freehand wasn't either." >&2
      exit 1
    fi
  fi
  pi install https://github.com/teddytennant/pi-freehand
  echo "Freehand is on. Start pi to use it; /freehand off turns it off."
}

main
