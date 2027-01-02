#!/usr/bin/env node
'use strict';

const fs = require('fs');
const { StringDecoder } = require('string_decoder');

const EVENTS_PATH = process.argv[2] || process.env.HOME + '/.cache/qwen-entry/events.jsonl';
const POLL_MS = 100;
const MAX_READ = 256 * 1024;
const MAX_PENDING = 4 * 1024 * 1024;

let pos = 0;
let headLine = null;
let sessionId = null;
let pending = '';
const decoder = new StringDecoder('utf8');

function readHead() {
  let fd;
  try {
    fd = fs.openSync(EVENTS_PATH, 'r');
    const buf = Buffer.alloc(4096);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const nl = buf.subarray(0, n).indexOf(10);
    if (nl < 0) return null;
    return buf.subarray(0, nl + 1).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function reset() {
  pos = 0;
  pending = '';
  sessionId = null;
  decoder.end();
}

function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let ev;
  try {
    ev = JSON.parse(trimmed);
  } catch {
    return;
  }
  if (!ev || typeof ev !== 'object') return;
  const sid = typeof ev.session_id === 'string' && ev.session_id ? ev.session_id : null;
  if (sid) {
    if (sessionId === null) sessionId = sid;
    else if (sid !== sessionId) sessionId = sid;
    if (sid !== sessionId) return;
  }
  process.stdout.write(trimmed + '\n');
}

function poll() {
  const head = readHead();
  if (head === null) return;
  if (head !== headLine) {
    headLine = head;
    reset();
  }

  let size;
  try {
    size = fs.statSync(EVENTS_PATH).size;
  } catch {
    return;
  }
  if (size < pos) reset();
  if (size <= pos) return;

  let remaining = size - pos;
  let fd;
  try {
    fd = fs.openSync(EVENTS_PATH, 'r');
    while (remaining > 0) {
      const length = Math.min(remaining, MAX_READ);
      const buf = Buffer.allocUnsafe(length);
      const read = fs.readSync(fd, buf, 0, length, pos);
      if (read <= 0) break;
      pos += read;
      remaining -= read;
      pending += decoder.write(buf.subarray(0, read));
      let nl;
      while ((nl = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, nl);
        pending = pending.slice(nl + 1);
        handleLine(line);
      }
      if (pending.length > MAX_PENDING) pending = '';
    }
  } catch {
    return;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

setInterval(poll, POLL_MS);
poll();
