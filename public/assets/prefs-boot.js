/* Runs before first paint so the saved theme, text size and motion setting apply without a flash. */
(function () {
  var root = document.documentElement;
  var saved = {};
  try { saved = JSON.parse(localStorage.getItem('accesslab-prefs') || '{}') || {}; } catch (e) { saved = {}; }
  var mq = function (q) { try { return window.matchMedia(q).matches; } catch (e) { return false; } };
  var theme = saved.theme || (mq('(prefers-contrast: more)') ? 'contrast' : mq('(prefers-color-scheme: dark)') ? 'dark' : 'light');
  root.setAttribute('data-theme', theme);
  root.setAttribute('data-motion', saved.motion || (mq('(prefers-reduced-motion: reduce)') ? 'reduce' : 'full'));
  if (saved.easy) root.setAttribute('data-easy', 'on');
  if (saved.size && saved.size >= 80 && saved.size <= 160) root.style.fontSize = saved.size + '%';
  root.classList.add('js');
})();
