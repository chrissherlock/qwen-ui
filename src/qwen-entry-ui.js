#!/usr/bin/env node
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { StringDecoder } = require('string_decoder');
const { execFileSync } = require('child_process');
const { loadTheme } = require(path.join(__dirname, 'qwen-entry-themes.js'));

function readArg(name, fallback) {
  const idx = process.argv.indexOf(name);
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return fallback;
}

const EVENTS_PATH = readArg('--events', path.join(os.homedir(), '.cache/qwen-entry/events.jsonl'));
const INPUT_PATH = readArg('--input', path.join(os.homedir(), '.cache/qwen-entry/input.jsonl'));
const SESSION = readArg('--session', process.env.QWEN_ENTRY_SESSION || '');
const QWEN_HOME = process.env.QWEN_HOME || path.join(os.homedir(), '.qwen');
const SETTINGS_PATH = path.join(QWEN_HOME, 'settings.json');
const MODEL_REGISTRY_PATH = path.join(QWEN_HOME, 'model-registry.json');
const USAGE_DIR = path.join(QWEN_HOME, 'usage');
const DEFAULT_CONTEXT_WINDOW = 1000000;

const TOOL_STATUS = {
  run_shell_command: 'Running command',
  grep_search: 'Searching',
  glob: 'Finding files',
  read_file: 'Reading file',
  read_many_files: 'Reading files',
  write_file: 'Writing file',
  edit: 'Editing file',
  list_directory: 'Listing directory',
  ask_user_question: 'Asking a question',
  todo_write: 'Updating plan',
  web_fetch: 'Fetching page',
  web_search: 'Searching web',
  agent: 'Running sub-agent',
  task: 'Running task',
};

// Matches Qwen Code's default dark theme palette.
function fg(hex) {
  const n = parseInt(hex.slice(1), 16);
  return `\x1b[38;2;${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}m`;
}

function buildAnsi(theme) {
  return {
    reset: '\x1b[0m',
    dim: fg(theme.dim),
    bold: '\x1b[1m',
    user: fg(theme.accent),
    active: fg(theme.accent),
    done: fg(theme.green),
    warn: fg(theme.warn),
    idle: fg(theme.dim),
  };
}

let currentTheme = null;
let ANSI = null;

function applyThemePalette(theme) {
  currentTheme = theme;
  ANSI = buildAnsi(theme);
}

applyThemePalette(loadTheme());

const transcript = [];
const pendingTools = new Map();
const approvalQueue = [];
const pendingQuestionRequests = new Map();
const history = [];

let historyPos = 0;
let input = '';
let cursorPos = 0;
let statusText = 'Ready';
let statusKind = 'idle';
let currentAssistantBlock = null;
let messageHasToolUse = false;
let turnActive = false;
let scrollOffset = 0;
let renderTimer = null;
let questionReturnTarget = null;
let eventsOffset = 0;
let eventsRemainder = '';
let conversationEventCount = 0;
let sessionIdValue = '';
let currentModel = '';
let contextWindowSize = 0;
let promptTokens = 0;
let usageTotals = { input: 0, output: 0, cached: 0 };
let usageFilePath = '';
let usageOffset = 0;
let usageRemainder = '';
let monthlyTotals = { input: 0, output: 0 };
let monthlyUsageFilePath = '';
let monthlyUsageOffset = 0;
let monthlyUsageRemainder = '';
let tokenStatusTimer = null;
let lastTokenStatus = null;

function codePointLength(value) {
  let count = 0;
  for (const _ of value) count++;
  return count;
}

function setInput(value, cursor = null) {
  input = value;
  const length = codePointLength(input);
  cursorPos = cursor == null ? length : Math.max(0, Math.min(cursor, length));
}

function insertInput(text) {
  const chars = [...input];
  const pos = Math.max(0, Math.min(cursorPos, chars.length));
  chars.splice(pos, 0, ...text);
  setInput(chars.join(''), pos + codePointLength(text));
}

function deleteInputBackward() {
  const chars = [...input];
  const pos = Math.max(0, Math.min(cursorPos, chars.length));
  if (pos === 0) return;
  chars.splice(pos - 1, 1);
  setInput(chars.join(''), pos - 1);
}

function deleteInputForward() {
  const chars = [...input];
  const pos = Math.max(0, Math.min(cursorPos, chars.length));
  if (pos >= chars.length) return;
  chars.splice(pos, 1);
  setInput(chars.join(''), pos);
}

function deleteInputWordBackward() {
  const chars = [...input];
  const pos = Math.max(0, Math.min(cursorPos, chars.length));
  let start = pos;
  while (start > 0 && /\s/.test(chars[start - 1])) start--;
  while (start > 0 && !/\s/.test(chars[start - 1])) start--;
  if (start === pos) return;
  chars.splice(start, pos - start);
  setInput(chars.join(''), start);
}

function clipLine(value, maxWidth) {
  const chars = [...value];
  if (chars.length <= maxWidth) return value;
  if (maxWidth <= 1) return chars.slice(0, Math.max(0, maxWidth)).join('');
  return chars.slice(0, maxWidth - 1).join('') + '…';
}

function stripControl(value) {
  return String(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
}

function wrapParagraph(text, width) {
  const clean = stripControl(String(text).replace(/\r\n?/g, '\n')).replace(/\t/g, '  ');
  if (clean === '') return [''];
  const lines = [];
  let current = '';
  for (const word of clean.split(' ')) {
    if (word === '') continue;
    let chars = [...word];
    if (!current) {
      while (chars.length > width) {
        lines.push(chars.slice(0, width).join(''));
        chars = chars.slice(width);
      }
      current = chars.join('');
    } else if (codePointLength(current) + 1 + chars.length <= width) {
      current += ' ' + chars.join('');
    } else {
      lines.push(current);
      while (chars.length > width) {
        lines.push(chars.slice(0, width).join(''));
        chars = chars.slice(width);
      }
      current = chars.join('');
    }
  }
  lines.push(current);
  return lines;
}

function buildTranscriptLines(width) {
  const lines = [];
  const inner = Math.max(10, width - 2);
  for (const block of transcript) {
    const text = String(block.text || '');
    if (!text.trim()) continue;
    if (lines.length > 0) lines.push({ text: '', style: 'plain' });
    const paragraphs = text.replace(/\r\n?/g, '\n').split('\n');
    let first = true;
    for (const paragraph of paragraphs) {
      for (const segment of wrapParagraph(paragraph, inner)) {
        if (block.role === 'user') {
          lines.push({ text: (first ? '› ' : '  ') + segment, style: 'user' });
        } else {
          lines.push({ text: '  ' + segment, style: 'assistant' });
        }
        first = false;
      }
    }
  }
  return lines;
}

function summarizeInput(inputValue) {
  if (inputValue == null) return '';
  if (typeof inputValue === 'string') return inputValue;
  if (typeof inputValue === 'object') {
    for (const key of ['command', 'description', 'file_path', 'path', 'pattern', 'url', 'question']) {
      if (typeof inputValue[key] === 'string' && inputValue[key]) return inputValue[key];
    }
    try {
      return JSON.stringify(inputValue);
    } catch {
      return '';
    }
  }
  return String(inputValue);
}

function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    render();
  }, 25);
}

function render() {
  const width = Math.max(24, process.stdout.columns || 80);
  const height = Math.max(6, process.stdout.rows || 24);
  const safeWidth = Math.max(16, width - 1);
  const regionHeight = height - 3;

  const lines = buildTranscriptLines(safeWidth);
  const maxScroll = Math.max(0, lines.length - regionHeight);
  if (scrollOffset > maxScroll) scrollOffset = maxScroll;
  if (scrollOffset < 0) scrollOffset = 0;
  const end = lines.length - scrollOffset;
  const start = Math.max(0, end - regionHeight);
  const visible = lines.slice(start, end);

  const rowsOut = [];
  for (let i = 0; i < regionHeight; i++) {
    const line = visible[i];
    if (!line) {
      rowsOut.push('');
    } else if (line.style === 'user') {
      rowsOut.push(ANSI.user + clipLine(line.text, safeWidth) + ANSI.reset);
    } else {
      rowsOut.push(clipLine(line.text, safeWidth));
    }
  }
  rowsOut.push(ANSI.dim + '─'.repeat(safeWidth) + ANSI.reset);

  const approval = approvalQueue[0] || null;
  let statusRow;
  let inputRow;
  let cursorCol;

  if (approval) {
    const summary = clipLine(stripControl(summarizeInput(approval.input)).replace(/\s+/g, ' '), 80);
    const label = `⚠ Allow ${approval.toolName}?${summary ? ` ${summary}` : ''}`;
    statusRow = ANSI.warn + clipLine(label, safeWidth) + ANSI.reset;
    inputRow = ANSI.bold + '  [y] allow    [n] deny' + ANSI.reset;
    cursorCol = 3;
  } else {
    let prefix = '●';
    let style = ANSI.active;
    if (statusKind === 'done') {
      prefix = '✓';
      style = ANSI.done;
    } else if (statusKind === 'warn') {
      prefix = '⚠';
      style = ANSI.warn;
    } else if (statusKind === 'idle') {
      prefix = '○';
      style = ANSI.idle;
    }
    statusRow = style + clipLine(`${prefix} ${statusText}`, safeWidth) + ANSI.reset;

    const prompt = '> ';
    const available = Math.max(4, safeWidth - prompt.length);
    const inputChars = [...input];
    const cursorIndex = Math.max(0, Math.min(cursorPos, inputChars.length));
    let start = 0;
    if (inputChars.length > available) {
      start = Math.max(0, Math.min(inputChars.length - available, cursorIndex - available + 1));
    }
    const end = Math.min(inputChars.length, start + available);
    const shown = inputChars.slice(start, end).join('');
    inputRow = ANSI.user + prompt + ANSI.reset + shown;
    cursorCol = Math.min(width, 1 + prompt.length + Math.max(0, cursorIndex - start));
  }

  rowsOut.push(statusRow);
  rowsOut.push(inputRow);

  let out = '\x1b[?25l\x1b[H';
  for (let i = 0; i < rowsOut.length; i++) {
    out += rowsOut[i] + '\x1b[K';
    if (i < rowsOut.length - 1) out += '\r\n';
  }
  out += `\x1b[${height};${Math.max(1, cursorCol)}H\x1b[?25h`;
  process.stdout.write(out);
}

function setStatus(text, kind = 'active') {
  statusText = text;
  statusKind = kind;
  scheduleRender();
}

function clearTranscript() {
  transcript.length = 0;
  currentAssistantBlock = null;
  pendingTools.clear();
  messageHasToolUse = false;
  scrollOffset = 0;
  scheduleRender();
}

function addBlock(role, text) {
  if (!text) return;
  transcript.push({ role, text: String(text) });
  if (role === 'user') scrollOffset = 0;
}

function appendUserBlock(text) {
  const value = String(text);
  const last = transcript[transcript.length - 1];
  if (last && last.role === 'user' && String(last.text).trim() === value.trim()) return;
  addBlock('user', value);
}

function windowTargetByName(name) {
  if (!SESSION) return null;
  try {
    const out = execFileSync(
      'tmux',
      ['list-windows', '-t', `=${SESSION}`, '-F', '#{window_index}\t#{window_name}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    for (const line of out.split('\n')) {
      const [index, windowName] = line.split('\t');
      if (windowName === name) return `=${SESSION}:${index}`;
    }
  } catch {
    return null;
  }
  return null;
}

function qwenWindowTarget() {
  return windowTargetByName('Qwen TUI');
}

function selectWindow(target) {
  if (!SESSION || !target) return false;
  try {
    execFileSync('tmux', ['select-window', '-t', target], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function captureQwenPaneLines() {
  const target = qwenWindowTarget();
  if (!target) return null;
  try {
    const out = execFileSync('tmux', ['capture-pane', '-p', '-t', target], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\n');
  } catch {
    return null;
  }
}

function approvalModeDialogVisible() {
  const lines = captureQwenPaneLines();
  if (!lines) return false;
  const text = lines.join('\n');
  return />\s*(?:Approval Mode|Apply To)\b/.test(text)
    || text.includes('Use Enter to select, Tab to configure scope')
    || text.includes('Use Enter to apply scope, Tab to go back');
}

function scheduleApprovalModeDialog(baseline) {
  let attempts = 0;
  let switched = false;
  let returnTarget = windowTargetByName('qwen-entry') || activeWindowTarget();
  if (!returnTarget) returnTarget = `=${SESSION}:0`;
  const tick = () => {
    if (!SESSION) {
      turnActive = false;
      setStatus('Ready', 'idle');
      return;
    }
    if (approvalModeDialogVisible()) {
      if (!switched) {
        const target = qwenWindowTarget();
        if (target && selectWindow(target)) {
          switched = true;
          setStatus('Approval Mode — choose a mode in the Qwen TUI window', 'warn');
        }
      }
      if (switched) {
        setTimeout(tick, 150);
        return;
      }
    } else if (switched) {
      if (returnTarget && activeWindowTarget() !== returnTarget) selectWindow(returnTarget);
      turnActive = false;
      setStatus('Done', 'done');
      return;
    }
    attempts++;
    if (attempts < 40) {
      setTimeout(tick, 120);
      return;
    }
    const after = captureQwenRows();
    const lines = after ? extractInlineOutput(baseline, after) : null;
    if (lines && lines.length) addBlock('assistant', lines.join('\n'));
    turnActive = false;
    setStatus('Done', 'done');
  };
  setTimeout(tick, 100);
}

function activeWindowTarget() {
  if (!SESSION) return null;
  try {
    const out = execFileSync(
      'tmux',
      ['list-windows', '-t', `=${SESSION}`, '-F', '#{window_active}\t#{window_index}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    for (const line of out.split('\n')) {
      const [active, index] = line.split('\t');
      if (active === '1' && index) return `=${SESSION}:${index}`;
    }
  } catch {
    return null;
  }
  return null;
}

function contentRows(rows) {
  const clean = rows.map((row) => String(row).replace(/\s+$/, ''));
  let prompt = -1;
  for (let i = clean.length - 1; i >= Math.max(0, clean.length - 10); i--) {
    if (/^\s*>\s/.test(clean[i])) {
      prompt = i;
      break;
    }
  }
  let end = clean.length;
  if (prompt >= 0) {
    for (let i = prompt - 1; i >= 0; i--) {
      if (/^\s*(?:─|-){20,}\s*$/.test(clean[i])) {
        end = i;
        break;
      }
    }
  } else {
    end = Math.max(0, clean.length - 4);
  }
  const content = clean.slice(0, end);
  while (content.length && content[content.length - 1] === '') content.pop();
  return content;
}

function captureQwenRows() {
  const target = qwenWindowTarget();
  if (!target) return null;
  try {
    const out = execFileSync('tmux', ['capture-pane', '-p', '-t', target], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return contentRows(out.split('\n'));
  } catch {
    return null;
  }
}

function extractBoxOutput(rows) {
  let best = null;
  for (let top = 0; top < rows.length; top++) {
    const line = rows[top];
    let left = -1;
    let leftChar = '';
    for (const ch of ['╭', '┌']) {
      const idx = line.indexOf(ch);
      if (idx >= 0 && (left < 0 || idx < left)) {
        left = idx;
        leftChar = ch;
      }
    }
    if (left < 0) continue;
    const rightChar = leftChar === '╭' ? '╮' : '┐';
    const right = line.indexOf(rightChar, left + 1);
    if (right <= left) continue;
    const bottomLeft = leftChar === '╭' ? '╰' : '└';
    const bottomRight = leftChar === '╭' ? '╯' : '┘';
    for (let bottom = top + 1; bottom < rows.length; bottom++) {
      const row = rows[bottom];
      if (row[left] === bottomLeft && row[right] === bottomRight) {
        const height = bottom - top;
        if (height >= 2 && (!best || height >= best.height)) {
          const lines = [];
          for (let r = top + 1; r < bottom; r++) {
            const seg = rows[r].slice(left + 1, right).replace(/^ /, '').replace(/\s+$/, '');
            lines.push(seg);
          }
          best = { height, lines };
        }
      }
    }
  }
  if (!best) return null;
  const lines = best.lines;
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines.length ? lines : null;
}

function extractInlineOutput(before, after) {
  if (!Array.isArray(after)) return null;
  const base = Array.isArray(before) ? before : [];
  const max = Math.min(base.length, after.length);
  let overlap = 0;
  for (let len = max; len > 0; len--) {
    let ok = true;
    for (let i = 0; i < len; i++) {
      if (base[base.length - len + i] !== after[i]) {
        ok = false;
        break;
      }
    }
    if (ok) {
      overlap = len;
      break;
    }
  }
  const lines = after.slice(overlap).map((line) => line.replace(/\s+$/, ''));
  while (lines.length && lines[0].trim() === '') lines.shift();
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines.length ? lines : null;
}

function rowsEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function scheduleSlashCapture(baseline, eventMark) {
  let attempts = 0;
  let last = null;
  const tick = () => {
    if (conversationEventCount !== eventMark) return;
    const after = captureQwenRows();
    if (after) {
      const box = extractBoxOutput(after);
      const changed = !rowsEqual(after, baseline || []);
      const stable = last !== null && rowsEqual(after, last);
      if ((box || changed) && (stable || attempts >= 4)) {
        const lines = box || extractInlineOutput(baseline, after);
        if (lines && lines.length) addBlock('assistant', lines.join('\n'));
        if (box) {
          const target = qwenWindowTarget();
          if (target) {
            try {
              execFileSync('tmux', ['send-keys', '-t', target, 'Escape'], { stdio: 'ignore' });
            } catch {
              // Ignore if the hidden TUI has already closed the dialog.
            }
          }
        }
        turnActive = false;
        setStatus('Done', 'done');
        return;
      }
      last = after;
    }
    attempts++;
    if (attempts < 12) {
      setTimeout(tick, 120);
    } else {
      turnActive = false;
      setStatus('Ready', 'idle');
    }
  };
  setTimeout(tick, 200);
}

function describeTools() {
  const names = [...new Set(pendingTools.values())];
  if (names.length === 0) return 'Thinking…';
  if (names.length === 1) {
    return `${TOOL_STATUS[names[0]] || `Running ${names[0]}`}…`;
  }
  const labels = names.map((name) => TOOL_STATUS[name] || name);
  return `Running ${names.length} tools: ${labels.join(', ')}…`;
}

function queueApproval(requestId, toolName, inputValue) {
  if (approvalQueue.some((item) => item.requestId === requestId)) return;
  approvalQueue.push({ requestId, toolName, input: inputValue });
  scheduleRender();
}

function handleQuestionRequest(requestId, request) {
  pendingQuestionRequests.set(requestId, request.tool_use_id || null);
  const target = qwenWindowTarget();
  const active = activeWindowTarget();
  if (target && active !== target) {
    questionReturnTarget = active;
    selectWindow(target);
  }
  setStatus('Question pending — answer in the Qwen TUI window', 'warn');
}

function resolveQuestionRequest(requestId) {
  if (!pendingQuestionRequests.delete(requestId)) return;
  if (pendingQuestionRequests.size > 0) return;
  const target = qwenWindowTarget();
  if (target && questionReturnTarget && activeWindowTarget() === target) {
    selectWindow(questionReturnTarget);
  }
  questionReturnTarget = null;
  if (pendingTools.size > 0) {
    setStatus(describeTools());
  } else if (turnActive) {
    setStatus('Thinking…');
  } else {
    setStatus('Ready', 'idle');
  }
}

function respondApproval(allowed) {
  const approval = approvalQueue.shift();
  if (!approval) return;
  try {
    fs.appendFileSync(
      INPUT_PATH,
      JSON.stringify({ type: 'confirmation_response', request_id: approval.requestId, allowed }) + '\n'
    );
  } catch {
    // Keep the UI alive if the input file is unavailable.
  }
  if (allowed) {
    setStatus(describeTools());
  } else {
    setStatus('Thinking…');
  }
}

function readJsonFile(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function contextWindowForModel(modelName) {
  const settings = readJsonFile(SETTINGS_PATH);
  let target = modelName;
  if (!target && settings && settings.model && typeof settings.model === 'object') {
    target = settings.model.name || '';
  }
  if (settings && target) {
    const providers = settings.modelProviders || {};
    for (const entries of Object.values(providers)) {
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.id !== target && entry.name !== target) continue;
        const size = (entry.generationConfig && entry.generationConfig.contextWindowSize) || entry.contextWindowSize;
        if (typeof size === 'number' && size > 0) return size;
      }
    }
  }
  if (target) {
    const registry = readJsonFile(MODEL_REGISTRY_PATH);
    const entry = registry && registry.models && registry.models[target];
    if (entry && typeof entry.context === 'number' && entry.context > 0) return entry.context;
  }
  return DEFAULT_CONTEXT_WINDOW;
}

function formatTokenCount(value) {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
  if (value >= 10000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return String(Math.round(value));
}

function buildTokenStatusText() {
  const accent = currentTheme ? currentTheme.accent : '#8B7CF6';
  const label = (name) => `#[fg=${accent}]${name}#[default]`;
  const parts = [];
  const windowSize = contextWindowSize > 0 ? contextWindowSize : DEFAULT_CONTEXT_WINDOW;
  const percent = promptTokens > 0 ? (promptTokens / windowSize) * 100 : 0;
  parts.push(`${label('Context')} ${formatTokenCount(promptTokens)}/${formatTokenCount(windowSize)} (${percent.toFixed(1)}%)`);
  parts.push(`${label('sess')} in ${formatTokenCount(usageTotals.input)} (cached ${formatTokenCount(usageTotals.cached)}) out ${formatTokenCount(usageTotals.output)}`);
  parts.push(`${label('month')} in ${formatTokenCount(monthlyTotals.input)} out ${formatTokenCount(monthlyTotals.output)}`);
  return parts.join(' · ');
}

function initializeTokenStatus() {
  const settings = readJsonFile(SETTINGS_PATH);
  if (settings && settings.model && typeof settings.model === 'object' && typeof settings.model.name === 'string') {
    currentModel = settings.model.name;
  }
  contextWindowSize = contextWindowForModel(currentModel);
  scheduleTokenStatusUpdate();
}

function applyTokenStatus() {
  if (!SESSION) return;
  const text = buildTokenStatusText();
  if (text === lastTokenStatus) return;
  try {
    execFileSync('tmux', ['set-option', '-t', `=${SESSION}:`, '@qwen-tokens', text], { stdio: 'ignore' });
  } catch {
    // Keep the UI alive if tmux is unavailable.
    return;
  }
  lastTokenStatus = text;
  try {
    execFileSync('tmux', ['refresh-client', '-S'], { stdio: 'ignore' });
  } catch {
    // Status updates still render on the next tmux refresh.
  }
}

function scheduleTokenStatusUpdate() {
  if (tokenStatusTimer) return;
  tokenStatusTimer = setTimeout(() => {
    tokenStatusTimer = null;
    applyTokenStatus();
  }, 150);
}

function resetUsageTracking() {
  promptTokens = 0;
  usageTotals = { input: 0, output: 0, cached: 0 };
  usageFilePath = '';
  usageOffset = 0;
  usageRemainder = '';
  lastTokenStatus = null;
}

function usagePathForNow() {
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  return path.join(USAGE_DIR, `token-usage-${month}.jsonl`);
}

function pollUsage() {
  if (!sessionIdValue) return;
  const file = usagePathForNow();
  if (file !== usageFilePath) {
    usageFilePath = file;
    usageOffset = 0;
    usageRemainder = '';
  }
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return;
  }
  if (stat.size < usageOffset) {
    usageOffset = 0;
    usageRemainder = '';
  }
  if (stat.size <= usageOffset) return;

  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const length = stat.size - usageOffset;
    const buffer = Buffer.allocUnsafe(length);
    const read = fs.readSync(fd, buffer, 0, length, usageOffset);
    usageOffset += read;
    const chunk = usageRemainder + buffer.subarray(0, read).toString('utf8');
    const lines = chunk.split('\n');
    usageRemainder = lines.pop() || '';
    let changed = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let record;
      try {
        record = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!record || record.sessionId !== sessionIdValue) continue;
      usageTotals.input += Number(record.inputTokens) || 0;
      usageTotals.output += Number(record.outputTokens) || 0;
      usageTotals.cached += Number(record.cachedTokens) || 0;
      changed = true;
    }
    if (changed) scheduleTokenStatusUpdate();
  } catch {
    // Keep polling if the usage file is temporarily unavailable.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function pollMonthlyUsage() {
  const file = usagePathForNow();
  if (file !== monthlyUsageFilePath) {
    monthlyUsageFilePath = file;
    monthlyUsageOffset = 0;
    monthlyUsageRemainder = '';
    monthlyTotals = { input: 0, output: 0 };
  }
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return;
  }
  if (stat.size < monthlyUsageOffset) {
    monthlyUsageOffset = 0;
    monthlyUsageRemainder = '';
    monthlyTotals = { input: 0, output: 0 };
  }
  if (stat.size <= monthlyUsageOffset) return;

  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const length = stat.size - monthlyUsageOffset;
    const buffer = Buffer.allocUnsafe(length);
    const read = fs.readSync(fd, buffer, 0, length, monthlyUsageOffset);
    monthlyUsageOffset += read;
    const chunk = monthlyUsageRemainder + buffer.subarray(0, read).toString('utf8');
    const lines = chunk.split('\n');
    monthlyUsageRemainder = lines.pop() || '';
    let changed = false;
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let record;
      try {
        record = JSON.parse(trimmed);
      } catch {
        continue;
      }
      monthlyTotals.input += Number(record.inputTokens) || 0;
      monthlyTotals.output += Number(record.outputTokens) || 0;
      changed = true;
    }
    if (changed) scheduleTokenStatusUpdate();
  } catch {
    // Keep polling if the usage file is temporarily unavailable.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function handleEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (typeof ev.session_id === 'string' && ev.session_id && ev.session_id !== sessionIdValue) {
    sessionIdValue = ev.session_id;
    resetUsageTracking();
    scheduleTokenStatusUpdate();
  }
  if (ev.type === 'user' || ev.type === 'assistant' || ev.type === 'stream_event' || ev.type === 'result') {
    conversationEventCount++;
  }
  if (ev.type === 'user') {
    const content = ev.message && ev.message.content;
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block && block.type === 'text' && typeof block.text === 'string') {
          appendUserBlock(block.text);
          turnActive = true;
          currentAssistantBlock = null;
          pendingTools.clear();
          messageHasToolUse = false;
          setStatus('Thinking…');
        } else if (block && block.type === 'tool_result') {
          if (block.tool_use_id) {
            pendingTools.delete(block.tool_use_id);
            for (const [requestId, toolUseId] of pendingQuestionRequests) {
              if (toolUseId && toolUseId === block.tool_use_id) resolveQuestionRequest(requestId);
            }
          }
          if (pendingTools.size > 0) {
            setStatus(describeTools());
          } else if (turnActive) {
            setStatus('Thinking…');
          }
        }
      }
    }
  } else if (ev.type === 'stream_event') {
    const event = ev.event || {};
    if (event.type === 'message_start') {
      currentAssistantBlock = null;
      messageHasToolUse = false;
      if (turnActive) setStatus('Thinking…');
    } else if (event.type === 'content_block_start') {
      const block = event.content_block;
      if (block && block.type === 'tool_use' && block.id && block.name) {
        pendingTools.set(block.id, block.name);
        messageHasToolUse = true;
        setStatus(describeTools());
      }
    } else if (event.type === 'content_block_delta') {
      const delta = event.delta;
      if (delta && delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
        if (!currentAssistantBlock) {
          currentAssistantBlock = { role: 'assistant', text: '' };
          transcript.push(currentAssistantBlock);
        }
        currentAssistantBlock.text += delta.text;
        if (turnActive) setStatus('Writing response…');
      }
    } else if (event.type === 'message_stop') {
      if (turnActive && !messageHasToolUse && pendingTools.size === 0) {
        turnActive = false;
        setStatus('Done', 'done');
      }
    }
  } else if (ev.type === 'assistant') {
    const message = ev.message || {};
    const usage = message.usage;
    if (usage && typeof usage === 'object') {
      const inputTokens = Number(usage.input_tokens) || 0;
      const outputTokens = Number(usage.output_tokens) || 0;
      if (inputTokens > 0 || outputTokens > 0) {
        if (inputTokens > 0) promptTokens = inputTokens;
        if (!contextWindowSize || (typeof message.model === 'string' && message.model && message.model !== currentModel)) {
          if (typeof message.model === 'string' && message.model) currentModel = message.model;
          contextWindowSize = contextWindowForModel(currentModel);
        }
        scheduleTokenStatusUpdate();
      }
    }
    const content = message.content;
    if (Array.isArray(content)) {
      const toolUses = content.filter((block) => block && block.type === 'tool_use');
      if (toolUses.length > 0) {
        for (const toolUse of toolUses) {
          if (toolUse.id && toolUse.name) pendingTools.set(toolUse.id, toolUse.name);
        }
        messageHasToolUse = true;
        setStatus(describeTools());
      }
      const text = content
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('');
      if (text) {
        const last = transcript[transcript.length - 1];
        if (!last || last.role !== 'assistant' || !last.text.includes(text)) {
          if (!(last && last === currentAssistantBlock)) {
            transcript.push({ role: 'assistant', text });
          }
        }
      }
    }
  } else if (ev.type === 'control_request') {
    const request = ev.request;
    if (request && request.subtype === 'can_use_tool' && typeof ev.request_id === 'string') {
      if (request.tool_name === 'ask_user_question') {
        handleQuestionRequest(ev.request_id, request);
      } else {
        queueApproval(ev.request_id, request.tool_name || 'tool', request.input);
      }
    }
  } else if (ev.type === 'control_response') {
    const requestId = ev.response && ev.response.request_id;
    if (typeof requestId === 'string') {
      const approvalIndex = approvalQueue.findIndex((item) => item.requestId === requestId);
      if (approvalIndex >= 0) approvalQueue.splice(approvalIndex, 1);
      resolveQuestionRequest(requestId);
    }
  }
  scheduleRender();
}

function pollEvents() {
  let stat;
  try {
    stat = fs.statSync(EVENTS_PATH);
  } catch {
    return;
  }
  if (stat.size < eventsOffset) {
    eventsOffset = 0;
    eventsRemainder = '';
  }
  if (stat.size <= eventsOffset) return;

  let fd;
  try {
    fd = fs.openSync(EVENTS_PATH, 'r');
    const length = stat.size - eventsOffset;
    const buffer = Buffer.allocUnsafe(length);
    const read = fs.readSync(fd, buffer, 0, length, eventsOffset);
    eventsOffset += read;
    const chunk = eventsRemainder + buffer.subarray(0, read).toString('utf8');
    const lines = chunk.split('\n');
    eventsRemainder = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        handleEvent(JSON.parse(trimmed));
      } catch {
        // Ignore malformed or partial event lines.
      }
    }
  } catch {
    // Keep polling if the file is temporarily unavailable.
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function writeInputCommand(command) {
  fs.appendFileSync(INPUT_PATH, JSON.stringify(command) + '\n');
}

function submitInput() {
  const text = input.trim();
  if (!text) return;
  const isSlash = text.startsWith('/');
  const commandName = isSlash ? text.slice(1).split(/\s+/)[0].toLowerCase() : '';
  const approvalModeDialog = /^\/approval-mode\s*$/i.test(text);
  let baseline = null;
  let eventMark = conversationEventCount;
  if (isSlash) {
    appendUserBlock(text);
    baseline = captureQwenRows();
    eventMark = conversationEventCount;
  }
  try {
    writeInputCommand({ type: 'submit', text });
  } catch (error) {
    setStatus(`Input error: ${error.message}`, 'warn');
    return;
  }
  if (commandName === 'clear' || commandName === 'reset' || commandName === 'new') {
    clearTranscript();
  }
  history.push(text);
  historyPos = history.length;
  setInput('', 0);
  turnActive = true;
  currentAssistantBlock = null;
  pendingTools.clear();
  messageHasToolUse = false;
  scrollOffset = 0;
  if (approvalModeDialog) {
    setStatus('Opening Approval Mode…', 'active');
    scheduleApprovalModeDialog(baseline);
    return;
  }
  setStatus(isSlash ? 'Running command…' : 'Thinking…');
  if (isSlash) scheduleSlashCapture(baseline, eventMark);
}

function handleSpecialKey(sequence) {
  if (approvalQueue.length > 0) return;
  if (sequence === '\x1b[5~') {
    scrollOffset += Math.max(1, (process.stdout.rows || 24) - 4);
    scheduleRender();
  } else if (sequence === '\x1b[6~') {
    scrollOffset = Math.max(0, scrollOffset - Math.max(1, (process.stdout.rows || 24) - 4));
    scheduleRender();
  } else if (sequence === '\x1b[A') {
    if (history.length > 0 && historyPos > 0) {
      historyPos--;
      setInput(history[historyPos]);
      scheduleRender();
    }
  } else if (sequence === '\x1b[B') {
    if (historyPos < history.length - 1) {
      historyPos++;
      setInput(history[historyPos]);
    } else {
      historyPos = history.length;
      setInput('', 0);
    }
    scheduleRender();
  } else if (sequence === '\x1b[D') {
    if (cursorPos > 0) {
      cursorPos--;
      scheduleRender();
    }
  } else if (sequence === '\x1b[C') {
    if (cursorPos < codePointLength(input)) {
      cursorPos++;
      scheduleRender();
    }
  } else if (sequence === '\x1b[H' || sequence === '\x1b[1~' || sequence === '\x1bOH') {
    if (cursorPos !== 0) {
      cursorPos = 0;
      scheduleRender();
    }
  } else if (sequence === '\x1b[F' || sequence === '\x1b[4~' || sequence === '\x1bOF') {
    const endPos = codePointLength(input);
    if (cursorPos !== endPos) {
      cursorPos = endPos;
      scheduleRender();
    }
  } else if (sequence === '\x1b[3~') {
    deleteInputForward();
    scheduleRender();
  }
}

function handleKeys(data) {
  let i = 0;
  while (i < data.length) {
    const ch = data[i];
    if (ch === '\x1b') {
      if (data[i + 1] === '[') {
        let j = i + 2;
        while (j < data.length && !/[A-Za-z~]/.test(data[j])) j++;
        const sequence = data.slice(i, Math.min(j + 1, data.length));
        if (approvalQueue.length > 0) {
          if (sequence === '\x1b') respondApproval(false);
        } else {
          handleSpecialKey(sequence);
        }
        i = Math.min(j + 1, data.length);
        continue;
      }
      if (data[i + 1] === 'O') {
        const sequence = data.slice(i, Math.min(i + 3, data.length));
        if (approvalQueue.length === 0) handleSpecialKey(sequence);
        i = Math.min(i + 3, data.length);
        continue;
      }
      if (approvalQueue.length > 0) {
        respondApproval(false);
        i++;
        continue;
      }
      cancelActiveTurn();
      i++;
      continue;
    }

    if (approvalQueue.length > 0) {
      if (ch === 'y' || ch === 'Y') respondApproval(true);
      else if (ch === 'n' || ch === 'N' || ch === '\r' || ch === '\n' || ch === '\x03') respondApproval(false);
      i++;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      submitInput();
      i++;
      continue;
    }
    if (ch === '\x7f' || ch === '\b') {
      deleteInputBackward();
      scheduleRender();
      i++;
      continue;
    }
    if (ch === '\x0c') {
      clearTranscript();
      i++;
      continue;
    }
    if (ch === '\x03') {
      if (input !== '') {
        setInput('', 0);
        historyPos = history.length;
        scheduleRender();
      } else if (turnActive || pendingTools.size > 0) {
        cancelActiveTurn();
      }
      i++;
      continue;
    }
    if (ch === '\x19') {
      scrollOffset += 3;
      scheduleRender();
      i++;
      continue;
    }
    if (ch === '\x05') {
      scrollOffset = Math.max(0, scrollOffset - 3);
      scheduleRender();
      i++;
      continue;
    }
    if (ch === '\x15') {
      setInput('', 0);
      scheduleRender();
      i++;
      continue;
    }
    if (ch === '\x17') {
      deleteInputWordBackward();
      scheduleRender();
      i++;
      continue;
    }
    if (ch === '\x04') {
      if (input === '') {
        cleanup();
        killSession();
        process.exit(0);
      }
      i++;
      continue;
    }
    if (ch >= ' ' && ch !== '\x7f') {
      insertInput(ch);
      scheduleRender();
    }
    i++;
  }
}

function cancelActiveTurn() {
  if (!SESSION) {
    setStatus('Cancel unavailable: session unknown', 'warn');
    return;
  }
  let target = null;
  try {
    const out = execFileSync(
      'tmux',
      ['list-windows', '-t', `=${SESSION}`, '-F', '#{window_index}\t#{window_name}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    for (const line of out.split('\n')) {
      const [index, name] = line.split('\t');
      if (name === 'Qwen TUI') {
        target = `=${SESSION}:${index}`;
        break;
      }
    }
  } catch {
    target = null;
  }
  if (!target) {
    setStatus('Cancel failed: Qwen TUI window not found', 'warn');
    return;
  }
  try {
    execFileSync('tmux', ['send-keys', '-t', target, 'Escape'], { stdio: 'ignore' });
  } catch (error) {
    setStatus(`Cancel failed: ${error.message}`, 'warn');
    return;
  }
  pendingTools.clear();
  messageHasToolUse = false;
  turnActive = false;
  setStatus('Cancelled', 'warn');
}

function killSession() {
  if (!SESSION) return;
  try {
    execFileSync('tmux', ['kill-session', '-t', `=${SESSION}`], { stdio: 'ignore' });
  } catch {
    // Ignore if tmux or the session is already gone.
  }
}

function cleanup() {
  try {
    process.stdin.setRawMode(false);
  } catch {
    // stdin may already be closed.
  }
  try {
    process.stdout.write('\x1b[?25h\x1b[?1049l');
  } catch {
    // ignore terminal write errors during shutdown.
  }
}

const decoder = new StringDecoder('utf8');

process.stdout.write('\x1b[?1049h\x1b[?25h');
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on('data', (chunk) => handleKeys(decoder.write(chunk)));
process.stdout.on('resize', scheduleRender);
process.on('SIGWINCH', scheduleRender);
process.on('SIGTERM', () => {
  cleanup();
  process.exit(0);
});
process.on('SIGINT', () => {
  cleanup();
  process.exit(0);
});
process.on('exit', cleanup);

setInterval(pollEvents, 50);
setInterval(() => {
  pollUsage();
  pollMonthlyUsage();
}, 500);
setInterval(() => {
  const theme = loadTheme();
  if (!currentTheme || theme.name !== currentTheme.name) {
    applyThemePalette(theme);
    lastTokenStatus = null;
    scheduleTokenStatusUpdate();
    scheduleRender();
  }
}, 250);
pollMonthlyUsage();
initializeTokenStatus();
pollEvents();
pollUsage();
scheduleRender();
