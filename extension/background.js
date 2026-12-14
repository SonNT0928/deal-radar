const DEFAULT_CONFIG = {
  primaryUrl: 'https://dealradar-backend-e3jsrtii4q-as.a.run.app',
  backupUrl: 'https://dealradar-backend-08t3.onrender.com',
  autoPassiveSync: true,
};

const STORAGE_KEY = 'dealradar_ext_config';

async function loadConfig() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  const raw = stored?.[STORAGE_KEY] || {};
  return {
    primaryUrl: String(raw.primaryUrl || DEFAULT_CONFIG.primaryUrl).trim().replace(/\/+$/, ''),
    backupUrl: String(raw.backupUrl ?? DEFAULT_CONFIG.backupUrl).trim().replace(/\/+$/, ''),
    autoPassiveSync: raw.autoPassiveSync !== false,
  };
}

async function saveConfig(patch) {
  const current = await loadConfig();
  const next = {
    primaryUrl:
      patch.primaryUrl !== undefined
        ? String(patch.primaryUrl).trim().replace(/\/+$/, '') || DEFAULT_CONFIG.primaryUrl
        : current.primaryUrl,
    backupUrl:
      patch.backupUrl !== undefined
        ? String(patch.backupUrl).trim().replace(/\/+$/, '')
        : current.backupUrl,
    autoPassiveSync:
      patch.autoPassiveSync !== undefined ? Boolean(patch.autoPassiveSync) : current.autoPassiveSync,
  };
  await chrome.storage.local.set({ [STORAGE_KEY]: next });
  return next;
}

async function fetchFromHost(baseUrl, path, init) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers || {}),
      },
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (!res.ok) {
      const errMsg = json?.error || `HTTP ${res.status}: ${text.slice(0, 120)}`;
      const err = new Error(errMsg);
      err.status = res.status;
      throw err;
    }
    return json;
  } finally {
    clearTimeout(timer);
  }
}

async function apiFetch(path, init) {
  const cfg = await loadConfig();
  try {
    return await fetchFromHost(cfg.primaryUrl, path, init);
  } catch (primaryErr) {
    const status = primaryErr?.status;
    const eligible = !status || status === 429 || status >= 500;
    if (cfg.backupUrl && eligible) {
      return await fetchFromHost(cfg.backupUrl, path, init);
    }
    throw primaryErr;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      if (message?.type === 'GET_CONFIG') {
        const config = await loadConfig();
        sendResponse({ ok: true, data: config });
        return;
      }

      if (message?.type === 'SAVE_CONFIG') {
        const config = await saveConfig(message.payload || {});
        sendResponse({ ok: true, data: config });
        return;
      }

      if (message?.type === 'MATCH_PRODUCT') {
        const cfg = await loadConfig();
        const payload = message.payload || {};
        const autoSync = payload.autoSync === undefined ? cfg.autoPassiveSync : Boolean(payload.autoSync);
        const data = await apiFetch('/api/watchlist/match', {
          method: 'POST',
          body: JSON.stringify({
            productUrl: payload.productUrl,
            priceVnd: payload.priceVnd || undefined,
            autoSync,
          }),
        });
        sendResponse({ ok: true, data });
        return;
      }

      if (message?.type === 'SAVE_PRODUCT') {
        const data = await apiFetch('/api/watchlist', {
          method: 'POST',
          body: JSON.stringify(message.payload || {}),
        });
        sendResponse({ ok: true, data });
        return;
      }

      if (message?.type === 'RECORD_PRICE') {
        const { id, priceVnd } = message.payload || {};
        const data = await apiFetch(`/api/watchlist/${id}/price`, {
          method: 'POST',
          body: JSON.stringify({ priceVnd, source: 'web_meta' }),
        });
        sendResponse({ ok: true, data });
        return;
      }

      sendResponse({ ok: false, error: 'Unknown message type' });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : 'Lỗi kết nối Deal Radar Cloud',
      });
    }
  })();
  return true;
});
