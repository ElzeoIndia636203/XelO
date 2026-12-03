import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-serif/400.css';
import '@fontsource/ibm-plex-serif/400-italic.css';
import '@fontsource/ibm-plex-serif/600.css';
import './landing.css';
import { supabase } from '../lib/supabase';

const y = document.getElementById('y');
if (y) y.textContent = String(new Date().getFullYear());

// If user already has an active session, send them straight to the app.
(async () => {
  const { data } = await supabase.auth.getSession();
  if (data.session) {
    window.location.replace('/app');
  }
})();

const toggle = document.getElementById('menu-toggle');
const nav = document.getElementById('main-nav');
if (toggle && nav) {
  toggle.addEventListener('click', () => {
    const open = nav.classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  nav.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      nav.classList.remove('open');
      toggle.setAttribute('aria-expanded', 'false');
    });
  });
}

// Lightweight staggered fade-up reveal (<= 200ms, disabled under prefers-reduced-motion)
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
if (!reducedMotion && 'IntersectionObserver' in window) {
  const staggerGroups = ['.path li', '.numbers p', '.facts li', '.quote-card', '.faq details'];
  staggerGroups.forEach((selector) => {
    document.querySelectorAll<HTMLElement>(selector).forEach((el, idx) => {
      el.setAttribute('data-reveal', String(Math.min(idx, 5)));
    });
  });

  const singleReveals = ['.split .copy', '.split .shot', '.dark .copy', '.dark .shot'];
  singleReveals.forEach((selector) => {
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      if (!el.hasAttribute('data-reveal')) el.setAttribute('data-reveal', '0');
    });
  });

  const targets = Array.from(document.querySelectorAll<HTMLElement>('[data-reveal]'));
  const vh = window.innerHeight || 800;
  targets.forEach((el) => {
    if (el.getBoundingClientRect().top < vh * 0.95) {
      el.classList.add('is-visible');
    }
  });

  document.documentElement.classList.add('js-reveal');

  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      }
    },
    { threshold: 0.12 },
  );

  targets.forEach((el) => {
    if (!el.classList.contains('is-visible')) observer.observe(el);
  });
}
