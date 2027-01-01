#!/usr/bin/env node
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const https = require('https');
const os = require('os');
const path = require('path');

const DASHBOARD_ORIGIN = 'https://home.qwencloud.com';
const DASHBOARD_URL = 'https://home.qwencloud.com/billing/subscription/token-plan-individual';
const GATEWAY_HOST = 'cs-data.qwencloud.com';
const API_PREFIX = 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/';
const PRODUCT = 'sfm_bailian';
const ACTION = 'IntlBroadScopeAspnGateway';
const REGION = 'ap-southeast-1';
const LANGUAGE = 'en-US';
const PRODUCT_CODE = 'sfm_tokenplansolo_public_intl';
const REQUEST_TIMEOUT_MS = 15000;

class PlanError extends Error {
  constructor(code, message) {
    super(message || code);
    this.code = code;
  }
}

function configDir() {
  const xdg = process.env.XDG_CONFIG_HOME;
  return xdg ? path.join(xdg, 'qwen-ui') : path.join(os.homedir(), '.config', 'qwen-ui');
}

function normalizeCookie(raw) {
  let value = String(raw || '').trim();
  if (!value) return '';
  value = value.replace(/^cookie:\s*/i, '');
  value = value.replace(/[\r\n]+/g, '; ');
  return value.trim();
}

function cookieFileState() {
  const filePath = path.join(configDir(), 'qwen-cloud-cookie');
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return { exists: false, secure: false, value: '' };
    if ((stat.mode & 0o077) !== 0) return { exists: true, secure: false, value: '' };
    return { exists: true, secure: true, value: normalizeCookie(fs.readFileSync(filePath, 'utf8')) };
  } catch {
    return { exists: false, secure: false, value: '' };
  }
}

function readCookie() {
  const fromEnv = normalizeCookie(process.env.QWEN_CLOUD_COOKIE);
  if (fromEnv) return fromEnv;
  const state = cookieFileState();
  return state.exists && state.secure ? state.value : '';
}

function cookieValue(cookieHeader, name) {
  const target = name.toLowerCase();
  for (const part of String(cookieHeader).split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim().toLowerCase() === target) {
      return part.slice(idx + 1).trim();
    }
  }
  return '';
}

function request(url, options = {}) {
  const { method = 'GET', headers = {}, body = null } = options;
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new PlanError('api-error', 'Invalid URL'));
      return;
    }
    if (parsed.protocol !== 'https:') {
      reject(new PlanError('api-error', 'HTTPS required'));
      return;
    }
    const requestHeaders = { ...headers };
    if (body !== null) requestHeaders['Content-Length'] = Buffer.byteLength(body);
    const req = https.request({
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method,
      headers: requestHeaders,
      timeout: REQUEST_TIMEOUT_MS,
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        });
      });
    });
    req.on('timeout', () => req.destroy(new PlanError('error', 'Request timed out')));
    req.on('error', (error) => reject(error));
    if (body !== null) req.write(body);
    req.end();
  });
}

function expandEmbeddedJSON(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return value;
    try {
      return expandEmbeddedJSON(JSON.parse(trimmed));
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) return value.map(expandEmbeddedJSON);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = expandEmbeddedJSON(item);
    return out;
  }
  return value;
}

function findObjectContaining(value, keys) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findObjectContaining(item, keys);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(value, key)) return value;
  }
  for (const item of Object.values(value)) {
    const found = findObjectContaining(item, keys);
    if (found) return found;
  }
  return null;
}

function findStringForKeys(value, keys) {
  for (const target of keys) {
    const found = findStringForKey(value, target.toLowerCase());
    if (found) return found;
  }
  return '';
}

function findStringForKey(value, targetLower) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findStringForKey(item, targetLower);
      if (found) return found;
    }
    return '';
  }
  if (!value || typeof value !== 'object') return '';
  for (const [key, item] of Object.entries(value)) {
    if (key.toLowerCase() === targetLower && typeof item === 'string' && item.trim()) {
      return item.trim();
    }
  }
  for (const item of Object.values(value)) {
    if (item && typeof item === 'object') {
      const found = findStringForKey(item, targetLower);
      if (found) return found;
    }
  }
  return '';
}

function findValueForKey(value, targetLower) {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findValueForKey(item, targetLower);
      if (found !== null && found !== undefined) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  for (const [key, item] of Object.entries(value)) {
    if (key.toLowerCase() === targetLower) return item;
  }
  for (const item of Object.values(value)) {
    const found = findValueForKey(item, targetLower);
    if (found !== null && found !== undefined) return found;
  }
  return null;
}

function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function unwrapData(parsed) {
  if (!parsed || typeof parsed !== 'object') {
    throw new PlanError('api-error', 'Invalid response');
  }
  if (parsed.successResponse === false) {
    const code = String(parsed.code || '');
    const message = String(parsed.message || '');
    if (/login/i.test(code) || /log\s*in/i.test(message)) {
      throw new PlanError('login-required');
    }
    throw new PlanError('api-error', message || code || 'API error');
  }
  const expanded = expandEmbeddedJSON(parsed);
  const nested = expanded && expanded.data && expanded.data.DataV2 && expanded.data.DataV2.data;
  if (nested && typeof nested === 'object') {
    if (nested.success === false) {
      const message = String(nested.message || nested.msg || '');
      if (/login/i.test(message)) throw new PlanError('login-required');
      throw new PlanError('api-error', message || 'API error');
    }
    if (nested.data !== undefined) return expandEmbeddedJSON(nested.data);
  }
  return expanded;
}

async function resolveSecToken(cookie) {
  let token = '';
  let loginRequired = false;
  let infoError = null;
  try {
    const res = await request(`${DASHBOARD_ORIGIN}/tool/user/info.json`, {
      headers: {
        Cookie: cookie,
        Accept: 'application/json, text/plain, */*',
      },
    });
    if (res.statusCode === 200) {
      try {
        const json = JSON.parse(res.body);
        token = findStringForKeys(expandEmbeddedJSON(json), ['secToken', 'sec_token', 'csrfToken', 'token']);
      } catch {
        token = '';
      }
    } else if (res.statusCode === 401 || res.statusCode === 403 ||
      (res.statusCode >= 300 && res.statusCode < 400)) {
      loginRequired = true;
    } else {
      infoError = new PlanError('api-error', `HTTP ${res.statusCode}`);
    }
  } catch (error) {
    infoError = error;
  }
  if (token) return token;
  const fromCookie = cookieValue(cookie, 'sec_token');
  if (fromCookie) return fromCookie;
  if (loginRequired) throw new PlanError('login-required');
  if (infoError) throw infoError;
  return '';
}

async function callGateway(api, dataParameters, secToken, cookie) {
  const query = new URLSearchParams({
    action: ACTION,
    product: PRODUCT,
    api: `${API_PREFIX}${api}`,
    _v: 'undefined',
  });
  const url = `https://${GATEWAY_HOST}/data/api.json?${query.toString()}`;
  const csrf = cookieValue(cookie, 'login_aliyunid_csrf') || cookieValue(cookie, 'csrf');
  const cornerstone = {
    feTraceId: crypto.randomUUID(),
    feURL: DASHBOARD_URL,
    protocol: 'V2',
    console: 'ONE_CONSOLE',
    productCode: 'p_efm',
    domain: 'home.qwencloud.com',
    consoleSite: 'QWENCLOUD',
    userNickName: '',
    userPrincipalName: '',
    xsp_lang: LANGUAGE,
  };
  const anonymousId = cookieValue(cookie, 'cna');
  if (anonymousId) cornerstone['X-Anonymous-Id'] = anonymousId;
  const params = {
    Api: `${API_PREFIX}${api}`,
    V: '1.0',
    Data: {
      ...dataParameters,
      cornerstoneParam: cornerstone,
    },
  };
  const body = new URLSearchParams({
    product: PRODUCT,
    action: ACTION,
    sec_token: secToken,
    region: REGION,
    language: LANGUAGE,
    params: JSON.stringify(params),
  }).toString();
  const headers = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: 'application/json, text/plain, */*',
    Cookie: cookie,
    Origin: DASHBOARD_ORIGIN,
    Referer: DASHBOARD_URL,
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (csrf) {
    headers['x-xsrf-token'] = csrf;
    headers['x-csrf-token'] = csrf;
  }
  const res = await request(url, { method: 'POST', headers, body });
  if (res.statusCode === 401 || res.statusCode === 403 ||
    (res.statusCode >= 300 && res.statusCode < 400)) {
    throw new PlanError('login-required');
  }
  if (res.statusCode !== 200) {
    throw new PlanError('api-error', `HTTP ${res.statusCode}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    throw new PlanError('api-error', 'Invalid JSON response');
  }
  return unwrapData(parsed);
}

function parseQuotaData(usageRaw, subscriptionRaw, quotaRaw) {
  const usageDoc = usageRaw === null || usageRaw === undefined ? null : unwrapData(usageRaw);
  const usage = findObjectContaining(
    usageDoc,
    ['per5HourPercentage', 'per1WeekPercentage', 'per1MonthPercentage']
  );
  if (!usage) return { status: 'unavailable', windows: [] };

  let planCode = '';
  if (subscriptionRaw !== null && subscriptionRaw !== undefined) {
    const subscriptionDoc = unwrapData(subscriptionRaw);
    const planObject = findObjectContaining(subscriptionDoc, ['specCode', 'spec_code', 'planName', 'plan_name']);
    if (planObject) {
      planCode = findStringForKeys(planObject, ['specCode', 'spec_code', 'planName', 'plan_name']).toLowerCase();
    }
  }

  let limits = null;
  if (quotaRaw !== null && quotaRaw !== undefined && planCode) {
    const quotaDoc = unwrapData(quotaRaw);
    const tier = findValueForKey(quotaDoc, planCode);
    if (tier && typeof tier === 'object') limits = tier;
  }

  const windows = [];
  function addWindow(id, label, percentKey, resetKey, limit) {
    const ratio = finiteNumber(usage[percentKey]);
    if (ratio === null) return;
    const usedPercent = Math.min(1, Math.max(0, ratio)) * 100;
    const total = finiteNumber(limit);
    const remaining = total !== null ? Math.max(0, total * (1 - usedPercent / 100)) : null;
    windows.push({
      id,
      label,
      usedPercent,
      total,
      remaining,
      resetAt: finiteNumber(usage[resetKey]),
    });
  }

  addWindow(
    '5h',
    '5h',
    'per5HourPercentage',
    'per5HourResetTime',
    limits ? finiteNumber(limits.five_hour) ?? finiteNumber(limits.fiveHour) : null
  );
  addWindow('week', 'week', 'per1WeekPercentage', 'per1WeekResetTime', limits ? finiteNumber(limits.weekly) : null);
  addWindow('month', 'month', 'per1MonthPercentage', 'per1MonthResetTime', limits ? finiteNumber(limits.monthly) : null);

  if (windows.length === 0) return { status: 'unavailable', windows: [] };
  return { status: 'ok', planName: planCode, windows };
}

function formatCredits(value) {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1000) {
    const thousands = value / 1000;
    const rounded = thousands >= 10 ? Math.round(thousands) : Math.round(thousands * 10) / 10;
    return `${String(rounded).replace(/\.0$/, '')}k`;
  }
  return String(Math.round(value));
}

function buildPlanStatusText(result) {
  if (!result) return '';
  if (result.status === 'login-required') return 'plan: sign in required';
  if (result.status === 'insecure-file') return 'plan: cookie file chmod 600';
  if (result.status !== 'ok' || !Array.isArray(result.windows) || result.windows.length === 0) {
    return '';
  }
  const parts = result.windows.map((window) => {
    if (Number.isFinite(window.total) && Number.isFinite(window.remaining)) {
      return `${window.label} ${formatCredits(window.remaining)}/${formatCredits(window.total)}`;
    }
    const remainingPercent = Math.max(0, 100 - window.usedPercent);
    return `${window.label} ${remainingPercent.toFixed(0)}%`;
  });
  return `plan left: ${parts.join(' · ')}`;
}

async function fetchPlanQuota(options = {}) {
  const cookie = options.cookie !== undefined ? normalizeCookie(options.cookie) : readCookie();
  if (!cookie) {
    if (options.cookie === undefined && !normalizeCookie(process.env.QWEN_CLOUD_COOKIE)) {
      const state = cookieFileState();
      if (state.exists && !state.secure) return { status: 'insecure-file', windows: [] };
    }
    return { status: 'no-cookie', windows: [] };
  }
  try {
    const secToken = await resolveSecToken(cookie);
    if (!secToken) return { status: 'login-required', windows: [] };
    const usage = await callGateway('usage', {}, secToken, cookie);
    let subscription = null;
    let quotaConfig = null;
    try {
      subscription = await callGateway('subscription', { commodityCode: PRODUCT_CODE }, secToken, cookie);
    } catch (error) {
      if (error && error.code === 'login-required') throw error;
    }
    try {
      quotaConfig = await callGateway('quota-config', {}, secToken, cookie);
    } catch (error) {
      if (error && error.code === 'login-required') throw error;
    }
    return parseQuotaData(usage, subscription, quotaConfig);
  } catch (error) {
    if (error && error.code === 'login-required') return { status: 'login-required', windows: [] };
    return { status: 'error', windows: [] };
  }
}

module.exports = {
  buildPlanStatusText,
  fetchPlanQuota,
  formatCredits,
  normalizeCookie,
  parseQuotaData,
  readCookie,
};

if (require.main === module) {
  fetchPlanQuota().then((result) => {
    const summary = {
      status: result.status,
      planName: result.planName || '',
      windows: result.windows || [],
    };
    console.log(JSON.stringify(summary, null, 2));
    const text = buildPlanStatusText(result);
    if (text) console.log(text);
  });
}
