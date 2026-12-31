// The subtitle window of realtime subtitles. The main process sends the last sentences and how to show them.
(function () {
  'use strict';
  var bridge = window.subtitleOverlay;
  var body = document.body, lines = document.getElementById('lines'), note = document.getElementById('note');
  var unlock = document.getElementById('unlock');
  var shown = new Map(); // id → { node, main, second, until }
  var over = new Map(); // ids that had their time, with the text they had
  var view = null, runningSince = 0, dragging = false;
  var FADE = 160, HINT = 8000;
  var FONTS = { sans: '', serif: '"Songti SC", "Hiragino Mincho ProN", "Yu Mincho", "SimSun", "Noto Serif CJK SC", serif' };

  /** The two lines of a sentence: what the user reads first, and the other language under it. */
  function textOf(unit) {
    var translation = unit.translation, source = unit.source;
    if (view.display === 'source') return { main: source, mainKind: 'source', second: '' };
    var done = translation && translation.state === 'done';
    if (!done && unit.draft) return { main: unit.draft.text, mainKind: 'target draft', second: view.display === 'target' ? '' : source };
    var coming = unit.status === 'partial' || translation && (translation.state === 'waiting' || translation.state === 'running');
    if (view.display === 'target') return done ? { main: translation.text, mainKind: 'target', second: '' } : coming ? { main: '…', mainKind: 'wait', second: '' } : { main: source, mainKind: 'source', second: '' };
    // The original keeps its place; the translation comes in above it.
    return done ? { main: translation.text, mainKind: 'target', second: source } : coming ? { main: '', mainKind: 'target', second: source } : { main: source, mainKind: 'source', second: '' };
  }
  function put(node, text) { if (node.textContent !== text) node.textContent = text; }
  /** Long enough to be read: six seconds, more for long sentences, never more than fourteen. */
  function stay(text) { return Math.min(14000, Math.max(6000, 2500 + 180 * text.length)); }

  function remove(id, replaced) {
    var entry = shown.get(id);
    if (!entry) return;
    shown.delete(id);
    // An outgoing item in the flex layout would push a new one out of view while fading.
    if (replaced) { entry.node.remove(); return; }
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

  function dark(color) { return parseInt(color.slice(1, 3), 16) + parseInt(color.slice(3, 5), 16) + parseInt(color.slice(5, 7), 16) < 384; }
  function dress(style) {
    var set = function (name, value) { body.style.setProperty(name, String(value)); };
    body.style.fontSize = style.fontSize + 'px';
    body.style.fontFamily = FONTS[style.font] || '';
    set('--panel', style.opacity / 100);
    set('--back', style.background);
    set('--color', style.color);
    set('--source', style.sourceColor);
    set('--second', style.sourceSize / 100 + 'em');
    set('--weight', style.bold ? 600 : 400);
    set('--align', style.align);
    // Light around dark text, dark around light text.
    set('--edge', dark(style.color) ? '255 255 255' : '0 0 0');
    body.dataset.edgeStyle = style.edge;
    body.dataset.first = style.first;
    body.dataset.light = String(style.background === '#ffffff');
    body.dataset.locked = String(style.locked);
  }

  var playout = window.createSubtitlePlayout();
  var tick = 0;

  function identify(entry, unit, text) {
    var mark = view.style.speakerMark, badge = unit.badge, node = entry.node;
    var leading = text.second && (!text.main || view.style.first === 'source') ? entry.second : entry.main;
    [entry.main, entry.second].forEach(function (line) {
      if (line !== leading || !badge || mark === 'off') {
        line.removeAttribute('data-speaker');
        line.removeAttribute('data-marker');
        return;
      }
      line.dataset.speaker = badge.label;
      line.dataset.marker = mark;
      line.style.setProperty('--speaker-color', body.dataset.light === 'true' ? badge.dark : badge.light);
    });
    node.classList.toggle('reading', unit.id === playout.focus());
  }

  /** A user can resize the window to less than a bilingual line. First fit both languages,
   * then prefer the primary text, and only then show an ellipsis rather than half a glyph.
   * This is a local reading adjustment; it never changes the selected font or the transcript. */
  function fitPrimary(node) {
    var space = lines.clientHeight - 22;
    if (space <= 0 || node.offsetHeight <= space) return;
    var size = view.style.fontSize, floor = Math.max(14, Math.floor(size * .76));
    while (size > floor && node.offsetHeight > space) {
      size = Math.max(floor, Math.floor(size * .9));
      node.style.fontSize = size + 'px';
    }
    if (node.offsetHeight <= space) return;
    node.classList.add('compact');
    var main = node.querySelector('.main'), secondary = node.querySelector('.second');
    var visible = main.textContent ? main : secondary;
    if (visible === main && secondary.dataset.speaker) {
      main.dataset.speaker = secondary.dataset.speaker;
      main.dataset.marker = secondary.dataset.marker;
      main.style.setProperty('--speaker-color', secondary.style.getPropertyValue('--speaker-color'));
      secondary.removeAttribute('data-speaker');
    }
    node.style.fontSize = Math.min(size, Math.floor(space / 1.5)) + 'px';
    var height = parseFloat(getComputedStyle(visible).lineHeight);
    node.style.setProperty('--line-limit', Math.max(1, Math.floor(space / height)));
  }

  /** An earlier sentence is shown whole or not at all, and the background is behind what is shown. */
  function fit() {
    var nodes = Array.from(lines.children).filter(function (node) { return !node.classList.contains('leaving'); });
    // Make room for the fresh translation before dropping a previous sentence. A label
    // and a draft are part of their unit and can never float on their own.
    var focus = nodes.find(function (node) { return node.classList.contains('reading'); });
    nodes.forEach(function (node) { node.classList.remove('deferred', 'compact'); node.style.removeProperty('font-size'); });
    var primary = focus || nodes[nodes.length - 1];
    if (primary) fitPrimary(primary);
    // A burst can use two places from the outset. Fit both complete pairs together before
    // choosing to show just the first row, without changing the requested window size.
    if (focus && nodes.length === 2 && nodes[0] === focus && focus.offsetTop < 6 &&
        nodes.every(function (n) { return n.classList.contains('translated'); })) {
      var min = Math.max(14, Math.floor(view.style.fontSize * .78));
      for (var size = view.style.fontSize; size > min && focus.offsetTop < 6;) {
        size = Math.max(min, Math.floor(size * .9));
        nodes.forEach(function (n) { n.style.fontSize = size + 'px'; });
      }
      if (focus.offsetTop < 6) {
        nodes.forEach(function (n) { n.style.removeProperty('font-size'); });
        fitPrimary(focus);
      }
    }
    if (focus && focus.offsetTop < 6) {
      nodes.forEach(function (node) { if (node !== focus) node.classList.add('deferred'); });
    }
    nodes.forEach(function (node, index) {
      node.classList.toggle('hidden', node.classList.contains('deferred') || (node !== focus && index < nodes.length - 1 && node.offsetTop < 6));
    });
    nodes.forEach(function (node) {
      if (node.classList.contains('translated') && !node.classList.contains('hidden') && node.offsetHeight > 0 && node.offsetTop >= 0) {
        playout.displayed(node.dataset.unit, Date.now(), node.querySelector('.main').textContent.length);
      }
    });
    var first = nodes.find(function (node) { return !node.classList.contains('hidden'); }), top = first ? first.offsetTop : note.offsetTop;
    body.style.setProperty('--top', Math.max(0, top - 10) + 'px');
  }

  function draw(next) {
    if (next.phase === 'running' && (!view || view.phase !== 'running')) runningSince = Date.now();
    view = next;
    dress(view.style);
    body.dataset.preview = String(view.preview);
    body.dataset.adjusting = String(view.adjusting);
    body.dataset.resting = String(view.phase === 'paused');
    body.dataset.mic = String(!!view.microphone && view.phase !== 'paused' && view.phase !== 'idle');
    document.getElementById('mic').setAttribute('aria-label', view.texts.microphone);
    var now = Date.now(), units = playout.choose(view, now), ids = new Set(units.map(function (unit) { return unit.id; }));
    if (units.some(function (u) { return !shown.has(u.id); })) {
      lines.querySelectorAll('.leaving').forEach(function (node) { node.remove(); });
    }
    Array.from(shown.keys()).forEach(function (id) { if (!ids.has(id)) remove(id, true); });
    Array.from(over.keys()).forEach(function (id) { if (!ids.has(id)) over.delete(id); });
    // What is being read stays bright until the next sentence can be read as well.
    var readable = units.reduce(function (last, unit, index) { return unit.status !== 'partial' && textOf(unit).main && textOf(unit).mainKind !== 'wait' ? index : last; }, -1);
    units.forEach(function (unit, index) {
      var text = textOf(unit), all = text.main + '\n' + text.second, entry = shown.get(unit.id);
      if (!all.trim()) return;
      if (!entry) {
        if (over.get(unit.id) === all && !view.style.keep) return;
        over.delete(unit.id);
        var node = document.createElement('div'), main = document.createElement('p'), second = document.createElement('p');
        node.className = 'unit';
        node.append(main, second);
        entry = { node: node, main: main, second: second, all: '', until: 0 };
        shown.set(unit.id, entry);
        // One that comes back goes to its place, above those that were said after it.
        var after = units.slice(index + 1).map(function (one) { return shown.get(one.id); }).find(Boolean);
        lines.insertBefore(node, after ? after.node : null);
      }
      entry.node.dataset.status = unit.status;
      entry.node.dataset.unit = unit.id;
      entry.node.classList.toggle('translated', !!(unit.translation && unit.translation.state === 'done' && view.display !== 'source'));
      entry.node.classList.toggle('earlier', index < readable);
      entry.main.className = 'main ' + text.mainKind;
      entry.second.className = 'second source';
      put(entry.main, text.main);
      put(entry.second, text.second);
      identify(entry, unit, text);
      // Every change gives it its time again.
      if (entry.all !== all) { entry.all = all; entry.until = now + stay(text.main || text.second); }
      if (unit.status === 'partial') entry.until = Math.max(entry.until, now + 3000);
    });
    var busy = view.phase === 'stopping' || view.phase === 'starting';
    document.querySelectorAll('button').forEach(function (button) {
      var action = button.dataset.action;
      var name = action === 'pause' ? (view.phase === 'paused' ? view.texts.resume : view.texts.pause) : action === 'lock' ? (view.style.locked ? view.texts.unlock : view.texts.lock) : action === 'hide' && view.preview ? view.texts.closePreview : view.texts[action];
      if (button.title !== name) { button.title = name; button.setAttribute('aria-label', name); }
      if (action === 'adjust') button.setAttribute('aria-pressed', String(view.adjusting));
      button.disabled = action === 'pause' && busy || action === 'stop' && view.phase === 'stopping';
    });
    mark();
    fit();
  }

  addEventListener('resize', function () { if (view) draw(view); });
  bridge.onView(draw);
  setInterval(function () {
    if (!view) return;
    if (playout.due(Date.now())) draw(view);
    if (++tick % 5) return;
    var now = Date.now(), stays = view.preview || view.adjusting || view.style.keep || view.phase === 'paused';
    shown.forEach(function (entry, id) { if (!stays && now > entry.until) { over.set(id, entry.all); remove(id); } });
    mark();
    fit();
  }, 100);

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
    var held = event.target.closest('[data-edge]');
    if (held) bridge.move('resize', event.screenX, event.screenY, held.dataset.edge); else bridge.move('move', event.screenX, event.screenY);
  });
  addEventListener('pointermove', function (event) { if (dragging) bridge.move('drag', event.screenX, event.screenY); });
  function drop(event) { if (dragging) { dragging = false; bridge.move('end', event.screenX, event.screenY); } }
  addEventListener('pointerup', drop);
  addEventListener('pointercancel', drop);
  addEventListener('contextmenu', function (event) { event.preventDefault(); });
  bridge.ready();
})();
