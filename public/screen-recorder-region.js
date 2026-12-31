// The overlay on which a part of the screen is chosen: drag to draw, drag the frame or its handles to adjust,
// the arrow keys to move it by a pixel, Enter to accept, Escape to leave. It answers with fractions of its own size.
(function () {
  'use strict';
  var bridge = window.screenRegion;
  var SMALLEST = 48;
  var frame = document.getElementById('frame'), size = document.getElementById('size');
  var actions = document.getElementById('actions'), confirm = document.getElementById('confirm'), cancel = document.getElementById('cancel');
  var start = document.getElementById('start'), presets = document.getElementById('presets');
  /** In pixels of the recording; only those that fit the screen are offered. */
  var SIZES = [[1920, 1080], [1280, 720], [1080, 1920], [720, 1280]];
  var box = null, drag = null, density = 1, last = null;

  function limit(value, low, high) { return Math.min(high, Math.max(low, value)); }
  function show() {
    var usable = !!box && box.w >= SMALLEST && box.h >= SMALLEST;
    document.body.classList.toggle('chosen', !!box);
    frame.hidden = !box;
    confirm.disabled = start.disabled = !usable;
    if (!box) { actions.style.left = actions.style.top = ''; return; }
    frame.style.left = box.x + 'px'; frame.style.top = box.y + 'px'; frame.style.width = box.w + 'px'; frame.style.height = box.h + 'px';
    size.textContent = Math.round(box.w * density) + ' × ' + Math.round(box.h * density);
    // Below the frame, above it when there is no room, and inside it when it fills the screen.
    var bar = actions.getBoundingClientRect();
    var top = box.y + box.h + 10;
    if (top + bar.height > innerHeight - 8) top = box.y - bar.height - 10;
    if (top < 8) top = box.y + box.h - bar.height - 16;
    actions.style.left = limit(box.x + box.w - bar.width, 8, innerWidth - bar.width - 8) + 'px';
    actions.style.top = limit(top, 8, innerHeight - bar.height - 8) + 'px';
  }
  /** Last time's frame, until it is touched: the window may still be growing to its size. */
  function place() {
    if (last) box = { x: last.x * innerWidth, y: last.y * innerHeight, w: last.width * innerWidth, h: last.height * innerHeight };
    show();
  }
  addEventListener('resize', place);
  addEventListener('pointerdown', function () { last = null; }, true);
  addEventListener('keydown', function () { last = null; }, true);
  function finish(result) { bridge.done(result); }
  function accept(now) {
    if (confirm.disabled || !box || drag) return;
    finish({ region: { x: box.x / innerWidth, y: box.y / innerHeight, width: box.w / innerWidth, height: box.h / innerHeight }, start: now });
  }
  /** Around the middle of the frame there is, or of the screen. */
  function resize(width, height) {
    var x = box ? box.x + box.w / 2 : innerWidth / 2, y = box ? box.y + box.h / 2 : innerHeight / 2;
    box = { x: Math.round(limit(x - width / 2, 0, innerWidth - width)), y: Math.round(limit(y - height / 2, 0, innerHeight - height)), w: width, h: height };
    show();
  }
  function offer() {
    SIZES.forEach(function (pixels) {
      var width = pixels[0] / density, height = pixels[1] / density;
      if (width > innerWidth || height > innerHeight || width < SMALLEST || height < SMALLEST) return;
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = pixels[0] + ' × ' + pixels[1];
      button.addEventListener('click', function () { button.blur(); resize(width, height); });
      presets.appendChild(button);
    });
  }

  addEventListener('pointerdown', function (event) {
    if (event.button !== 0 || actions.contains(event.target)) return;
    var edge = event.target.dataset ? event.target.dataset.edge : null;
    if (edge) drag = { kind: 'edge', edge: edge, from: Object.assign({}, box), x: event.clientX, y: event.clientY };
    else if (box && frame.contains(event.target)) drag = { kind: 'move', from: Object.assign({}, box), x: event.clientX, y: event.clientY };
    else drag = { kind: 'draw', x: event.clientX, y: event.clientY };
    // Capturing on the body also retargets clicks there, so a double-click inside the frame would be lost.
    var owner = drag.kind === 'move' ? frame : document.body;
    owner.setPointerCapture(event.pointerId);
  });
  addEventListener('pointermove', function (event) {
    if (!drag) return;
    var x = limit(event.clientX, 0, innerWidth), y = limit(event.clientY, 0, innerHeight), from = drag.from;
    if (drag.kind === 'draw') {
      if (!box && Math.hypot(x - drag.x, y - drag.y) < 4) return;
      box = { x: Math.min(x, drag.x), y: Math.min(y, drag.y), w: Math.abs(x - drag.x), h: Math.abs(y - drag.y) };
    } else if (drag.kind === 'move') {
      box = { x: limit(from.x + x - drag.x, 0, innerWidth - from.w), y: limit(from.y + y - drag.y, 0, innerHeight - from.h), w: from.w, h: from.h };
    } else {
      var left = from.x, top = from.y, right = from.x + from.w, bottom = from.y + from.h;
      if (drag.edge.includes('w')) left = Math.min(x, right - SMALLEST);
      if (drag.edge.includes('e')) right = Math.max(x, left + SMALLEST);
      if (drag.edge.includes('n')) top = Math.min(y, bottom - SMALLEST);
      if (drag.edge.includes('s')) bottom = Math.max(y, top + SMALLEST);
      left = Math.max(0, left); top = Math.max(0, top); right = Math.min(innerWidth, right); bottom = Math.min(innerHeight, bottom);
      box = { x: left, y: top, w: right - left, h: bottom - top };
    }
    show();
  });
  function drop() { if (drag && drag.kind === 'draw' && box && (box.w < SMALLEST || box.h < SMALLEST)) { box = null; show(); } drag = null; }
  addEventListener('pointerup', drop);
  addEventListener('pointercancel', drop);
  frame.addEventListener('dblclick', function (event) { if (event.target === frame) accept(confirm.hidden); });
  addEventListener('contextmenu', function (event) { event.preventDefault(); });
  var MOVES = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  addEventListener('keydown', function (event) {
    if (event.key === 'Escape') { event.preventDefault(); finish(null); }
    // On a focused button Enter presses that button.
    else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) { event.preventDefault(); accept(confirm.hidden); }
    else if (box && !drag && MOVES[event.key]) {
      event.preventDefault();
      var step = (event.shiftKey ? 10 : 1) / density, move = MOVES[event.key];
      box = { x: limit(box.x + move[0] * step, 0, innerWidth - box.w), y: limit(box.y + move[1] * step, 0, innerHeight - box.h), w: box.w, h: box.h };
      show();
    }
  });
  confirm.addEventListener('click', function () { accept(false); });
  start.addEventListener('click', function () { accept(true); });
  cancel.addEventListener('click', function () { finish(null); });
  bridge.onShow(function (options) {
    document.getElementById('hint').textContent = options.hint;
    confirm.hidden = options.confirm === null;
    confirm.textContent = options.confirm;
    cancel.textContent = options.cancel;
    start.textContent = options.start;
    if (confirm.hidden) {
      var key = document.createElement('kbd');
      key.textContent = 'Enter';
      start.appendChild(key);
    }
    density = options.density;
    offer();
    last = options.initial;
    place();
  });
  bridge.ready();
})();
