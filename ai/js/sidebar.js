/* ============================================================
   sidebar.js — 线条侧栏（靠近时文字位移）
   ============================================================ */
(function () {
  var side = document.getElementById('lineSide');
  if (!side) return;

  var items = Array.prototype.slice.call(side.querySelectorAll('.ls-item'));
  var MAX_SHIFT = 16;
  var RADIUS = 130;
  var target = items.map(function () { return 0; });
  var current = items.map(function () { return 0; });
  var raf = null;
  var isMobile = window.matchMedia('(max-width: 860px)').matches;

  function render() {
    var busy = false;
    current.forEach(function (v, i) {
      var nv = v + (target[i] - v) * 0.16;
      current[i] = Math.abs(nv - target[i]) < 0.05 ? target[i] : nv;
      if (Math.abs(nv - target[i]) >= 0.05) busy = true;
      items[i].style.transform = 'translateX(' + current[i].toFixed(2) + 'px)';
    });
    raf = busy ? requestAnimationFrame(render) : null;
  }

  function kick() { if (!raf) raf = requestAnimationFrame(render); }

  if (!isMobile) {
    side.addEventListener('pointermove', function (e) {
      items.forEach(function (el, i) {
        var r = el.getBoundingClientRect();
        var cy = r.top + r.height / 2;
        var d = Math.abs(e.clientY - cy);
        var f = Math.max(0, 1 - d / RADIUS);
        target[i] = Math.pow(f, 1.6) * MAX_SHIFT;
      });
      kick();
    });

    side.addEventListener('pointerleave', function () {
      target = items.map(function () { return 0; });
      kick();
    });
  }

  items.forEach(function (el, i) {
    el.addEventListener('click', function (e) {
      e.preventDefault();
      items.forEach(function (x) { x.classList.remove('is-active'); });
      el.classList.add('is-active');
      if (window.RingGallery) window.RingGallery.go(i);
    });
  });

  /* 画廊切换时同步侧栏高亮 */
  var last = -1;
  setInterval(function () {
    if (!window.RingGallery) return;
    var a = window.RingGallery.active;
    if (a !== last) {
      last = a;
      items.forEach(function (x, i) { x.classList.toggle('is-active', i === a); });
    }
  }, 220);
})();
