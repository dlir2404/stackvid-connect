/**
 * Runs on the StackVid dashboard. Two things, nothing else:
 *   - marks the page with Connect's version (data-stackvid-connect on <html>), so the dashboard
 *     can tell "not installed" from "installed but not answering" without asking the server;
 *   - when the dashboard posts {source: 'stackvid-dashboard', type: 'sv:pollNow'}, asks the
 *     server for work at once instead of at the next one-minute alarm (a Shopee lookup someone
 *     is waiting for on screen).
 * The page cannot make the extension do anything else: the work itself is whatever the server
 * signs (agent.js), fetched by the extension from the server.
 */
(() => {
  const version = chrome.runtime.getManifest().version;
  const mark = () => {
    if (document.documentElement) document.documentElement.dataset.stackvidConnect = version;
  };
  mark();
  // At document_start <html> normally exists already; if not, mark it once it does.
  if (!document.documentElement) document.addEventListener('DOMContentLoaded', mark, { once: true });
  let last = 0;
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== 'stackvid-dashboard' || msg.type !== 'sv:pollNow') return;
    const now = Date.now();
    if (now - last < 500) return;
    last = now;
    try {
      chrome.runtime.sendMessage({ action: 'sv:agentPollNow' }).catch(() => {});
    } catch (e) {
      // Extension reloaded under the page: the old content script has no runtime any more.
    }
  });
})();
