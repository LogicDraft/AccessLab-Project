/* Display settings panel: theme, text size, reduced motion, easy reading and (optionally) language.
   Put <div data-prefs></div> on a page. Add data-prefs-lang="en,kn,hi" to show a language group.
   Settings are remembered in this browser only. */
(function () {
  'use strict';
  var KEY = 'accesslab-prefs';
  var root = document.documentElement;
  var SIZES = [85, 100, 115, 130, 150];
  var LANG_NAMES = { en: 'English', kn: 'ಕನ್ನಡ', hi: 'हिन्दी' };

  var T = {
    en: { display: 'Display', panel: 'Display settings', theme: 'Theme', light: 'Light', dark: 'Dark', contrast: 'High contrast', size: 'Text size', smaller: 'Smaller text', larger: 'Larger text', reset: 'Reset', motion: 'Reduce motion', motionHint: 'Stops animation and movement', easy: 'Easy reading', easyHint: 'More space between letters, words and lines', language: 'Language', sizeSaid: 'Text size {n} percent' },
    kn: { display: 'ಪ್ರದರ್ಶನ', panel: 'ಪ್ರದರ್ಶನ ಸೆಟ್ಟಿಂಗ್‌ಗಳು', theme: 'ಥೀಮ್', light: 'ಬೆಳಕು', dark: 'ಗಾಢ', contrast: 'ಹೆಚ್ಚಿನ ಕಾಂಟ್ರಾಸ್ಟ್', size: 'ಅಕ್ಷರ ಗಾತ್ರ', smaller: 'ಚಿಕ್ಕ ಅಕ್ಷರ', larger: 'ದೊಡ್ಡ ಅಕ್ಷರ', reset: 'ಮರುಹೊಂದಿಸಿ', motion: 'ಚಲನೆ ಕಡಿಮೆ ಮಾಡಿ', motionHint: 'ಅನಿಮೇಷನ್ ಮತ್ತು ಚಲನೆ ನಿಲ್ಲಿಸುತ್ತದೆ', easy: 'ಸುಲಭ ಓದು', easyHint: 'ಅಕ್ಷರ, ಪದ ಮತ್ತು ಸಾಲುಗಳ ನಡುವೆ ಹೆಚ್ಚು ಅಂತರ', language: 'ಭಾಷೆ', sizeSaid: 'ಅಕ್ಷರ ಗಾತ್ರ ಶೇಕಡಾ {n}' },
    hi: { display: 'डिस्प्ले', panel: 'डिस्प्ले सेटिंग्स', theme: 'थीम', light: 'हल्का', dark: 'गहरा', contrast: 'उच्च कंट्रास्ट', size: 'अक्षर का आकार', smaller: 'छोटे अक्षर', larger: 'बड़े अक्षर', reset: 'रीसेट', motion: 'गति कम करें', motionHint: 'एनीमेशन और हलचल रोकता है', easy: 'आसान पठन', easyHint: 'अक्षरों, शब्दों और पंक्तियों के बीच अधिक जगह', language: 'भाषा', sizeSaid: 'अक्षर का आकार {n} प्रतिशत' }
  };

  function load() { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; } }
  function save(patch) {
    var s = load(); for (var k in patch) s[k] = patch[k];
    try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* private mode or blocked storage */ }
    return s;
  }
  var state = load();
  function lang() { var l = (root.getAttribute('lang') || 'en').slice(0, 2); return T[l] ? l : 'en'; }

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) { if (k === 'text') n.textContent = attrs[k]; else n.setAttribute(k, attrs[k]); });
    (kids || []).forEach(function (c) { n.appendChild(c); });
    return n;
  }
  var ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2.2"/><circle cx="8" cy="17" r="2.2"/></svg>';

  function init(host) {
    var langs = (host.getAttribute('data-prefs-lang') || '').split(',').filter(Boolean);
    var id = 'prefs-' + Math.random().toString(36).slice(2, 7);
    var btn = el('button', { type: 'button', class: 'btn btn--sm prefs__btn', 'aria-expanded': 'false', 'aria-controls': id + '-panel' });
    btn.innerHTML = ICON + '<span class="prefs__label"></span>';
    var panel = el('div', { class: 'prefs__panel', id: id + '-panel', role: 'group', hidden: '' });
    host.classList.add('prefs');
    host.appendChild(btn); host.appendChild(panel);

    var status = el('p', { class: 'vh', role: 'status' });
    var els = {};

    function build() {
      var t = T[lang()];
      btn.querySelector('.prefs__label').textContent = t.display;
      panel.setAttribute('aria-label', t.panel);
      panel.textContent = '';
      var cur = root.getAttribute('data-theme');

      // Theme
      var fs1 = el('fieldset', {}, [el('legend', { text: t.theme })]);
      var seg = el('div', { class: 'seg' });
      ['light', 'dark', 'contrast'].forEach(function (k) {
        var rid = id + '-theme-' + k;
        var inp = el('input', { type: 'radio', name: id + '-theme', id: rid, value: k });
        if (cur === k) inp.checked = true;
        inp.addEventListener('change', function () { root.setAttribute('data-theme', k); save({ theme: k }); });
        seg.appendChild(inp); seg.appendChild(el('label', { for: rid, text: t[k] }));
      });
      fs1.appendChild(seg); panel.appendChild(fs1);

      // Text size
      var fs2 = el('fieldset', {}, [el('legend', { text: t.size })]);
      var row = el('div', { class: 'size-row' });
      var down = el('button', { type: 'button', class: 'btn btn--sm', 'aria-label': t.smaller, text: 'A−' });
      var out = el('output', { 'aria-live': 'off' });
      var up = el('button', { type: 'button', class: 'btn btn--sm', 'aria-label': t.larger, text: 'A+' });
      var rs = el('button', { type: 'button', class: 'btn btn--sm btn--quiet', text: t.reset });
      function cursize() { return Math.round(parseFloat(root.style.fontSize) || 100); }
      function setSize(p) {
        p = Math.max(SIZES[0], Math.min(SIZES[SIZES.length - 1], p));
        root.style.fontSize = p + '%'; out.textContent = p + '%'; save({ size: p });
        status.textContent = t.sizeSaid.replace('{n}', p);
      }
      function step(dir) { var c = cursize(); var i = SIZES.reduce(function (b, s, k) { return Math.abs(s - c) < Math.abs(SIZES[b] - c) ? k : b; }, 0); setSize(SIZES[Math.max(0, Math.min(SIZES.length - 1, i + dir))]); }
      out.textContent = cursize() + '%';
      down.addEventListener('click', function () { step(-1); });
      up.addEventListener('click', function () { step(1); });
      rs.addEventListener('click', function () { setSize(100); });
      row.appendChild(down); row.appendChild(out); row.appendChild(up); row.appendChild(rs);
      fs2.appendChild(row); panel.appendChild(fs2);

      // Switches
      function sw(key, title, hint, on, apply) {
        var sid = id + '-' + key;
        var cb = el('input', { type: 'checkbox', role: 'switch', class: 'switch', id: sid });
        cb.checked = on;
        cb.addEventListener('change', function () { apply(cb.checked); });
        var lab = el('label', { for: sid, style: 'margin:0;font-weight:400;flex:1' }, [el('span', { class: 't', text: title }), el('span', { class: 'd', text: hint })]);
        return el('div', { class: 'switch-row' }, [lab, cb]);
      }
      panel.appendChild(sw('motion', t.motion, t.motionHint, root.getAttribute('data-motion') === 'reduce', function (on) {
        root.setAttribute('data-motion', on ? 'reduce' : 'full'); save({ motion: on ? 'reduce' : 'full' });
      }));
      panel.appendChild(sw('easy', t.easy, t.easyHint, root.getAttribute('data-easy') === 'on', function (on) {
        if (on) root.setAttribute('data-easy', 'on'); else root.removeAttribute('data-easy'); save({ easy: on });
      }));

      // Language (optional)
      if (langs.length) {
        var fs3 = el('fieldset', {}, [el('legend', { text: t.language })]);
        var sg = el('div', { class: 'seg' });
        langs.forEach(function (code) {
          var rid = id + '-lang-' + code;
          var inp = el('input', { type: 'radio', name: id + '-lang', id: rid, value: code });
          if (lang() === code) inp.checked = true;
          inp.addEventListener('change', function () {
            save({ lang: code });
            document.dispatchEvent(new CustomEvent('accesslab:lang', { detail: { lang: code } }));
          });
          sg.appendChild(inp);
          sg.appendChild(el('label', { for: rid, lang: code, hreflang: code, text: LANG_NAMES[code] }));
        });
        fs3.appendChild(sg); panel.appendChild(fs3);
      }
      panel.appendChild(status);
    }
    build();
    document.addEventListener('accesslab:lang', function () { var open = !panel.hidden; build(); panel.hidden = !open; });

    function setOpen(open) { btn.setAttribute('aria-expanded', String(open)); panel.hidden = !open; }
    btn.addEventListener('click', function () { setOpen(btn.getAttribute('aria-expanded') !== 'true'); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !panel.hidden) { setOpen(false); btn.focus(); } });
    document.addEventListener('click', function (e) { if (!host.contains(e.target)) setOpen(false); });
    host.addEventListener('focusout', function (e) { if (e.relatedTarget && !host.contains(e.relatedTarget)) setOpen(false); });
  }

  document.querySelectorAll('[data-prefs]').forEach(init);
})();
