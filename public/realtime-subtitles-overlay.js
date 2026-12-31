// The subtitle window of realtime subtitles. The main process sends the last sentences and how to show them.
(function () {
  'use strict';
  var bridge = window.subtitleOverlay;
  var body = document.body, lines = document.getElementById('lines'), note = document.getElementById('note');
  var unlock = document.getElementById('unlock'), grip = document.getElementById('grip');
  var shown = new Map(); // id → { node, main, second, until }
  var over = new Map(); // ids that had their time, with the text they had
  var view = null, runningSince = 0, dragging = false;
  var SHOWN = 2, FADE = 160, HINT = 8000;

  /** The two lines of a sentence: what the user reads first, and the other language under it. */
  function textOf(unit) {
    var translation = unit.translation, source = unit.source;
    if (view.display === 'source') return { main: source, mainKind: 'source', second: '' };
    var done = translation && translation.state === 'done';
    var coming = unit.status === 'partial' || translation && (translation.state === 'waiting' || translation.state === 'running');
    if (view.display === 'target') return done ? { main: translation.text, mainKind: 'target', second: '' } : coming ? { main: '…', mainKind: 'wait', second: '' } : { main: source, mainKind: 'source', second: '' };
    // The original keeps its place; the translation comes in above it.
    return done ? { main: translation.text, mainKind: 'target', second: source } : coming ? { main: '', mainKind: 'target', second: source } : { main: source, mainKind: 'source', second: '' };
  }
  function put(node, text) { if (node.textContent !== text) node.textContent = text; }
  /** Long enough to be read: six seconds, more for long sentences, never more than fourteen. */
  function stay(text) { return Math.min(14000, Math.max(6000, 2500 + 180 * text.length)); }

  function remove(id) {
    var entry = shown.get(id);
    if (!entry) return;
    shown.delete(id);
    entry.node.classList.add('leaving');
    setTimeout(function () { entry.node.remove(); mark(); }, FADE);
  }
  function mark() {
    var now = Date.now();
    var hint = !view || shown.size || lines.childElementCount ? '' : view.phase === 'starting' || view.phase === 'reconnecting' ? view.texts.connecting : view.phase === 'paused' ? view.texts.paused
      : view.phase !== 'running' ? '' : view.standby ? view.texts.standby : now - runningSince < HINT ? view.texts.waiting : '';
    put(note, hint);
    body.dataset.filled = String(lines.childElementCount > 0 || hint !== '');
  }

  /** An earlier sentence is shown whole or not at all. */
  function fit() {
    var nodes = Array.from(lines.children).filter(function (node) { return !node.classList.contains('leaving'); });
    nodes.forEach(function (node, index) { node.classList.toggle('hidden', index < nodes.length - 1 && node.offsetTop < 6); });
  }

  function draw(next) {
    if (next.phase === 'running' && (!view || view.phase !== 'running')) runningSince = Date.now();
    view = next;
    body.style.fontSize = view.style.fontSize + 'px';
    body.style.setProperty('--panel', String(view.style.opacity / 100));
    body.dataset.locked = String(view.style.locked);
    body.dataset.resting = String(view.phase === 'paused');
    var now = Date.now(), units = view.units.slice(-SHOWN), ids = new Set(units.map(function (unit) { return unit.id; }));
    Array.from(shown.keys()).forEach(function (id) { if (!ids.has(id)) remove(id); });
    Array.from(over.keys()).forEach(function (id) { if (!ids.has(id)) over.delete(id); });
    // What is being read stays bright until the next sentence can be read as well.
    var readable = units.reduce(function (last, unit, index) { return unit.status !== 'partial' && textOf(unit).main && textOf(unit).mainKind !== 'wait' ? index : last; }, -1);
    units.forEach(function (unit, index) {
      var text = textOf(unit), all = text.main + '\n' + text.second, entry = shown.get(unit.id);
      if (!all.trim()) return;
      if (!entry) {
        if (over.get(unit.id) === all) return;
        over.delete(unit.id);
        var node = document.createElement('div'), main = document.createElement('p'), second = document.createElement('p');
        node.className = 'unit';
        node.append(main, second);
        entry = { node: node, main: main, second: second, all: '', until: 0 };
        shown.set(unit.id, entry);
        lines.append(node);
      }
      entry.node.dataset.status = unit.status;
      entry.node.classList.toggle('earlier', index < readable);
      entry.main.className = 'main ' + text.mainKind;
      entry.second.className = 'second source';
      put(entry.main, text.main);
      put(entry.second, text.second);
      // Every change gives it its time again.
      if (entry.all !== all) { entry.all = all; entry.until = now + stay(text.main || text.second); }
      if (unit.status === 'partial') entry.until = Math.max(entry.until, now + 3000);
    });
    var busy = view.phase === 'stopping' || view.phase === 'starting';
    document.querySelectorAll('button').forEach(function (button) {
      var action = button.dataset.action;
      var name = action === 'pause' ? (view.phase === 'paused' ? view.texts.resume : view.texts.pause) : action === 'lock' ? (view.style.locked ? view.texts.unlock : view.texts.lock) : view.texts[action];
      if (button.title !== name) { button.title = name; button.setAttribute('aria-label', name); }
      button.disabled = action === 'pause' && busy || action === 'stop' && view.phase === 'stopping';
    });
    mark();
    fit();
  }

  addEventListener('resize', fit);
  bridge.onView(draw);
  setInterval(function () {
    if (!view) return;
    var now = Date.now();
    shown.forEach(function (entry, id) { if (view.phase !== 'paused' && now > entry.until) { over.set(id, entry.all); remove(id); } });
    mark();
  }, 500);

  function hover(on) { if (body.dataset.hover !== String(on)) body.dataset.hover = String(on); }
  var overLock = false;
  function lockHover(on) { if (on !== overLock) { overLock = on; bridge.hover(on); } }
  addEventListener('mousemove', function (event) {
    hover(true);
    if (!view || !view.style.locked) { overLock = false; return; }
    var box = unlock.getBoundingClientRect();
    lockHover(event.clientX >= box.left - 4 && event.clientX <= box.right + 4 && event.clientY >= box.top - 4 && event.clientY <= box.bottom + 4);
  });
  document.documentElement.addEventListener('mouseleave', function () { if (!dragging) hover(false); if (view && view.style.locked) lockHover(false); });
  addEventListener('click', function (event) {
    var button = event.target.closest ? event.target.closest('button') : null;
    if (!button || button.disabled) return;
    overLock = false;
    bridge.press(button.dataset.action);
  });
  addEventListener('pointerdown', function (event) {
    if (event.button !== 0 || event.target.closest('button') || view && view.style.locked) return;
    dragging = true;
    body.setPointerCapture(event.pointerId);
    bridge.move(grip.contains(event.target) ? 'resize' : 'move', event.screenX, event.screenY);
  });
  addEventListener('pointermove', function (event) { if (dragging) bridge.move('drag', event.screenX, event.screenY); });
  function drop(event) { if (dragging) { dragging = false; bridge.move('end', event.screenX, event.screenY); } }
  addEventListener('pointerup', drop);
  addEventListener('pointercancel', drop);
  addEventListener('contextmenu', function (event) { event.preventDefault(); });
  bridge.ready();
})();
