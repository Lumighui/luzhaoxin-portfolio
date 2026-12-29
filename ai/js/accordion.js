/* ============================================================
   accordion.js — 手风琴画廊
   ============================================================ */
(function () {
  var acc = document.getElementById('acc');
  if (!acc) return;

  var items = Array.prototype.slice.call(acc.querySelectorAll('.acc-item'));
  var isTouch = window.matchMedia('(max-width: 820px)').matches;

  function setActive(item) {
    if (!item || item.classList.contains('is-active')) return;
    items.forEach(function (i) { i.classList.toggle('is-active', i === item); });
  }

  items.forEach(function (item) {
    item.addEventListener('pointerenter', function (e) {
      if (isTouch || e.pointerType === 'touch') return;
      setActive(item);
    });
    item.addEventListener('click', function () { setActive(item); });
    item.addEventListener('focus', function () { setActive(item); });
    item.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setActive(item); }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        var i = items.indexOf(item);
        var next = items[(i + (e.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length];
        setActive(next);
        next.focus();
      }
    });
  });

  window.addEventListener('resize', function () {
    isTouch = window.matchMedia('(max-width: 820px)').matches;
  });
})();
