const TAG_OPTIONS = ['Công nghệ', 'Đồ cho vợ', 'Gia dụng', 'Thời trang', 'Quan tâm'];

const SIGNAL_STYLES = {
  FAKE_SALE_RISK: { label: '🔴 Nguy cơ Sale ảo', bg: '#FEE2E2', color: '#B91C1C' },
  TARGET_REACHED: { label: '🎯 Đạt giá mục tiêu', bg: '#D1FAE5', color: '#047857' },
  ALL_TIME_LOW: { label: '🟢 Đáy lịch sử', bg: '#D1FAE5', color: '#047857' },
  REAL_DROP: { label: '📉 Giảm thật', bg: '#ECFDF5', color: '#059669' },
  STABLE: { label: '➖ Ổn định', bg: '#F3F4F6', color: '#374151' },
};

const PLATFORM_NAMES = {
  shopee: 'Shopee',
  lazada: 'Lazada',
  tiki: 'Tiki',
  tiktok: 'TikTok Shop',
  other: 'Website ngoài',
};

let activeUrl = '';
let selectedTag = 'Quan tâm';
let matchedItem = null;
let currentVoucher = null;

function formatVnd(v) {
  if (!v || !Number.isFinite(v)) return '0đ';
  return `${new Intl.NumberFormat('vi-VN').format(Math.round(v))}đ`;
}

function parseVnd(raw) {
  const digits = String(raw || '').replace(/[^\d]/g, '');
  if (!digits) return null;
  const num = Number(digits);
  return Number.isFinite(num) && num >= 1000 ? num : null;
}

function showBanner(kind, text) {
  const el = document.getElementById('status-banner');
  el.className = `banner ${kind}`;
  el.textContent = text;
  el.classList.remove('hidden');
}

function buildPopupSvg(history, targetPrice) {
  const pts = [...(history || [])].reverse().slice(-14);
  if (pts.length < 2) return '';
  const W = 310;
  const H = 68;
  const padX = 10;
  const padY = 8;
  const prices = pts.map((p) => p.priceVnd);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const span = max - min || 1;

  const coords = pts.map((p, idx) => {
    const x = padX + (idx / (pts.length - 1)) * (W - padX * 2);
    const y = H - padY - ((p.priceVnd - min) / span) * (H - padY * 2);
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  });

  const poly = coords.map((c) => `${c.x},${c.y}`).join(' ');
  const dots = coords
    .map((c, idx) => `<circle cx="${c.x}" cy="${c.y}" r="3" fill="${idx === coords.length - 1 ? '#EE4D2D' : '#059669'}" />`)
    .join('');

  let targetLine = '';
  if (targetPrice && targetPrice >= min && targetPrice <= max) {
    const ty = Number((H - padY - ((targetPrice - min) / span) * (H - padY * 2)).toFixed(1));
    targetLine = `<line x1="${padX}" y1="${ty}" x2="${W - padX}" y2="${ty}" stroke="#059669" stroke-width="1" stroke-dasharray="3 3" />`;
  }

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:8px;display:block;">${targetLine}<polyline fill="none" stroke="#EE4D2D" stroke-width="2" points="${poly}" />${dots}</svg>`;
}

function renderTags() {
  const container = document.getElementById('tag-chips');
  container.innerHTML = '';
  for (const tag of TAG_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip${selectedTag === tag ? ' active' : ''}`;
    btn.textContent = tag;
    btn.addEventListener('click', () => {
      selectedTag = tag;
      renderTags();
    });
    container.appendChild(btn);
  }
}

function updateCompareLinks(titleText) {
  const q = encodeURIComponent((titleText || '').trim() || 'san pham');
  const histEl = document.getElementById('cmp-history');
  if (histEl && activeUrl) {
    histEl.href = `https://muathongminh.vn/search?q=${encodeURIComponent(activeUrl)}`;
  }
  document.getElementById('cmp-shopee').href = `https://shopee.vn/search?keyword=${q}`;
  document.getElementById('cmp-lazada').href = `https://www.lazada.vn/catalog/?q=${q}`;
  document.getElementById('cmp-tiki').href = `https://tiki.vn/search?q=${q}`;
  document.getElementById('cmp-google').href = `https://www.google.com/search?tbm=shop&q=${q}`;
}

function applyMatchToUi(data, extracted) {
  const platformBadge = document.getElementById('platform-badge');
  const platKey = data?.platform || extracted?.platform || 'other';
  platformBadge.textContent = PLATFORM_NAMES[platKey] || 'Website ngoài';

  const titleEl = document.getElementById('field-title');
  const priceEl = document.getElementById('field-price');
  const targetEl = document.getElementById('field-target');
  const actionBtn = document.getElementById('btn-primary-action');

  matchedItem = data?.item || null;
  currentVoucher = data?.bestVoucher || null;

  if (matchedItem) {
    if (!titleEl.value.trim()) titleEl.value = matchedItem.name;
    if (!priceEl.value.trim()) priceEl.value = String(extracted?.priceVnd || matchedItem.currentPriceVnd);
    if (matchedItem.targetPriceVnd) targetEl.value = String(matchedItem.targetPriceVnd);
    selectedTag = matchedItem.categoryTag || selectedTag;
    renderTags();

    const sigBadge = document.getElementById('signal-badge');
    const sigStyle = SIGNAL_STYLES[matchedItem.signal] || SIGNAL_STYLES.STABLE;
    sigBadge.textContent = sigStyle.label;
    sigBadge.style.background = sigStyle.bg;
    sigBadge.style.color = sigStyle.color;
    sigBadge.classList.remove('hidden');

    const reasonEl = document.getElementById('signal-reason');
    reasonEl.textContent = matchedItem.signalReason;
    reasonEl.style.color = sigStyle.color;
    reasonEl.classList.remove('hidden');

    if (matchedItem.history && matchedItem.history.length >= 2) {
      document.getElementById('chart-svg').innerHTML = buildPopupSvg(
        matchedItem.history,
        matchedItem.targetPriceVnd
      );
      document.getElementById('stat-now').textContent = formatVnd(matchedItem.currentPriceVnd);
      document.getElementById('stat-low').textContent = formatVnd(matchedItem.lowestPriceVnd);
      document.getElementById('stat-avg').textContent = formatVnd(matchedItem.averagePriceVnd);
      document.getElementById('chart-wrap').classList.remove('hidden');
    }

    actionBtn.textContent = '🔄 Cập nhật giá mới ngay';
  } else {
    const suggested = extracted?.title || data?.suggestedName || '';
    if (!titleEl.value.trim() && suggested) titleEl.value = suggested;
    if (!priceEl.value.trim() && extracted?.priceVnd) priceEl.value = String(extracted.priceVnd);
    actionBtn.textContent = '📌 Ghim vào Deal Radar';
  }

  const voucherBox = document.getElementById('voucher-box');
  if (currentVoucher) {
    document.getElementById('voucher-title').textContent = `🎟️ ${currentVoucher.code} (-${currentVoucher.discountPercent}%)`;
    document.getElementById('voucher-sub').textContent = `Ước tính còn ${formatVnd(currentVoucher.estimatedFinalPriceVnd)}`;
    voucherBox.classList.remove('hidden');
  } else {
    voucherBox.classList.add('hidden');
  }

  updateCompareLinks(titleEl.value);
}

async function initPopup() {
  renderTags();

  const cfgRes = await chrome.runtime.sendMessage({ type: 'GET_CONFIG' });
  if (cfgRes?.ok) {
    document.getElementById('cfg-primary').value = cfgRes.data.primaryUrl;
    document.getElementById('cfg-backup').value = cfgRes.data.backupUrl;
    document.getElementById('cfg-passive').checked = cfgRes.data.autoPassiveSync;
  }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeUrl = tab?.url || '';

  if (!activeUrl.startsWith('http://') && !activeUrl.startsWith('https://')) {
    showBanner('warn', 'Hãy mở một trang sản phẩm bất kỳ (Shopee, Lazada, TikTok, Tiki hoặc web bán hàng) rồi bấm icon Deal Radar.');
    document.getElementById('btn-primary-action').disabled = true;
    return;
  }

  let extracted = { url: activeUrl, title: tab?.title || '', priceVnd: null, platform: 'other' };
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['domExtractor.js'],
    });
    const execRes = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => (typeof window.__dealRadarExtractPageProduct === 'function' ? window.__dealRadarExtractPageProduct() : null),
    });
    if (execRes?.[0]?.result) {
      extracted = execRes[0].result;
    }
  } catch {
    // Pages like Chrome Web Store block scripting; fallback cleanly to URL + tab title
  }

  if (extracted.title) {
    document.getElementById('field-title').value = extracted.title;
  }
  if (extracted.priceVnd) {
    document.getElementById('field-price').value = String(extracted.priceVnd);
  }
  updateCompareLinks(extracted.title);

  const matchRes = await chrome.runtime.sendMessage({
    type: 'MATCH_PRODUCT',
    payload: {
      productUrl: activeUrl,
      priceVnd: extracted.priceVnd || undefined,
    },
  });

  if (matchRes?.ok) {
    applyMatchToUi(matchRes.data, extracted);
    if (matchRes.data?.matched && extracted.priceVnd) {
      showBanner('ok', 'Đã đồng bộ giá trực tiếp từ trình duyệt về Watchlist.');
    } else if (!extracted.priceVnd && !matchRes.data?.matched) {
      showBanner('warn', 'Trang này chưa lộ giá tự động — bạn gõ Giá hiện tại (VNĐ) bên dưới rồi bấm Ghim.');
    }
  } else {
    showBanner('err', matchRes?.error || 'Không kết nối được Deal Radar Cloud.');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  void initPopup();

  document.getElementById('field-title').addEventListener('input', (e) => {
    updateCompareLinks(e.target.value);
  });

  document.getElementById('btn-toggle-settings').addEventListener('click', () => {
    document.getElementById('settings-panel').classList.toggle('hidden');
  });

  document.getElementById('btn-save-settings').addEventListener('click', async () => {
    const primaryUrl = document.getElementById('cfg-primary').value.trim();
    const backupUrl = document.getElementById('cfg-backup').value.trim();
    const autoPassiveSync = document.getElementById('cfg-passive').checked;
    const res = await chrome.runtime.sendMessage({
      type: 'SAVE_CONFIG',
      payload: { primaryUrl, backupUrl, autoPassiveSync },
    });
    if (res?.ok) {
      showBanner('ok', 'Đã lưu cấu hình Cloud & chế độ đồng bộ.');
      document.getElementById('settings-panel').classList.add('hidden');
    }
  });

  document.getElementById('btn-copy-voucher').addEventListener('click', async () => {
    if (!currentVoucher?.code) return;
    try {
      await navigator.clipboard.writeText(currentVoucher.code);
      document.getElementById('btn-copy-voucher').textContent = 'Đã copy!';
    } catch {
      // Ignore clipboard failure
    }
  });

  document.getElementById('btn-primary-action').addEventListener('click', async () => {
    const titleVal = document.getElementById('field-title').value.trim();
    const priceVal = parseVnd(document.getElementById('field-price').value);
    const targetVal = parseVnd(document.getElementById('field-target').value);

    if (!priceVal) {
      showBanner('warn', 'Vui lòng nhập Giá hiện tại hợp lệ (từ 1.000đ trở lên).');
      return;
    }

    const btn = document.getElementById('btn-primary-action');
    btn.disabled = true;
    try {
      if (matchedItem) {
        const res = await chrome.runtime.sendMessage({
          type: 'RECORD_PRICE',
          payload: { id: matchedItem.id, priceVnd: priceVal },
        });
        if (res?.ok && res.data?.item) {
          applyMatchToUi({ item: res.data.item, platform: res.data.item.platform, bestVoucher: res.data.item.bestVoucher }, null);
          showBanner('ok', `Đã cập nhật mốc giá ${formatVnd(priceVal)} lên Cloud!`);
        } else {
          showBanner('err', res?.error || 'Cập nhật thất bại.');
        }
      } else {
        const res = await chrome.runtime.sendMessage({
          type: 'SAVE_PRODUCT',
          payload: {
            productUrl: activeUrl,
            name: titleVal || undefined,
            currentPriceVnd: priceVal,
            targetPriceVnd: targetVal,
            categoryTag: selectedTag,
          },
        });
        if (res?.ok && res.data?.item) {
          applyMatchToUi({ item: res.data.item, platform: res.data.item.platform, bestVoucher: res.data.item.bestVoucher }, null);
          showBanner('ok', `Đã ghim "${res.data.item.name}" (${formatVnd(priceVal)}) vào Deal Radar!`);
        } else {
          showBanner('err', res?.error || 'Không thể ghim sản phẩm.');
        }
      }
    } finally {
      btn.disabled = false;
    }
  });
});
