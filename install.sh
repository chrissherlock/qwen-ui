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
  qwen-entry-help.js
  qwen-entry-plan.js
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

SYSTEM_PACKAGES=()
NEED_NPM_QWEN=0
MISSING_LABELS=()
OS_NAME="$(uname -s 2>/dev/null || echo unknown)"
PKG_MANAGER=""

if [[ "$OS_NAME" == "Darwin" ]]; then
  if command -v brew >/dev/null 2>&1; then
    PKG_MANAGER="brew"
  fi
else
  for candidate in apt-get dnf yum pacman zypper apk; do
    if command -v "$candidate" >/dev/null 2>&1; then
      PKG_MANAGER="$candidate"
      break
    fi
  done
  if [[ -z "$PKG_MANAGER" ]] && command -v brew >/dev/null 2>&1; then
    PKG_MANAGER="brew"
  fi
fi

package_manager_label() {
  case "$PKG_MANAGER" in
    brew) echo "Homebrew" ;;
    apt-get) echo "apt-get (Debian/Ubuntu)" ;;
    dnf) echo "dnf (Fedora/RHEL)" ;;
    yum) echo "yum (RHEL/CentOS)" ;;
    pacman) echo "pacman (Arch)" ;;
    zypper) echo "zypper (openSUSE)" ;;
    apk) echo "apk (Alpine)" ;;
    *) echo "none" ;;
  esac
}

add_system_package() {
  local package="$1" index=0
  while [[ "$index" -lt "${#SYSTEM_PACKAGES[@]}" ]]; do
    if [[ "${SYSTEM_PACKAGES[$index]}" == "$package" ]]; then
      return 0
    fi
    index=$((index + 1))
  done
  SYSTEM_PACKAGES+=("$package")
}

package_for_manager() {
  local tool="$1"
  case "$tool" in
    node)
      case "$PKG_MANAGER" in
        brew) echo "node" ;;
        *) echo "nodejs" ;;
      esac
      ;;
    *) echo "$tool" ;;
  esac
}

mapped_packages() {
  local index=0 package
  while [[ "$index" -lt "${#SYSTEM_PACKAGES[@]}" ]]; do
    package="$(package_for_manager "${SYSTEM_PACKAGES[$index]}")"
    if [[ "$index" -gt 0 ]]; then
      printf ' '
    fi
    printf '%s' "$package"
    index=$((index + 1))
  done
}

print_manual_install() {
  local packages
  packages="$(mapped_packages)"
  if [[ -n "$packages" ]]; then
    case "$PKG_MANAGER" in
      brew) echo "Install with: brew install $packages" ;;
      apt-get) echo "Install with: sudo apt-get update && sudo apt-get install -y $packages" ;;
      dnf) echo "Install with: sudo dnf install -y $packages" ;;
      yum) echo "Install with: sudo yum install -y $packages" ;;
      pacman) echo "Install with: sudo pacman -S --needed $packages" ;;
      zypper) echo "Install with: sudo zypper install $packages" ;;
      apk) echo "Install with: sudo apk add $packages" ;;
      *)
        echo "Missing packages: ${SYSTEM_PACKAGES[*]}"
        ;;
    esac
  fi
  if [[ "$NEED_NPM_QWEN" -eq 1 ]]; then
    echo "Install qwen-code with: npm install -g @qwen-code/qwen-code"
  fi
}

run_system_install() {
  local packages
  packages="$(mapped_packages)"
  [[ -n "$packages" ]] || return 0
  local sudo_cmd=""
  if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
    if command -v sudo >/dev/null 2>&1; then
      sudo_cmd="sudo"
    else
      echo "sudo is required to install packages with $PKG_MANAGER." >&2
      return 1
    fi
  fi
  echo "Installing packages with $(package_manager_label): $packages"
  case "$PKG_MANAGER" in
    brew) brew install $packages ;;
    apt-get) $sudo_cmd apt-get update && $sudo_cmd apt-get install -y $packages ;;
    dnf) $sudo_cmd dnf install -y $packages ;;
    yum) $sudo_cmd yum install -y $packages ;;
    pacman) $sudo_cmd pacman -S --needed --noconfirm $packages ;;
    zypper) $sudo_cmd zypper --non-interactive install $packages ;;
    apk) $sudo_cmd apk add --no-cache $packages ;;
  esac
}

if ! have_version tmux "$MIN_TMUX_VERSION" "-V"; then
  add_system_package "tmux"
  if command -v tmux >/dev/null 2>&1; then
    MISSING_LABELS+=("tmux $MIN_TMUX_VERSION or newer")
  else
    MISSING_LABELS+=("tmux")
  fi
fi

if ! have_version node "$MIN_NODE_VERSION" "--version"; then
  add_system_package "node"
  if command -v node >/dev/null 2>&1; then
    MISSING_LABELS+=("node $MIN_NODE_VERSION or newer")
  else
    MISSING_LABELS+=("node")
  fi
fi

if ! have_version jq "$MIN_JQ_VERSION" "--version"; then
  add_system_package "jq"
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

if [[ "$NEED_NPM_QWEN" -eq 1 ]] && ! command -v npm >/dev/null 2>&1; then
  add_system_package "npm"
fi

if [[ -n "$PKG_MANAGER" ]]; then
  echo "Package manager: $(package_manager_label) at $(command -v "$PKG_MANAGER")"
else
  echo "Package manager: not detected."
fi

if [[ "${#MISSING_LABELS[@]}" -gt 0 ]]; then
  echo "Missing or outdated dependencies:"
  printf '  - %s\n' "${MISSING_LABELS[@]}"
  if [[ "$INSTALL_DEPS" -eq 0 ]]; then
    echo "Skipping dependency installation (--no-deps)."
  elif [[ -z "$PKG_MANAGER" ]]; then
    if [[ "$OS_NAME" == "Darwin" ]]; then
      echo "Homebrew is not installed. Install Homebrew from https://brew.sh or install the missing tools manually."
    else
      echo "No supported package manager was detected. Install the missing packages manually."
    fi
    print_manual_install
  elif confirm "Install missing dependencies with $(package_manager_label)? [y/N] " n; then
    if run_system_install; then
      if [[ "$NEED_NPM_QWEN" -eq 1 ]]; then
        if command -v npm >/dev/null 2>&1; then
          if ! npm install -g @qwen-code/qwen-code; then
            echo "Could not install qwen-code with npm. Run: npm install -g @qwen-code/qwen-code" >&2
          fi
        else
          echo "npm is not available. Install node and npm, then run: npm install -g @qwen-code/qwen-code" >&2
        fi
      fi
      if ! have_version node "$MIN_NODE_VERSION" "--version"; then
        echo "Node.js is still older than $MIN_NODE_VERSION. Install a newer Node.js from https://nodejs.org or NodeSource." >&2
      fi
    else
      echo "Dependency installation failed. Install the missing packages manually." >&2
      print_manual_install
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
  if [[ -n "$SCRIPT_DIR" && -f "$SCRIPT_DIR/src/qwenui" ]]; then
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
  [[ -f "$SOURCE_DIR/src/$file" ]] || die "missing runtime file: $SOURCE_DIR/src/$file"
  cp -f "$SOURCE_DIR/src/$file" "$SHARE_DIR/$file"
done
[[ -f "$SOURCE_DIR/package.json" ]] || die "missing package file: $SOURCE_DIR/package.json"
cp -f "$SOURCE_DIR/package.json" "$SHARE_DIR/package.json"
chmod +x "$SHARE_DIR/qwenui"
ln -sf "$SHARE_DIR/qwenui" "$BIN_DIR/qwenui"

echo "Installed qwenui to $BIN_DIR/qwenui"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "Add $BIN_DIR to PATH to run qwenui from any directory." ;;
esac
echo "Run: qwenui --help"
