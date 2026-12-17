/**
 * StackVid Connect - Popup Logic
 */

document.addEventListener('DOMContentLoaded', async () => {
  let activeDomain = 'tiktok.com';
  let activeSession = null;
  let activeMissing = null;

  // DOM Elements
  const targetDomainEl = document.getElementById('target-domain');
  const statusTextEl = document.getElementById('status-text');
  const statusTipEl = document.getElementById('status-tip');
  const valOdinEl = document.getElementById('val-odin');
  const valCookiesEl = document.getElementById('val-cookies');
  const valMsTokenEl = document.getElementById('val-mstoken');
  const valTimeEl = document.getElementById('val-time');

  const btnCopyJson = document.getElementById('btn-copy-json');
  const btnCopyJsonText = document.getElementById('btn-copy-json-text');
  const btnCopyCookies = document.getElementById('btn-copy-cookies');
  const btnCopyCookiesText = document.getElementById('btn-copy-cookies-text');
  const btnReset = document.getElementById('btn-reset');

  const inputGateway = document.getElementById('input-gateway');
  const inputApiKey = document.getElementById('input-apikey');
  const btnSyncGateway = document.getElementById('btn-sync-gateway');
  const btnSyncText = document.getElementById('btn-sync-text');
  const syncStatusEl = document.getElementById('sync-status');

  // The consent box, shown when the server says this TikTok account is new to StackVid.
  const style = document.createElement('style');
  style.textContent = SV_CONSENT.css;
  document.head.appendChild(style);
  document.getElementById('consent-slot').innerHTML = SV_CONSENT.html('p-');
  const consent = SV_CONSENT.mount((id) => document.getElementById(id), 'p-', (agreed) => {
    btnSyncGateway.disabled = !agreed;
    if (agreed) btnSyncGateway.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  const idleLabel = () => (consent.shown() ? 'Đồng ý & kết nối' : 'Kết nối kênh vào StackVid');
  const btnToggleConfig = document.getElementById('btn-toggle-config');
  const configRow = document.getElementById('config-row');
  const btnToggleKey = document.getElementById('btn-toggle-key');

  // Toggle Endpoint config input
  btnToggleConfig.addEventListener('click', () => {
    const isHidden = configRow.style.display === 'none';
    configRow.style.display = isHidden ? 'block' : 'none';
  });

  // Toggle API Key visibility
  btnToggleKey.addEventListener('click', () => {
    const isPass = inputApiKey.type === 'password';
    inputApiKey.type = isPass ? 'text' : 'password';
    btnToggleKey.style.color = isPass ? 'var(--fg)' : '';
  });

  // Load saved gateway settings
  chrome.storage.local.get(['savedGatewayUrl', 'savedApiKey'], (res) => {
    if (res.savedGatewayUrl) inputGateway.value = res.savedGatewayUrl;
    if (res.savedApiKey) inputApiKey.value = res.savedApiKey;
  });

  // 1. Identify active tab
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs[0]?.url) {
      const url = new URL(tabs[0].url);
      const host = url.hostname;
      if (host.includes('tiktok.com')) activeDomain = 'tiktok.com';
      else if (host.includes('facebook.com')) activeDomain = 'facebook.com';
      else {
        const parts = host.split('.');
        activeDomain = parts.length >= 2 ? parts.slice(-2).join('.') : host;
      }
    }
  } catch (err) {
    console.warn('Could not query active tab:', err);
  }

  targetDomainEl.textContent = activeDomain;

  // 2. Fetch session from background
  function refreshSession() {
    chrome.runtime.sendMessage({ type: 'GET_SESSION', domain: activeDomain }, (res) => {
      activeSession = res?.session || null;
      activeMissing = res?.missing || null;
      renderSession(activeSession, activeMissing);
    });
  }

  refreshSession();

  // 3. Render session state
  /** What a missing field means to the user (background.js missingFields). */
  const MISSING_LABEL = {
    uid: 'ID tài khoản', sessionid: 'đăng nhập', msToken: 'msToken', device_id: 'device id',
    guardKey: 'khoá ticket-guard', guardTicket: 'ticket-guard', guardTsSign: 'ts_sign', guardAccount: 'ticket-guard (khác tài khoản)',
  };

  function renderSession(session, missing) {
    const http = session?.http;
    const lacks = Array.isArray(missing) ? missing.filter((m) => m !== 'session') : [];

    if (http) {
      const ready = lacks.length === 0;
      document.getElementById('status-badge').className = `tag ${ready ? 'ok' : 'warn'}`;
      statusTextEl.textContent = ready ? 'Đủ dữ liệu' : `Thiếu ${lacks.map((m) => MISSING_LABEL[m] || m).join(', ')}`;
      statusTipEl.textContent = ready
        ? 'Sẵn sàng kết nối vào StackVid.'
        : 'Tải lại trang tiktok.com (trang thường, không phải TikTok Studio) để bắt đủ rồi mới kết nối.';

      const odin = http.params?.odinId || '—';
      const cookieCount = Object.keys(http.cookies || {}).length;
      const msToken = http.params?.msToken || http.cookies?.msToken;
      const timeStr = http.timestamp ? formatTime(http.timestamp) : 'Vừa xong';

      valOdinEl.textContent = odin;
      valCookiesEl.textContent = String(cookieCount);
      valMsTokenEl.textContent = msToken ? 'Có' : 'Không';
      const guardEl = document.getElementById('val-guard');
      guardEl.textContent = session.ticketGuard ? 'Sẵn sàng' : 'Chưa có';
      guardEl.className = `v ${session.ticketGuard ? 'ok' : 'warn'}`;
      guardEl.title = session.ticketGuard ? '' : 'Tải lại trang TikTok để bắt (cần cho Xoá lượt thích / đã lưu)';
      valTimeEl.textContent = `Bắt lúc ${timeStr}.`;
    } else {
      document.getElementById('status-badge').className = 'tag warn';
      statusTextEl.textContent = 'Đang chờ phiên';
      statusTipEl.textContent = `Mở tab ${activeDomain}, lướt vài video hoặc mở trang cá nhân để bắt phiên.`;

      valOdinEl.textContent = '—';
      valCookiesEl.textContent = '0';
      valMsTokenEl.textContent = '—';
      valTimeEl.textContent = '';
      document.getElementById('val-guard').textContent = '—';
      document.getElementById('val-guard').className = 'v';
    }
  }

  function formatTime(isoString) {
    try {
      const d = new Date(isoString);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return 'Vừa xong';
    }
  }

  // 4. Copy Actions
  btnCopyJson.addEventListener('click', async () => {
    if (!activeSession || !activeSession.http) {
      flashButton(btnCopyJson, btnCopyJsonText, 'Chưa có phiên', false);
      return;
    }

    try {
      const text = JSON.stringify(activeSession, null, 2);
      await navigator.clipboard.writeText(text);
      flashButton(btnCopyJson, btnCopyJsonText, 'Đã copy', true);
    } catch (err) {
      flashButton(btnCopyJson, btnCopyJsonText, 'Lỗi copy', false);
    }
  });

  btnCopyCookies.addEventListener('click', async () => {
    const raw = activeSession?.http?.headers?.Cookie || activeSession?.http?.headers?.cookie || '';
    if (!raw) {
      flashButton(btnCopyCookies, btnCopyCookiesText, 'Chưa có cookie', false);
      return;
    }

    try {
      await navigator.clipboard.writeText(raw);
      flashButton(btnCopyCookies, btnCopyCookiesText, 'Đã copy', true);
    } catch (err) {
      flashButton(btnCopyCookies, btnCopyCookiesText, 'Lỗi copy', false);
    }
  });

  function flashButton(btn, textEl, tempText, isSuccess) {
    const origText = textEl.textContent;
    btn.classList.add('copied');
    textEl.textContent = tempText;

    setTimeout(() => {
      btn.classList.remove('copied');
      textEl.textContent = origText;
    }, 1500);
  }

  // 5. Reset / Clear Cache
  btnReset.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'CLEAR_SESSION', domain: activeDomain }, () => {
      activeSession = null;
      renderSession(null);
      syncStatusEl.textContent = 'Đã xoá phiên đã bắt. Lướt lại TikTok để bắt phiên mới.';
      syncStatusEl.className = 'sync-status';
      setTimeout(() => {
        syncStatusEl.textContent = '';
      }, 2000);
    });
  });

  // 6. Direct Channel Connection
  btnSyncGateway.addEventListener('click', async () => {
    const gatewayUrl = inputGateway.value.trim() || 'https://api.stackvid.dev';
    const apiKey = inputApiKey.value.trim();

    if (!apiKey) {
      syncStatusEl.textContent = 'Nhập API key của bạn (trang Khóa API trên StackVid).';
      syncStatusEl.className = 'sync-status error';
      inputApiKey.focus();
      return;
    }

    // Persist input values
    chrome.storage.local.set({
      savedGatewayUrl: gatewayUrl,
      savedApiKey: apiKey,
    });

    syncStatusEl.textContent = 'Đang kết nối…';
    syncStatusEl.className = 'sync-status';
    btnSyncGateway.disabled = true;
    btnSyncText.textContent = 'Đang kết nối…';

    chrome.runtime.sendMessage(
      {
        type: 'SYNC_TO_GATEWAY',
        gatewayUrl,
        apiKey,
        domain: activeDomain,
        consent: consent.agreed(),
      },
      (res) => {
        if (res?.needsConsent) {
          consent.ask(res.identifier);
          document.getElementById('p-consent').scrollIntoView({ block: 'start', behavior: 'smooth' });
          syncStatusEl.textContent = '';
          btnSyncText.textContent = idleLabel();
          return;
        }
        consent.hide();
        btnSyncGateway.disabled = false;
        btnSyncText.textContent = idleLabel();

        if (res?.success) {
          const extra = activeDomain === 'tiktok.com' && !res.hasTicketGuard ? ' Chưa có dữ liệu ký thao tác: tải lại trang TikTok rồi bấm lại để dùng được Xoá lượt thích / đã lưu.' : '';
          syncStatusEl.textContent = (res.message || 'Đã kết nối.') + extra;
          syncStatusEl.className = 'sync-status success';
        } else {
          syncStatusEl.textContent = `Không kết nối được: ${res?.error || 'lỗi không xác định'}`;
          syncStatusEl.className = 'sync-status error';
        }
      }
    );
  });

  // 7. Live real-time update
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'STACKVID_SESSION_UPDATED') {
      if (msg.domain === activeDomain) {
        const uidOf = (s) => (s && s.http && s.http.params && s.http.params.odinId) || null;
        if (consent.shown() && uidOf(msg.session) !== uidOf(activeSession)) {
          consent.hide();
          btnSyncGateway.disabled = false;
          btnSyncText.textContent = idleLabel();
        }
        activeSession = msg.session;
        activeMissing = msg.missing || null;
        renderSession(activeSession, activeMissing);
      }
    }
  });

  // 7b. Background work the StackVid server asked for (agent.js): shown only while there is any.
  const renderAgent = (a) => {
    const box = document.getElementById('agent');
    const badge = document.getElementById('agent-badge');
    const state = document.getElementById('agent-state');
    const text = document.getElementById('agent-text');
    if (!a) return (box.hidden = true);
    if (a.state === 'bad-key') {
      box.hidden = false;
      badge.className = 'tag err';
      state.textContent = 'API key sai';
      text.textContent = 'API key không còn hợp lệ. Dán lại API key ở dưới để StackVid tiếp tục giao việc.';
    } else if (a.state === 'offline' && a.display) {
      box.hidden = false;
      badge.className = 'tag err';
      state.textContent = 'Mất kết nối';
      text.textContent = 'Không liên lạc được với StackVid, sẽ tự thử lại.';
    } else if (a.display && a.display.text) {
      box.hidden = false;
      badge.className = 'tag warn';
      state.textContent = 'Đang chạy';
      text.textContent = a.display.text;
    } else {
      box.hidden = true;
    }
  };
  chrome.storage.local.get('svAgent', (res) => renderAgent(res.svAgent));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.svAgent) renderAgent(changes.svAgent.newValue);
  });

  // 8. Version and update check (update.js in the background)
  const current = chrome.runtime.getManifest().version;
  document.getElementById('version').textContent = `v${current}`;
  const updateEl = document.getElementById('update');
  const btnCheckUpdate = document.getElementById('btn-check-update');

  function showUpdate(state) {
    const latest = state && state.latest;
    const newer = latest && compareVersion(latest.version, current) > 0;
    updateEl.hidden = !newer;
    if (newer) {
      document.getElementById('update-version').textContent = `v${latest.version}`;
      document.getElementById('update-current').textContent = `v${current}`;
      document.getElementById('update-download').href = latest.download || latest.url;
    }
    return { newer, latest };
  }
  function compareVersion(a, b) {
    const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
    const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
    return 0;
  }

  chrome.runtime.sendMessage({ type: 'sv:checkUpdate', force: false }, (res) => showUpdate(res && res.state));

  btnCheckUpdate.addEventListener('click', () => {
    btnCheckUpdate.textContent = 'Đang kiểm tra…';
    chrome.runtime.sendMessage({ type: 'sv:checkUpdate', force: true }, (res) => {
      const { newer, latest } = showUpdate(res && res.state);
      btnCheckUpdate.textContent = newer
        ? `Có bản v${latest.version}`
        : latest
          ? `Đang là bản mới nhất`
          : 'Không kiểm tra được';
      setTimeout(() => (btnCheckUpdate.textContent = 'Kiểm tra bản mới'), 3000);
    });
  });
});
