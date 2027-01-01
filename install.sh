#!/usr/bin/env bash
set -euo pipefail

SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
SCRIPT_DIR=""
if [[ -n "$SCRIPT_SOURCE" && -e "$SCRIPT_SOURCE" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" 2>/dev/null && pwd || true)"
fi
REPO_OWNER="chrissherlock"
REPO_NAME="qwen-ui"
REPO_BRANCH="main"
ARCHIVE_URL="https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${REPO_BRANCH}.tar.gz"
SOURCE_DIR=""
TMP_DIR=""
PREFIX="${PREFIX:-$HOME/.local}"
ASSUME_YES=0
INSTALL_DEPS=1
INSTALL_UI=""
MIN_TMUX_VERSION="3.7"
MIN_NODE_VERSION="22.16.0"
MIN_JQ_VERSION="1.6"
MIN_QWEN_VERSION="0.36.0"
RUNTIME_FILES=(
  qwenui
  qwen-entry-banner.js
  qwen-entry-ui.js
  qwen-entry-follow.js
  qwen-entry-tools.jq
  qwen-entry-commands.js
  qwen-entry-themes.js
  qwen-entry-tool-colors.js
  package.json
)

usage() {
  cat <<'EOF'
Usage: ./install.sh [options]

Install the qwenui workspace UI and check its dependencies.

Options:
  -y, --yes             Answer yes to prompts
      --no-deps         Do not install missing dependencies
      --install-ui      Install qwenui without a prompt
      --no-ui           Do not install qwenui
      --prefix DIR      Install under DIR (default: ~/.local)
  -h, --help            Show this help
EOF
}

die() {
  echo "install: $*" >&2
  exit 1
}

need_value() {
  local option="$1"
  shift
  [[ $# -ge 1 && -n "${1:-}" ]] || die "option $option requires a value."
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    -y|--yes)
      ASSUME_YES=1
      shift
      ;;
    --no-deps|--skip-deps)
      INSTALL_DEPS=0
      shift
      ;;
    --install-ui)
      INSTALL_UI=1
      shift
      ;;
    --no-ui|--skip-ui)
      INSTALL_UI=0
      shift
      ;;
    --prefix)
      need_value "$@"
      PREFIX="$2"
      shift 2
      ;;
    --prefix=*)
      PREFIX="${1#*=}"
      [[ -n "$PREFIX" ]] || die "option --prefix requires a value."
      shift
      ;;
    *)
      die "unknown option: $1. Run ./install.sh --help."
      ;;
  esac
done

confirm() {
  local prompt="$1" default="${2:-y}" answer=""
  if [[ "$ASSUME_YES" -eq 1 ]]; then
    return 0
  fi
  if [[ ! -t 0 ]]; then
    [[ "$default" == "y" ]]
    return
  fi
  read -r -p "$prompt" answer || true
  answer="${answer:-$default}"
  [[ "$answer" =~ ^[Yy] ]]
}

version_ge() {
  awk -v have="$1" -v need="$2" 'BEGIN {
    n = split(have, h, ".")
    m = split(need, r, ".")
    max = n > m ? n : m
    for (i = 1; i <= max; i++) {
      hv = i <= n ? h[i] + 0 : 0
      rv = i <= m ? r[i] + 0 : 0
      if (hv > rv) exit 0
      if (hv < rv) exit 1
    }
    exit 0
  }'
}

extract_version() {
  printf '%s\n' "$1" | grep -oE '[0-9]+(\.[0-9]+)+' | head -n 1 || true
}

have_version() {
  local command_name="$1" min="$2" output have
  command -v "$command_name" >/dev/null 2>&1 || return 1
  output="$("$command_name" "$3" 2>/dev/null || true)"
  have="$(extract_version "$output")"
  [[ -n "$have" ]] && version_ge "$have" "$min"
}

BREW_PACKAGES=()
NEED_NPM_QWEN=0
MISSING_LABELS=()

if ! have_version tmux "$MIN_TMUX_VERSION" "-V"; then
  BREW_PACKAGES+=("tmux")
  if command -v tmux >/dev/null 2>&1; then
    MISSING_LABELS+=("tmux $MIN_TMUX_VERSION or newer")
  else
    MISSING_LABELS+=("tmux")
  fi
fi

if ! have_version node "$MIN_NODE_VERSION" "--version"; then
  BREW_PACKAGES+=("node")
  if command -v node >/dev/null 2>&1; then
    MISSING_LABELS+=("node $MIN_NODE_VERSION or newer")
  else
    MISSING_LABELS+=("node")
  fi
fi

if ! have_version jq "$MIN_JQ_VERSION" "--version"; then
  BREW_PACKAGES+=("jq")
  if command -v jq >/dev/null 2>&1; then
    MISSING_LABELS+=("jq $MIN_JQ_VERSION or newer")
  else
    MISSING_LABELS+=("jq")
  fi
fi

if ! have_version qwen "$MIN_QWEN_VERSION" "--version"; then
  NEED_NPM_QWEN=1
  if command -v qwen >/dev/null 2>&1; then
    MISSING_LABELS+=("qwen-code $MIN_QWEN_VERSION or newer")
  else
    MISSING_LABELS+=("qwen-code")
  fi
fi

HAS_BREW=0
if command -v brew >/dev/null 2>&1; then
  HAS_BREW=1
  echo "Homebrew: detected at $(command -v brew)"
else
  echo "Homebrew: not detected."
fi

if [[ "${#MISSING_LABELS[@]}" -gt 0 ]]; then
  echo "Missing or outdated dependencies:"
  printf '  - %s\n' "${MISSING_LABELS[@]}"
  if [[ "$INSTALL_DEPS" -eq 0 ]]; then
    echo "Skipping dependency installation (--no-deps)."
  elif [[ "$HAS_BREW" -eq 0 ]]; then
    echo "Homebrew is not installed. Install the dependencies manually."
    if [[ "${#BREW_PACKAGES[@]}" -gt 0 ]]; then
      echo "Install with your package manager: ${BREW_PACKAGES[*]}"
    fi
    if [[ "$NEED_NPM_QWEN" -eq 1 ]]; then
      echo "Install qwen-code with: npm install -g @qwen-code/qwen-code"
    fi
  elif confirm "Install missing dependencies with Homebrew? [y/N] " n; then
    if [[ "${#BREW_PACKAGES[@]}" -gt 0 ]]; then
      brew install "${BREW_PACKAGES[@]}"
    fi
    if [[ "$NEED_NPM_QWEN" -eq 1 ]]; then
      if command -v npm >/dev/null 2>&1; then
        npm install -g @qwen-code/qwen-code
      else
        echo "npm is not available. Install node and npm, then run: npm install -g @qwen-code/qwen-code" >&2
      fi
    fi
  else
    echo "Skipping dependency installation."
  fi
else
  echo "Dependencies: ok"
fi

if [[ -z "$INSTALL_UI" ]]; then
  if confirm "Install qwenui into $PREFIX? [Y/n] " y; then
    INSTALL_UI=1
  else
    INSTALL_UI=0
  fi
fi

cleanup() {
  if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then
    rm -rf "$TMP_DIR"
  fi
}

trap cleanup EXIT

prepare_sources() {
  if [[ -n "$SCRIPT_DIR" && -f "$SCRIPT_DIR/qwenui" ]]; then
    SOURCE_DIR="$SCRIPT_DIR"
    return 0
  fi
  command -v curl >/dev/null 2>&1 || die "curl is required for a remote installation."
  command -v tar >/dev/null 2>&1 || die "tar is required for a remote installation."
  TMP_DIR="$(mktemp -d)"
  echo "Downloading $REPO_NAME from GitHub..."
  curl -fsSL "$ARCHIVE_URL" -o "$TMP_DIR/repo.tar.gz" || die "failed to download $ARCHIVE_URL"
  tar -xzf "$TMP_DIR/repo.tar.gz" -C "$TMP_DIR" || die "failed to extract $ARCHIVE_URL"
  local extracted
  extracted="$(find "$TMP_DIR" -maxdepth 1 -type d -name "${REPO_NAME}-*" | head -n 1)"
  [[ -n "$extracted" ]] || die "failed to find the extracted $REPO_NAME directory."
  SOURCE_DIR="$extracted"
}

if [[ "$INSTALL_UI" -eq 0 ]]; then
  echo "Skipping qwenui installation."
  exit 0
fi

prepare_sources

SHARE_DIR="$PREFIX/share/qwen-ui"
BIN_DIR="$PREFIX/bin"
mkdir -p "$SHARE_DIR" "$BIN_DIR"

for file in "${RUNTIME_FILES[@]}"; do
  [[ -f "$SOURCE_DIR/$file" ]] || die "missing runtime file: $SOURCE_DIR/$file"
  cp -f "$SOURCE_DIR/$file" "$SHARE_DIR/$file"
done
chmod +x "$SHARE_DIR/qwenui"
ln -sf "$SHARE_DIR/qwenui" "$BIN_DIR/qwenui"

echo "Installed qwenui to $BIN_DIR/qwenui"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "Add $BIN_DIR to PATH to run qwenui from any directory." ;;
esac
echo "Run: qwenui --help"
