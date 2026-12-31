/* 工作台：本地上传 → 三视角识别 → 一致直接给结果 / 不一致转人工复核。
   与素材库共用同一套识别口径（见 ocr.js）；上传图片与结果只存在本页内存里，不写回任何文件、不进素材库。 */
import { decodeImage, toCanvas, ensureModel, recognize, agree, normalize, VIEWS } from './ocr.js';

var MIME = ['image/jpeg', 'image/png', 'image/webp'];
var EXT_OK = /\.(jpe?g|png|webp)$/i;
var MAX_BYTES = 20 * 1024 * 1024;
var MAX_PIXELS = 4000000;
var STEPS = ['读取图片', '加载识别模型', '原图', '中值3+CLAHE', '补边4px', '判定'];

var $ = function (id) { return document.getElementById(id); };
var el = {
  seg: document.querySelector('.seg[data-src]'), hint: $('src-hint'),
  lib: $('src-lib'), upload: $('src-upload'),
  drop: $('up-drop'), input: $('up-input'), err: $('up-err'),
  stage: $('up-stage'), img: $('up-img'), name: $('up-name'), size: $('up-size'),
  rerun: $('up-rerun'), reselect: $('up-reselect'), remove: $('up-remove'),
  progress: $('up-progress'), views: $('up-views'), final: $('up-final')
};
if (!el.drop) { throw new Error('工作台上传区缺失'); }

var state = { file: null, img: null, url: null, results: null, agree: false, done: false };

function esc(s) {
  return String(s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}
function fmtSize(n) { return n >= 1048576 ? (n / 1048576).toFixed(2) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }

function showError(msg) { el.err.textContent = msg; el.err.hidden = false; }
function hideError() { el.err.textContent = ''; el.err.hidden = true; }

function renderProgress(st) {
  var label = { todo: '等待', run: '进行中', done: '完成', fail: '失败' };
  el.progress.innerHTML = STEPS.map(function (name, i) {
    return '<li class="' + st[i] + '"><span>' + name + '</span><span>' + label[st[i]] + '</span></li>';
  }).join('');
}

/* 清掉识别结果与复核状态（保留图片） */
function resetResult() {
  state.results = null; state.agree = false; state.done = false;
  el.views.innerHTML = ''; el.final.innerHTML = ''; hideError();
}

/* 清掉图片、结果与复核状态 */
function clearAll() {
  if (state.url) { URL.revokeObjectURL(state.url); }
  state.file = null; state.img = null; state.url = null;
  resetResult();
  el.img.removeAttribute('src');
  el.name.textContent = ''; el.size.textContent = '';
  el.stage.hidden = true;
  el.progress.innerHTML = '';
}

function checkFile(file) {
  if (!file) { return '没有收到文件，请重新选择。'; }
  var typeOk = file.type ? MIME.indexOf(file.type) >= 0 : EXT_OK.test(file.name);
  if (!typeOk) {
    return '不支持的文件格式「' + (file.type || file.name) + '」，请上传 JPG / JPEG / PNG / WEBP 图片。';
  }
  if (file.size > MAX_BYTES) { return '图片过大（' + fmtSize(file.size) + '），请上传 20 MB 以内的图片。'; }
  return '';
}

function validatePlate(raw) {
  var s = String(raw || '').trim();
  if (!s) { return { ok: false, msg: '请输入最终车牌，不能为空。' }; }
  var norm = normalize(s);
  if (!norm) { return { ok: false, msg: '输入里没有车牌字符（只认汉字、数字和大写字母）。' }; }
  if (norm.length !== 7) {
    return { ok: false, msg: '按项目规则清洗后是「' + norm + '」（' + norm.length + ' 位），车牌需要 7 位。' };
  }
  if (!/^[\u4e00-\u9fa5][0-9A-Z]{6}$/.test(norm)) {
    return { ok: false, msg: '格式应为 1 位汉字省份简称 + 6 位数字或大写字母。' };
  }
  return { ok: true, value: norm };
}

function renderResult(results, ok) {
  var texts = results.map(function (r) { return r.text; });
  var maxLen = Math.max.apply(null, texts.map(function (t) { return t.length; }));
  var diff = [];
  for (var i = 0; i < maxLen; i++) {
    var set = {};
    texts.forEach(function (t) { set[t[i] || ''] = 1; });
    if (Object.keys(set).length > 1) { diff.push(i); }
  }
  function cell(r) {
    if (r.error) { return '识别失败'; }
    if (!r.text) { return '（空）'; }
    if (!diff.length) { return esc(r.text); }
    return r.text.split('').map(function (ch, i) {
      return diff.indexOf(i) >= 0 ? '<mark>' + esc(ch) + '</mark>' : esc(ch);
    }).join('');
  }
  el.views.innerHTML =
    '<table class="views"><tbody>' +
    results.map(function (r) {
      return '<tr><td>' + esc(r.name) + '</td><td class="plate">' + cell(r) +
             '</td><td class="sc">' + (r.error ? '—' : r.score.toFixed(4)) + '</td></tr>';
    }).join('') +
    '</tbody></table><div class="up-viewimgs"></div>';
  var box = el.views.querySelector('.up-viewimgs');
  results.forEach(function (r) {
    if (!r.view) { return; }                          // 识别失败的视角没有可展示的图
    var fig = document.createElement('figure');
    fig.appendChild(toCanvas(r.view));
    var cap = document.createElement('figcaption');
    cap.textContent = r.name;
    fig.appendChild(cap);
    box.appendChild(fig);
  });

  if (ok) {
    el.final.innerHTML =
      '<p class="dec pass">三个答案一致 → 放行原图答案</p>' +
      '<p class="fine">当前状态：识别一致，可放行</p>' +
      '<p class="fine">最终车牌</p>' +
      '<span class="plate-big">' + esc(texts[0]) + '</span>' +
      '<p class="fine">三个视角给出同一个答案，按规则 D 直接放行，不需要人工复核。</p>';
    return;
  }

  var bad = results.filter(function (r) { return r.error || !r.text; });
  var diffText = bad.length
    ? '有视角识别失败或结果为空（' + bad.map(function (r) { return r.name; }).join('、') + '），按不一致处理。'
    : (diff.length
        ? '差异位置：第 ' + diff.map(function (i) { return i + 1; }).join('、') + ' 位（表中已标出）。'
        : '三个视角的答案长度不同（表中已标出差异）。');
  el.final.innerHTML =
    '<p class="dec review">三视角答案不一致 → 转人工复核</p>' +
    '<p class="fine" id="up-status">当前状态：需人工审核（不自动放行，没有最终车牌）</p>' +
    '<p class="up-diff">' + diffText + '机器不替你选，请对照图片人工确认最终车牌。</p>' +
    '<div class="up-review">' +
      '<label for="up-plate">最终车牌（人工确认）</label>' +
      '<input id="up-plate" class="up-plate" type="text" autocomplete="off" spellcheck="false" placeholder="7 位：汉字省份 + 6 位数字/大写字母">' +
      '<button id="up-submit" class="btn primary" type="button">确认提交</button>' +
      '<p id="up-plate-err" class="up-err" role="alert" hidden></p>' +
    '</div>';
  var input = $('up-plate'), btn = $('up-submit'), errBox = $('up-plate-err');
  function submit() {
    if (state.done) { return; }
    var v = validatePlate(input.value);
    if (!v.ok) { errBox.textContent = v.msg; errBox.hidden = false; return; }
    state.done = true;
    errBox.hidden = true;
    input.disabled = true; btn.disabled = true;        // 避免重复提交
    $('up-status').textContent = '当前状态：人工已确认最终车牌';
    el.final.insertAdjacentHTML('beforeend',
      '<p class="up-done">人工确认的最终车牌：<b class="num">' + esc(v.value) +
      '</b>。已确认，不能重复提交；重新识别或重新上传可重新开始。</p>');
  }
  btn.addEventListener('click', submit);
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { submit(); } });
}

async function run() {
  if (!state.img) { return; }
  resetResult();
  var st = ['done', 'run', 'todo', 'todo', 'todo', 'todo'];
  renderProgress(st);
  try {
    await ensureModel();
    st[1] = 'done';
    renderProgress(st);
    var results = await recognize(state.img, function (i, s) {
      st[2 + i] = s;
      renderProgress(st);
    });
    st[5] = 'run';
    renderProgress(st);
    state.results = results;
    state.agree = agree(results);
    st[5] = 'done';
    renderProgress(st);
    renderResult(results, state.agree);
  } catch (e) {
    var i = st.indexOf('run');
    if (i >= 0) { st[i] = 'fail'; }
    renderProgress(st);
    showError('识别失败：' + (e && e.message ? e.message : String(e)));
  }
}

async function acceptFile(file) {
  clearAll();
  if (!file) { return; }
  var bad = checkFile(file);
  if (bad) { showError(bad); return; }
  renderProgress(['run', 'todo', 'todo', 'todo', 'todo', 'todo']);
  try {
    var img = await decodeImage(file);
    if (img.w * img.h > MAX_PIXELS) {
      showError('图片过大（' + img.w + '×' + img.h + ' 像素），请上传车牌裁剪图。');
      el.progress.innerHTML = '';
      return;
    }
    state.file = file; state.img = img;
    state.url = URL.createObjectURL(file);
    el.img.src = state.url;
    el.name.textContent = file.name;
    el.size.textContent = img.w + '×' + img.h + ' · ' + fmtSize(file.size);
    el.stage.hidden = false;
    await run();
  } catch (e) {
    showError('图片无法读取，请换一张图片重试。');
    el.progress.innerHTML = '';
  }
}

el.drop.addEventListener('click', function () { el.input.click(); });
el.drop.addEventListener('keydown', function (e) {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.input.click(); }
});
el.drop.addEventListener('dragover', function (e) { e.preventDefault(); el.drop.classList.add('over'); });
el.drop.addEventListener('dragleave', function () { el.drop.classList.remove('over'); });
el.drop.addEventListener('drop', function (e) {
  e.preventDefault();
  el.drop.classList.remove('over');
  var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (f) { acceptFile(f); }
});
el.input.addEventListener('change', function () {
  var f = el.input.files && el.input.files[0];
  el.input.value = '';                                  // 允许再次选同一个文件
  if (f) { acceptFile(f); }
});
el.rerun.addEventListener('click', function () { run(); });
el.reselect.addEventListener('click', function () { el.input.click(); });
el.remove.addEventListener('click', function () { clearAll(); });

el.seg.addEventListener('click', function (e) {
  var b = e.target.closest('button');
  if (!b) { return; }
  var v = b.getAttribute('data-v');
  Array.prototype.forEach.call(el.seg.querySelectorAll('button'), function (x) { x.classList.toggle('on', x === b); });
  el.lib.hidden = v !== 'lib';
  el.upload.hidden = v !== 'upload';
  el.hint.textContent = v === 'lib'
    ? '素材库：回放 dev 逐图预测（点缩略图或拖进工作台）。'
    : '本地上传：在浏览器里用同一个识别权重实时跑三视角；结果只留在本页，不写回文件。';
});
