/**
 * Task runner: carries out small jobs the StackVid server signs, in a tiktok.com tab of this
 * browser, and reports what happened.
 *
 * This file knows nothing about any particular job. A task is a list of steps (read a value off
 * the page, make a request from the page, check a value) written by the server; the extension
 * only checks that the server signed it, that it is still fresh and that it targets the origin
 * it names, then runs the steps as the page itself would and sends back the raw results. What
 * to do, when, how often and what a result means is decided on the server.
 *
 * Why in the page: TikTok's own scripts sign the page's requests, so a request made from the
 * page is exactly the one the user's browser would make.
 */

/* Ed25519 public key of the StackVid server (raw, base64). Tasks signed with any other key are
 * refused, so nobody but the server can make this extension do anything. */
const AGENT_PUBLIC_KEY_B64 = 'blw3alGufW8Ox5Hp0+JsjVKZSxmuoojibUdE3f+sVBA=';

const AGENT_ALLOWED_ORIGINS = ['https://www.tiktok.com'];
const AGENT_ALARM = 'sv-agent-poll';
const AGENT_STATE_KEY = 'svAgent';
const AGENT_ID_KEY = 'svAgentId';
const AGENT_TAB_KEY = 'svAgentTab';
const AGENT_MIN_DELAY_MS = 1000;
const AGENT_IDLE_DELAY_MS = 60_000;

let agentPolling = false;
let agentTimer = null;

chrome.alarms.create(AGENT_ALARM, { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AGENT_ALARM) agentPoll();
});
chrome.runtime.onStartup.addListener(() => agentPoll());
chrome.runtime.onInstalled.addListener(() => agentPoll());

async function agentSettings() {
  const s = await chrome.storage.local.get(['savedGatewayUrl', 'savedApiKey', AGENT_ID_KEY]);
  let agentId = s[AGENT_ID_KEY];
  if (!agentId) {
    agentId = crypto.randomUUID();
    await chrome.storage.local.set({ [AGENT_ID_KEY]: agentId });
  }
  return {
    gateway: (s.savedGatewayUrl || 'https://api.stackvid.dev').replace(/\/+$/, ''),
    apiKey: (s.savedApiKey || '').trim(),
    agentId,
  };
}

async function agentSetState(patch) {
  const cur = (await chrome.storage.local.get(AGENT_STATE_KEY))[AGENT_STATE_KEY] || {};
  await chrome.storage.local.set({ [AGENT_STATE_KEY]: { ...cur, ...patch, updatedAt: Date.now() } });
}

function agentSchedule(ms) {
  clearTimeout(agentTimer);
  // Short waits keep the worker busy with a timer; long ones are left to the one-minute alarm,
  // because Chrome stops an idle service worker after about 30 seconds.
  if (ms < 25_000) agentTimer = setTimeout(agentPoll, Math.max(AGENT_MIN_DELAY_MS, ms));
}

async function agentPoll() {
  if (agentPolling) return;
  agentPolling = true;
  let next = AGENT_IDLE_DELAY_MS;
  try {
    const { gateway, apiKey, agentId } = await agentSettings();
    if (!apiKey) {
      await agentSetState({ state: 'no-key', display: null });
      return;
    }
    const tabState = (await chrome.storage.session.get(AGENT_TAB_KEY))[AGENT_TAB_KEY] || {};
    const res = await fetch(`${gateway}/api/agent/poll`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
      body: JSON.stringify({
        agentId,
        version: chrome.runtime.getManifest().version,
        // Reopens in the last ten minutes: a user closing the work tab again and again.
        tabReopens: (tabState.reopenTimes || []).filter((t) => Date.now() - t < 600_000).length,
      }),
    });
    if (res.status === 401 || res.status === 403) {
      await agentSetState({ state: 'bad-key', display: null });
      return;
    }
    if (!res.ok) throw new Error(`poll HTTP ${res.status}`);
    const body = await res.json();
    await agentSetState({ state: 'ok', display: body.display || null, lastPollAt: Date.now() });
    if (typeof body.nextPollMs === 'number') next = body.nextPollMs;

    if (body.task) {
      const outcome = await agentRunSigned(body.task);
      await fetch(`${gateway}/api/agent/results`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': apiKey },
        body: JSON.stringify({ agentId, taskId: outcome.taskId, results: outcome.results, error: outcome.error }),
      }).catch(() => {});
      if (typeof body.nextPollMs !== 'number') next = AGENT_MIN_DELAY_MS;
    }
    if (body.closeTab) await agentCloseTab();
  } catch (err) {
    await agentSetState({ state: 'offline', lastError: String(err?.message || err) });
  } finally {
    agentPolling = false;
    agentSchedule(next);
  }
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function agentVerify(payload, sig) {
  const key = await crypto.subtle.importKey('raw', b64ToBytes(AGENT_PUBLIC_KEY_B64), { name: 'Ed25519' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'Ed25519' }, key, b64ToBytes(sig), new TextEncoder().encode(payload));
}

/** Checks the signature, freshness and origin of a task, then runs it. Never throws. */
async function agentRunSigned(signed) {
  let task;
  try {
    if (typeof signed?.payload !== 'string' || typeof signed?.sig !== 'string') throw new Error('malformed task');
    if (!(await agentVerify(signed.payload, signed.sig))) throw new Error('bad signature');
    task = JSON.parse(signed.payload);
    if (!task.expiresAt || Date.now() > task.expiresAt) throw new Error('expired');
    if (!AGENT_ALLOWED_ORIGINS.includes(task.origin)) throw new Error('origin not allowed');
    if (!Array.isArray(task.steps) || task.steps.length === 0 || task.steps.length > 10) throw new Error('bad steps');
  } catch (err) {
    return { taskId: task?.id, results: [], error: String(err.message || err) };
  }
  try {
    const tabId = await agentEnsureTab(task.origin);
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: agentRunStepsInPage,
      args: [task.steps],
    });
    const results = injection?.result;
    if (!Array.isArray(results)) throw new Error('no result from page');
    return { taskId: task.id, results };
  } catch (err) {
    return { taskId: task.id, results: [], error: String(err.message || err) };
  }
}

/** The work tab: one pinned, background tab on the task's origin, reopened when closed. */
async function agentEnsureTab(origin) {
  const saved = (await chrome.storage.session.get(AGENT_TAB_KEY))[AGENT_TAB_KEY] || {};
  if (saved.tabId) {
    const tab = await chrome.tabs.get(saved.tabId).catch(() => null);
    if (tab && tab.url && tab.url.startsWith(origin)) {
      if (tab.status !== 'complete') await agentWaitLoaded(tab.id);
      return tab.id;
    }
  }
  const tab = await chrome.tabs.create({ url: `${origin}/`, pinned: true, active: false });
  const reopenTimes = (saved.reopenTimes || []).filter((t) => Date.now() - t < 600_000);
  if (saved.tabId) reopenTimes.push(Date.now());
  await chrome.storage.session.set({ [AGENT_TAB_KEY]: { tabId: tab.id, reopenTimes } });
  await agentWaitLoaded(tab.id);
  // Let the page's own scripts start before the first request.
  await new Promise((r) => setTimeout(r, 4000));
  await chrome.scripting
    .executeScript({ target: { tabId: tab.id }, func: () => { document.title = 'StackVid đang chạy · đừng đóng tab này'; } })
    .catch(() => {});
  return tab.id;
}

function agentWaitLoaded(tabId) {
  return new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(listener); clearTimeout(timer); resolve(); };
    const listener = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    const timer = setTimeout(done, 30_000);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function agentCloseTab() {
  const saved = (await chrome.storage.session.get(AGENT_TAB_KEY))[AGENT_TAB_KEY] || {};
  if (saved.tabId) await chrome.tabs.remove(saved.tabId).catch(() => {});
  await chrome.storage.session.set({ [AGENT_TAB_KEY]: { reopenTimes: [] } });
}

/**
 * Runs in the page (MAIN world), so it must be self-contained. Step kinds:
 *   read   { values: {name: Value} }                       -> { values }
 *   assert { value: Value, equals: string }                -> stops the task when it differs
 *   fetch  { method, path, query: {k: Value}, headers: {k: Value}, body?: string, select? }
 *                                                          -> { status, body (first 64 KB) }
 *          with select {name: path} the JSON answer is cut down to those paths instead:
 *                                                          -> { status, json: {name: value}, size }
 *          a path is an array of keys; '*' maps the rest of the path over an array
 *   wait   { ms }
 * A Value is a literal string or a reference to something on the page:
 *   { prop: 'screen.width' }        a property path from window
 *   { cookie: 'name' }              a cookie of the page
 *   { json: 'elementId', path: ['a', 'b.c'] }  a value inside a JSON <script> of the page
 *                                   (path as an array when a key holds a dot)
 *   { now: 's' | 'ms' }             the current time
 *   { intl: 'timeZone' }            a field of Intl.DateTimeFormat().resolvedOptions()
 */
async function agentRunStepsInPage(steps) {
  const resolve = (v) => {
    if (v == null || typeof v !== 'object') return v == null ? '' : String(v);
    if ('prop' in v) {
      let cur = window;
      for (const k of String(v.prop).split('.')) cur = cur == null ? undefined : cur[k];
      return cur == null ? '' : String(cur);
    }
    if ('cookie' in v) {
      const m = document.cookie.split('; ').find((c) => c.startsWith(`${v.cookie}=`));
      return m ? decodeURIComponent(m.slice(v.cookie.length + 1)) : '';
    }
    if ('json' in v) {
      try {
        let cur = JSON.parse(document.getElementById(v.json)?.textContent || 'null');
        for (const k of Array.isArray(v.path) ? v.path : String(v.path || '').split('.').filter(Boolean)) cur = cur == null ? undefined : cur[k];
        return cur == null ? '' : typeof cur === 'object' ? JSON.stringify(cur) : String(cur);
      } catch (e) {
        return '';
      }
    }
    if ('intl' in v) {
      try {
        return String(Intl.DateTimeFormat().resolvedOptions()[v.intl] ?? '');
      } catch (e) {
        return '';
      }
    }
    if ('now' in v) return String(v.now === 's' ? Math.floor(Date.now() / 1000) : Date.now());
    return '';
  };
  const resolveAll = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, resolve(v)]));
  const out = [];
  for (const step of steps) {
    try {
      if (step.kind === 'read') {
        out.push({ values: resolveAll(step.values) });
      } else if (step.kind === 'assert') {
        const got = resolve(step.value);
        if (got !== String(step.equals)) {
          out.push({ assertFailed: true, got });
          break;
        }
        out.push({ ok: true });
      } else if (step.kind === 'fetch') {
        if (!String(step.path || '').startsWith('/')) throw new Error('path must be relative');
        const qs = new URLSearchParams(resolveAll(step.query)).toString();
        const res = await fetch(`${step.path}${qs ? `?${qs}` : ''}`, {
          method: step.method || 'GET',
          credentials: 'include',
          headers: resolveAll(step.headers),
          body: step.body == null ? undefined : String(step.body),
        });
        const text = await res.text();
        if (step.select) {
          const pick = (cur, path) => {
            for (let i = 0; i < path.length; i++) {
              if (cur == null) return null;
              if (path[i] === '*') return Array.isArray(cur) ? cur.map((x) => pick(x, path.slice(i + 1))) : null;
              cur = cur[path[i]];
            }
            return cur === undefined ? null : cur;
          };
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch (e) {}
          const json = parsed == null ? null : Object.fromEntries(Object.entries(step.select).map(([k, path]) => [k, pick(parsed, path)]));
          out.push({ status: res.status, json, size: text.length });
        } else {
          out.push({ status: res.status, body: text.slice(0, 65536) });
        }
      } else if (step.kind === 'wait') {
        await new Promise((r) => setTimeout(r, Math.min(Number(step.ms) || 0, 10000)));
        out.push({ ok: true });
      } else {
        out.push({ error: 'unknown step' });
        break;
      }
    } catch (e) {
      out.push({ error: String(e && e.message ? e.message : e) });
      break;
    }
  }
  return out;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.action === 'sv:agentState') {
    chrome.storage.local.get(AGENT_STATE_KEY).then((s) => sendResponse(s[AGENT_STATE_KEY] || null));
    return true;
  }
  if (message?.action === 'sv:agentPollNow') {
    agentPoll().then(() => sendResponse(true));
    return true;
  }
  return false;
});
