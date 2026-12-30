// The overlay on which a part of the screen is chosen: drag to draw, drag the frame or its handles to adjust,
// Enter to accept, Escape to leave. It answers with fractions of its own size.
(function () {
  'use strict';
  var bridge = window.screenRegion;
  var SMALLEST = 48;
  var frame = document.getElementById('frame'), size = document.getElementById('size');
  var actions = document.getElementById('actions'), confirm = document.getElementById('confirm'), cancel = document.getElementById('cancel');
  var box = null, drag = null, density = 1;

  function limit(value, low, high) { return Math.min(high, Math.max(low, value)); }
  function show() {
    var usable = !!box && box.w >= SMALLEST && box.h >= SMALLEST;
    document.body.classList.toggle('chosen', !!box);
    frame.hidden = !box;
    confirm.disabled = !usable;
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
  function finish(result) { bridge.done(result); }
  function accept() {
    if (confirm.disabled || !box) return;
    finish({ x: box.x / innerWidth, y: box.y / innerHeight, width: box.w / innerWidth, height: box.h / innerHeight });
  }

  addEventListener('pointerdown', function (event) {
    if (event.button !== 0 || actions.contains(event.target)) return;
    var edge = event.target.dataset ? event.target.dataset.edge : null;
    if (edge) drag = { kind: 'edge', edge: edge, from: Object.assign({}, box), x: event.clientX, y: event.clientY };
    else if (box && frame.contains(event.target)) drag = { kind: 'move', from: Object.assign({}, box), x: event.clientX, y: event.clientY };
    else drag = { kind: 'draw', x: event.clientX, y: event.clientY };
    document.body.setPointerCapture(event.pointerId);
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
  addEventListener('dblclick', function (event) { if (box && frame.contains(event.target)) accept(); });
  addEventListener('contextmenu', function (event) { event.preventDefault(); });
  addEventListener('keydown', function (event) {
    if (event.key === 'Escape') { event.preventDefault(); finish(null); }
    // On a focused button Enter presses that button.
    else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) { event.preventDefault(); accept(); }
  });
  confirm.addEventListener('click', accept);
  cancel.addEventListener('click', function () { finish(null); });
  bridge.onShow(function (options) {
    document.getElementById('hint').textContent = options.hint;
    confirm.textContent = options.confirm;
    cancel.textContent = options.cancel;
    density = options.density;
  });
  bridge.ready();
})();
