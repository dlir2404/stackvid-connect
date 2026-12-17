/**
 * StackVid Connect - Background Service Worker (Manifest V3)
 * Pure HTTP & REST Session Collector for StackVid Multi-Platform Publishing.
 * Intercepts TikTok creator authentication headers, cookies, and query tokens.
 */

// GitHub Releases update check (update.js): unpacked extensions do not update themselves.
importScripts('update.js');
// Runs tasks the StackVid server signs, in a tiktok.com tab (agent.js).
importScripts('agent.js');
importScripts('consent.js');


const STORAGE_KEY = 'stackvid_sessions';

// Cache in memory for instant synchronous lookups
const sessionsMemoryCache = {};

/**
 * The cache is loaded every time this service worker starts, not only when Chrome does.
 *
 * Chrome stops an idle MV3 worker after about 30 seconds and starts it again for the next
 * request it watches. The load used to run only on onStartup/onInstalled, so a woken worker
 * began with an empty cache: the popup showed no session, and the first capture saved that
 * near-empty cache over the stored one -- the ticket-guard and the localStorage snapshot went
 * with it, and the page then reported "Thiếu ticket-guard" until the next full capture.
 *
 * Every reader and writer waits for `cacheLoaded`. Anything captured while the load was in
 * flight wins over what was stored.
 */
const cacheLoaded = loadCachedSessions();

chrome.runtime.onInstalled.addListener(() => {
  console.log('⚡ StackVid Connect installed');
});

async function loadCachedSessions() {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const stored = data[STORAGE_KEY] || {};
    for (const [domain, saved] of Object.entries(stored)) {
      const live = sessionsMemoryCache[domain] || {};
      sessionsMemoryCache[domain] = {
        ...saved,
        ...live,
        ...(saved.ticketGuard || live.ticketGuard ? { ticketGuard: { ...(saved.ticketGuard || {}), ...(live.ticketGuard || {}) } } : {}),
      };
    }
  } catch (err) {
    console.error('Failed to load cached sessions:', err);
  }
}

/**
 * Intercept Request Headers to detect authentications
 */
chrome.webRequest.onBeforeSendHeaders.addListener(
  async (details) => {
    try {
      await processRequestHeaders(details);
    } catch (err) {
      console.error('Error processing request headers:', err);
    }
  },
  { urls: ['*://*.tiktok.com/*', '*://*.facebook.com/*'] },
  ['requestHeaders', 'extraHeaders']
);

/**
 * TikTok's ticket-guard ticket.
 *
 * Unlike, unsave and other protected TikTok actions need a tt-ticket-guard header: an ECDSA
 * signature over `ticket=<ticket>&path=<path>&timestamp=<s>` made with a key the TikTok page keeps
 * in localStorage (read by content.js). The ticket itself arrives in the
 * `tt-ticket-guard-server-data` response header of /passport/token/beat/web/, which the page calls
 * when it loads. With the key and the ticket the server can sign those actions itself.
 */
/** Stores the ticket from a `tt-ticket-guard-server-data` header value; true if there was one. */
async function storeTicket(headerValue) {
  if (!headerValue) return false;
  const data = JSON.parse(atob(headerValue));
  const t = data && data.tickets && data.tickets[0];
  if (!t || !t.ticket || !t.ts_sign) return false;
  await cacheLoaded;
  const session = (sessionsMemoryCache['tiktok.com'] = sessionsMemoryCache['tiktok.com'] || {});
  session.ticketGuard = {
    ...(session.ticketGuard || {}),
    ticket: t.ticket,
    tsSign: t.ts_sign,
    ticketCapturedAt: new Date().toISOString(),
    // Who the key belongs to was set from the page; the captured request is only a guess.
    uid: (session.ticketGuard && session.ticketGuard.uid) || currentTikTokUid(session),
  };
  persistSessions().then(() => broadcastSessionUpdate('tiktok.com', session));
  return true;
}

chrome.webRequest.onHeadersReceived.addListener(
  async (details) => {
    try {
      const h = (details.responseHeaders || []).find((x) => x.name.toLowerCase() === 'tt-ticket-guard-server-data');
      if (h && h.value) await storeTicket(h.value);
    } catch (err) {
      console.warn('Could not read the ticket-guard ticket:', err);
    }
  },
  { urls: ['*://*.tiktok.com/*'] },
  ['responseHeaders', 'extraHeaders']
);

/** The TikTok user id of the captured session, if any. */
function currentTikTokUid(session) {
  return (session && session.http && session.http.params && session.http.params.odinId) || null;
}

/**
 * Inspect request headers and determine if it qualifies as a target session
 */
async function processRequestHeaders(details) {
  await cacheLoaded;
  const url = details.url;
  const domain = getDomainFromUrl(url);

  // Pure HTTP: only xmlhttprequest, fetch, or top-level navigation
  const isHttp = details.type === 'xmlhttprequest' || details.type === 'fetch' || details.type === 'main_frame';
  if (!isHttp) return;

  const headers = details.requestHeaders || [];
  const headerMap = {};
  for (const h of headers) {
    if (!h.name.startsWith(':')) {
      headerMap[h.name] = h.value;
    }
  }

  const cookieHeader = headerMap['Cookie'] || headerMap['cookie'] || '';
  const parsedCookies = parseCookieString(cookieHeader);
  const parsedParams = parseUrlParams(url);

  let isMatch = false;
  let targetDomain = domain;

  // 1. TikTok Detection
  if (domain.includes('tiktok.com') || domain.includes('byteoversea.com') || domain.includes('ibytedtos.com')) {
    targetDomain = 'tiktok.com';

    /*
      This gate believed it required an odinId. It did not.

      `cookieHeader.includes('odin_tt')` is true for essentially every TikTok request -- odin_tt
      is a hex device token present on anonymous traffic too -- so `hasOdin` was satisfied
      without the session carrying any user id at all. Sessions were then saved whose
      `http.params` held only signing junk, and on the server the upload path, which looked up
      `http.params.odinId` and nothing else, refused to publish with them. Three of nine
      channels in production were in exactly that state: able to scan, read profiles and search
      music, unable to post.

      The user id is now resolved properly, from multi_sids when params lack it.
    */
    const resolvedUserId = resolveTikTokUserId(parsedParams, parsedCookies, cookieHeader);
    const hasSessionId = parsedCookies.sessionid || cookieHeader.includes('sessionid=');

    // Must be an API request or have strong credential markers
    // Logged in means a sessionid cookie. A guest browsing TikTok also carries a numeric id,
    // msToken and device_id, so without this check a logged-out tab showed "session captured"
    // and connecting made a channel that could do nothing (seen 09/12/2026).
    if (resolvedUserId && hasSessionId) {
      isMatch = true;
      // Written into params so the saved session always carries it, wherever it was found.
      // The server resolves it too, but a session that leaves here complete needs no rescue.
      if (!parsedParams.odinId) parsedParams.odinId = resolvedUserId;
    }
  }

  // 2. Facebook Detection
  else if (domain.includes('facebook.com') || domain.includes('fb.com')) {
    targetDomain = 'facebook.com';
    const hasCUser = parsedCookies.c_user || cookieHeader.includes('c_user=');
    const hasXs = parsedCookies.xs || cookieHeader.includes('xs=');
    if (hasCUser && hasXs && (url.includes('/api/') || url.includes('graphql'))) {
      isMatch = true;
    }
  }

  if (!isMatch) return;

  const requestRecord = {
    type: details.type,
    url: details.url,
    method: details.method,
    timestamp: new Date().toISOString(),
    headers: headerMap,
    params: parsedParams,
    cookies: parsedCookies,
  };

  if (!sessionsMemoryCache[targetDomain]) {
    sessionsMemoryCache[targetDomain] = {};
  }

  const existing = sessionsMemoryCache[targetDomain];
  const existingScore = evaluateScore(existing.http);
  const newScore = evaluateScore(requestRecord);

  // Prefer requests that contain odinId & sessionid
  if (newScore >= existingScore || !existing.http) {
    existing.http = requestRecord;
    existing.updatedAt = new Date().toISOString();
    await persistSessions();
    broadcastSessionUpdate(targetDomain, existing);
  }
}

/**
 * Score a candidate session to keep the highest quality session (with odinId, sessionid)
 */
function evaluateScore(record) {
  if (!record) return 0;
  let score = 0;
  const p = record.params || {};
  const c = record.cookies || {};
  const rawCookie = record.headers?.Cookie || record.headers?.cookie || '';

  if (p.odinId) score += 40;
  if (c.sessionid || rawCookie.includes('sessionid=')) score += 30;
  if (c.ttwid || rawCookie.includes('ttwid=')) score += 15;
  if (p.msToken || c.msToken) score += 15;
  if (p.device_id) score += 10;
  if (p.secUid) score += 10;

  return score;
}

/**
 * Save in-memory sessions to chrome.storage.local
 */
async function persistSessions() {
  await cacheLoaded;
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: sessionsMemoryCache });
  } catch (err) {
    console.error('Failed to persist session to local storage:', err);
  }
}

/**
 * Broadcast update to open tabs & extension popup
 */
function broadcastSessionUpdate(domain, sessionData) {
  const exportPayload = formatForExport(sessionData);

  // Notify extension popup if open
  const missing = missingFields(sessionData, domain);
  chrome.runtime.sendMessage({
    type: 'STACKVID_SESSION_UPDATED',
    domain,
    session: exportPayload,
    missing,
    beatCheck: sessionData && sessionData.beatCheck,
  }).catch(() => {});

  // Notify content script in tabs
  chrome.tabs.query({}, (tabs) => {
    for (const tab of tabs) {
      if (tab.id && tab.url && tab.url.includes(domain)) {
        chrome.tabs.sendMessage(tab.id, {
          type: 'STACKVID_SESSION_UPDATED',
          domain,
          session: exportPayload,
          missing,
          beatCheck: sessionData && sessionData.beatCheck,
        }).catch(() => {});
      }
    }
  });
}

/**
 * What a session still lacks before StackVid can do everything with it; empty means ready.
 * Takes the raw cached session so it can say which part of the ticket-guard is missing.
 *
 * The page shows "Sẵn sàng" only then: a session without, say, the ticket-guard connects
 * fine and can read, but every signed action (unlike, unsave, reply) fails on it -- and since a
 * reconnect replaces the stored session, connecting it drops a guard the server already had.
 */
function missingFields(raw, domain = 'tiktok.com') {
  if (!raw || !raw.http) return ['session'];
  if (!String(domain).includes('tiktok.com')) return [];
  const p = raw.http.params || {};
  const c = raw.http.cookies || {};
  const rawCookie = raw.http.headers?.Cookie || raw.http.headers?.cookie || '';
  const missing = [];
  if (!p.odinId) missing.push('uid');
  if (!(c.sessionid || rawCookie.includes('sessionid='))) missing.push('sessionid');
  if (!(p.msToken || c.msToken || rawCookie.includes('msToken='))) missing.push('msToken');
  if (!p.device_id) missing.push('device_id');
  // The same rule formatForExport applies before sending the guard.
  const tg = raw.ticketGuard || {};
  const uid = currentTikTokUid(raw);
  if (!tg.privateKeyPem) missing.push('guardKey');
  if (!tg.ticket) missing.push('guardTicket');
  if (!tg.tsSign) missing.push('guardTsSign');
  if (tg.privateKeyPem && tg.ticket && tg.uid && uid && tg.uid !== uid) missing.push('guardAccount');
  return missing;
}

/**
 * Asks a TikTok tab to fetch a ticket-guard ticket now.
 *
 * TikTok hands one out only from /passport/token/beat/web/, which its page calls once while it
 * loads (scene=boot). A key with no ticket -- captured after that call, or kept across a login
 * change -- would otherwise wait for the next reload. Made from the page (MAIN world) so the
 * page's own SDK signs it; the onHeadersReceived listener above picks up the answer. At most
 * once every two minutes per tab.
 */
const beatAskedAt = {};
async function requestTicket(tabId) {
  if (!tabId) return;
  const now = Date.now();
  if (now - (beatAskedAt[tabId] || 0) < 120_000) return;
  beatAskedAt[tabId] = now;
  // What came back is kept for the panel ("Lần xin ticket"), so a failure can be read off the
  // page instead of guessed at. The ticket is read from the answer itself too: the header is
  // same-origin, so the page can see it even where the response listener would miss it.
  let check = { at: new Date().toISOString() };
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: async () => {
        try {
          const r = await fetch('/passport/token/beat/web/?device_platform=web&aid=1459&scene=boot', { credentials: 'include' });
          const body = await r.text().catch(() => '');
          return {
            status: r.status,
            serverData: r.headers.get('tt-ticket-guard-server-data'),
            guardResult: r.headers.get('tt-ticket-guard-result'),
            body: body.slice(0, 160),
          };
        } catch (e) {
          return { error: String((e && e.message) || e) };
        }
      },
    });
    const out = (res && res.result) || { error: 'no result from the page' };
    check = { ...check, status: out.status, guardResult: out.guardResult, error: out.error, body: out.body };
    check.gotTicket = out.serverData ? await storeTicket(out.serverData).catch(() => false) : false;
  } catch (err) {
    check.error = String((err && err.message) || err);
    console.warn('Could not ask the tab for a ticket-guard ticket:', err);
  }
  await cacheLoaded;
  const session = (sessionsMemoryCache['tiktok.com'] = sessionsMemoryCache['tiktok.com'] || {});
  session.beatCheck = check;
  persistSessions().then(() => broadcastSessionUpdate('tiktok.com', session));
}

/**
 * Format session to match StackVid expected schema
 */
function formatForExport(sessionData) {
  if (!sessionData || !sessionData.http) return null;
  const tg = sessionData.ticketGuard;
  const uid = currentTikTokUid(sessionData);
  // Sent only when it is whole and belongs to this session's account: a key or ticket from
  // another login makes TikTok refuse every signed action (guard result 1003).
  const ticketGuard =
    tg && tg.privateKeyPem && tg.ticket && tg.tsSign && (!tg.uid || !uid || tg.uid === uid)
      ? { privateKeyPem: tg.privateKeyPem, ticket: tg.ticket, tsSign: tg.tsSign, capturedAt: tg.ticketCapturedAt || tg.keyCapturedAt }
      : undefined;
  return {
    ...(ticketGuard ? { ticketGuard } : {}),
    // The page's localStorage (long values as their size), for diagnosing signed actions.
    ...(sessionData.localStorage ? { localStorage: sessionData.localStorage, localStorageAt: sessionData.localStorageAt } : {}),
    http: {
      type: sessionData.http.type,
      url: sessionData.http.url,
      method: sessionData.http.method,
      timestamp: sessionData.http.timestamp || new Date().toISOString(),
      headers: sessionData.http.headers || {},
      params: sessionData.http.params || {},
      cookies: sessionData.http.cookies || {},
    },
  };
}

/**
 * Inspect Google Flow / Labs session using chrome.cookies API
 */
async function handleGetGoogleSession() {
  if (!chrome.cookies) return null;

  try {
    const [googleCookies, flowCookies, labsCookies, accountsCookies] = await Promise.all([
      chrome.cookies.getAll({ domain: '.google.com' }).catch(() => []),
      chrome.cookies.getAll({ domain: 'flow.google.com' }).catch(() => []),
      chrome.cookies.getAll({ domain: 'labs.google' }).catch(() => []),
      chrome.cookies.getAll({ domain: 'accounts.google.com' }).catch(() => []),
    ]);

    const cookieMap = {};
    for (const c of [...googleCookies, ...flowCookies, ...labsCookies, ...accountsCookies]) {
      if (c && c.name && c.value) {
        cookieMap[c.name] = c.value;
      }
    }

    // Check if user has core auth cookies
    const hasAuth = Boolean(
      cookieMap['SID'] ||
      cookieMap['__Secure-1PSID'] ||
      cookieMap['SAPISID'] ||
      cookieMap['HSID']
    );

    if (!hasAuth) {
      return null;
    }

    const rawCookieString = Object.entries(cookieMap)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');

    return {
      http: {
        type: 'fetch',
        url: 'https://flow.google.com/',
        method: 'GET',
        timestamp: new Date().toISOString(),
        headers: {
          Cookie: rawCookieString,
          cookie: rawCookieString,
        },
        params: {
          odinId: 'Google Flow Account',
          hasTs: Boolean(cookieMap['__Secure-1PSIDTS']),
          has1PSID: Boolean(cookieMap['__Secure-1PSID']),
        },
        cookies: cookieMap,
      },
      meta: {
        platform: 'GOOGLE_FLOW',
        domain: 'flow.google.com',
        totalCookies: Object.keys(cookieMap).length,
        hasTimestampedSession: Boolean(cookieMap['__Secure-1PSIDTS']),
      },
    };
  } catch (err) {
    console.error('Failed to get Google cookies:', err);
    return null;
  }
}

/**
 * Message Dispatcher
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // agent.js and others share this dispatcher; only the session messages wait for the cache.
  if (!['GET_SESSION', 'CLEAR_SESSION', 'TICKET_GUARD_KEYS', 'SYNC_TO_GATEWAY'].includes(message.type)) {
    return handleMessage(message, sender, sendResponse);
  }
  cacheLoaded.then(() => handleMessage(message, sender, sendResponse));
  return true;
});

function handleMessage(message, sender, sendResponse) {
  if (message.type === 'GET_SESSION') {
    const domain = message.domain || 'tiktok.com';
    if (domain.includes('google.com') || domain.includes('flow.google.com') || domain.includes('labs.google')) {
      handleGetGoogleSession()
        .then((session) => sendResponse({ success: true, session, domain }))
        .catch((err) => sendResponse({ success: false, error: err.message, domain }));
      return true;
    }

    const raw = sessionsMemoryCache[domain];
    const formatted = formatForExport(raw);
    sendResponse({ success: true, session: formatted, missing: missingFields(raw, domain), beatCheck: raw && raw.beatCheck, domain });
    return true;
  }

  if (message.type === 'CLEAR_SESSION') {
    const domain = message.domain;
    if (domain && sessionsMemoryCache[domain]) {
      delete sessionsMemoryCache[domain];
    } else {
      for (const k in sessionsMemoryCache) delete sessionsMemoryCache[k];
    }
    persistSessions().then(() => {
      sendResponse({ success: true });
    });
    return true;
  }

  if (message.type === 'TICKET_GUARD_KEYS') {
    const session = (sessionsMemoryCache['tiktok.com'] = sessionsMemoryCache['tiktok.com'] || {});
    if (message.localStorage && typeof message.localStorage === 'object') {
      session.localStorage = message.localStorage;
      session.localStorageAt = new Date().toISOString();
      persistSessions();
    }
    const prev = session.ticketGuard || {};
    const pageUid = message.pageUid || null;
    if (message.privateKeyPem) {
      // A different key, or the same browser now signed in as someone else, is a new login: the
      // old ticket belongs to the old one and TikTok refuses it (guard result 1003).
      const newLogin = (prev.privateKeyPem && prev.privateKeyPem !== message.privateKeyPem) || (pageUid && prev.uid && prev.uid !== pageUid);
      if (newLogin || !prev.privateKeyPem || (pageUid && !prev.uid)) {
        const base = newLogin ? {} : prev;
        session.ticketGuard = {
          ...base,
          privateKeyPem: message.privateKeyPem,
          // The ts_sign stored with the key; the ticket comes from the beat response.
          tsSign: base.tsSign || message.tsSign || undefined,
          keyCapturedAt: new Date().toISOString(),
          // The page says who it is signed in as; the captured request is only a guess.
          uid: pageUid || base.uid || currentTikTokUid(session),
        };
        persistSessions().then(() => broadcastSessionUpdate('tiktok.com', session));
        // A new login needs its own ticket now, not after the two-minute pause.
        if (newLogin && sender && sender.tab) delete beatAskedAt[sender.tab.id];
      }
      if (!session.ticketGuard.ticket) requestTicket(sender && sender.tab && sender.tab.id);
    }
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'SYNC_TO_GATEWAY') {
    handleSyncToGateway(message.gatewayUrl, message.apiKey, message.domain, Boolean(message.consent))
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }
}

/**
 * Connect channel & sync session directly to StackVid API Gateway (POST /api/channels)
 * Automatically associates the channel with the user matching X-API-Key.
 */
async function handleSyncToGateway(gatewayUrl, apiKey, domain = 'tiktok.com', consent = false) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error('Vui lòng nhập API Key của bạn (bắt đầu bằng tk_live_...)');
  }

  const session = formatForExport(sessionsMemoryCache[domain]);
  if (!session || !session.http) {
    throw new Error(`Chưa có session hợp lệ cho ${domain}. Vui lòng lướt trang TikTok trước.`);
  }

  const cleanApiKey = apiKey.trim();
  const baseUrl = (gatewayUrl || 'https://api.stackvid.dev').replace(/\/+$/, '');
  const channelsUrl = `${baseUrl}/api/channels`;

  // 1. First attempt: Create channel for the authenticated user
  const createRes = await fetch(channelsUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': cleanApiKey,
    },
    body: JSON.stringify({
      platform: 'TIKTOK',
      credentials: session,
      // Only once the user ticked the box for this account (consent.js).
      ...(consent ? { consent: { version: SV_CONSENT.VERSION, source: 'extension' } } : {}),
    }),
  });

  if (createRes.status === 201 || createRes.status === 200) {
    const data = await createRes.json();
    const handle = data.identifier ? ` (${data.identifier})` : '';
    return {
      success: true,
      action: data.reconnected ? 'reconnected' : 'created',
      data,
      hasTicketGuard: Boolean(session.ticketGuard),
      missing: missingFields(sessionsMemoryCache[domain], domain),
      message: data.reconnected
        ? `Đã cập nhật phiên mới cho kênh "${data.name}"${handle}.`
        : `Đã thêm kênh "${data.name}"${handle} vào tài khoản.`,
    };
  }

  if (createRes.status === 401) {
    throw new Error('API Key không hợp lệ hoặc đã bị vô hiệu hóa.');
  }

  // The server recognises a reconnect of the same TikTok account itself (it updates that
  // channel). A 409 now means another channel already has this name: say so rather than
  // overwrite whichever channel happens to come first, which is what this branch used to do.

  const errText = await createRes.text();
  let errJson = null;
  try {
    errJson = JSON.parse(errText);
  } catch {
    // Not JSON: a proxy page or an outage. Said below with the raw start of it.
  }
  // A new account: the popup or panel shows the consent box and sends again once it is ticked.
  if (errJson && errJson.code === SV_CONSENT.ERROR_CODE) {
    return {
      success: false,
      needsConsent: true,
      identifier: (errJson.details && errJson.details.identifier) || null,
      error: errJson.message,
    };
  }
  // The message used to be thrown inside the try, caught by its own catch, and replaced by the
  // raw JSON cut at 100 characters.
  if (errJson && errJson.message) throw new Error(Array.isArray(errJson.message) ? errJson.message.join('; ') : errJson.message);
  throw new Error(`Lỗi ${createRes.status}: ${errText.slice(0, 100)}`);
}

/**
 * Utility Helpers
 */
function getDomainFromUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    const parts = parsed.hostname.split('.');
    if (parts.length >= 2) {
      return parts.slice(-2).join('.');
    }
    return parsed.hostname;
  } catch {
    return 'unknown';
  }
}

function parseUrlParams(urlString) {
  try {
    const parsed = new URL(urlString);
    const params = new URLSearchParams(parsed.search);
    return Object.fromEntries(params.entries());
  } catch {
    return {};
  }
}

/**
 * The numeric TikTok user id this session belongs to, or null.
 *
 * `odinId` only appears on the query string of some TikTok endpoints, so whether it is captured
 * is down to which request the user's browsing happened to produce. `multi_sids` is in the
 * cookie of every logged-in session and holds `<uid>:<sessionid>`, so it is the reliable
 * source. Checked against production: on four channels that did capture an odinId, the leading
 * digits of multi_sids matched it exactly, four times out of four.
 *
 * `odin_tt` is NOT this. It is a hex device token, and reading it as proof of an odinId is
 * exactly what let sessions through without one -- see the capture gate below.
 */
function resolveTikTokUserId(params, cookies, cookieHeader) {
  const ok = (v) => (v !== undefined && v !== null && /^\d{10,24}$/.test(String(v).trim()) ? String(v).trim() : null);

  const direct = ok(params.odinId) || ok(params.user_id);
  if (direct) return direct;

  let encoded = cookies.multi_sids;
  if (!encoded) {
    const m = cookieHeader.match(/multi_sids=([^;]+)/);
    encoded = m ? m[1] : '';
  }
  if (encoded) {
    let value = encoded;
    try { value = decodeURIComponent(encoded); } catch (e) { /* use it raw */ }
    const entries = value.split(',').filter(Boolean);
    if (entries.length) {
      // When a browser holds several TikTok logins, the entry whose session id matches the one
      // in use names the right account. Publishing to the wrong channel would look like success.
      let sidTt = cookies.sid_tt || (cookieHeader.match(/sid_tt=([^;]+)/) || [])[1] || '';
      try { sidTt = decodeURIComponent(sidTt); } catch (e) { /* use it raw */ }
      const chosen = (sidTt && entries.find((e) => e.includes(sidTt))) || entries[0];
      const uid = ok((chosen.match(/^(\d{10,24})/) || [])[1]);
      if (uid) return uid;
    }
  }

  return ok(cookies.odin_id) || ok((cookieHeader.match(/odin_id=([0-9]{10,24})/) || [])[1]);
}

function parseCookieString(cookieString) {
  if (!cookieString) return {};
  const cookies = {};
  const pairs = cookieString.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx > -1) {
      const name = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      if (name) {
        cookies[name] = val;
      }
    }
  }
  return cookies;
}
