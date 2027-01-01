# qwen-ui

![qwen-ui screenshot](screenshot.png)

`qwenui` is a terminal workspace for Qwen Code. It runs Qwen Code in tmux and adds a focused interface around it.

## Features

- Top header with model, authentication, working directory and context files.
- Three-pane layout with a Qwen Code panel, transcript input and a Tool calls panel.
- Mouse resizing of the left and right panes.
- Clickable `[clear]` controls for the Qwen Code and Tool calls panels.
- Esc and Ctrl+C cancellation for active responses.
- Clickable `[Commands ▼]` menu with grouped slash commands.
- Clickable `[Themes ▼]` menu with seven colour themes.
- Clickable `[?]` help dialog with key bindings.
- Slash command output shown in the Qwen Code panel.
- Interactive questions switch to the Qwen TUI window for answers.
- Status bar with context usage, token totals and optional Token Plan remaining credits.
- Version checks for tmux, Node.js, jq and Qwen Code.

## Requirements

- tmux 3.7 or newer
- Node.js 22.16.0 or newer
- jq 1.6 or newer
- Qwen Code 0.36.0 or newer
- A UTF-8 terminal with truecolor support

## Install

### Install with curl

Run this command to install the latest version:

```sh
curl -fsSL https://raw.githubusercontent.com/chrissherlock/qwen-ui/main/install.sh | bash
```

To answer yes to prompts, run:

```sh
curl -fsSL https://raw.githubusercontent.com/chrissherlock/qwen-ui/main/install.sh | bash -s -- --yes
```

The remote installer downloads the source archive from GitHub into a temporary directory. Then it installs the files into `~/.local/share/qwen-ui` and links `qwenui` into `~/.local/bin`.

### Install from a clone

Run the installer from the repository:

```sh
./install.sh
```

The installer checks the required tools and reports missing or outdated versions. On macOS it detects Homebrew. On Linux it detects `apt-get` (Debian/Ubuntu), `dnf` or `yum` (Fedora/RHEL), `pacman` (Arch), `zypper` (openSUSE), or `apk` (Alpine). If packages are missing, the script prompts to install them with the detected package manager. The script also prompts to install the `qwenui` command.

The installed files go under `~/.local/share/qwen-ui`. The `qwenui` command is linked into `~/.local/bin`.

If a Linux distribution provides a Node.js older than 22.16.0, install a newer Node.js from nodejs.org or NodeSource.

### Installer options

| Option | Description |
| --- | --- |
| `-y`, `--yes` | Answer yes to prompts. |
| `--no-deps` | Skip dependency installation. |
| `--install-ui` | Install `qwenui` without a prompt. |
| `--no-ui` | Skip the `qwenui` installation. |
| `--prefix DIR` | Install under DIR instead of `~/.local`. |
| `-h`, `--help` | Show help. |

## Usage

```sh
qwenui
```

By default, `qwenui` starts or attaches to a tmux session named `qwen-ui` for the current working directory.

### Command options

| Option | Description |
| --- | --- |
| `-s`, `--session NAME` | Set the tmux session name. |
| `-r`, `--repo PATH` | Set the workspace directory. |
| `-t`, `--theme NAME` | Select a colour theme. |
| `--list-themes` | List available themes. |
| `--detach` | Start or update the session without attaching. |
| `--status` | Report whether the session is running. |
| `--kill` | Stop the tmux session. |
| `-h`, `--help` | Show help. |
| `-V`, `--version` | Show the version. |

Examples:

```sh
qwenui --repo ~/repos/entry
qwenui --session work --repo ~/repos/work
qwenui --theme Nord
qwenui --list-themes
qwenui --status
qwenui --kill
qwenui --detach
```

## Panel controls

- `[Commands ▼]` opens the command menu. Select a group, then select a command. The command is added to the text prompt.
- `[Themes ▼]` opens the theme menu. Select a theme to apply it immediately.
- `[clear]` clears the output for its panel.
- `[?]` opens the key bindings dialog. Press Esc or click its `[x]` to close it.
- `[x]` closes the tmux session.
- Drag the vertical divider to resize the lower panes.
- Use the mouse wheel or trackpad to scroll the Qwen Code and Tool calls panels.

## Themes

Available themes:

- Midnight
- Nord
- Gruvbox
- Ocean
- Forest
- Rose
- Mono

Theme colours apply to tmux borders, the status bar, the header, the Qwen Code panel and the Tool calls panel. The selected theme is stored in `~/.config/qwen-ui/theme` and restored on the next launch.

## Token Plan quota

The status bar can show remaining Token Plan credits from the QwenCloud console.

Set the `QWEN_CLOUD_COOKIE` environment variable to a `Cookie` header from `https://home.qwencloud.com/billing/subscription/token-plan-individual`.

Alternatively, write the cookie header to `~/.config/qwen-ui/qwen-cloud-cookie` and run `chmod 600` on the file.

The quota reader refuses a cookie file that other users can read or write.

The cookie uses the QwenCloud web session. It expires when the console session expires. Restart `qwenui` after you set the environment variable.

The quota text uses the non-public console API. QwenCloud does not document this API, so a QwenCloud change can break the display.

## Environment variables

| Variable | Description |
| --- | --- |
| `QWEN_ENTRY_SESSION` | Default tmux session name. |
| `QWEN_ENTRY_REPO` | Default workspace directory. |
| `QWEN_ENTRY_THEME_FILE` | Custom theme file path. |
| `QWEN_ENTRY_BANNER_HEIGHT` | Header height in rows. Default is 6. |
| `QWEN_CLOUD_COOKIE` | QwenCloud console cookie header for Token Plan quota. |

## Files

| File | Purpose |
| --- | --- |
| `src/qwenui` | Main launcher and option parser. |
| `src/qwen-entry-banner.js` | Top banner rendering. |
| `src/qwen-entry-ui.js` | Qwen Code panel and input handling. |
| `src/qwen-entry-follow.js` | Event stream follower for the Tool calls panel. |
| `src/qwen-entry-tools.jq` | Tool call formatter. |
| `src/qwen-entry-tool-colors.js` | Live tool panel colour mapping. |
| `src/qwen-entry-commands.js` | Command menu definition and binding installer. |
| `src/qwen-entry-themes.js` | Theme palettes and theme menu installer. |
| `src/qwen-entry-help.js` | Key bindings help dialog. |
| `src/qwen-entry-plan.js` | QwenCloud Token Plan quota fetcher. |
| `install.sh` | Dependency check and installer. |
| `package.json` | CommonJS marker for Node.js. |

## Uninstall

Remove the installed files and command link:

```sh
rm -rf ~/.local/share/qwen-ui
rm -f ~/.local/bin/qwenui
```

To remove the saved theme, run:

```sh
rm -f ~/.config/qwen-ui/theme ~/.cache/qwen-entry/theme
```
