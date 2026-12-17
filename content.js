/**
 * StackVid Connect - in-page widget.
 *
 * A small pill in the corner of TikTok / Facebook: whether a usable session has been captured,
 * and one button that connects this account to StackVid (or, for an account already connected,
 * refreshes its session). The card behind the chevron holds the details, the API key and the
 * copy actions. Styled with the dashboard's own tokens, inside a Shadow DOM so the host page's
 * CSS cannot reach it.
 *
 * It also reads TikTok's ticket-guard signing key from the page's localStorage and hands it to the
 * background, which sends it with the session: without it the server cannot sign protected
 * actions such as unlike / unsave.
 */
(function () {
  if (window.self !== window.top) return;
  if (document.getElementById('stackvid-connect-host')) return;

  const isTikTok = location.hostname.includes('tiktok.com');
  const DOMAIN = isTikTok ? 'tiktok.com' : 'facebook.com';

  // ------------------------------------------------------------------ ticket-guard key (TikTok)

  /** The signing key TikTok's security SDK keeps for this login, or null. */
  function readTicketGuardKey() {
    try {
      const raw = localStorage.getItem('security-sdk/s_sdk_crypt_sdk');
      if (!raw) return null;
      const outer = JSON.parse(raw);
      const inner = typeof outer.data === 'string' ? JSON.parse(outer.data) : outer.data || outer;
      const privateKeyPem = inner && inner.ec_privateKey;
      if (!privateKeyPem || !privateKeyPem.includes('PRIVATE KEY')) return null;
      let tsSign;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('security-sdk/s_sdk_sign_data_key')) {
          try {
            const o = JSON.parse(localStorage.getItem(k));
            const d = typeof o.data === 'string' ? JSON.parse(o.data) : o.data;
            if (d && d.ts_sign) tsSign = d.ts_sign;
          } catch (e) { /* not this one */ }
        }
      }
      return { privateKeyPem, tsSign };
    } catch (e) {
      return null;
    }
  }

  /**
   * Every localStorage entry of the TikTok page, for diagnosing signed actions without asking the
   * user to capture again: short values as they are, long ones as their size only.
   */
  const LS_VALUE_LIMIT = 4000;
  function readLocalStorageSnapshot() {
    const out = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        const v = localStorage.getItem(k) || '';
        out[k] = v.length <= LS_VALUE_LIMIT ? v : `<${v.length} ký tự>`;
      }
    } catch (e) { /* storage blocked */ }
    // Keep the whole snapshot well under the API's 2 MB body limit: largest values go first.
    const LS_TOTAL_LIMIT = 500000;
    let total = Object.values(out).reduce((n, v) => n + v.length, 0);
    if (total > LS_TOTAL_LIMIT) {
      for (const k of Object.keys(out).sort((a, b) => out[b].length - out[a].length)) {
        if (total <= LS_TOTAL_LIMIT) break;
        if (out[k].startsWith('<')) continue;
        total -= out[k].length;
        out[k] = `<${out[k].length} ký tự>`;
      }
    }
    return out;
  }

  /** The TikTok account this page is signed in as, from the page's own app data; null if none. */
  function readPageUid() {
    try {
      const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
      const ctx = el && JSON.parse(el.textContent).__DEFAULT_SCOPE__['webapp.app-context'];
      const uid = ctx && ctx.user && ctx.user.uid;
      return uid && /^\d{10,24}$/.test(String(uid)) ? String(uid) : null;
    } catch (e) {
      return null;
    }
  }

  function sendTicketGuardKey() {
    if (!isTikTok) return;
    const key = readTicketGuardKey() || {};
    chrome.runtime
      .sendMessage({ type: 'TICKET_GUARD_KEYS', ...key, pageUid: readPageUid(), localStorage: readLocalStorageSnapshot() })
      .catch(() => {});
  }
  sendTicketGuardKey();
  // The SDK writes the key a moment after load on a fresh login.
  setTimeout(sendTicketGuardKey, 4000);
  setInterval(sendTicketGuardKey, 60000);

  // ------------------------------------------------------------------ shell

  let currentSession = null;
  let isExpanded = false;
  let isDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let posRight = 24;
  let posBottom = 24;

  const host = document.createElement('div');
  host.id = 'stackvid-connect-host';
  host.style.cssText = `position:fixed;bottom:${posBottom}px;right:${posRight}px;z-index:2147483647;direction:ltr;`;
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });

  // A function: each copy needs its own gradient id, or the pill's logo paints with the gradient
  // of the (hidden) card's copy and comes out blank.
  const LOGO = (gid) => `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><defs><linearGradient id="${gid}" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#818CF8"/><stop offset="50%" stop-color="#6366F1"/><stop offset="100%" stop-color="#06B6D4"/></linearGradient></defs><path fill="url(#${gid})" d="M4 1.5h7a2.5 2.5 0 0 1 2.5 2.5V5h-2V4a.5.5 0 0 0-.5-.5H4a.5.5 0 0 0-.5.5v7a.5.5 0 0 0 .5.5h1v2H4A2.5 2.5 0 0 1 1.5 11V4A2.5 2.5 0 0 1 4 1.5zm4 4h8a2.5 2.5 0 0 1 2.5 2.5V9h-2V8a.5.5 0 0 0-.5-.5H8a.5.5 0 0 0-.5.5v8a.5.5 0 0 0 .5.5h1v2H8A2.5 2.5 0 0 1 5.5 16V8A2.5 2.5 0 0 1 8 5.5zm4 4h8a2.5 2.5 0 0 1 2.5 2.5v8a2.5 2.5 0 0 1-2.5 2.5h-8a2.5 2.5 0 0 1-2.5-2.5v-8a2.5 2.5 0 0 1 2.5-2.5zm1.5 3v7l6-3.5-6-3.5z"/></svg>`;

  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-font-smoothing: antialiased; }
    .root {
      --bg: #0B0C10; --card: #13151D; --muted: #1A1D27; --fg: #E6E7ED; --fg-strong: #F4F4F6;
      --muted-fg: #9496A1; --border: rgba(255,255,255,0.12); --primary: #2563EB; --primary-hover: #1D4ED8;
      --success: #34D399; --success-wash: rgba(16,185,129,0.10); --success-line: rgba(16,185,129,0.38);
      --pending: #FBBF24; --pending-wash: rgba(245,158,11,0.10); --pending-line: rgba(245,158,11,0.38);
      --danger: #FB7185; --danger-wash: rgba(244,63,94,0.10); --danger-line: rgba(244,63,94,0.38);
      --sans: 'Geist', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      --mono: 'Geist Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
      font-family: var(--sans); color: var(--fg); font-size: 13px; line-height: 1.4;
      display: flex; flex-direction: column; align-items: flex-end; gap: 8px; user-select: none;
    }
    svg { display: block; }

    /* pill */
    .pill {
      display: flex; align-items: center; gap: 8px; padding: 5px 5px 5px 6px;
      background: var(--card); border: 1px solid var(--border); border-radius: 999px;
      box-shadow: 0 10px 30px rgba(0,0,0,0.45);
    }
    .logo { width: 26px; height: 26px; border-radius: 999px; display: grid; place-items: center;
      background: var(--muted); cursor: grab; flex-shrink: 0; }
    .logo:active { cursor: grabbing; }
    .logo svg { width: 16px; height: 16px; }
    .state { display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 500; color: var(--muted-fg); padding-right: 2px; white-space: nowrap; }
    #state-text { max-width: 180px; overflow: hidden; text-overflow: ellipsis; }
    .dot { width: 7px; height: 7px; border-radius: 999px; background: var(--pending); flex-shrink: 0; }
    .dot.ready { background: var(--success); }
    .dot.wait { animation: blink 1.6s ease-in-out infinite; }
    @keyframes blink { 50% { opacity: 0.35; } }

    /* buttons */
    .btn { font: inherit; font-size: 12px; font-weight: 600; border-radius: 8px; border: 1px solid transparent;
      height: 28px; padding: 0 12px; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      cursor: pointer; transition: background .15s, border-color .15s, color .15s; white-space: nowrap; }
    .btn svg { width: 13px; height: 13px; }
    .btn:disabled { opacity: .6; cursor: default; }
    .btn-primary { background: var(--primary); color: #fff; }
    .btn-primary:hover:not(:disabled) { background: var(--primary-hover); }
    .btn-outline { background: transparent; color: var(--fg); border-color: var(--border); }
    .btn-outline:hover:not(:disabled) { background: var(--muted); }
    .btn-ghost { background: transparent; color: var(--muted-fg); }
    .btn-ghost:hover:not(:disabled) { background: var(--muted); color: var(--fg); }
    .btn-icon { width: 28px; padding: 0; border-radius: 999px; }
    .pill .btn-primary { border-radius: 999px; }
    .btn.ok { background: var(--success-wash); border-color: var(--success-line); color: var(--success); }
    .btn.err { background: var(--danger-wash); border-color: var(--danger-line); color: var(--danger); }
    .chev { transition: transform .2s; }
    .chev.open { transform: rotate(180deg); }

    /* card */
    .card { width: 320px; background: var(--card); border: 1px solid var(--border); border-radius: 12px;
      box-shadow: 0 16px 40px rgba(0,0,0,0.5); padding: 14px; display: none; flex-direction: column; gap: 12px;
      /* The consent box makes it taller than a laptop screen: scroll inside, keep the pill visible. */
      max-height: calc(100vh - 96px); overflow-y: auto; overscroll-behavior: contain; }
    .card > * { flex-shrink: 0; }
    .card.open { display: flex; }
    .card-head { display: flex; align-items: center; justify-content: space-between; }
    .title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 700; color: var(--fg-strong); }
    .title svg { width: 18px; height: 18px; }
    .title .vid { color: #818CF8; }
    .sub { font-size: 12px; color: var(--muted-fg); }
    .rows { display: flex; flex-direction: column; border: 1px solid var(--border); border-radius: 10px; overflow: hidden; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 10px; font-size: 12px; }
    .row + .row { border-top: 1px solid var(--border); }
    .row .k { color: var(--muted-fg); }
    .row .v { font-family: var(--mono); font-size: 11.5px; color: var(--fg); text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px; }
    .tag { font-family: var(--sans); font-size: 11px; font-weight: 600; border-radius: 6px; padding: 2px 7px; border: 1px solid; }
    .tag.ok { color: var(--success); background: var(--success-wash); border-color: var(--success-line); }
    .tag.warn { color: var(--pending); background: var(--pending-wash); border-color: var(--pending-line); }
    .connect { width: 100%; height: 34px; font-size: 13px; }
    .keyline { display: flex; align-items: center; justify-content: space-between; font-size: 12px; color: var(--muted-fg); }
    .keyline .v { font-family: var(--mono); font-size: 11.5px; color: var(--fg); }
    .link { color: #60A5FA; cursor: pointer; background: none; border: none; font: inherit; font-size: 12px; }
    .link:hover { text-decoration: underline; }
    .keyedit { display: none; gap: 6px; }
    .keyedit.show { display: flex; }
    .input { flex: 1; height: 30px; padding: 0 10px; font-family: var(--mono); font-size: 12px; color: var(--fg);
      background: var(--bg); border: 1px solid var(--border); border-radius: 8px; outline: none; user-select: text; }
    .input:focus { border-color: var(--primary); }
    .actions { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 6px; }
    .actions .btn { font-weight: 500; font-size: 11.5px; padding: 0 6px; }
    .notice { font-size: 11.5px; line-height: 1.45; color: var(--pending); background: var(--pending-wash);
      border: 1px solid var(--pending-line); border-radius: 8px; padding: 8px 10px; }
    ${SV_CONSENT.css}
    .result { font-size: 12px; line-height: 1.4; display: none; }
    .result.show { display: block; }
    .result.ok { color: var(--success); }
    .result.err { color: var(--danger); }
  `;
  shadow.appendChild(style);

  const root = document.createElement('div');
  root.className = 'root';
  root.innerHTML = `
    <div class="card" id="card">
      <div class="card-head">
        <div class="title">${LOGO('svc-g-card')}<span>Stack<span class="vid">Vid</span> Connect</span></div>
        <button class="btn btn-ghost btn-icon" id="close" title="Đóng" aria-label="Đóng">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
      </div>
      <p class="sub">Kết nối tài khoản ${DOMAIN === 'tiktok.com' ? 'TikTok' : 'Facebook'} đang đăng nhập vào StackVid. Bấm lại bất cứ lúc nào để cập nhật phiên mới.</p>

      <div class="rows">
        <div class="row"><span class="k">Trạng thái</span><span id="v-state"><span class="tag warn">Đang chờ phiên</span></span></div>
        <div class="row"><span class="k">Tài khoản (uid)</span><span class="v" id="v-uid">—</span></div>
        <div class="row"><span class="k">Cookie</span><span class="v" id="v-cookies">0</span></div>
        ${isTikTok ? `<div class="row"><span class="k">Ký thao tác</span><span id="v-guard"><span class="tag warn">Chưa có</span></span></div>` : ''}
        ${isTikTok ? `<div class="row"><span class="k">Lần xin ticket</span><span class="v" id="v-beat">—</span></div>` : ''}
        <div class="row"><span class="k">Phiên bản</span><span class="v" id="v-version">v${chrome.runtime.getManifest().version}</span></div>
      </div>

      ${isTikTok ? SV_CONSENT.html('c-') : ''}
      <button class="btn btn-primary connect" id="connect">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
        <span id="connect-label">Kết nối kênh vào StackVid</span>
      </button>
      <p class="result" id="result"></p>

      <div>
        <div class="keyline"><span>API key: <span class="v" id="key-label">chưa có</span></span><button class="link" id="key-edit">Nhập</button></div>
        <div class="keyedit" id="keyedit" style="margin-top:6px">
          <input class="input" id="key-input" type="password" placeholder="tk_live_..." spellcheck="false" />
          <button class="btn btn-outline" id="key-save">Lưu</button>
        </div>
      </div>

      <div class="actions">
        <button class="btn btn-outline" id="copy-json">Copy JSON</button>
        <button class="btn btn-outline" id="copy-cookie">Copy cookie</button>
        <button class="btn btn-outline" id="recapture" title="Xoá phiên đã bắt và bắt lại">Bắt lại</button>
      </div>

      <p class="notice">Không bấm Đăng xuất TikTok trên trình duyệt này sau khi kết nối: phiên trên StackVid sẽ hết hạn. Dùng một hồ sơ Chrome riêng cho mỗi tài khoản.</p>
    </div>

    <div class="pill">
      <div class="logo" id="drag" title="Kéo để di chuyển">${LOGO('svc-g-pill')}</div>
      <div class="state"><span class="dot wait" id="dot"></span><span id="state-text">Đang chờ phiên</span></div>
      <button class="btn btn-primary" id="quick-connect">Kết nối</button>
      <button class="btn btn-ghost btn-icon" id="toggle" title="Chi tiết" aria-label="Chi tiết">
        <svg class="chev" id="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m18 15-6-6-6 6"/></svg>
      </button>
    </div>
  `;
  shadow.appendChild(root);

  const $ = (id) => shadow.getElementById(id);
  const card = $('card');
  // Asked when the server says this TikTok account is new to StackVid (consent.js).
  const consent = isTikTok
    ? SV_CONSENT.mount($, 'c-', (agreed) => {
        $('connect').disabled = !agreed;
        // Ticked: bring the button the box pushed down back into view.
        if (agreed) $('connect').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      })
    : { ask() {}, hide() {}, shown: () => false, agreed: () => false };
  const idleLabel = () => (consent.shown() ? 'Đồng ý & kết nối' : 'Kết nối kênh vào StackVid');

  // ------------------------------------------------------------------ drag

  $('drag').addEventListener('mousedown', (e) => {
    isDragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    posRight = Math.max(8, Math.min(window.innerWidth - 120, posRight + (dragStartX - e.clientX)));
    posBottom = Math.max(8, Math.min(window.innerHeight - 60, posBottom + (dragStartY - e.clientY)));
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    host.style.right = `${posRight}px`;
    host.style.bottom = `${posBottom}px`;
  });
  window.addEventListener('mouseup', () => { isDragging = false; });

  function setOpen(open) {
    isExpanded = open;
    card.classList.toggle('open', open);
    $('chev').classList.toggle('open', open);
  }
  $('toggle').addEventListener('click', () => setOpen(!isExpanded));
  $('close').addEventListener('click', () => setOpen(false));

  // ------------------------------------------------------------------ API key

  function refreshKey() {
    chrome.storage.local.get(['savedApiKey'], (res) => {
      const key = (res.savedApiKey || '').trim();
      $('key-label').textContent = key ? `${key.slice(0, 8)}…${key.slice(-4)}` : 'chưa có';
      $('key-edit').textContent = key ? 'Đổi' : 'Nhập';
      $('keyedit').classList.toggle('show', !key);
    });
  }
  refreshKey();
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.savedApiKey) refreshKey(); });
  $('key-edit').addEventListener('click', () => {
    const show = !$('keyedit').classList.contains('show');
    $('keyedit').classList.toggle('show', show);
    if (show) $('key-input').focus();
  });
  $('key-save').addEventListener('click', () => {
    const key = $('key-input').value.trim();
    if (!key) return;
    chrome.storage.local.set({ savedApiKey: key }, () => {
      $('key-input').value = '';
      refreshKey();
      connect();
    });
  });
  $('key-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('key-save').click(); });

  // ------------------------------------------------------------------ feedback

  function flash(btn, text, ok, ms = 2200) {
    const label = btn.querySelector('span') || btn;
    const prev = label.textContent;
    btn.classList.add(ok ? 'ok' : 'err');
    label.textContent = text;
    setTimeout(() => {
      btn.classList.remove('ok', 'err');
      label.textContent = prev;
    }, ms);
  }
  function showResult(text, ok) {
    const r = $('result');
    r.textContent = text;
    r.className = `result show ${ok ? 'ok' : 'err'}`;
  }

  // ------------------------------------------------------------------ connect

  function connect() {
    // The pill's button while the box waits for a tick: show the box rather than ask again.
    if (consent.shown() && !consent.agreed()) {
      setOpen(true);
      return;
    }
    if (!currentSession || !currentSession.http) {
      setOpen(true);
      showResult('Chưa bắt được phiên. Lướt vài video hoặc mở trang cá nhân rồi thử lại.', false);
      return;
    }
    sendTicketGuardKey();
    chrome.storage.local.get(['savedApiKey', 'savedGatewayUrl'], (stored) => {
      const apiKey = (stored.savedApiKey || '').trim();
      if (!apiKey) {
        setOpen(true);
        $('keyedit').classList.add('show');
        $('key-input').focus();
        showResult('Nhập API key của bạn (trang Khóa API trên StackVid) để kết nối.', false);
        return;
      }
      const btns = [$('connect'), $('quick-connect')];
      btns.forEach((b) => (b.disabled = true));
      $('connect-label').textContent = 'Đang kết nối…';
      // Let the key reach the background before the session is sent.
      setTimeout(() => {
        chrome.runtime.sendMessage(
          { type: 'SYNC_TO_GATEWAY', gatewayUrl: stored.savedGatewayUrl || 'https://api.stackvid.dev', apiKey, domain: DOMAIN, consent: consent.agreed() },
          (res) => {
            if (res && res.needsConsent) {
              // A new account: open the card on the box, connect stays off until it is ticked.
              setOpen(true);
              consent.ask(res.identifier);
              $('c-consent').scrollIntoView({ block: 'start', behavior: 'smooth' });
              $('quick-connect').disabled = false;
              $('connect-label').textContent = idleLabel();
              $('result').className = 'result';
              flash($('quick-connect'), 'Cần đồng ý', false);
              return;
            }
            consent.hide();
            btns.forEach((b) => (b.disabled = false));
            $('connect-label').textContent = idleLabel();
            if (res && res.success) {
              const lacks = (res.missing || []).map((m) => MISSING_LABEL[m] || m).join(', ');
              const extra = isTikTok && lacks
                ? ` Còn thiếu ${lacks}: tải lại trang tiktok.com (không phải TikTok Studio) rồi bấm lại, nếu không các thao tác như trả lời bình luận, xoá lượt thích sẽ không chạy.`
                : '';
              showResult((res.message || 'Đã kết nối.') + extra, true);
              flash($('quick-connect'), res.action === 'reconnected' ? 'Đã cập nhật' : 'Đã kết nối', true);
            } else {
              showResult(`Không kết nối được: ${(res && res.error) || 'lỗi không xác định'}`, false);
              flash($('quick-connect'), 'Lỗi', false);
            }
          }
        );
      }, 300);
    });
  }
  $('connect').addEventListener('click', connect);
  $('quick-connect').addEventListener('click', connect);

  // ------------------------------------------------------------------ copy / recapture

  $('copy-json').addEventListener('click', async () => {
    if (!currentSession || !currentSession.http) return flash($('copy-json'), 'Chưa có', false);
    try {
      await navigator.clipboard.writeText(JSON.stringify(currentSession, null, 2));
      flash($('copy-json'), 'Đã copy', true);
    } catch (e) {
      flash($('copy-json'), 'Lỗi', false);
    }
  });
  $('copy-cookie').addEventListener('click', async () => {
    const raw = (currentSession && currentSession.http && (currentSession.http.headers.Cookie || currentSession.http.headers.cookie)) || '';
    if (!raw) return flash($('copy-cookie'), 'Chưa có', false);
    try {
      await navigator.clipboard.writeText(raw);
      flash($('copy-cookie'), 'Đã copy', true);
    } catch (e) {
      flash($('copy-cookie'), 'Lỗi', false);
    }
  });
  $('recapture').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'CLEAR_SESSION', domain: DOMAIN }, () => {
      render(null, ['session']);
      sendTicketGuardKey();
      flash($('recapture'), 'Đã xoá', true);
    });
  });

  // ------------------------------------------------------------------ state

  /** What a missing field means to the user. */
  const MISSING_LABEL = {
    uid: 'ID tài khoản',
    sessionid: 'đăng nhập',
    msToken: 'msToken',
    device_id: 'device id',
    guardKey: 'khoá ticket-guard',
    guardTicket: 'ticket-guard',
    guardTsSign: 'ts_sign',
    guardAccount: 'ticket-guard (khác tài khoản)',
  };

  /**
   * "Sẵn sàng" only when the session has every field StackVid needs (background.js
   * missingFields). A session without the ticket-guard used to show it too, and connecting it
   * replaced a session that had one.
   */
  /** The last time the extension asked TikTok for a ticket, as one line. */
  function beatLine(c) {
    if (!c || !c.at) return '—';
    const t = new Date(c.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    if (c.error) return `${t} · lỗi: ${c.error}`;
    return `${t} · HTTP ${c.status ?? '?'} · guard ${c.guardResult ?? '—'} · ${c.gotTicket ? 'có ticket' : 'không có ticket'}`;
  }

  function render(session, missing, beatCheck) {
    // Another account signed in: the box was about the previous one.
    const uidOf = (s) => (s && s.http && s.http.params && s.http.params.odinId) || null;
    if (consent.shown() && uidOf(session) !== uidOf(currentSession)) {
      consent.hide();
      $('connect').disabled = false;
      $('connect-label').textContent = idleLabel();
    }
    currentSession = session;
    const http = session && session.http;
    const lacks = Array.isArray(missing) ? missing.filter((m) => m !== 'session') : [];
    const ready = Boolean(http) && lacks.length === 0;
    const lacking = lacks.map((m) => MISSING_LABEL[m] || m).join(', ');
    $('dot').className = `dot ${ready ? 'ready' : 'wait'}`;
    $('state-text').textContent = ready ? 'Sẵn sàng' : http ? `Thiếu ${lacking}` : 'Đang chờ phiên';
    const version = `StackVid Connect v${chrome.runtime.getManifest().version}`;
    $('state-text').title = ready || !http ? version : `${version} · Tải lại trang tiktok.com (trang thường, không phải TikTok Studio) để bắt đủ.`;
    if (isTikTok) {
      $('v-beat').textContent = beatLine(beatCheck);
      $('v-beat').title = (beatCheck && beatCheck.body) || '';
    }
    $('v-state').innerHTML = ready
      ? '<span class="tag ok">Đủ dữ liệu</span>'
      : http
        ? `<span class="tag warn">Thiếu ${lacking}</span>`
        : '<span class="tag warn">Đang chờ phiên</span>';
    $('v-uid').textContent = (http && http.params && http.params.odinId) || '—';
    $('v-cookies').textContent = http ? String(Object.keys(http.cookies || {}).length) : '0';
    if (isTikTok) {
      $('v-guard').innerHTML = session && session.ticketGuard
        ? '<span class="tag ok">Sẵn sàng</span>'
        : '<span class="tag warn" title="Tải lại trang TikTok để bắt">Chưa có</span>';
    }
  }

  chrome.runtime.sendMessage({ type: 'GET_SESSION', domain: DOMAIN }, (res) => render(res && res.session, res && res.missing, res && res.beatCheck));
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'STACKVID_SESSION_UPDATED' && msg.domain === DOMAIN) render(msg.session, msg.missing, msg.beatCheck);
  });
})();
