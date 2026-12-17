(function () {
  if (typeof window.__dealRadarExtractPageProduct === 'function') {
    return;
  }

  function parseVnd(raw) {
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) return null;
      const r = Math.round(raw);
      return r >= 1000 && r <= 500000000000 ? r : null;
    }
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    // Handle price ranges like "430.000₫ - 590.000₫" by taking the lower/first bound
    const firstPart = trimmed.split(/\s*[-–~]\s*/)[0] || trimmed;
    const cleaned = firstPart.replace(/([.,]0{1,2})\s*(?:₫|đ|vnđ|vnd|d)?$/i, '');
    const m = cleaned.match(/[\d.,]+/);
    if (!m) return null;
    const digits = m[0].replace(/[^\d]/g, '');
    if (!digits) return null;
    const n = Number(digits);
    return Number.isFinite(n) && n >= 1000 && n <= 500000000000 ? Math.round(n) : null;
  }

  function detectPlatform(urlStr) {
    try {
      const host = new URL(urlStr).hostname.toLowerCase();
      if (host === 'tiki.vn' || host.endsWith('.tiki.vn')) return 'tiki';
      if (host === 'shopee.vn' || host.endsWith('.shopee.vn')) return 'shopee';
      if (host === 'lazada.vn' || host.endsWith('.lazada.vn')) return 'lazada';
      if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) return 'tiktok';
    } catch {
      // Fallback
    }
    return 'other';
  }

  function readJsonLdProduct() {
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const s of scripts) {
      try {
        const parsed = JSON.parse(s.textContent || '');
        const stack = Array.isArray(parsed) ? [...parsed] : [parsed];
        while (stack.length > 0) {
          const node = stack.shift();
          if (!node || typeof node !== 'object') continue;
          if (Array.isArray(node['@graph'])) {
            stack.push(...node['@graph']);
          }
          const t = node['@type'];
          const isProd =
            t === 'Product' ||
            (Array.isArray(t) && t.some((x) => String(x).toLowerCase() === 'product'));
          if (isProd) {
            const offers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
            const priceVnd = offers ? parseVnd(offers.price ?? offers.lowPrice) : null;
            const title = typeof node.name === 'string' ? node.name.trim() : null;
            if (title || priceVnd) {
              return { title, priceVnd };
            }
          }
        }
      } catch {
        // Ignore malformed JSON-LD
      }
    }
    return { title: null, priceVnd: null };
  }

  function firstText(selectors) {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) {
        const content = el.getAttribute?.('content') || el.textContent || '';
        const clean = content.replace(/\s+/g, ' ').trim();
        if (clean.length >= 2) return clean;
      }
    }
    return null;
  }

  function firstPriceFromSelectors(selectors) {
    for (const sel of selectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        const attrVal = el.getAttribute?.('content');
        const txt = attrVal || el.textContent || '';
        const val = parseVnd(txt);
        if (val !== null) return val;
      }
    }
    return null;
  }

  function isRedOrPrimaryColor(colorStr) {
    const m = String(colorStr || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (!m) return false;
    const r = Number(m[1]);
    const g = Number(m[2]);
    return r >= 180 && g <= 110;
  }

  function findProminentCurrencyPrice() {
    const scope = document.querySelector('main') || document.body;
    if (!scope) return null;

    const candidates = scope.querySelectorAll('div, span, p, strong, b, h2, h3');
    let bestPrice = null;
    let bestScore = -9999;
    let scanned = 0;

    for (const el of candidates) {
      if (scanned > 1600) break;
      scanned += 1;

      if (el.children && el.children.length > 3) continue;
      if (el.closest?.('#dealradar-companion-host, del, s, strike')) continue;

      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt.length > 42) continue;
      if (!/(?:₫|đ|vnđ|vnd)/i.test(txt)) continue;
      if (/(giảm|tối thiểu|hoàn|xu\b|miễn phí|mua\s+\d|k\s*₫|kđ|\d+k\b)/i.test(txt)) continue;

      const parsed = parseVnd(txt);
      if (parsed === null) continue;

      const rect = el.getBoundingClientRect?.();
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      if (rect.top < 0 || rect.top > 1500) continue;

      const style = window.getComputedStyle?.(el);
      if (style) {
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          continue;
        }
        const deco = `${style.textDecorationLine || ''} ${style.textDecoration || ''}`;
        if (deco.includes('line-through')) continue;
      }

      const fontSize = Number.parseFloat(style?.fontSize || '14') || 14;
      const rawWeight = style?.fontWeight || '400';
      const fontWeight = rawWeight === 'bold' ? 700 : Number(rawWeight) || 400;

      const score =
        fontSize * 3 +
        (fontWeight >= 600 ? 15 : 0) +
        (rect.top < 700 ? 15 : 0) +
        (isRedOrPrimaryColor(style?.color) ? 10 : 0) +
        (el.children.length === 0 ? 4 : 0) -
        (txt.length > 22 ? 15 : 0);

      if (score > bestScore) {
        bestScore = score;
        bestPrice = parsed;
      }
    }

    return bestPrice;
  }

  window.__dealRadarExtractPageProduct = function () {
    const url = window.location.href;
    const platform = detectPlatform(url);
    const ld = readJsonLdProduct();

    const metaPrice = firstPriceFromSelectors([
      'meta[property="product:price:amount"]',
      'meta[property="og:price:amount"]',
      '[itemprop="price"]',
    ]);
    const metaTitle = firstText([
      'meta[property="og:title"]',
      'meta[name="twitter:title"]',
    ]);

    let domTitle = null;
    let domPrice = null;

    if (platform === 'shopee') {
      domTitle = firstText(['[data-sqe="name"]', '.WBVL_7', '._44qnta span', 'h1']);
      domPrice =
        firstPriceFromSelectors(['.IZPeCO', '.pqTWkA', '.G27FPf']) ??
        findProminentCurrencyPrice();
    } else if (platform === 'lazada') {
      domTitle = firstText(['h1.pdp-mod-product-badge-title', 'h1']);
      domPrice =
        firstPriceFromSelectors([
          '.pdp-price_type_normal',
          '.pdp-price',
          '.pdp-product-price .notranslate',
        ]) ?? findProminentCurrencyPrice();
    } else if (platform === 'tiki') {
      domTitle = firstText(['h1[data-view-id="pdp_product_name"]', 'h1']);
      domPrice =
        firstPriceFromSelectors([
          '.product-price__current-price',
          '[data-view-id="pdp_price"]',
        ]) ?? findProminentCurrencyPrice();
    } else if (platform === 'tiktok') {
      domTitle = firstText(['[data-e2e="pdp-title"]', 'h1']);
      domPrice =
        firstPriceFromSelectors(['[data-e2e="pdp-price"]']) ??
        findProminentCurrencyPrice();
    } else {
      domTitle = firstText(['h1', '.product-title', '.product-name']);
      domPrice =
        firstPriceFromSelectors([
          '.special-price .price',
          '.product-info-price .price',
          '.box-info-product .price',
          '.current-price',
          '.product-price',
        ]) ?? findProminentCurrencyPrice();
    }

    const title = (ld.title || domTitle || metaTitle || document.title || '').slice(0, 200);
    const priceVnd = ld.priceVnd ?? metaPrice ?? domPrice ?? findProminentCurrencyPrice();

    const looksLikePdpUrl =
      /-i\.\d+\.\d+/i.test(url) ||
      /-p\d+\.html/i.test(url) ||
      /-i\d+(?:-s\d+)?\.html/i.test(url) ||
      /\/product\/\d+/i.test(url) ||
      Boolean(ld.priceVnd || metaPrice);

    const isProductPage = looksLikePdpUrl || (Boolean(domTitle) && Boolean(priceVnd));

    return {
      url,
      platform,
      title,
      priceVnd,
      isProductPage,
    };
  };
})();
