#!/usr/bin/env node
'use strict';

const path = require('path');
const { loadTheme } = require(path.join(__dirname, 'qwen-entry-themes.js'));

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';

const BINDINGS = [
  ['Enter', 'Submit the prompt'],
  ['Esc', 'Cancel the response or deny an approval'],
  ['Ctrl+C', 'Clear input or cancel the active response'],
  ['Ctrl+D', 'Exit when the input is empty'],
  ['Ctrl+L', 'Clear Qwen Code output'],
  ['Ctrl+U', 'Clear the input line'],
  ['Ctrl+W', 'Delete the previous word'],
  ['Left / Right', 'Move the cursor'],
  ['Home / End', 'Move to the start or end of the input'],
  ['Delete', 'Delete the character after the cursor'],
  ['Up / Down', 'Browse input history'],
  ['PageUp / PageDown', 'Scroll Qwen Code output'],
  ['Mouse wheel', 'Scroll pane output'],
  ['Drag divider', 'Resize left and right panes'],
  ['y / n', 'Allow or deny a tool approval'],
  ['[Commands ▼]', 'Open the slash command menu'],
  ['[Themes ▼]', 'Change the colour theme'],
  ['[clear]', 'Clear panel output'],
  ['[?]', 'Show this help dialog'],
  ['[x]', 'Close the session'],
];

let closeStart = 1;
let closeEnd = 1;
let closeRow = 1;

function fg(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
}

function clip(text, width) {
  const chars = [...String(text)];
  if (chars.length <= width) return chars.join('');
  if (width <= 1) return chars.slice(0, Math.max(0, width)).join('');
  return chars.slice(0, width - 1).join('') + '…';
}

function draw() {
  const theme = loadTheme();
  const cols = Math.max(40, process.stdout.columns || 72);
  const rows = Math.max(8, process.stdout.rows || 24);
  const accent = fg(theme.accent);
  const red = fg(theme.red);
  const foreground = fg(theme.foreground);
  const dim = fg(theme.dim);
  const keyWidth = 20;

  closeRow = 1;
  closeEnd = cols;
  closeStart = Math.max(1, cols - 2);

  let out = '\x1b[2J\x1b[H';
  out += `\x1b[1;2H${BOLD}${accent}Key bindings${RESET}`;
  out += `\x1b[1;${closeStart}H${BOLD}${red}[x]${RESET}`;
  out += `\x1b[2;1H${dim}${'─'.repeat(cols)}${RESET}`;

  let row = 3;
  for (const [keys, description] of BINDINGS) {
    if (row >= rows) break;
    const keyText = clip(keys, keyWidth - 2);
    const descWidth = Math.max(4, cols - keyWidth - 4);
    const descText = clip(description, descWidth);
    out += `\x1b[${row};2H${accent}${keyText.padEnd(keyWidth)}${RESET}${foreground}${descText}${RESET}`;
    row++;
  }
  if (rows >= 4) {
    out += `\x1b[${rows};2H${dim}Esc or click [x] to close${RESET}`;
  }
  process.stdout.write(out);
}

function closeDialog() {
  try {
    process.stdout.write('\x1b[?1006l\x1b[?1000l\x1b[?25h');
  } catch {
    // Ignore terminal write errors during shutdown.
  }
  process.exit(0);
}

function inCloseButton(x, y) {
  return y === closeRow && x >= closeStart && x <= closeEnd;
}

process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[?1000h\x1b[?1006h');
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.resume();

process.stdin.on('data', (chunk) => {
  const text = String(chunk);
  const mousePattern = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
  let match;
  while ((match = mousePattern.exec(text)) !== null) {
    const button = Number(match[1]);
    const x = Number(match[2]);
    const y = Number(match[3]);
    const kind = match[4];
    if (kind === 'm' && (button === 0 || button === 3) && inCloseButton(x, y)) {
      closeDialog();
      return;
    }
  }
  const withoutMouse = text.replace(mousePattern, '');
  const withoutSequences = withoutMouse.replace(/\x1b\[[0-9;?]*[A-Za-z~]/g, '');
  if (
    withoutSequences.includes('\x1b') ||
    withoutSequences.includes('\x03') ||
    withoutSequences.includes('q') ||
    withoutSequences.includes('Q') ||
    withoutSequences.includes('\r') ||
    withoutSequences.includes('\n')
  ) {
    closeDialog();
  }
});

process.stdout.on('resize', draw);
process.on('SIGWINCH', draw);
process.on('SIGTERM', closeDialog);
process.on('SIGINT', closeDialog);

draw();
