'use strict';
// Lens scan engine: opens a page in headless Chrome, runs axe-core (WCAG 2.0/2.1/2.2 A and AA rules),
// adds Lens's own checks (keyboard, focus, reflow, mouse-only controls, link text, captcha...) and builds a report.
const fs = require('fs');
const WCAG = require('./wcag');
const KB = require('./kb');
const { isBlockedHostLiteral } = require('./urlguard');

const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
const AXE_VERSION = require('axe-core/package.json').version;

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const IMPACT_W = { critical: 4, serious: 3, moderate: 2, minor: 1 };
const SEV_RANK = { critical: 0, serious: 1, moderate: 2, minor: 3 };
const PRINCIPLES = { 1: 'Perceivable', 2: 'Operable', 3: 'Understandable', 4: 'Robust' };
const CAT_PRINCIPLE = {
  'cat.text-alternatives': 'Perceivable', 'cat.color': 'Perceivable', 'cat.time-and-media': 'Perceivable',
  'cat.sensory-and-visual-cues': 'Perceivable', 'cat.tables': 'Perceivable', 'cat.semantics': 'Perceivable',
  'cat.structure': 'Perceivable', 'cat.keyboard': 'Operable', 'cat.forms': 'Understandable',
  'cat.language': 'Understandable', 'cat.name-role-value': 'Robust', 'cat.aria': 'Robust', 'cat.parsing': 'Robust'
};
const MAX_NODES = 6;
const CLIP_H = 3000;

class ScanError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

/* ------------------------------------------------------------------ browser */
let browserPromise = null;
function launchArgs() {
  const args = ['--disable-gpu', '--disable-dev-shm-usage', '--hide-scrollbars', '--mute-audio'];
  if (process.env.NO_SANDBOX === '1' || (process.getuid && process.getuid() === 0)) args.push('--no-sandbox');
  return args;
}
async function launchBrowser() {
  if (process.env.VERCEL) {
    const chromium = require('@sparticuz/chromium');
    const puppeteerCore = require('puppeteer-core');
    return puppeteerCore.launch({
      args: chromium.args,
      defaultViewport: chromium.defaultViewport,
      executablePath: await chromium.executablePath(),
      headless: chromium.headless
    });
  }
  return require('puppeteer').launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined, args: launchArgs() });
}
async function getBrowser() {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    if (b && b.connected) return b;
    browserPromise = null;
  }
  browserPromise = launchBrowser()
    .catch((err) => {
      browserPromise = null;
      throw new ScanError('no_browser', 'Chrome could not be started on the server. Install Chrome, or set CHROME_PATH to its location. (' + String(err.message).split('\n')[0] + ')');
    });
  return browserPromise;
}
async function closeBrowser() {
  if (!browserPromise) return;
  const b = await browserPromise.catch(() => null);
  browserPromise = null;
  if (b) await b.close().catch(() => {});
}

/* --------------------------------------------------- code that runs in the page */
function installHelpers() {
  const L = (window.__lens = {});
  L.cssPath = function (el) {
    if (el.id && document.querySelectorAll('#' + CSS.escape(el.id)).length === 1) return '#' + CSS.escape(el.id);
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && n !== document.documentElement) {
      if (n.id && document.querySelectorAll('#' + CSS.escape(n.id)).length === 1) { parts.unshift('#' + CSS.escape(n.id)); break; }
      let p = n.localName;
      const sibs = n.parentElement ? Array.from(n.parentElement.children).filter((c) => c.localName === n.localName) : [];
      if (sibs.length > 1) p += ':nth-of-type(' + (sibs.indexOf(n) + 1) + ')';
      parts.unshift(p);
      n = n.parentElement;
    }
    return parts.join(' > ');
  };
  L.snippet = function (el) {
    const h = el.outerHTML || '';
    return h.length > 220 ? h.slice(0, 220) + '…' : h;
  };
  L.info = (el) => ({ selector: L.cssPath(el), html: L.snippet(el) });
  L.visible = function (el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  L.checks = function () {
    const out = {};
    const all = Array.from(document.body ? document.body.querySelectorAll('*') : []);

    // 1. Elements that react to a mouse click but cannot take keyboard focus
    const skipTags = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY', 'OPTION', 'LABEL', 'DETAILS', 'VIDEO', 'AUDIO', 'IFRAME', 'EMBED', 'OBJECT', 'SCRIPT', 'STYLE', 'HTML', 'BODY', 'AREA', 'MAP']);
    const mouse = [];
    for (const el of all) {
      if (mouse.length > 60) break;
      if (skipTags.has(el.tagName)) continue;
      const hasHandler = el.hasAttribute('onclick') || el.hasAttribute('onmousedown') || el.hasAttribute('onmouseup');
      const cs = getComputedStyle(el);
      if (cs.cursor !== 'pointer' && !hasHandler) continue;
      if (el.tabIndex >= 0) continue;
      if (el.closest('a[href],button,summary,label,select,[role=button],[role=link],[tabindex]:not([tabindex="-1"])')) continue;
      if (el.querySelector('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])')) continue;
      if (!hasHandler && el.parentElement && getComputedStyle(el.parentElement).cursor === 'pointer') continue;
      if (!L.visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 8 || r.height < 8) continue;
      mouse.push(el);
    }
    out.mouseOnly = { count: mouse.length, nodes: mouse.slice(0, 8).map(L.info) };

    // 2. Vague link text
    const generic = /^(click here|click|here|more|read more|learn more|know more|details|view|view more|view details|link|read|download|इस लिंक|यहाँ क्लिक करें|यहां क्लिक करें|और जानें|अधिक|ಇಲ್ಲಿ ಕ್ಲಿಕ್ ಮಾಡಿ|ಇನ್ನಷ್ಟು)$/i;
    const gl = Array.from(document.querySelectorAll('a[href]')).filter((a) => {
      if (a.getAttribute('aria-label') || a.getAttribute('aria-labelledby')) return false;
      const t = (a.innerText || '').trim().replace(/[.»›>…:]+$/g, '').trim();
      return t && generic.test(t) && L.visible(a);
    });
    out.genericLinks = { count: gl.length, nodes: gl.slice(0, 8).map(L.info) };

    // 3. Very small text
    const tw = document.createTreeWalker(document.body || document, NodeFilter.SHOW_TEXT);
    const small = new Set();
    let seen = 0;
    while (tw.nextNode() && seen < 4000) {
      seen++;
      const t = tw.currentNode;
      if (!t.nodeValue || t.nodeValue.trim().length < 3) continue;
      const p = t.parentElement;
      if (!p || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(p.tagName)) continue;
      const fs = parseFloat(getComputedStyle(p).fontSize);
      if (fs && fs < 12 && L.visible(p)) small.add(p);
    }
    out.smallText = { count: small.size, nodes: Array.from(small).slice(0, 8).map(L.info) };

    // 4. Layout tables
    const lt = Array.from(document.querySelectorAll('table')).filter((t) =>
      !/^(presentation|none)$/.test(t.getAttribute('role') || '') && !t.querySelector('th, caption') && (t.querySelector('table') || t.parentElement.closest('table')));
    out.layoutTables = { count: lt.length, nodes: lt.slice(0, 6).map(L.info) };

    // 5. Captcha
    const cap = Array.from(document.querySelectorAll('img[src*="captcha" i], img[alt*="captcha" i], img[id*="captcha" i], [class*="captcha" i], [id*="captcha" i], input[name*="captcha" i], iframe[src*="recaptcha" i], .g-recaptcha, [data-sitekey]')).filter((e) => L.visible(e));
    out.captcha = { count: cap.length, nodes: cap.slice(0, 4).map(L.info) };

    // 6. Auto-moving content (CSS animations that never stop, marquee)
    const moving = [];
    try {
      for (const a of document.getAnimations()) {
        const tm = a.effect && a.effect.getTiming ? a.effect.getTiming() : null;
        const el = a.effect && a.effect.target;
        if (!tm || !el || tm.iterations !== Infinity || !L.visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width * r.height < 2500) continue; // small spinners
        if (!moving.includes(el)) moving.push(el);
      }
    } catch (e) { /* older engines */ }
    document.querySelectorAll('marquee, blink').forEach((el) => { if (!moving.includes(el)) moving.push(el); });
    out.moving = { count: moving.length, nodes: moving.slice(0, 4).map(L.info) };

    // 7. Document downloads
    const docs = Array.from(document.querySelectorAll('a[href]')).filter((a) => /\.(pdf|docx?|xlsx?|pptx?)(\?|#|$)/i.test(a.getAttribute('href') || ''));
    out.docs = { count: docs.length, pdf: docs.filter((a) => /\.pdf(\?|#|$)/i.test(a.getAttribute('href'))).length, nodes: docs.slice(0, 4).map(L.info) };
    return out;
  };

  L.focusProbe = function () {
    const el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return null;
    if (el === L.last) { L.same = (L.same || 0) + 1; return { same: L.same }; }
    L.same = 0; L.last = el;
    L.seen = L.seen || new WeakSet();
    if (L.seen.has(el)) return { repeat: true };
    L.seen.add(el);
    const sig = () => {
      const c = getComputedStyle(el);
      return [c.outlineStyle, c.outlineWidth, c.outlineColor, c.boxShadow, c.borderTopColor, c.borderTopWidth, c.borderBottomColor,
        c.borderBottomWidth, c.borderLeftColor, c.borderRightColor, c.backgroundColor, c.color, c.textDecorationLine, c.transform].join('|');
    };
    const cs = getComputedStyle(el);
    const transparent = /rgba\(\s*\d+,\s*\d+,\s*\d+,\s*0\s*\)/.test(cs.outlineColor);
    let indicator = cs.outlineStyle === 'auto' || (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0 && !transparent);
    if (!indicator) {
      const s1 = sig();
      el.blur();
      const s0 = sig();
      indicator = s1 !== s0;
      el.focus({ preventScroll: true });
    }
    const text = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('alt') || '').trim().slice(0, 40);
    return { indicator, tag: el.localName, text, href: el.getAttribute('href') || '', visible: L.visible(el), info: L.info(el) };
  };

  L.focusables = function () {
    return Array.from(document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[tabindex]:not([tabindex="-1"])'))
      .filter((e) => !e.disabled && L.visible(e)).length;
  };

  L.reflow = function () {
    const de = document.documentElement;
    const over = de.scrollWidth > de.clientWidth + 2;
    const off = [];
    if (over) {
      const limit = de.clientWidth + 2;
      for (const el of document.body.querySelectorAll('*')) {
        if (off.length >= 40) break;
        if (!L.visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.right > limit && r.width > 60) off.push({ el, w: r.width });
      }
      off.sort((a, b) => b.w - a.w);
    }
    return { over, scrollWidth: de.scrollWidth, clientWidth: de.clientWidth, nodes: off.slice(0, 4).map((o) => L.info(o.el)) };
  };

  L.gov = function () {
    const text = Array.from(document.querySelectorAll('a, button, [role=button], label, option, summary'))
      .map((e) => (e.innerText || e.getAttribute('aria-label') || e.getAttribute('title') || e.value || '').trim().toLowerCase())
      .filter((t) => t && t.length < 90);
    const has = (rx) => text.some((t) => rx.test(t));
    const body = (document.body && document.body.innerText || '').toLowerCase();
    const langs = ['english', 'हिन्दी', 'हिंदी', 'ಕನ್ನಡ', 'தமிழ்', 'తెలుగు', 'मराठी', 'বাংলা', 'ગુજરાતી', 'മലയാളം', 'ଓଡ଼ିଆ', 'ਪੰਜਾਬੀ'];
    const langCount = langs.filter((l) => text.some((t) => t.includes(l))).length;
    const skip = Array.from(document.querySelectorAll('a[href^="#"]')).slice(0, 8).some((a) => /skip|jump to|main content|मुख्य सामग्री|ಮುಖ್ಯ/i.test(a.innerText || a.getAttribute('aria-label') || ''));
    return [
      { id: 'skip', label: 'Skip to main content link', found: skip, hint: 'Lets keyboard users jump past the menu.' },
      { id: 'statement', label: 'Accessibility statement or screen reader help page', found: has(/accessibility|screen reader|assistive|सुगम्यता|ಪ್ರವೇಶ/), hint: 'Explains support, known gaps and how to report a problem.' },
      { id: 'textsize', label: 'Text size controls', found: has(/^(a\s?[+\-−–]|[+\-−–]\s?a|a)$/) || has(/text size|font size|increase text|decrease text|अक्षर|ಅಕ್ಷರ/), hint: 'Quick A- A A+ controls are common on Indian government portals.' },
      { id: 'language', label: 'Language options', found: langCount >= 2 || !!document.querySelector('select[name*="lang" i], [hreflang]'), hint: 'Offer the regional language and English.' },
      { id: 'search', label: 'Site search', found: !!document.querySelector('input[type=search], [role=search], input[name*="search" i], input[placeholder*="search" i]'), hint: 'Helps people who cannot browse deep menus.' },
      { id: 'sitemap', label: 'Sitemap link', found: has(/site\s?map/), hint: 'A single page that lists every section.' },
      { id: 'contact', label: 'Contact, feedback or helpline link', found: has(/contact|feedback|helpline|help desk|grievance|संपर्क|ಸಂಪರ್ಕ/), hint: 'A visible way to ask for help or report a barrier.' },
      { id: 'policy', label: 'Privacy, terms or disclaimer link', found: has(/privacy|terms|disclaimer|copyright|hyperlinking/), hint: 'Standard policy pages expected on public sites.' },
      { id: 'updated', label: '"Last updated" date', found: /last (updated|reviewed|modified)|updated on|page last/.test(body), hint: 'Shows when the content was last checked.' }
    ];
  };

  L.boxes = function (list) {
    const out = [];
    for (const item of list) {
      try {
        const el = document.querySelector(item.selector);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) continue;
        out.push({ n: item.n, x: Math.round(r.left + window.scrollX), y: Math.round(r.top + window.scrollY), w: Math.round(r.width), h: Math.round(r.height) });
      } catch (e) { /* invalid selector, skip */ }
    }
    return out;
  };

  L.meta = function () {
    const de = document.documentElement;
    return {
      title: (document.title || '').trim(),
      lang: de.getAttribute('lang') || '',
      elements: document.getElementsByTagName('*').length,
      links: document.links.length,
      images: document.images.length,
      forms: document.forms.length,
      inputs: document.querySelectorAll('input:not([type=hidden]),select,textarea').length,
      headings: document.querySelectorAll('h1,h2,h3,h4,h5,h6').length,
      height: Math.max(de.scrollHeight, document.body ? document.body.scrollHeight : 0)
    };
  };
}

/* ----------------------------------------------------------------- helpers */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function withTimeout(promise, ms, code, message) {
  let t;
  return Promise.race([promise, new Promise((_, rej) => { t = setTimeout(() => rej(new ScanError(code, message)), ms); })]).finally(() => clearTimeout(t));
}

function friendlyNavError(err, url) {
  const m = String(err && err.message || err);
  if (/ERR_NAME_NOT_RESOLVED/.test(m)) return new ScanError('dns', 'We could not find that website. Check the spelling of the address.');
  if (/ERR_CONNECTION_REFUSED/.test(m)) return new ScanError('refused', 'The website refused the connection.');
  if (/ERR_CERT|ERR_SSL|SSL_/.test(m)) return new ScanError('tls', 'The website\'s security certificate is not valid, so Lens could not open it safely.');
  if (/ERR_BLOCKED_BY_CLIENT/.test(m)) return new ScanError('blocked', 'Lens only scans public websites.');
  if (/timeout/i.test(m)) return new ScanError('timeout', 'The page took too long to load (over 30 seconds). Try again, or scan a lighter page.');
  if (/ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_EMPTY_RESPONSE|ERR_HTTP2/.test(m)) return new ScanError('reset', 'The website closed the connection. It may block automated tools.');
  if (/ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_TUNNEL/.test(m)) return new ScanError('network', 'The server running Lens cannot reach the internet right now.');
  return new ScanError('nav', 'The page could not be opened (' + m.split('\n')[0].slice(0, 120) + ').');
}

function tagsToSc(tags) {
  return tags.filter((t) => /^wcag\d{3,4}$/.test(t)).map((t) => {
    const d = t.slice(4);
    return d.length === 3 ? `${d[0]}.${d[1]}.${d[2]}` : `${d[0]}.${d[1]}.${d.slice(2)}`;
  });
}
function levelFromTags(tags) {
  if (tags.some((t) => /^wcag(2a|21a)$/.test(t))) return 'A';
  if (tags.some((t) => /^wcag(2aa|21aa|22aa)$/.test(t))) return 'AA';
  return 'Best practice';
}
function scEntry(num) { const w = WCAG[num]; return { num, name: w ? w.name : '', level: w ? w.level : '' }; }
function principleOf(scs, tags) {
  if (scs.length) return PRINCIPLES[scs[0][0]];
  for (const t of tags) if (CAT_PRINCIPLE[t]) return CAT_PRINCIPLE[t];
  return 'Robust';
}

function nodeNote(rule, n) {
  const first = (n.any && n.any[0]) || (n.all && n.all[0]) || (n.none && n.none[0]) || null;
  if (rule === 'color-contrast' && first && first.data && first.data.contrastRatio) {
    const d = first.data;
    return `Contrast ${d.contrastRatio}:1, needs ${d.expectedContrastRatio}:1 (text ${d.fgColor} on ${d.bgColor}${d.fontSize ? ', ' + d.fontSize : ''}).`;
  }
  const msg = first && first.message ? String(first.message) : '';
  return msg.slice(0, 220);
}

/* --------------------------------------------------------- custom issue copy */
const CUSTOM = {
  'lens-reflow': {
    title: 'The page needs sideways scrolling on a phone-sized screen', sc: ['1.4.10'], severity: 'serious',
    who: ['People with low vision', 'People on phones and small screens'],
    why: 'People who zoom to 400% or use a small phone see the same narrow layout. A fixed-width page forces them to scroll in two directions to read each line.',
    fix: 'Use fluid widths (max-width: 100%, flexbox or grid) instead of fixed pixel widths. Let wide tables scroll inside their own container.',
    bad: '#wrapper { width: 980px; }', good: '#wrapper { max-width: 60rem; margin-inline: auto; }'
  },
  'lens-focus-visible': {
    title: 'Keyboard focus is invisible on some controls', sc: ['2.4.7'], severity: 'serious',
    who: ['Keyboard-only users', 'People with low vision', 'People with motor disabilities'],
    why: 'When the focus ring is removed, keyboard users cannot tell where they are on the page. Every link and button looks the same whether it is selected or not.',
    fix: 'Never remove the outline without a replacement. Use :focus-visible with a 3px outline that has at least 3:1 contrast against its background.',
    bad: '*:focus { outline: none; }', good: ':focus-visible { outline: 3px solid #0f2e86; outline-offset: 2px; }'
  },
  'lens-mouse-only': {
    title: 'Clickable items cannot be reached with a keyboard', sc: ['2.1.1'], severity: 'serious',
    who: ['Keyboard-only users', 'Screen reader users', 'Voice control users', 'People with motor disabilities'],
    why: 'Elements that only respond to a mouse click cannot be reached with Tab, and screen readers do not know they are controls. These were found from click handlers and a pointer cursor, so confirm each one by hand.',
    fix: 'Use a real <button> or <a href>. If you must use another element, add role="button", tabindex="0" and key handlers for Enter and Space.',
    bad: '<div class="btn" onclick="submitForm()">Submit</div>', good: '<button type="submit">Submit application</button>'
  },
  'lens-generic-links': {
    title: 'Links say "click here" or "read more"', sc: ['2.4.4'], severity: 'moderate',
    who: ['Screen reader users', 'Voice control users', 'People with cognitive or learning disabilities'],
    why: 'Screen reader users often pull up a list of all links on a page. A list made of "click here" says nothing about where each one goes.',
    fix: 'Write link text that makes sense on its own, such as the name of the page or document it opens.',
    bad: 'For fee details, <a href="/fees">click here</a>.', good: 'Read the <a href="/fees">fee details</a>.'
  },
  'lens-small-text': {
    title: 'Very small text (under 12 pixels)', sc: [], severity: 'moderate', level: 'Best practice',
    who: ['People with low vision', 'Older adults'],
    why: 'Text under 12px is hard to read, and fixed pixel sizes can stop the text from scaling with browser settings.',
    fix: 'Use at least 16px (1rem) for body text and size text in rem units so it scales.',
    bad: 'body { font-size: 11px; }', good: 'body { font-size: 1rem; }'
  },
  'lens-layout-table': {
    title: 'Tables are used to lay out the page', sc: ['1.3.1'], severity: 'moderate',
    who: ['Screen reader users', 'People on phones and small screens'],
    why: 'A screen reader announces layout tables cell by cell as if they were data. They also cannot reflow on a small screen.',
    fix: 'Use CSS grid or flexbox for layout and keep <table> for real data with header cells.',
    bad: '<table><tr><td>Menu</td><td>Content</td></tr></table>', good: '<div class="layout"><nav>…</nav><main>…</main></div>'
  }
};

/* ------------------------------------------------------------------- scoring */
function scoreFrom(issues, passedRules) {
  const scoring = issues.filter((i) => i.level !== 'Best practice');
  const passW = 2 * passedRules;
  let failW = 0;
  for (const i of scoring) failW += IMPACT_W[i.severity] * (1 + Math.min(1, Math.log10(Math.max(1, i.nodesCount))));
  let score = passW + failW ? Math.round((100 * passW) / (passW + failW)) : 100;
  if (scoring.some((i) => i.severity === 'critical')) score = Math.min(score, 79);
  else if (scoring.some((i) => i.severity === 'serious')) score = Math.min(score, 89);
  if (scoring.length && score === 100) score = 99;
  return score;
}
function grade(score) {
  if (score >= 90) return { letter: 'A', label: 'Few automatic barriers found', tone: 'good' };
  if (score >= 75) return { letter: 'B', label: 'Some barriers found', tone: 'ok' };
  if (score >= 55) return { letter: 'C', label: 'Many barriers found', tone: 'warn' };
  if (score >= 35) return { letter: 'D', label: 'Serious barriers found', tone: 'bad' };
  return { letter: 'F', label: 'This page blocks many people', tone: 'bad' };
}

/* ---------------------------------------------------------------- main scan */
async function scan(target, opts = {}) {
  const { onStage = () => {}, signal } = opts;
  const allowHosts = target.allowHosts || new Set();
  const started = Date.now();
  const stage = (id, label, pct) => { try { onStage({ id, label, pct }); } catch (e) { /* listener gone */ } };

  stage('open', 'Starting a private browser', 4);
  const browser = await getBrowser();
  const context = await browser.createBrowserContext();
  const closeAll = () => context.close().catch(() => {});
  if (signal) { if (signal.aborted) { await closeAll(); throw new ScanError('aborted', 'Scan cancelled.'); } signal.addEventListener('abort', closeAll, { once: true }); }

  try {
    return await withTimeout((async () => {
      const page = await context.newPage();
      await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
      const ua = (await browser.userAgent()).replace('HeadlessChrome', 'Chrome');
      await page.setUserAgent(ua);
      await page.setRequestInterception(true);
      page.on('request', (req) => {
        try {
          const u = new URL(req.url());
          if (!['http:', 'https:', 'data:', 'blob:', 'about:'].includes(u.protocol)) return req.abort('blockedbyclient');
          if (u.protocol.startsWith('http')) {
            if (req.resourceType() === 'media') return req.abort('blockedbyclient');
            if (!allowHosts.has(u.host.toLowerCase()) && process.env.ALLOW_PRIVATE !== '1' && isBlockedHostLiteral(u.hostname)) return req.abort('blockedbyclient');
          }
          return req.continue();
        } catch (e) { try { req.abort(); } catch (e2) { /* already handled */ } }
      });

      stage('load', 'Loading the page', 12);
      let resp;
      try { resp = await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 30000 }); }
      catch (err) { throw friendlyNavError(err, target.url); }
      await page.waitForNetworkIdle({ idleTime: 700, timeout: 8000 }).catch(() => {});
      const status = resp ? resp.status() : 0;
      const ctype = resp ? String(resp.headers()['content-type'] || '') : '';
      if (status >= 400) {
        const why = status === 403 || status === 401 || status === 429
          ? 'It may block automated tools, or need a sign-in. Try another page of the site, or run Lens from your own network.'
          : status === 404 ? 'That page does not exist. Check the address.' : 'The site may be down. Try again later.';
        throw new ScanError('http', `The website answered with HTTP ${status}. ${why}`);
      }
      if (ctype && !/html|xml/i.test(ctype)) throw new ScanError('not_html', 'That address is not a web page (it returned ' + ctype.split(';')[0] + '). Lens scans HTML pages. Documents such as PDFs need a separate check.');

      // Scroll once so lazy content loads, then return to top.
      stage('settle', 'Waking up lazy-loaded content', 24);
      await page.evaluate(async () => {
        const h = Math.min(document.documentElement.scrollHeight, 9000);
        for (let y = 0; y < h; y += 700) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 80)); }
        window.scrollTo(0, 0);
      }).catch(() => {});
      await sleep(700);
      await page.evaluate(installHelpers);
      const meta = await page.evaluate(() => window.__lens.meta());

      // ---- axe-core
      stage('axe', 'Running 90+ WCAG 2.2 rules', 36);
      const frames = page.frames().slice(0, 10);
      for (const f of frames) { try { await f.evaluate(axeSource); } catch (e) { /* frame not scriptable */ } }
      const axeResults = await withTimeout(page.evaluate(async (tags) => window.axe.run(document, {
        runOnly: { type: 'tag', values: tags }, resultTypes: ['violations', 'incomplete'], iframes: true, selectors: true
      }), TAGS), 45000, 'axe_timeout', 'The rule engine took too long on this page.');

      // ---- custom checks
      stage('extras', 'Checking links, text, captcha and moving content', 52);
      const custom = await page.evaluate(() => window.__lens.checks());
      const gov = await page.evaluate(() => window.__lens.gov());

      // ---- keyboard
      stage('keyboard', 'Tabbing through the page like a keyboard user', 62);
      const focusables = await page.evaluate(() => window.__lens.focusables());
      await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); window.scrollTo(0, 0); });
      const stops = [];
      let stuck = null;
      for (let i = 0; i < 80; i++) {
        await page.keyboard.press('Tab');
        const p = await page.evaluate(() => window.__lens.focusProbe()).catch(() => null);
        if (!p) break;
        if (p.repeat) break;
        if (p.same) { if (p.same >= 12) { stuck = stops.length ? stops[stops.length - 1] : null; break; } continue; }
        stops.push(p);
      }
      const noRing = stops.filter((s) => !s.indicator && s.visible);
      const firstStop = stops[0] || null;
      const skipFirst = !!(firstStop && firstStop.tag === 'a' && firstStop.href.startsWith('#') && /skip|main|content|jump/i.test(firstStop.text + ' ' + firstStop.href));

      // ---- zoom and reflow
      stage('zoom', 'Squeezing the page to a phone-width screen', 74);
      await page.setViewport({ width: 320, height: 700, deviceScaleFactor: 1 });
      await sleep(400);
      const reflow = await page.evaluate(() => window.__lens.reflow());
      await page.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
      await sleep(300);
      await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); window.scrollTo(0, 0); });

      // ---- build issues
      stage('report', 'Writing the report', 84);
      const issues = [];

      for (const v of axeResults.violations) {
        const kb = KB[v.id] || {};
        const scs = tagsToSc(v.tags);
        const primary = scs.length ? WCAG[scs[0]] : null;
        const level = primary ? primary.level : levelFromTags(v.tags);
        issues.push({
          id: v.id, source: 'axe',
          title: kb.title || v.help,
          summary: v.description,
          sc: scs.map(scEntry), level,
          principle: principleOf(scs, v.tags),
          severity: v.impact || 'moderate',
          nodesCount: v.nodes.length,
          who: kb.who || [],
          why: kb.why || v.description,
          fix: kb.fix || 'Follow the guidance linked below for this rule.',
          bad: kb.bad || '', good: kb.good || '',
          helpUrl: v.helpUrl,
          nodes: v.nodes.slice(0, MAX_NODES).map((n) => ({ selector: Array.isArray(n.target) && n.target.length === 1 && typeof n.target[0] === 'string' ? n.target[0] : (Array.isArray(n.target) ? n.target.flat().join(' ') : ''), nested: !(Array.isArray(n.target) && n.target.length === 1 && typeof n.target[0] === 'string'), html: String(n.html || '').slice(0, 220), note: nodeNote(v.id, n) }))
        });
      }
      const addCustom = (id, count, nodes, extra = {}) => {
        const c = CUSTOM[id];
        const scs = c.sc;
        issues.push({
          id, source: 'lens', title: extra.title || c.title, summary: c.why, sc: scs.map(scEntry),
          level: c.level || (scs.length ? (WCAG[scs[0]] || {}).level || 'A' : 'Best practice'),
          principle: scs.length ? PRINCIPLES[scs[0][0]] : 'Perceivable',
          severity: extra.severity || c.severity, nodesCount: count, who: c.who, why: extra.why || c.why, fix: c.fix, bad: c.bad, good: c.good, helpUrl: '',
          nodes: nodes.slice(0, MAX_NODES).map((n) => ({ selector: n.selector, nested: false, html: n.html, note: n.note || '' }))
        });
      };
      if (reflow.over) addCustom('lens-reflow', reflow.nodes.length || 1, reflow.nodes.map((n) => ({ ...n, note: `Page is ${reflow.scrollWidth}px wide at a 320px screen width.` })), { why: `At a 320px screen width (the same as zooming a desktop browser to 400%) this page is ${reflow.scrollWidth}px wide, so people must scroll sideways to read it. ` + CUSTOM['lens-reflow'].why });
      if (noRing.length) {
        const ratio = noRing.length / Math.max(1, stops.length);
        addCustom('lens-focus-visible', noRing.length, noRing.map((s) => ({ ...s.info, note: `Focus on this ${s.tag}${s.text ? ' "' + s.text + '"' : ''} shows no visible change.` })), {
          title: `Keyboard focus is invisible on ${noRing.length} of ${stops.length} controls tested`,
          severity: ratio >= 0.5 ? 'critical' : ratio >= 0.2 ? 'serious' : 'moderate'
        });
      }
      if (custom.mouseOnly.count) addCustom('lens-mouse-only', custom.mouseOnly.count, custom.mouseOnly.nodes);
      if (custom.genericLinks.count) addCustom('lens-generic-links', custom.genericLinks.count, custom.genericLinks.nodes);
      if (custom.smallText.count >= 5) addCustom('lens-small-text', custom.smallText.count, custom.smallText.nodes);
      if (custom.layoutTables.count) addCustom('lens-layout-table', custom.layoutTables.count, custom.layoutTables.nodes);

      issues.sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || (a.level === 'Best practice') - (b.level === 'Best practice') || b.nodesCount - a.nodesCount);

      // number the listed nodes
      let n = 0;
      const list = [];
      for (const i of issues) for (const node of i.nodes) { node.n = ++n; if (!node.nested && node.selector) list.push({ n: node.n, selector: node.selector }); }

      // ---- manual-review items
      const manual = [];
      const incMap = {
        'color-contrast': ['Text over images or gradients: check contrast by hand', 'The tool could not read the background colour. Check with a contrast tool; text needs 4.5:1 (3:1 if large).', ['1.4.3']],
        'color-contrast-enhanced': null
      };
      for (const inc of axeResults.incomplete.sort((a, b) => b.nodes.length - a.nodes.length).slice(0, 10)) {
        if (!inc.nodes.length) continue;
        const known = incMap[inc.id];
        manual.push({
          id: inc.id, title: known ? known[0] : inc.help, how: known ? known[1] : inc.description + ' The tool could not decide automatically.',
          sc: (known ? known[2] : tagsToSc(inc.tags)).map(scEntry), count: inc.nodes.length, helpUrl: inc.helpUrl,
          nodes: inc.nodes.slice(0, 3).map((nn) => ({ selector: Array.isArray(nn.target) && nn.target.length === 1 ? String(nn.target[0]) : '', html: String(nn.html || '').slice(0, 200) }))
        });
      }
      if (custom.captcha.count) manual.push({ id: 'lens-captcha', title: 'A captcha was found: check there is a non-visual alternative', how: 'Image captchas block blind users and many people with dyslexia. Offer an audio option or another way to prove you are human, and do not require solving puzzles to sign in (WCAG 3.3.8 Accessible Authentication).', sc: ['1.1.1', '3.3.8'].map(scEntry), count: custom.captcha.count, nodes: custom.captcha.nodes });
      if (custom.moving.count) manual.push({ id: 'lens-moving', title: 'Content moves on its own: check it can be paused', how: 'Scrolling notices, carousels and animations that run for more than 5 seconds need a pause, stop or hide control (WCAG 2.2.2).', sc: ['2.2.2'].map(scEntry), count: custom.moving.count, nodes: custom.moving.nodes });
      if (custom.docs.count) manual.push({ id: 'lens-docs', title: `${custom.docs.count} document download${custom.docs.count > 1 ? 's' : ''} found (${custom.docs.pdf} PDF): check they are accessible`, how: 'Lens does not open documents. Check that each PDF is tagged, has a title and language, reads in a logical order, and is not a scan of paper. Offer an HTML version where possible.', sc: [], count: custom.docs.count, nodes: custom.docs.nodes });
      if (stuck) manual.push({ id: 'lens-trap', title: 'Keyboard focus may be stuck', how: 'Tab did not move on after 12 presses, so Lens stopped testing. This can be a keyboard trap (WCAG 2.1.2) or a large embedded frame. Test it by hand.', sc: ['2.1.2'].map(scEntry), count: 1, nodes: stuck && stuck.info ? [stuck.info] : [] });

      // ---- map boxes and screenshot
      stage('map', 'Capturing a screenshot and marking problems', 90);
      const boxes = list.length ? await page.evaluate((l) => window.__lens.boxes(l), list) : [];
      const clipH = Math.max(200, Math.min(meta.height || 900, CLIP_H));
      let screenshot = '';
      try {
        const buf = await page.screenshot({ type: 'jpeg', quality: 68, clip: { x: 0, y: 0, width: 1280, height: clipH }, captureBeyondViewport: true });
        screenshot = 'data:image/jpeg;base64,' + Buffer.from(buf).toString('base64');
      } catch (e) { screenshot = ''; }

      // ---- totals
      const customPassed = [!reflow.over, !noRing.length, !custom.mouseOnly.count, !custom.genericLinks.count].filter(Boolean).length;
      const passedRules = axeResults.passes.length + customPassed;
      const score = scoreFrom(issues, passedRules);
      const wcagIssues = issues.filter((i) => i.level !== 'Best practice');
      const counts = { critical: 0, serious: 0, moderate: 0, minor: 0 };
      wcagIssues.forEach((i) => { counts[i.severity] += 1; });
      const bestPractice = issues.length - wcagIssues.length;
      const principles = {};
      Object.values(PRINCIPLES).forEach((p) => { principles[p] = { issues: 0, elements: 0 }; });
      wcagIssues.forEach((i) => { principles[i.principle].issues += 1; principles[i.principle].elements += i.nodesCount; });
      const finalUrl = page.url();
      const chrome = await browser.version();
      stage('done', 'Done', 100);

      return {
        url: target.url, finalUrl, title: meta.title, lang: meta.lang, status,
        scannedAt: new Date().toISOString(), durationMs: Date.now() - started,
        engine: { axe: AXE_VERSION, chrome, standard: 'WCAG 2.2 Level A and AA' },
        score, grade: grade(score), counts, bestPractice,
        totals: { issues: wcagIssues.length, elements: wcagIssues.reduce((s, i) => s + i.nodesCount, 0), passedRules, manual: manual.length },
        principles, issues, manual, gov,
        page: { elements: meta.elements, links: meta.links, images: meta.images, forms: meta.forms, inputs: meta.inputs, headings: meta.headings, height: meta.height },
        keyboard: { stopsTested: stops.length, focusableControls: focusables, withoutVisibleFocus: noRing.length, skipLinkFirst: skipFirst, capped: stops.length >= 80 },
        reflow: { overflows: reflow.over, scrollWidth: reflow.scrollWidth },
        map: { screenshot, width: 1280, height: clipH, pageHeight: meta.height, boxes }
      };
    })(), 85000, 'timeout', 'The scan took longer than 85 seconds and was stopped.');
  } finally {
    await closeAll();
  }
}

module.exports = { scan, closeBrowser, ScanError, AXE_VERSION };
