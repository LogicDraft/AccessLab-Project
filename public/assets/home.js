/* Home page: draws the route line once when it scrolls into view. */
(function () {
  'use strict';
  var route = document.querySelector('.route');
  if (!route) return;
  var reduce = document.documentElement.getAttribute('data-motion') === 'reduce';
  if (reduce || !('IntersectionObserver' in window)) { route.classList.add('is-in'); return; }
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) { route.classList.add('is-in'); io.disconnect(); } });
  }, { threshold: 0.35 });
  io.observe(route);
})();
