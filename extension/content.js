(function () {
  const ROOT_ID = 'dealradar-companion-host';
  let lastUrl = '';
  let expanded = false;
  let latestExtracted = null;
  let latestMatch = null;
  let isBusy = false;
  let retryTimer = null;

  const SIGNAL_MAP = {
    FAKE_SALE_RISK: { label: '🔴 Nguy cơ Sale ảo', bg: '#FEE2E2', color: '#B91C1C' },
    TARGET_REACHED: { label: '🎯 Đạt giá mục tiêu', bg: '#D1FAE5', color: '#047857' },
    ALL_TIME_LOW: { label: '🟢 Đáy lịch sử', bg: '#D1FAE5', color: '#047857' },
    REAL_DROP: { label: '📉 Đang giảm thật', bg: '#ECFDF5', color: '#059669' },
    STABLE: { label: '➖ Giá ổn định', bg: '#F3F4F6', color: '#374151' },
  };

  function formatVnd(v) {
    if (!v || !Number.isFinite(v)) return 'Chưa rõ';
    return `${new Intl.NumberFormat('vi-VN').format(Math.round(v))}đ`;
  }

  function escapeHtml(raw) {
    return String(raw || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function buildSvgChart(history, targetPrice) {
    const pts = [...(history || [])].reverse().slice(-14);
    if (pts.length < 2) {
      return '<div class="dr-muted">Chưa đủ 2 mốc giá để vẽ đường lịch sử.</div>';
    }
    const W = 276;
    const H = 64;
    const padX = 8;
    const padY = 8;
    const prices = pts.map((p) => p.priceVnd);
    const min = Math.min(...prices);
    const max = Math.max(...prices);
    const span = max - min || 1;

    const coords = pts.map((p, idx) => {
      const x = padX + (idx / (pts.length - 1)) * (W - padX * 2);
      const y = H - padY - ((p.priceVnd - min) / span) * (H - padY * 2);
      return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)), price: p.priceVnd };
    });

    const polyline = coords.map((c) => `${c.x},${c.y}`).join(' ');
    const dots = coords
      .map((c, idx) => {
        const fill = idx === coords.length - 1 ? '#EE4D2D' : '#059669';
        return `<circle cx="${c.x}" cy="${c.y}" r="3" fill="${fill}" />`;
      })
      .join('');

    let targetLine = '';
    if (targetPrice && targetPrice >= min && targetPrice <= max) {
      const ty = Number((H - padY - ((targetPrice - min) / span) * (H - padY * 2)).toFixed(1));
      targetLine = `<line x1="${padX}" y1="${ty}" x2="${W - padX}" y2="${ty}" stroke="#059669" stroke-width="1" stroke-dasharray="3 3" />`;
    }

    return `
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="background:#F9FAFB;border-radius:8px;border:1px solid #E5E7EB;display:block;">
        ${targetLine}
        <polyline fill="none" stroke="#EE4D2D" stroke-width="2" points="${polyline}" />
        ${dots}
      </svg>
    `;
  }

  function ensureHost() {
    let host = document.getElementById(ROOT_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = ROOT_ID;
      host.style.position = 'fixed';
      host.style.right = '16px';
      host.style.bottom = '16px';
      host.style.zIndex = '2147483646';
      host.attachShadow({ mode: 'open' });
      document.body.appendChild(host);
    }
    return host;
  }

  function removeHost() {
    const host = document.getElementById(ROOT_ID);
    if (host) host.remove();
  }

  function renderWidget() {
    if (!latestExtracted || !latestExtracted.isProductPage) {
      removeHost();
      return;
    }

    requestAnimationFrame(() => {
      const host = ensureHost();
      const shadow = host.shadowRoot;
      if (!shadow) return;

      const item = latestMatch?.item || null;
      const voucher = latestMatch?.bestVoucher || null;
      const sig = item ? SIGNAL_MAP[item.signal] || SIGNAL_MAP.STABLE : null;

      const pillText = item
        ? `${sig.label} • ${formatVnd(item.currentPriceVnd)}`
        : latestExtracted.priceVnd
          ? `📡 Deal Radar • ${formatVnd(latestExtracted.priceVnd)}`
          : '📡 Deal Radar';

      const pillBg = item && item.signal === 'FAKE_SALE_RISK' ? '#DC2626' : '#111827';

      const styleBlock = `
        <style>
          * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
          .dr-pill { background:${pillBg}; color:#fff; border:none; border-radius:999px; padding:9px 14px; font-size:12px; font-weight:700; cursor:pointer; box-shadow:0 6px 20px rgba(0,0,0,0.22); display:flex; align-items:center; gap:6px; }
          .dr-card { width:310px; background:#fff; border:1px solid #E5E7EB; border-radius:14px; box-shadow:0 12px 32px rgba(0,0,0,0.2); overflow:hidden; color:#111827; font-size:12px; }
          .dr-head { background:#111827; color:#fff; padding:10px 12px; display:flex; justify-content:space-between; align-items:center; }
          .dr-head-title { font-weight:800; font-size:13px; }
          .dr-close { background:transparent; border:none; color:#D1D5DB; font-size:15px; cursor:pointer; padding:2px 6px; }
          .dr-body { padding:12px; display:flex; flex-direction:column; gap:8px; }
          .dr-name { font-weight:700; font-size:12px; line-height:1.35; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
          .dr-badge { display:inline-block; padding:3px 8px; border-radius:999px; font-size:11px; font-weight:700; }
          .dr-stats { display:grid; grid-template-columns:repeat(3, 1fr); gap:6px; background:#F9FAFB; border-radius:8px; padding:7px; text-align:center; }
          .dr-stat-v { font-weight:800; font-size:11px; color:#111827; }
          .dr-stat-l { font-size:10px; color:#6B7280; }
          .dr-voucher { background:#ECFDF5; border:1px dashed #10B981; border-radius:8px; padding:8px; display:flex; justify-content:space-between; align-items:center; gap:6px; }
          .dr-btn { border:none; border-radius:8px; padding:8px 10px; font-size:12px; font-weight:700; cursor:pointer; }
          .dr-btn-primary { background:#EE4D2D; color:#fff; width:100%; }
          .dr-btn-copy { background:#059669; color:#fff; font-size:11px; padding:5px 8px; white-space:nowrap; }
          .dr-input { width:100%; border:1px solid #E5E7EB; border-radius:8px; padding:6px 8px; font-size:12px; color:#111827; background:#F9FAFB; }
          .dr-compare { display:flex; gap:6px; flex-wrap:wrap; }
          .dr-link { font-size:11px; color:#4F46E5; text-decoration:none; background:#EEF2FF; padding:4px 8px; border-radius:999px; font-weight:600; }
          .dr-muted { font-size:11px; color:#6B7280; }
        </style>
      `;

      if (!expanded) {
        shadow.innerHTML = `${styleBlock}<button class="dr-pill" id="dr-expand">${escapeHtml(pillText)}</button>`;
        shadow.getElementById('dr-expand')?.addEventListener('click', () => {
          expanded = true;
          renderWidget();
        });
        return;
      }

      const titleDisplay = item?.name || latestExtracted.title || latestMatch?.suggestedName || 'Sản phẩm đang xem';
      const searchEnc = encodeURIComponent(titleDisplay);
      const historyUrl = `https://muathongminh.vn/search?q=${encodeURIComponent(latestExtracted.url)}`;

      const trackedSection = item
        ? `
          <div><span class="dr-badge" style="background:${sig.bg};color:${sig.color}">${escapeHtml(sig.label)}</span></div>
          <div class="dr-muted">${escapeHtml(item.signalReason)}</div>
          ${buildSvgChart(item.history, item.targetPriceVnd)}
          <div class="dr-stats">
            <div><div class="dr-stat-v">${formatVnd(item.currentPriceVnd)}</div><div class="dr-stat-l">Hiện tại</div></div>
            <div><div class="dr-stat-v" style="color:#059669">${formatVnd(item.lowestPriceVnd)}</div><div class="dr-stat-l">Đáy</div></div>
            <div><div class="dr-stat-v">${formatVnd(item.averagePriceVnd)}</div><div class="dr-stat-l">Trung bình</div></div>
          </div>
        `
        : `
          <div class="dr-muted">Giá đọc trên trang: <strong style="color:#111827">${formatVnd(latestExtracted.priceVnd)}</strong></div>
          <input class="dr-input" id="dr-target-price" type="text" inputmode="numeric" placeholder="Giá mục tiêu muốn báo email (VNĐ, tùy chọn)" />
          <button class="dr-btn dr-btn-primary" id="dr-pin" ${isBusy || !latestExtracted.priceVnd ? 'disabled' : ''}>
            ${isBusy ? 'Đang lưu...' : latestExtracted.priceVnd ? '📌 Ghim theo dõi giá vào Deal Radar' : 'Mở popup trên thanh Chrome để nhập giá'}
          </button>
        `;

      const voucherSection = voucher
        ? `
          <div class="dr-voucher">
            <div>
              <div style="font-weight:800;color:#065F46;font-size:11px;">🎟️ ${escapeHtml(voucher.code)} (-${voucher.discountPercent}%)</div>
              <div style="color:#047857;font-size:11px;">Còn ~<strong>${formatVnd(voucher.estimatedFinalPriceVnd)}</strong></div>
            </div>
            <button class="dr-btn dr-btn-copy" id="dr-copy-voucher">Copy</button>
          </div>
        `
        : '';

      shadow.innerHTML = `
        ${styleBlock}
        <div class="dr-card">
          <div class="dr-head">
            <span class="dr-head-title">📡 Deal Radar Companion</span>
            <button class="dr-close" id="dr-collapse" title="Thu gọn">✕</button>
          </div>
          <div class="dr-body">
            <div class="dr-name">${escapeHtml(titleDisplay)}</div>
            ${trackedSection}
            ${voucherSection}
            <div class="dr-compare">
              <a class="dr-link" target="_blank" rel="noopener" href="${historyUrl}">📊 Lịch sử 6T ↗</a>
              <a class="dr-link" target="_blank" rel="noopener" href="https://shopee.vn/search?keyword=${searchEnc}">Shopee ↗</a>
              <a class="dr-link" target="_blank" rel="noopener" href="https://www.lazada.vn/catalog/?q=${searchEnc}">Lazada ↗</a>
              <a class="dr-link" target="_blank" rel="noopener" href="https://tiki.vn/search?q=${searchEnc}">Tiki ↗</a>
            </div>
          </div>
        </div>
      `;

      shadow.getElementById('dr-collapse')?.addEventListener('click', () => {
        expanded = false;
        renderWidget();
      });

      shadow.getElementById('dr-copy-voucher')?.addEventListener('click', async () => {
        if (!voucher?.code) return;
        try {
          await navigator.clipboard.writeText(voucher.code);
          const btn = shadow.getElementById('dr-copy-voucher');
          if (btn) btn.textContent = 'Đã copy';
        } catch {
          // Ignore clipboard errors
        }
      });

      shadow.getElementById('dr-pin')?.addEventListener('click', async () => {
        if (isBusy || !latestExtracted?.priceVnd) return;
        const targetRaw = shadow.getElementById('dr-target-price')?.value || '';
        const targetDigits = targetRaw.replace(/[^\d]/g, '');
        const parsedTarget = targetDigits ? Number(targetDigits) : null;
        const targetPriceVnd =
          parsedTarget && Number.isFinite(parsedTarget) && parsedTarget >= 1000 ? parsedTarget : null;

        isBusy = true;
        renderWidget();
        try {
          const res = await chrome.runtime.sendMessage({
            type: 'SAVE_PRODUCT',
            payload: {
              productUrl: latestExtracted.url,
              name: titleDisplay,
              currentPriceVnd: latestExtracted.priceVnd,
              targetPriceVnd,
              categoryTag: 'Quan tâm',
            },
          });
          if (res?.ok && res.data?.item) {
            latestMatch = {
              ...(latestMatch || {}),
              matched: true,
              item: res.data.item,
              bestVoucher: res.data.item.bestVoucher || latestMatch?.bestVoucher || null,
            };
          }
        } finally {
          isBusy = false;
          renderWidget();
        }
      });
    });
  }

  async function syncCurrentPage(attempt = 0) {
    if (typeof window.__dealRadarExtractPageProduct !== 'function') return;
    const urlAtStart = window.location.href;
    const extracted = window.__dealRadarExtractPageProduct();
    latestExtracted = extracted;

    if (!extracted.isProductPage) {
      latestMatch = null;
      renderWidget();
      return;
    }

    renderWidget();
    if (!extracted.priceVnd && attempt < 2) {
      const nextDelay = attempt === 0 ? 1400 : 2200;
      retryTimer = setTimeout(() => {
        if (window.location.href === urlAtStart) {
          void syncCurrentPage(attempt + 1);
        }
      }, nextDelay);
    }

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'MATCH_PRODUCT',
        payload: {
          productUrl: extracted.url,
          priceVnd: extracted.priceVnd || undefined,
        },
      });
      if (res?.ok && window.location.href === urlAtStart) {
        latestMatch = res.data;
        renderWidget();
      }
    } catch {
      // Keep basic widget visible even if backend unreachable
    }
  }

  function scheduleCheck(delayMs) {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    retryTimer = setTimeout(() => {
      void syncCurrentPage(0);
    }, delayMs);
  }

  lastUrl = window.location.href;
  scheduleCheck(900);

  setInterval(() => {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
      latestMatch = null;
      scheduleCheck(1200);
    }
  }, 1500);

  window.addEventListener('popstate', () => {
    lastUrl = window.location.href;
    latestMatch = null;
    scheduleCheck(1200);
  });
})();
