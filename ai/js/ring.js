/* ============================================================
   ring.js — 环形画廊（3D 弧形排布 / 拖拽切换）
   ============================================================ */
(function () {
  var ring = document.getElementById('ring');
  if (!ring) return;

  var cards = Array.prototype.slice.call(ring.querySelectorAll('.ring-card'));
  var n = cards.length;
  var active = 0;
  var dots = document.querySelectorAll('#dots i');
  var prevBtn = document.getElementById('prev');
  var nextBtn = document.getElementById('next');

  var GAP = 78;      /* 两侧卡片的横向偏移（% 卡片宽度） */
  var ROT = 24;       /* 两侧旋转角 */
  var DEPTH = 130;    /* 后退距离 px */

  function layout() {
    cards.forEach(function (card, i) {
      var d = (i - active + n) % n;
      var off = d === 0 ? 0 : (d === 1 ? 1 : -1);
      card.style.transform =
        'translateX(' + (off * GAP) + '%) rotateY(' + (-off * ROT) + 'deg) translateZ(' + (off ? -DEPTH : 0) + 'px)';
      card.classList.toggle('is-center', off === 0);
      card.classList.toggle('is-side', off !== 0);
      card.setAttribute('aria-current', off === 0 ? 'true' : 'false');
      card.style.zIndex = off === 0 ? 3 : 2;
    });
    dots.forEach(function (d, i) { d.classList.toggle('on', i === active); });
  }

  function go(i) {
    active = ((i % n) + n) % n;
    layout();
  }

  function next() { go(active + 1); }
  function prev() { go(active - 1); }

  if (nextBtn) nextBtn.addEventListener('click', function (e) { e.preventDefault(); next(); });
  if (prevBtn) prevBtn.addEventListener('click', function (e) { e.preventDefault(); prev(); });

  /* 拖拽 */
  var down = false, sx = 0, sy = 0, dx = 0, moved = false, lockUntil = 0;

  ring.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    down = true; moved = false; sx = e.clientX; sy = e.clientY; dx = 0;
    ring.classList.add('dragging');
  });

  window.addEventListener('pointermove', function (e) {
    if (!down) return;
    dx = e.clientX - sx;
    var dy = e.clientY - sy;
    if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) moved = true;
  });

  window.addEventListener('pointerup', function () {
    if (!down) return;
    down = false;
    ring.classList.remove('dragging');
    if (Math.abs(dx) > 46) {
      lockUntil = Date.now() + 320;
      if (dx < 0) next(); else prev();
    }
  });

  /* 拖完不要触发链接跳转 */
  ring.addEventListener('click', function (e) {
    if (Date.now() < lockUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  /* 滚轮 */
  var wheelLock = 0;
  ring.addEventListener('wheel', function (e) {
    var now = Date.now();
    if (now < wheelLock) return;
    if (Math.abs(e.deltaY) < 6 && Math.abs(e.deltaX) < 6) return;
    wheelLock = now + 620;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      if (e.deltaX > 0) next(); else prev();
    } else {
      if (e.deltaY > 0) next(); else prev();
    }
  }, { passive: true });

  /* 键盘 */
  window.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowRight') next();
    if (e.key === 'ArrowLeft') prev();
  });

  window.addEventListener('resize', function () { layout(); });

  layout();

  window.RingGallery = { go: go, next: next, prev: prev, get active() { return active; } };
})();
