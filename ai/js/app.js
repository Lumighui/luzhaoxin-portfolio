/* ============================================================
   app.js — 像素马赛克转场 / 滚动显现 / 通用增强
   ============================================================ */
(function () {
  'use strict';

  var NAV_KEY = 'px-nav';
  var TILE = 76;
  var leaving = false;
  var overlay = null;
  var tiles = [];

  var COLORS = ['#241a44', '#191231', '#2e2254', '#3a2d63', '#1d1533', '#33265c'];

  function rand(a, b) { return a + Math.random() * (b - a); }

  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }

  function buildOverlay() {
    if (overlay) overlay.remove();
    overlay = document.createElement('div');
    overlay.className = 'px-overlay on';
    overlay.setAttribute('aria-hidden', 'true');

    var w = window.innerWidth;
    var h = window.innerHeight;
    var cols = Math.max(2, Math.ceil(w / TILE));
    var rows = Math.max(2, Math.ceil(h / TILE));
    var tw = w / cols;
    var th = h / rows;
    var frag = document.createDocumentFragment();
    tiles = [];

    for (var y = 0; y < rows; y++) {
      for (var x = 0; x < cols; x++) {
        var t = document.createElement('i');
        var c = COLORS[(Math.random() * COLORS.length) | 0];
        t.style.cssText =
          'left:' + (x * tw) + 'px;top:' + (y * th) + 'px;' +
          'width:' + (tw + 1) + 'px;height:' + (th + 1) + 'px;' +
          'background:linear-gradient(150deg,' + c + ',' + COLORS[(Math.random() * COLORS.length) | 0] + ');';
        t.dataset.r = rand(-16, 16).toFixed(1);
        t.dataset.s = rand(0.86, 1.06).toFixed(2);
        t.dataset.d = '0';
        tiles.push(t);
        frag.appendChild(t);
      }
    }
    overlay.appendChild(frag);
    document.body.appendChild(overlay);
    return overlay;
  }

  /* 覆盖：方块从 0 弹出 */
  function cover(done) {
    buildOverlay();
    var order = shuffle(tiles.slice());
    var max = 0;
    order.forEach(function (t, i) {
      var delay = Math.round(rand(0, 240));
      max = Math.max(max, delay);
      t.style.transition = 'transform .42s cubic-bezier(.2,.9,.25,1.05), opacity .3s ease';
      t.style.opacity = '0';
      t.style.transform = 'scale(.45) rotate(' + t.dataset.r + 'deg)';
      t.style.transitionDelay = delay + 'ms';
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          t.style.opacity = '1';
          t.style.transform = 'scale(' + t.dataset.s + ') rotate(0deg)';
        });
      });
    });
    setTimeout(done, max + 430);
  }

  /* 揭开：方块缩回 */
  function uncover() {
    document.documentElement.classList.remove('px-arrive');
    if (!overlay) return;
    var order = shuffle(tiles.slice());
    var max = 0;
    order.forEach(function (t) {
      var delay = Math.round(rand(0, 260));
      max = Math.max(max, delay);
      t.style.transition = 'transform .5s cubic-bezier(.16,1,.3,1), opacity .38s ease';
      t.style.transitionDelay = delay + 'ms';
      requestAnimationFrame(function () {
        t.style.opacity = '0';
        t.style.transform = 'scale(.2) rotate(' + t.dataset.r + 'deg)';
      });
    });
    setTimeout(function () {
      if (overlay) { overlay.remove(); overlay = null; tiles = []; }
    }, max + 520);
  }

  function navigate(href) {
    if (leaving) return;
    leaving = true;
    try { sessionStorage.setItem(NAV_KEY, '1'); } catch (e) {}
    cover(function () { window.location.href = href; });
  }

  /* 拦截站内链接 */
  document.addEventListener('click', function (e) {
    var a = e.target.closest('a');
    if (!a) return;
    var href = a.getAttribute('href');
    if (!href || href.charAt(0) === '#' || a.target === '_blank' || a.hasAttribute('download')) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (/^https?:/i.test(href) && href.indexOf(location.origin) !== 0) return;
    if (a.dataset.nav === 'off') return;
    e.preventDefault();
    navigate(href);
  });

  /* 回退时也重放 */
  window.addEventListener('pageshow', function (e) {
    if (e.persisted && sessionStorage.getItem(NAV_KEY)) {
      document.documentElement.classList.remove('px-arrive');
      if (overlay) { overlay.remove(); overlay = null; tiles = []; }
    }
  });

  /* ---------- 滚动显现 ---------- */
  function initReveal() {
    var els = document.querySelectorAll('.reveal');
    if (!els.length) return;
    if (!('IntersectionObserver' in window)) {
      els.forEach(function (el) { el.classList.add('in'); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); }
      });
    }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });
    els.forEach(function (el) { io.observe(el); });
  }

  /* ---------- 顶部进度 ---------- */
  function initProgress() {
    var bar = document.querySelector('.scroll-bar');
    if (!bar) return;
    var tick = function () {
      var h = document.documentElement.scrollHeight - window.innerHeight;
      bar.style.transform = 'scaleX(' + (h > 0 ? Math.min(1, window.scrollY / h) : 0) + ')';
    };
    window.addEventListener('scroll', tick, { passive: true });
    window.addEventListener('resize', tick);
    tick();
  }

  /* ---------- 鼠标跟随光斑 ---------- */
  function initSpotlight() {
    document.querySelectorAll('[data-spot]').forEach(function (el) {
      el.addEventListener('pointermove', function (e) {
        var r = el.getBoundingClientRect();
        el.style.setProperty('--mx', ((e.clientX - r.left) / r.width * 100) + '%');
        el.style.setProperty('--my', ((e.clientY - r.top) / r.height * 100) + '%');
      });
    });
  }

  function boot() {
    var arriving = document.documentElement.classList.contains('px-arrive');
    if (arriving) {
      try { sessionStorage.removeItem(NAV_KEY); } catch (e) {}
      buildOverlay();
      tiles.forEach(function (t) {
        t.style.transform = 'scale(1)';
        t.style.opacity = '1';
      });
      // 让首帧绘制后再揭开
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          setTimeout(uncover, 60);
        });
      });
    }
    initReveal();
    initProgress();
    initSpotlight();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.PixelNav = { go: navigate, cover: cover, uncover: uncover };
})();
