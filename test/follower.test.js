'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const FOLLOWER = path.join(__dirname, '..', 'src', 'qwen-entry-follow.js');

function wait(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function toolEvent(sessionId, toolId) {
  return JSON.stringify({
    type: 'assistant',
    session_id: sessionId,
    message: { content: [{ type: 'tool_use', id: toolId, name: 'run_shell_command', input: { command: 'echo ok' } }] },
  }) + '\n';
}

test('follower skips malformed/null-padded lines and follows new sessions without stalling', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qwen-follow-'));
  const file = path.join(dir, 'events.jsonl');
  const oldSession = '11111111-1111-4111-8111-111111111111';
  const newSession = '22222222-2222-4222-8222-222222222222';
  fs.writeFileSync(file, JSON.stringify({ type: 'system', subtype: 'session_start', session_id: oldSession }) + '\n'
    + JSON.stringify({ type: 'system', subtype: 'session_end', session_id: oldSession }) + '\n'
    + '\0'.repeat(512) + '\n'
    + JSON.stringify({ type: 'user', session_id: newSession, message: { content: [{ type: 'tool_result', tool_use_id: 'old', content: 'ok' }] } }) + '\n');

  const child = spawn(process.execPath, [FOLLOWER, file], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (chunk) => { out += String(chunk); });
  try {
    await wait(350);
    assert.ok(out.includes(newSession), 'new session event should be emitted after malformed line');
    fs.appendFileSync(file, toolEvent(newSession, 'call_new'));
    await wait(350);
    assert.ok(out.includes('call_new'), 'new tool event should be emitted');
    const nextSession = '33333333-3333-4333-8333-333333333333';
    fs.appendFileSync(file, JSON.stringify({ type: 'system', subtype: 'session_start', session_id: nextSession }) + '\n');
    fs.appendFileSync(file, toolEvent(nextSession, 'call_next'));
    await wait(350);
    assert.ok(out.includes('call_next'), 'follower should switch to a newer session without stopping');
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
