/* Lens: front end for the accessibility scanner.
   Everything that comes from a scanned page is put on screen with textContent, never innerHTML. */
(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };
  var root = document.documentElement;

  /* ---------- small helpers ---------- */
  function h(tag, attrs, kids) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'text') n.textContent = v;
      else if (k === 'class') n.className = v;
      else n.setAttribute(k, v === true ? '' : String(v));
    });
    (kids || []).forEach(function (c) { if (c != null) n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return n;
  }
  var NS = 'http://www.w3.org/2000/svg';
  var SEV_SHAPES = {
    critical: '<path d="M8.2 2.5h7.6l5.7 5.7v7.6l-5.7 5.7H8.2l-5.7-5.7V8.2z"/><path d="M12 7.5v5.5M12 16.4h.01"/>',
    serious: '<path d="M12 3.2l9.6 16.6H2.4z"/><path d="M12 9.8v4.6M12 17.4h.01"/>',
    moderate: '<path d="M12 2.5l9.5 9.5-9.5 9.5L2.5 12z"/>',
    minor: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.9h.01"/>',
    best: '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="M8 12.5l3 3 5-6"/>'
  };
  function sevIcon(k) {
    var s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2.4'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round'); s.setAttribute('aria-hidden', 'true');
    s.innerHTML = SEV_SHAPES[k] || SEV_SHAPES.minor; // fixed strings from this file only
    return s;
  }
  var SEV_LABEL = { critical: 'Critical', serious: 'Serious', moderate: 'Moderate', minor: 'Minor', best: 'Best practice' };
  var SEV_ORDER = ['critical', 'serious', 'moderate', 'minor', 'best'];
  function sevBadge(k, text) {
    return h('span', { class: 'sev sev--' + k }, [sevIcon(k), h('span', { text: text || SEV_LABEL[k] })]);
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
  function smooth() { return root.getAttribute('data-motion') === 'reduce' ? 'auto' : 'smooth'; }
  function hostOf(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return String(u || ''); } }
  function safeHttp(u) { return typeof u === 'string' && /^https?:\/\//i.test(u) ? u : ''; }
  function clearNode(n) { while (n.firstChild) n.removeChild(n.firstChild); }

  /* ---------- elements ---------- */
  var form = $('scan-form'), input = $('url'), scanBtn = $('scan-btn'), fieldErr = $('url-error'), live = $('live');
  var modeNote = $('mode-note');
  var progressEl = $('progress'), stepsEl = $('steps'), progressUrl = $('progress-url'), mock = $('mock');
  var errorEl = $('error'), errorMsg = $('error-msg'), errorTip = $('error-tip'), errorHead = $('h-error');
  var reportEl = $('report');
  var recentEl = $('recent'), recentList = $('recent-list');

  var liveMode = true;       // false when the scan API is not reachable
  var current = null;        // active EventSource
  var lastUrl = '';
  var report = null;

  function say(msg) { live.textContent = ''; setTimeout(function () { live.textContent = msg; }, 40); }

  /* ---------- project shortlist ---------- */
  var SHORTLIST = [
    ['india.gov.in', 'https://www.india.gov.in'], ['IRCTC', 'https://www.irctc.co.in'], ['Income Tax e-Filing', 'https://www.incometax.gov.in'],
    ['DigiLocker', 'https://www.digilocker.gov.in'], ['Passport Seva', 'https://www.passportindia.gov.in'], ['UIDAI', 'https://uidai.gov.in'],
    ['EPFO', 'https://www.epfindia.gov.in'], ['MyGov', 'https://www.mygov.in'], ['Karnataka One', 'https://www.karnatakaone.gov.in'], ['VTU', 'https://vtu.ac.in']
  ];
  SHORTLIST.forEach(function (s) {
    var b = h('button', { class: 'chip', type: 'button', text: s[0] });
    b.addEventListener('click', function () { start(s[1]); });
    $('shortlist').appendChild(h('li', {}, [b]));
  });

  function demoUrl(kind) { return new URL(kind === 'legacy' ? '../demo/legacy.html' : '../accessgov/', location.href).href; }
  document.querySelectorAll('[data-demo]').forEach(function (b) {
    b.addEventListener('click', function () { start(demoUrl(b.getAttribute('data-demo'))); });
  });

  /* ---------- input ---------- */
  function looksLikeUrl(v) {
    if (!v || /\s/.test(v)) return false;
    return /^(https?:\/\/)?(localhost(:\d+)?|[a-z0-9-]+(\.[a-z0-9-]+)+)(:\d+)?([\/?#]\S*)?$/i.test(v);
  }
  function fieldError(msg) {
    if (msg) { fieldErr.textContent = msg; fieldErr.hidden = false; input.setAttribute('aria-invalid', 'true'); }
    else { fieldErr.textContent = ''; fieldErr.hidden = true; input.removeAttribute('aria-invalid'); }
  }
  form.addEventListener('submit', function (e) { e.preventDefault(); start(input.value); });
  input.addEventListener('input', function () { if (!fieldErr.hidden) fieldError(''); });
  // Pasting a link starts the scan straight away.
  input.addEventListener('paste', function () {
    setTimeout(function () {
      var v = input.value.trim();
      if (looksLikeUrl(v)) { say('Link pasted. Starting the scan.'); start(v); }
    }, 0);
  });

  /* ---------- scan flow ---------- */
  function start(raw) {
    var v = String(raw || '').trim();
    if (!v) { fieldError('Enter a website address, for example www.india.gov.in.'); input.focus(); return; }
    if (/\s/.test(v)) { fieldError('A web address cannot contain spaces. Paste one link at a time.'); input.focus(); return; }
    fieldError('');
    input.value = v;
    lastUrl = v;
    cancelScan();
    errorEl.hidden = true;
    reportEl.hidden = true;
    if (!liveMode) { showSample(); return; }
    runLive(v);
  }

  function cancelScan() { if (current) { try { current.close(); } catch (e) { /* already closed */ } current = null; } }

  var GROUPS = [
    { ids: ['check'], label: 'Check the address' },
    { ids: ['open', 'load', 'settle'], label: 'Open the page and let it settle' },
    { ids: ['axe', 'extras'], label: 'Run the WCAG 2.2 rules' },
    { ids: ['keyboard'], label: 'Tab through every control' },
    { ids: ['zoom'], label: 'Squeeze to a phone-width screen' },
    { ids: ['report', 'map', 'done'], label: 'Write the report' }
  ];
  var PIN_AT = [30, 45, 60, 75, 88];

  function buildSteps() {
    clearNode(stepsEl);
    GROUPS.forEach(function (g, i) {
      var li = h('li', { 'data-state': 'todo', 'data-i': i }, [
        h('span', { class: 'dot', 'aria-hidden': 'true' }),
        h('span', {}, [h('span', { class: 'txt', text: g.label }), h('span', { class: 'sub', text: '' }), h('span', { class: 'vh', text: '' })])
      ]);
      stepsEl.appendChild(li);
    });
  }
  function paintSteps(idx, label) {
    Array.prototype.forEach.call(stepsEl.children, function (li, i) {
      var st = i < idx ? 'done' : i === idx ? 'now' : 'todo';
      li.setAttribute('data-state', st);
      if (st === 'now') li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
      var spans = li.querySelectorAll('span span');
      spans[1].textContent = st === 'now' && label ? label : '';
      spans[2].textContent = st === 'done' ? ' (done)' : st === 'now' ? ' (in progress)' : '';
    });
  }
  function setBeam(p) {
    mock.style.setProperty('--p', String(p));
    Array.prototype.forEach.call(mock.querySelectorAll('.mpin'), function (pin, i) { pin.classList.toggle('on', p >= PIN_AT[i]); });
  }
  function showProgress(url) {
    progressUrl.textContent = url;
    buildSteps(); paintSteps(0, 'Checking the address'); setBeam(2);
    progressEl.hidden = false;
    progressEl.scrollIntoView({ block: 'start', behavior: smooth() });
    say('Scanning ' + hostOf(url) + '. This takes about 10 seconds.');
  }
  var lastSaid = '';
  function setStage(s) {
    var idx = 0;
    GROUPS.forEach(function (g, i) { if (g.ids.indexOf(s.id) > -1) idx = i; });
    if (s.id === 'done') idx = GROUPS.length;
    paintSteps(idx, s.label);
    setBeam(typeof s.pct === 'number' ? s.pct : 0);
    if (s.label && s.label !== lastSaid && s.id !== 'done') { lastSaid = s.label; say(s.label); }
  }

  function runLive(url) {
    showProgress(url);
    var finished = false;
    var es = new EventSource('../api/scan?url=' + encodeURIComponent(url));
    current = es;
    es.addEventListener('stage', function (e) { try { setStage(JSON.parse(e.data)); } catch (x) { /* ignore a bad frame */ } });
    es.addEventListener('report', function (e) {
      finished = true; es.close(); current = null;
      var r;
      try { r = JSON.parse(e.data); } catch (x) { showError('internal', 'Lens received a report it could not read.'); return; }
      setStage({ id: 'done', pct: 100 });
      progressEl.hidden = true;
      renderReport(r, false);
      remember(r);
    });
    es.addEventListener('fail', function (e) {
      finished = true; es.close(); current = null;
      var d = {}; try { d = JSON.parse(e.data) || {}; } catch (x) { /* use defaults */ }
      showError(d.code || 'internal', d.message || 'Something went wrong while scanning that page.');
    });
    // EventSource would silently retry and start a second scan, so stop at the first failure.
    es.onerror = function () {
      if (finished) return;
      es.close(); current = null;
      showError('connection', 'Lens lost its connection to the scanner before the scan finished.');
    };
  }

  $('cancel-btn').addEventListener('click', function () {
    cancelScan(); progressEl.hidden = true; say('Scan cancelled.'); input.focus();
  });

  var TIPS = {
    dns: 'Check the spelling. Lens needs the full domain, such as www.example.gov.in.',
    blocked: 'For safety Lens scans only public websites. Addresses on private networks are blocked.',
    protocol: 'Lens scans pages that start with http:// or https://.',
    invalid: 'Copy the address from your browser’s address bar and paste it here.',
    empty: 'Enter a website address to scan.',
    http: 'The site answered with an error. Open the link in your own browser to check that it loads, then try again.',
    timeout: 'Large or slow pages can time out. Try a simpler page from the same site, such as its contact or search page.',
    rate: 'Wait a few minutes. Lens limits how many scans one connection can run.',
    busy: 'Lens runs only a few scans at a time. Try again in a minute.',
    network: 'The computer running Lens could not reach the internet. Check its connection, then try again.',
    connection: 'If you opened this page as a file, start the Lens server with npm start and open http://localhost:3000/lens/ instead.',
    internal: 'Try again. If it keeps happening, scan a different page of the same site.'
  };
  function showError(code, message) {
    progressEl.hidden = true; reportEl.hidden = true;
    errorMsg.textContent = message;
    errorTip.textContent = TIPS[code] || 'Try again in a moment.';
    errorEl.hidden = false;
    errorHead.setAttribute('tabindex', '-1');
    errorEl.scrollIntoView({ block: 'start', behavior: smooth() });
    errorHead.focus({ preventScroll: true });
    say('Scan failed. ' + message);
  }
  $('retry-btn').addEventListener('click', function () { errorEl.hidden = true; if (lastUrl) start(lastUrl); else input.focus(); });
  $('error-demo-btn').addEventListener('click', function () { start(demoUrl('legacy')); });

  /* ---------- sample report (when the scan server is not running) ---------- */
  function showSample() {
    fetch('sample-report.json', { cache: 'no-store' }).then(function (res) {
      if (!res.ok) throw new Error('missing');
      return res.json();
    }).then(function (r) { renderReport(r, true); }).catch(function () {
      showError('connection', 'Live scanning is not available here and the sample report could not be loaded.');
    });
  }

  function probe() {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, 4000) : 0;
    return fetch('../api/health', { cache: 'no-store', signal: ctl ? ctl.signal : undefined }).then(function (res) {
      clearTimeout(timer);
      if (!res.ok) throw new Error('no api');
      return res.json();
    }).then(function (j) { liveMode = !!(j && j.ok); }).catch(function () { liveMode = false; }).then(function () {
      if (!liveMode) {
        clearNode(modeNote);
        modeNote.appendChild(h('p', { style: 'margin:0 0 .6rem' }, [h('strong', { text: 'Live scanning is not available on this copy. ' }), 'Lens needs its small Node server to open other websites. Run ', h('code', { text: 'npm start' }), ' and open ', h('code', { text: 'http://localhost:3000/lens/' }), '. Until then you can look at a saved sample report.']));
        var b = h('button', { class: 'btn btn--sm btn--primary', type: 'button', text: 'Show the sample report' });
        b.addEventListener('click', function () { start(demoUrl('legacy')); });
        modeNote.appendChild(b);
        modeNote.hidden = false;
      }
    });
  }

  /* ---------- recent scans (this browser only) ---------- */
  var RKEY = 'lens-recent';
  function recentGet() { try { var a = JSON.parse(localStorage.getItem(RKEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  function recentSet(a) { try { localStorage.setItem(RKEY, JSON.stringify(a)); } catch (e) { /* storage blocked */ } }
  function remember(r) {
    var a = recentGet().filter(function (x) { return x.url !== r.url; });
    a.unshift({ url: String(r.url), score: r.score, letter: r.grade.letter, at: r.scannedAt });
    recentSet(a.slice(0, 6)); drawRecent();
  }
  function drawRecent() {
    var a = recentGet(); clearNode(recentList);
    recentEl.hidden = !a.length;
    a.forEach(function (x) {
      if (typeof x.url !== 'string') return;
      var b = h('button', { class: 'chip', type: 'button' }, [h('span', { text: hostOf(x.url) }), h('span', { class: 'sc', text: 'Score ' + x.score + ', grade ' + x.letter })]);
      b.addEventListener('click', function () { start(x.url); });
      var when = '';
      try { when = new Date(x.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); } catch (e) { /* skip */ }
      recentList.appendChild(h('li', {}, [b, h('time', { datetime: x.at || '', text: when })]));
    });
  }
  $('recent-clear').addEventListener('click', function () { recentSet([]); drawRecent(); input.focus(); });

  /* ---------- export ---------- */
  var CSV_HEAD = ['Site', 'Page URL', 'Issue ID', 'WCAG criterion', 'Level', 'Principle', 'Severity', 'Issue', 'Elements affected', 'Who is affected', 'Recommended fix', 'Found with', 'Example element'];
  function csvCell(v) {
    var s = String(v == null ? '' : v);
    var safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s; // stop spreadsheets running text from a scanned page as a formula
    return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
  }
  function toCsv(r) {
    var host = hostOf(r.finalUrl || r.url);
    var lines = [CSV_HEAD.map(csvCell).join(',')];
    r.issues.forEach(function (i, idx) {
      var row = [host, r.finalUrl || r.url, issueId(idx), (i.sc || []).map(function (s) { return s.num; }).join(' '), i.level, i.principle,
        i.severity.charAt(0).toUpperCase() + i.severity.slice(1), i.title, i.nodesCount, (i.who || []).join('; '), i.fix,
        i.source === 'axe' ? 'axe-core ' + (r.engine && r.engine.axe) : 'Lens keyboard and layout checks', i.nodes && i.nodes[0] ? i.nodes[0].selector : ''];
      lines.push(row.map(csvCell).join(','));
    });
    return lines.join('\r\n') + '\r\n';
  }
  function issueId(idx) { return 'L-' + String(idx + 1).padStart(3, '0'); }
  function fileStem(r) { return 'lens-' + hostOf(r.finalUrl || r.url).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') + '-' + String(r.scannedAt || '').slice(0, 10); }
  function download(name, text, type) {
    var blob = new Blob([type.indexOf('csv') > -1 ? '﻿' + text : text], { type: type });
    var a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
  }

  /* ---------- report ---------- */
  var QUESTIONS = {
    Perceivable: 'Can people see or hear it?', Operable: 'Can people use it without a mouse?',
    Understandable: 'Does it make sense?', Robust: 'Does it work with assistive tools?'
  };
  var HUMAN_CHECKS = [
    'Alt text says what an image means, not just what it shows',
    'Captions and transcripts match what is said',
    'The reading order makes sense with styles switched off',
    'Link and button names make sense out of context',
    'Error messages tell people how to fix the mistake',
    'The page works at 400% zoom and with text spacing widened',
    'Everything works with only the keyboard, in a logical order',
    'A screen reader such as NVDA can finish the main task',
    'Voice control can reach every button by its visible name',
    'The language is plain and the page has no flashing content'
  ];

  function issueKey(i) { return i.level === 'Best practice' ? 'best' : i.severity; }
  function levelText(i) { return i.level === 'Best practice' ? 'Best practice' : 'WCAG ' + i.level; }

  function verdictText(r) {
    var c = r.counts, n = c.critical + c.serious + c.moderate + c.minor;
    if (!n) {
      return 'Lens found no failures against WCAG 2.2 A and AA in its automatic checks' + (r.bestPractice ? ', and ' + plural(r.bestPractice, 'best-practice suggestion') : '') + '. That is a good sign, not a pass. Software finds only part of the barriers, so work through the review list at the end of this report.';
    }
    var t = 'Lens found ' + plural(n, 'kind') + ' of problem on ' + plural(r.totals.elements, 'element') + '.';
    if (c.critical) t += ' ' + c.critical + ' ' + (c.critical === 1 ? 'is' : 'are') + ' critical and can stop someone finishing a task.';
    else if (c.serious) t += ' ' + c.serious + ' ' + (c.serious === 1 ? 'is' : 'are') + ' serious and make the page hard to use.';
    return t + ' Start with the most serious and work down.';
  }

  function renderReport(r, isSample) {
    report = r;
    var host = hostOf(r.finalUrl || r.url);
    clearNode(reportEl);
    reportEl.hidden = false;
    document.title = 'Lens report for ' + host + ': score ' + r.score;

    var markers = {}; // n -> issue index
    r.issues.forEach(function (i, idx) { (i.nodes || []).forEach(function (nd) { markers[nd.n] = idx; }); });
    var boxMap = {};
    ((r.map && r.map.boxes) || []).forEach(function (b) { boxMap[b.n] = b; });

    if (isSample) {
      reportEl.appendChild(h('div', { class: 'note sample-banner' }, [h('strong', { text: 'Sample report. ' }), 'This is a saved scan of the legacy demo portal, shown because live scanning is not available on this copy of Lens. Run ', h('code', { text: 'npm start' }), ' to scan any website.']));
    }

    /* summary */
    var counts = h('ul', { class: 'counts', 'aria-label': 'Problems by severity' });
    ['critical', 'serious', 'moderate', 'minor'].forEach(function (k) {
      var n = r.counts[k] || 0;
      counts.appendChild(h('li', {}, [h('span', { class: 'sev sev--' + k }, [sevIcon(k), h('span', {}, [h('b', { text: String(n) }), ' ' + SEV_LABEL[k]])])]));
    });
    if (r.bestPractice) counts.appendChild(h('li', {}, [h('span', { class: 'sev sev--best' }, [sevIcon('best'), h('span', {}, [h('b', { text: String(r.bestPractice) }), ' Best practice (not scored)'])])]));

    var needle = h('span', { class: 'needle', style: 'left:0%' });
    var gauge = h('div', { class: 'gauge', role: 'img', 'aria-label': 'Score ' + r.score + ' on a scale from 0 to 100' }, [h('span', { class: 'g0' }), h('span', { class: 'g1' }), h('span', { class: 'g2' }), h('span', { class: 'g3' }), h('span', { class: 'g4' }), needle]);

    var title = h('h2', { id: 'r-title', tabindex: '-1', text: 'Report for ' + host });
    var summary = h('div', { class: 'summary', id: 'r-summary' }, [
      h('div', { class: 'scorebox' }, [
        h('div', { class: 'scorebox__main' }, [
          h('div', { class: 'grade', 'aria-hidden': 'true', text: r.grade.letter }),
          h('div', { class: 'score' }, [h('span', { class: 'vh', text: 'Accessibility score ' }), String(r.score), h('small', { text: '/ 100' }), h('span', { class: 'vh', text: ', grade ' + r.grade.letter + ', ' + r.grade.label })])
        ]),
        h('p', { style: 'margin:0;font:800 1.15rem var(--font-display);font-stretch:108%', text: 'Grade ' + r.grade.letter + ': ' + r.grade.label }),
        gauge,
        h('div', { class: 'gauge-labels', 'aria-hidden': 'true' }, [h('span', { text: '0 Barriers everywhere' }), h('span', { text: '100 None found' })])
      ]),
      h('div', { class: 'verdict' }, [
        title,
        h('p', { class: 'page-url', text: r.finalUrl || r.url }),
        r.title ? h('p', { class: 'page-title', text: r.title }) : null,
        counts,
        h('p', { text: verdictText(r) }),
        h('div', { class: 'actions' }, [
          actionBtn('Download CSV', 'btn btn--primary', function () { download(fileStem(r) + '.csv', toCsv(r), 'text/csv;charset=utf-8'); }),
          actionBtn('Download JSON', 'btn', function () { var c = JSON.parse(JSON.stringify(r)); if (c.map) c.map.screenshot = ''; download(fileStem(r) + '.json', JSON.stringify(c, null, 2), 'application/json'); }),
          actionBtn('Print', 'btn', function () { window.print(); }),
          actionBtn('Scan another page', 'btn btn--quiet', function () { window.scrollTo({ top: 0, behavior: smooth() }); input.focus(); input.select(); })
        ]),
        h('p', { class: 'scale-note', text: 'The score compares the rules that pass with the ones that fail, weighted by severity and by how many elements are affected. Use it to track progress. It is not a certificate of compliance.' })
      ])
    ]);
    reportEl.appendChild(summary);
    requestAnimationFrame(function () { requestAnimationFrame(function () { needle.style.left = Math.max(0, Math.min(100, r.score)) + '%'; }); });

    var jump = h('ul', { class: 'jump' });
    function addJump(id, label) { jump.appendChild(h('li', {}, [h('a', { href: '#' + id, text: label })])); }

    /* where problems sit */
    var mapPins = {}; // n -> .mk element
    if (r.map && r.map.screenshot) {
      addJump('r-map', 'Problem map');
      var W = r.map.width || 1280, H = r.map.height || 900;
      var inner = h('div', { class: 'map' }, [h('img', { src: r.map.screenshot, alt: 'Screenshot of the scanned page with a numbered marker on each element that has a problem.', width: W, height: H })]);
      var placed = [], STEP = 50; // markers are nudged apart so each one is a separate, easy-to-hit target
      Object.keys(boxMap).map(Number).sort(function (a, b) { return a - b; }).forEach(function (key) {
        var b = boxMap[key], idx = markers[b.n];
        if (idx == null || b.y >= H) return;
        var iss = r.issues[idx];
        var x = Math.max(0, b.x), y = Math.max(0, b.y), w = Math.max(10, Math.min(b.w, W - x)), hh = Math.max(10, Math.min(b.h, H - y));
        var mx = x, my = y;
        function clash() { return placed.some(function (p) { return Math.abs(p[0] - mx) < STEP && Math.abs(p[1] - my) < STEP; }); }
        var guard = 0;
        while (clash() && guard++ < 60) { mx += STEP; if (mx > W - STEP) { mx = x; my += STEP; } }
        mx = Math.min(mx, W - 36); my = Math.min(my, H - 36);
        placed.push([mx, my]);
        var btn = h('button', { type: 'button', class: 'mkb', 'data-sev': issueKey(iss), 'data-n': b.n, 'aria-label': 'Element ' + b.n + ': ' + iss.title + '. Go to the details.', text: String(b.n), style: 'left:' + (mx / W * 100).toFixed(3) + '%;top:' + (my / H * 100).toFixed(3) + '%' });
        btn.addEventListener('click', function () { goToIssue(idx); });
        var box = h('div', { class: 'mk', 'aria-hidden': 'true', 'data-sev': issueKey(iss), 'data-n': b.n, style: 'left:' + (x / W * 100).toFixed(3) + '%;top:' + (y / H * 100).toFixed(3) + '%;width:' + (w / W * 100).toFixed(3) + '%;height:' + (hh / H * 100).toFixed(3) + '%' });
        inner.appendChild(box); inner.appendChild(btn);
        mapPins[b.n] = { box: box, btn: btn };
      });
      var scroller = h('div', { class: 'mapscroll', tabindex: '0', role: 'region', 'aria-label': 'Screenshot of the page with problem markers' }, [inner]);
      var cappedNote = r.map.pageHeight && r.map.pageHeight > H ? 'The screenshot shows the top ' + H + ' pixels of a page ' + r.map.pageHeight + ' pixels tall. Problems further down are listed below without a marker.' : '';
      reportEl.appendChild(h('section', { class: 'block', id: 'r-map', 'aria-labelledby': 'h-map' }, [
        h('h2', { id: 'h-map', text: 'Where the problems sit' }),
        h('p', { class: 'lede', text: 'Each number is one element with a problem. Select a number to read the details.' }),
        h('div', { class: 'mapwrap' }, [
          h('div', { class: 'mapbar' }, [h('p', { text: plural(Object.keys(mapPins).length, 'marker') + ' on the map' }), h('a', { href: '#r-issues', text: 'Skip the map and go to the list' })]),
          scroller,
          cappedNote ? h('p', { class: 'map-end', text: cappedNote }) : null
        ])
      ]));
    }

    /* principles */
    addJump('r-principles', 'By WCAG principle');
    var totalEl = Object.keys(r.principles).reduce(function (s, k) { return s + r.principles[k].elements; }, 0) || 1;
    var pr = h('div', { class: 'principles' });
    Object.keys(r.principles).forEach(function (k) {
      var p = r.principles[k];
      var pct = p.elements ? Math.max(4, Math.round(p.elements / totalEl * 100)) : 0;
      pr.appendChild(h('article', { class: 'principle' }, [
        h('h3', { text: k }),
        h('div', { class: 'n' }, [String(p.issues), h('small', { text: p.issues === 1 ? 'problem' : 'problems' })]),
        h('div', { class: 'bar', 'aria-hidden': 'true' }, [h('i', { style: 'width:' + pct + '%' })]),
        h('p', { text: (QUESTIONS[k] || '') + ' ' + plural(p.elements, 'element') + ' affected.' })
      ]));
    });
    reportEl.appendChild(h('section', { class: 'block', id: 'r-principles', 'aria-labelledby': 'h-pr' }, [
      h('h2', { id: 'h-pr', text: 'Problems by WCAG principle' }),
      h('p', { class: 'lede', text: 'WCAG sorts every rule under four questions. The bar shows each principle’s share of affected elements.' }),
      pr
    ]));

    /* issue list */
    addJump('r-issues', 'All problems');
    reportEl.appendChild(buildIssues(r, boxMap, mapPins));

    /* manual */
    addJump('r-manual', 'Needs a person');
    reportEl.appendChild(buildManual(r));

    /* gov essentials */
    if (r.gov && r.gov.length) {
      addJump('r-essentials', 'Public-site essentials');
      var found = r.gov.filter(function (g) { return g.found; }).length;
      var ul = h('ul', { class: 'essentials' });
      r.gov.forEach(function (g) {
        ul.appendChild(h('li', { class: g.found ? 'yes' : 'no' }, [
          h('span', { class: 'mark', 'aria-hidden': 'true', text: g.found ? '✓' : '✕' }),
          h('span', {}, [h('strong', { text: g.label }), h('small', { text: (g.found ? 'Found. ' : 'Not found. ') + g.hint })])
        ]));
      });
      reportEl.appendChild(h('section', { class: 'block', id: 'r-essentials', 'aria-labelledby': 'h-es' }, [
        h('h2', { id: 'h-es', text: 'Public-site essentials' }),
        h('p', { class: 'lede', text: found + ' of ' + r.gov.length + ' cues found. Indian government sites are expected to follow the GIGW 3.0 guidelines. These cues give a quick indication only. They are not a compliance audit.' }),
        ul
      ]));
    }

    /* technical */
    addJump('r-tech', 'Scan details');
    reportEl.appendChild(buildTech(r));
    reportEl.insertBefore(h('nav', { 'aria-label': 'Report sections' }, [jump]), reportEl.children[isSample ? 2 : 1]);

    reportEl.scrollIntoView({ block: 'start', behavior: smooth() });
    title.focus({ preventScroll: true });
    say('Scan complete. Score ' + r.score + ' out of 100, grade ' + r.grade.letter + '. ' + plural(r.totals.issues, 'kind') + ' of problem found.');
  }

  function actionBtn(label, cls, fn) { var b = h('button', { type: 'button', class: cls, text: label }); b.addEventListener('click', fn); return b; }

  /* ---------- issue list ---------- */
  function buildIssues(r, boxMap, mapPins) {
    var sec = h('section', { class: 'block', id: 'r-issues', 'aria-labelledby': 'h-is' });
    sec.appendChild(h('h2', { id: 'h-is', tabindex: '-1', text: 'All problems' }));
    if (!r.issues.length) {
      sec.appendChild(h('div', { class: 'empty' }, [h('h3', { text: 'No automatic failures found' }), h('p', { style: 'margin:0', text: 'Lens did not find a failure of WCAG 2.2 A or AA on this page. Use the review list below to check what software cannot judge.' })]));
      return sec;
    }
    sec.appendChild(h('p', { class: 'lede', text: 'Most serious first. Each problem says who it affects, why it matters and how to fix it. The ID matches the CSV export.' }));

    var counts = {}; r.issues.forEach(function (i) { var k = issueKey(i); counts[k] = (counts[k] || 0) + 1; });
    var on = {}; SEV_ORDER.forEach(function (k) { on[k] = true; });

    var pillGroup = h('div', { class: 'grp', role: 'group', 'aria-label': 'Show severities' });
    SEV_ORDER.forEach(function (k) {
      if (!counts[k]) return;
      var b = h('button', { type: 'button', class: 'pill', 'aria-pressed': 'true' }, [h('span', { text: SEV_LABEL[k] }), h('span', { class: 'c', text: String(counts[k]) })]);
      b.addEventListener('click', function () { on[k] = !on[k]; b.setAttribute('aria-pressed', String(on[k])); apply(); });
      pillGroup.appendChild(b);
    });
    var prSel = h('select', { class: 'input', id: 'f-principle', 'aria-label': 'Filter by principle' }, [h('option', { value: '', text: 'All principles' })]);
    Object.keys(r.principles).forEach(function (k) { prSel.appendChild(h('option', { value: k, text: k })); });
    var sortSel = h('select', { class: 'input', id: 'f-sort', 'aria-label': 'Sort problems' }, [
      h('option', { value: 'sev', text: 'Most serious first' }), h('option', { value: 'els', text: 'Most elements first' }), h('option', { value: 'wcag', text: 'WCAG number' })
    ]);
    var toggleAll = h('button', { type: 'button', class: 'btn btn--sm', text: 'Expand all' });
    var filters = h('div', { class: 'filters' }, [pillGroup, prSel, sortSel, h('span', { class: 'spacer' }), toggleAll]);
    var status = h('p', { class: 'status-line', role: 'status' });
    var list = h('ol', { class: 'issues' });
    sec.appendChild(filters); sec.appendChild(status); sec.appendChild(list);

    var cards = r.issues.map(function (i, idx) { return { i: i, idx: idx, li: buildIssue(i, idx, boxMap, mapPins) }; });

    function firstSc(i) { return (i.sc && i.sc[0] && i.sc[0].num) || '9.9.9'; }
    function cmpNum(a, b) { var x = a.split('.').map(Number), y = b.split('.').map(Number); for (var k = 0; k < 3; k++) { if ((x[k] || 0) !== (y[k] || 0)) return (x[k] || 0) - (y[k] || 0); } return 0; }
    function order() {
      var mode = sortSel.value, arr = cards.slice();
      if (mode === 'els') arr.sort(function (a, b) { return b.i.nodesCount - a.i.nodesCount || a.idx - b.idx; });
      else if (mode === 'wcag') arr.sort(function (a, b) { return cmpNum(firstSc(a.i), firstSc(b.i)) || a.idx - b.idx; });
      return arr;
    }
    function apply() {
      var shown = 0, p = prSel.value;
      order().forEach(function (c) {
        list.appendChild(c.li);
        var ok = on[issueKey(c.i)] && (!p || c.i.principle === p);
        c.li.hidden = !ok; if (ok) shown++;
      });
      status.textContent = shown ? 'Showing ' + shown + ' of ' + r.issues.length + ' problems.' : 'No problems match these filters. Turn on a severity or choose All principles.';
    }
    prSel.addEventListener('change', apply); sortSel.addEventListener('change', apply);
    var expanded = false;
    toggleAll.addEventListener('click', function () {
      expanded = !expanded;
      cards.forEach(function (c) { var d = c.li.querySelector('details'); if (d && !c.li.hidden) d.open = expanded; });
      toggleAll.textContent = expanded ? 'Collapse all' : 'Expand all';
    });
    apply();
    return sec;
  }

  function buildIssue(i, idx, boxMap, mapPins) {
    var key = issueKey(i);
    var tags = h('ul', { class: 'tags' });
    tags.appendChild(h('li', {}, [h('span', { class: 'tag', text: levelText(i) })]));
    tags.appendChild(h('li', {}, [h('span', { class: 'tag', text: i.principle })]));
    (i.sc || []).forEach(function (s) { tags.appendChild(h('li', {}, [h('span', { class: 'tag', text: s.num + ' ' + s.name })])); });
    tags.appendChild(h('li', {}, [h('span', { class: 'tag', text: plural(i.nodesCount, 'element') })]));
    tags.appendChild(h('li', {}, [h('span', { class: 'tag', text: i.source === 'axe' ? 'Found by axe-core' : 'Found by Lens' })]));

    var body = h('div', { class: 'body' });
    if (i.fix) { body.appendChild(h('h4', { text: 'How to fix it' })); body.appendChild(h('p', { text: i.fix })); }
    if (i.bad || i.good) {
      var codes = h('div', { class: 'codes' });
      if (i.bad) codes.appendChild(h('div', { class: 'code code--bad' }, [h('h5', { text: 'Problem' }), h('pre', { text: i.bad })]));
      if (i.good) codes.appendChild(h('div', { class: 'code code--good' }, [h('h5', { text: 'Fixed' }), h('pre', { text: i.good })]));
      body.appendChild(codes);
    }
    if (i.nodes && i.nodes.length) {
      body.appendChild(h('h4', { text: 'Where on the page' }));
      var els = h('ul', { class: 'els' });
      i.nodes.forEach(function (nd) {
        var mk = mapPins[nd.n];
        var pin;
        if (mk) {
          pin = h('button', { type: 'button', class: 'pin', text: String(nd.n), 'aria-label': 'Show element ' + nd.n + ' on the map' });
          pin.addEventListener('click', function () { showOnMap(nd.n, mapPins); });
        } else {
          pin = h('span', { class: 'pin', text: String(nd.n), role: 'img', 'aria-label': 'Element ' + nd.n + ' (no map marker)' });
        }
        els.appendChild(h('li', {}, [
          pin,
          h('code', { class: 'sel', text: nd.selector || (nd.nested ? 'Inside an embedded frame' : 'Selector not available') }),
          nd.note ? h('p', { class: 'nt', text: nd.note }) : null,
          nd.html ? h('pre', { text: nd.html }) : null
        ]));
      });
      body.appendChild(els);
      if (i.nodesCount > i.nodes.length) body.appendChild(h('p', { class: 'hint', text: 'and ' + plural(i.nodesCount - i.nodes.length, 'more element') + ' with the same problem.' }));
    }
    if (i.source === 'axe' && i.summary) { body.appendChild(h('h4', { text: 'Technical rule' })); body.appendChild(h('p', { class: 'tech-rule', text: i.summary })); }
    var help = safeHttp(i.helpUrl);
    if (help) body.appendChild(h('p', { class: 'helplink' }, [h('a', { href: help, target: '_blank', rel: 'noopener noreferrer' }, ['Read the full rule on Deque University', h('span', { class: 'vh', text: ' (opens in a new tab)' })])]));

    var li = h('li', { class: 'issue', id: 'issue-' + (idx + 1), 'data-sev': key }, [
      h('div', { class: 'issue__top' }, [sevBadge(key), h('span', { class: 'issue__id', text: issueId(idx) })]),
      h('h3', { tabindex: '-1', text: i.title }),
      (i.why || i.summary) ? h('p', { text: i.why || i.summary }) : null,
      (i.who && i.who.length) ? h('p', { class: 'issue__who' }, [h('strong', { text: 'Affects: ' }), i.who.join(', ')]) : null,
      tags,
      h('details', {}, [h('summary', { text: 'How to fix it and where it is' }), body])
    ]);
    return li;
  }

  function goToIssue(idx) {
    var li = $('issue-' + (idx + 1));
    if (!li) return;
    if (li.hidden) { // a filter is hiding it: show everything again
      Array.prototype.forEach.call(reportEl.querySelectorAll('.pill[aria-pressed="false"]'), function (b) { b.click(); });
      var ps = $('f-principle'); if (ps && ps.value) { ps.value = ''; ps.dispatchEvent(new Event('change')); }
    }
    var d = li.querySelector('details'); if (d) d.open = true;
    li.scrollIntoView({ block: 'start', behavior: smooth() });
    var hd = li.querySelector('h3'); if (hd) hd.focus({ preventScroll: true });
    li.classList.remove('flash'); void li.offsetWidth; li.classList.add('flash');
  }
  var hotTimer = 0;
  function showOnMap(n, mapPins) {
    var m = mapPins[n]; if (!m) return;
    Object.keys(mapPins).forEach(function (k) { mapPins[k].box.classList.remove('hot'); });
    m.box.classList.add('hot');
    m.btn.scrollIntoView({ block: 'center', inline: 'center', behavior: smooth() });
    m.btn.focus({ preventScroll: true });
    clearTimeout(hotTimer); hotTimer = setTimeout(function () { m.box.classList.remove('hot'); }, 4000);
  }
  var hotTimer = 0;

  /* ---------- manual review ---------- */
  function buildManual(r) {
    var sec = h('section', { class: 'block', id: 'r-manual', 'aria-labelledby': 'h-man' }, [
      h('h2', { id: 'h-man', text: 'A person still has to check these' }),
      h('p', { class: 'lede', text: 'Software cannot decide these. Open the page and check each one yourself.' })
    ]);
    if (r.manual && r.manual.length) {
      var ul = h('ul', { class: 'manual' });
      r.manual.forEach(function (m) {
        var tags = h('ul', { class: 'tags' });
        (m.sc || []).forEach(function (s) { tags.appendChild(h('li', {}, [h('span', { class: 'tag', text: s.num + ' ' + s.name })])); });
        tags.appendChild(h('li', {}, [h('span', { class: 'tag', text: plural(m.count || 0, 'element') })]));
        var li = h('li', {}, [h('h3', { text: m.title }), h('p', { text: m.how }), tags]);
        var first = (m.nodes || []).filter(function (n) { return n.selector; }).slice(0, 3);
        if (first.length) li.appendChild(h('p', { class: 'hint', style: 'margin:0' }, ['Examples: ', first.map(function (n) { return n.selector; }).join('  and  ')]));
        var help = safeHttp(m.helpUrl);
        if (help) li.appendChild(h('p', { class: 'helplink' }, [h('a', { href: help, target: '_blank', rel: 'noopener noreferrer' }, ['Read the rule', h('span', { class: 'vh', text: ' (opens in a new tab)' })])]));
        ul.appendChild(li);
      });
      sec.appendChild(ul);
    }
    var hu = h('div', { class: 'humanonly card' }, [h('h3', { text: 'Always check by hand' })]);
    var l2 = h('ul'); HUMAN_CHECKS.forEach(function (t) { l2.appendChild(h('li', { text: t })); });
    hu.appendChild(l2); sec.appendChild(hu);
    return sec;
  }

  /* ---------- technical details ---------- */
  function buildTech(r) {
    var k = r.keyboard || {}, p = r.page || {}, rf = r.reflow || {};
    var rows = [
      ['Page language', r.lang || 'Not set'], ['HTTP status', r.status], ['Scanned', new Date(r.scannedAt).toLocaleString()],
      ['Scan time', (r.durationMs / 1000).toFixed(1) + ' seconds'], ['Standard', r.engine && r.engine.standard], ['Rules engine', 'axe-core ' + (r.engine && r.engine.axe)],
      ['Browser', r.engine && r.engine.chrome], ['Rules passed', r.totals.passedRules], ['Links on page', p.links], ['Images', p.images],
      ['Headings', p.headings], ['Form fields', p.inputs], ['Tab stops tested', k.stopsTested + (k.capped ? ' (stopped at the limit)' : '')],
      ['Controls without visible focus', k.withoutVisibleFocus + ' of ' + k.focusableControls], ['Skip link is the first stop', k.skipLinkFirst ? 'Yes' : 'No'],
      ['Scrolls sideways at 320 pixels', rf.overflows ? 'Yes (' + rf.scrollWidth + ' px wide)' : 'No']
    ];
    var dl = h('dl', { class: 'tech' });
    rows.forEach(function (row) { if (row[1] == null || row[1] === 'undefined') return; dl.appendChild(h('div', {}, [h('dt', { text: row[0] }), h('dd', { text: String(row[1]) })])); });
    return h('section', { class: 'block', id: 'r-tech', 'aria-labelledby': 'h-tech' }, [h('h2', { id: 'h-tech', text: 'Scan details' }), dl]);
  }

  /* ---------- printing: open every explanation first ---------- */
  var closedBefore = [];
  window.addEventListener('beforeprint', function () {
    closedBefore = [];
    Array.prototype.forEach.call(reportEl.querySelectorAll('.issue details'), function (d) { if (!d.open) { closedBefore.push(d); d.open = true; } });
  });
  window.addEventListener('afterprint', function () { closedBefore.forEach(function (d) { d.open = false; }); closedBefore = []; });

  /* ---------- start up ---------- */
  drawRecent();
  var params = new URLSearchParams(location.search);
  var qUrl = params.get('url'), qDemo = params.get('demo'), qGo = params.get('go') === '1';
  var target = qDemo === 'legacy' || qDemo === 'accessgov' ? demoUrl(qDemo) : (qUrl || '');
  if (target) input.value = target;
  if (qUrl || qDemo) { try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ } }
  probe().then(function () { if (target && qGo) start(target); });

  /* ---------- draggable floating dock ---------- */
  (function initFloatDock() {
    var dock = document.getElementById('lens-float-dock');
    if (!dock) return;
    var KEY = 'accesslab-float-dock-pos';
    function clamp(x, y) {
      return {
        x: Math.max(8, Math.min(window.innerWidth - dock.offsetWidth - 8, x)),
        y: Math.max(8, Math.min(window.innerHeight - dock.offsetHeight - 8, y))
      };
    }
    function applyPos(p) {
      dock.style.left = p.x + 'px';
      dock.style.top = p.y + 'px';
      dock.style.bottom = 'auto';
      dock.style.right = 'auto';
    }
    try {
      var saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (saved && isFinite(saved.x) && isFinite(saved.y)) applyPos(clamp(saved.x, saved.y));
    } catch (e) { /* ignore */ }
    var drag = null;
    var justDragged = false;
    dock.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      var rect = dock.getBoundingClientRect();
      drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: rect.left, oy: rect.top, moved: false };
    });
    dock.addEventListener('pointermove', function (e) {
      if (!drag || drag.id !== e.pointerId) return;
      var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      if (!drag.moved) {
        drag.moved = true;
        justDragged = true;
        dock.classList.add('is-dragging');
        if (dock.setPointerCapture) try { dock.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      }
      applyPos(clamp(drag.ox + dx, drag.oy + dy));
    });
    function endDrag(e) {
      if (!drag || drag.id !== e.pointerId) return;
      if (dock.releasePointerCapture) try { dock.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (drag.moved) {
        dock.classList.remove('is-dragging');
        var rect = dock.getBoundingClientRect();
        try { localStorage.setItem(KEY, JSON.stringify({ x: Math.round(rect.left), y: Math.round(rect.top) })); } catch (err) { /* ignore */ }
        setTimeout(function () { justDragged = false; }, 0);
      }
      drag = null;
    }
    dock.addEventListener('pointerup', endDrag);
    dock.addEventListener('pointercancel', endDrag);
    dock.addEventListener('click', function (e) {
      if (justDragged) { e.preventDefault(); e.stopPropagation(); }
    }, true);
    window.addEventListener('resize', function () {
      if (dock.style.top && dock.style.top !== 'auto') {
        var rect = dock.getBoundingClientRect();
        applyPos(clamp(rect.left, rect.top));
      }
    });
  })();
})();
