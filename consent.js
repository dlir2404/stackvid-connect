/**
 * What StackVid does with a TikTok account, asked before a NEW account is connected.
 *
 * Shared by the popup, the in-page panel (content script) and the service worker. The server
 * (POST /api/channels) refuses a new TikTok account without `consent: { version }` matching its
 * CHANNEL_CONNECT_CONSENT_VERSION, answering CHANNEL_CONNECT_CONSENT_REQUIRED; reconnecting an
 * account already connected never needs it. So a connect is tried as is, and the box appears
 * only when the server says this account is new -- once per account, never for a reconnect.
 *
 * Same text as the dashboard's connect dialog (dashboard/src/features/channels/components/
 * connect-consent.tsx). Change one, change both and bump the version on the server.
 */
var SV_CONSENT = {
  VERSION: '1',
  ERROR_CODE: 'CHANNEL_CONNECT_CONSENT_REQUIRED',
  DOCS_URL: 'https://docs.stackvid.dev/channels/connecting-channels#stackvid-lam-gi-voi-kenh-cua-ban',

  /** Markup of the consent box. `p` prefixes the ids so the popup and the page can both host it. */
  html(p) {
    return `
      <div class="svc-consent" id="${p}consent" hidden>
        <p><b class="svc-consent-acc" id="${p}consent-handle">Tài khoản này</b> chưa kết nối với StackVid.</p>
        <p>StackVid dùng kênh để đăng video, đọc thông tin kênh, nhắn tin cho Giữ chuỗi và bỏ lượt thích/lưu, chỉ khi bạn yêu cầu hoặc tự bật. Không bao giờ tự ý làm gì khác hay chia sẻ phiên đăng nhập. <a href="${this.DOCS_URL}" target="_blank" rel="noopener">Chi tiết</a></p>
        <label class="svc-consent-check" id="${p}consent-label">
          <input type="checkbox" id="${p}consent-box" />
          <span>Tôi là chủ hoặc được phép quản lý tài khoản này, và đồng ý.</span>
        </label>
      </div>`;
  },

  /** Styles, written against the host's own tokens (--card, --border, --primary…). */
  css: `
    .svc-consent { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border-radius: 10px;
      border: 1px solid var(--border); background: var(--card); font-size: 12px; line-height: 1.5; color: var(--muted-fg);
      user-select: text; transition: border-color .15s, background .15s; }
    .svc-consent[hidden] { display: none; }
    /* While asking, the session diagnostics step aside so the box and its button fit without scrolling. */
    .card:has(.svc-consent:not([hidden])) .rows, .content:has(.svc-consent:not([hidden])) .rows { display: none; }
    .svc-consent.agreed { border-color: rgba(37,99,235,0.55); background: rgba(37,99,235,0.10); }
    .svc-consent-acc { color: var(--fg-strong); font-weight: 600; }
    .svc-consent a { color: #60A5FA; text-decoration: none; }
    .svc-consent a:hover { text-decoration: underline; }
    .svc-consent-check { display: flex; gap: 8px; align-items: center; cursor: pointer; color: var(--fg); font-weight: 500; }
    .svc-consent-check input { appearance: none; -webkit-appearance: none; width: 15px; height: 15px; flex-shrink: 0; margin: 0; cursor: pointer;
      border: 1px solid rgba(255,255,255,0.35); border-radius: 4px; background: var(--bg); display: grid; place-items: center; }
    .svc-consent-check input:checked { background: var(--primary); border-color: var(--primary); }
    .svc-consent-check input:checked::after { content: ''; width: 4px; height: 8px; border: solid #fff; border-width: 0 2px 2px 0; transform: translateY(-1px) rotate(45deg); }
  `,

  /**
   * Wires a hosted box. Returns a controller: `ask(handle)` shows it, `hide()`, `agreed()`
   * says whether this connect may carry the consent. `onChange(agreed)` lets the host relabel
   * and enable its connect button.
   */
  mount($, p, onChange) {
    const box = $(`${p}consent`);
    const input = $(`${p}consent-box`);
    input.addEventListener('change', () => {
      box.classList.toggle('agreed', input.checked);
      onChange(input.checked);
    });
    return {
      ask(handle) {
        $(`${p}consent-handle`).textContent = handle ? `Tài khoản ${handle}` : 'Tài khoản này';
        input.checked = false;
        box.classList.remove('agreed');
        box.hidden = false;
        onChange(false);
      },
      hide() {
        box.hidden = true;
        input.checked = false;
        box.classList.remove('agreed');
      },
      shown: () => !box.hidden,
      agreed: () => !box.hidden && input.checked,
    };
  },
};
