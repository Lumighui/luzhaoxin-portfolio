/* 进场动画（提示词 Reveal）：给 main 的直接子块加 .rv，进入视口后淡入；无 JS / 关闭动效时不动任何内容。 */
(function () {
  'use strict';
  if (!('IntersectionObserver' in window)) { return; }
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) { return; }
  var blocks = Array.prototype.slice.call(document.querySelectorAll('main > *'))
    .filter(function (el) { return !el.hasAttribute('hidden') && !el.classList.contains('apx-layout'); });
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    });
  }, { threshold: 0.15 });
  blocks.forEach(function (el, i) {
    /* 首屏已可见的块不做淡入：页面一打开就能看到主体内容，不会先空白再出现 */
    if (el.getBoundingClientRect().top < window.innerHeight) { return; }
    el.classList.add('rv');
    if (i % 5) { el.classList.add('d' + (i % 5)); }
    io.observe(el);
  });
})();
