/* global window, document */
(function () {
  var KEY = 'xeio_site_theme';
  function getInitial() {
    try {
      var saved = window.localStorage.getItem(KEY);
      if (saved === 'dark' || saved === 'light') return saved;
    } catch {
      // Ignore storage failures
    }
    return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function apply(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    var btn = document.getElementById('site-theme-btn');
    if (btn) {
      btn.setAttribute('aria-label', theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
      btn.textContent = theme === 'dark' ? 'Light' : 'Dark';
    }
  }
  var cur = getInitial();
  apply(cur);
  document.addEventListener('DOMContentLoaded', function () {
    apply(cur);
    var btn = document.getElementById('site-theme-btn');
    if (btn) {
      btn.addEventListener('click', function () {
        cur = cur === 'dark' ? 'light' : 'dark';
        try {
          window.localStorage.setItem(KEY, cur);
        } catch {
          // Ignore storage failures
        }
        apply(cur);
      });
    }
  });
})();
