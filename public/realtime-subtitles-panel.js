// The panel beside the subtitle window: how the subtitles look and where they are. Every change shows at once in
// the window itself; the main process checks it and keeps it.
(function () {
  'use strict';
  var bridge = window.subtitleOverlay, rows = document.getElementById('rows'), sheet = document.getElementById('sheet');
  var COLORS = ['#ffffff', '#ffe45c', '#7fe3ff', '#93f0a8', '#ffb3cf', '#ffb35c', '#111113'], BACKGROUNDS = ['#0a0a0c', '#14264a', '#ffffff'];
  var LOOKS = {
    lookClassic: { color: '#ffffff', sourceColor: '#ffffff', edge: 'shadow', background: '#0a0a0c', opacity: 65 },
    lookOutline: { color: '#ffffff', sourceColor: '#ffffff', edge: 'outline', background: '#0a0a0c', opacity: 0 },
    lookYellow: { color: '#ffe45c', sourceColor: '#ffffff', edge: 'outline', background: '#0a0a0c', opacity: 0 },
    lookLight: { color: '#111113', sourceColor: '#111113', edge: 'none', background: '#ffffff', opacity: 90 },
  };
  var view = null, refresh = [], sentHeight = 0;
  function style(change) { bridge.adjust({ style: change }); }
  function make(tag, className) { var node = document.createElement(tag); if (className) node.className = className; if (tag === 'button') node.type = 'button'; return node; }
  function row(name, control, className) {
    var node = make('div', 'row' + (className ? ' ' + className : '')), label = make('span');
    label.id = 'label-' + name;
    control.setAttribute('aria-labelledby', label.id);
    node.append(label, control);
    rows.append(node);
    refresh.push(function () { label.textContent = view.texts[name]; });
    return node;
  }
  /** One of several; the arrow keys move between them. */
  function choice(className, values, text, now, pick) {
    var node = make('div', className);
    node.setAttribute('role', 'radiogroup');
    var buttons = values.map(function (value) {
      var button = make('button');
      button.setAttribute('role', 'radio');
      button.dataset.value = value;
      button.addEventListener('click', function () { pick(value); });
      node.append(button);
      return button;
    });
    node.addEventListener('keydown', function (event) {
      var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key], at = buttons.indexOf(document.activeElement);
      if (!step || at < 0) return;
      event.preventDefault();
      var next = buttons[(at + step + buttons.length) % buttons.length];
      next.focus();
      next.click();
    });
    refresh.push(function () {
      var current = now(), any = values.indexOf(current) >= 0;
      buttons.forEach(function (button, index) {
        var on = values[index] === current;
        button.setAttribute('aria-checked', String(on));
        button.tabIndex = on || !any && index === 0 ? 0 : -1;
        text(button, values[index]);
      });
    });
    return node;
  }
  function options(name, values, texts, now, pick, className) {
    return row(name, choice('options', values, function (button, value) { button.textContent = button.title = texts ? view.texts[texts[values.indexOf(value)]] : value; }, now, pick), className);
  }
  function setting(key) { return function () { return view.style[key]; }; }
  function change(key) { return function (value) { var next = {}; next[key] = value; style(next); }; }
  function swatches(name, key, values) {
    return row(name, choice('swatches', values, function (button, value) { button.style.setProperty('--swatch', value); button.setAttribute('aria-label', value); }, setting(key), change(key)));
  }
  function range(name, key, min, max, step, unit, className) {
    var box = make('div', 'range'), input = make('input'), output = make('output');
    input.type = 'range'; input.min = min; input.max = max; input.step = step; input.dataset.key = key;
    box.append(input, output);
    row(name, box, className);
    input.setAttribute('aria-labelledby', 'label-' + name);
    var show = function (value) { output.textContent = value + unit; input.style.setProperty('--at', (value - min) / (max - min) * 100 + '%'); };
    input.addEventListener('input', function () { show(input.value); change(key)(Number(input.value)); });
    // The window grows with its text; the panel makes room when the slider is let go.
    input.addEventListener('change', function () { bridge.adjust({ settled: true }); });
    refresh.push(function () { if (!input.matches(':active')) { input.value = view.style[key]; show(view.style[key]); } });
    return box.parentNode;
  }
  function toggle(name, key) {
    var button = make('button', 'switch');
    button.setAttribute('role', 'switch');
    button.dataset.key = key;
    button.addEventListener('click', function () { change(key)(!view.style[key]); });
    refresh.push(function () { button.setAttribute('aria-checked', String(view.style[key])); });
    return row(name, button, 'wide');
  }

  var names = Object.keys(LOOKS);
  var looks = choice('looks', names, function (button, value) { button.textContent = button.title = view.texts[value]; },
    function () { return names.find(function (name) { return Object.keys(LOOKS[name]).every(function (key) { return LOOKS[name][key] === view.style[key]; }); }); }, function (name) { style(LOOKS[name]); });
  refresh.push(function () { looks.setAttribute('aria-label', view.texts.look); });
  rows.append(looks);
  options('show', ['bilingual', 'target', 'source'], ['bilingual', 'target', 'source'], function () { return view.display; }, function (value) { bridge.adjust({ display: value }); });
  var first = options('first', ['target', 'source'], ['targetFirst', 'sourceFirst'], setting('first'), change('first'));
  range('size', 'fontSize', 16, 96, 2, 'px', 'apart');
  var sourceSize = range('sourceSize', 'sourceSize', 50, 100, 5, '%');
  options('speakerMark', ['name', 'color', 'off'], ['speakerName', 'speakerColor', 'speakerOff'], setting('speakerMark'), change('speakerMark'));
  options('font', ['sans', 'serif'], ['sans', 'serif'], setting('font'), change('font'));
  toggle('bold', 'bold');
  var color = swatches('color', 'color', COLORS);
  color.classList.add('apart');
  var sourceColor = swatches('sourceColor', 'sourceColor', COLORS);
  options('edge', ['none', 'shadow', 'outline'], ['edgeNone', 'edgeShadow', 'edgeOutline'], setting('edge'), change('edge'));
  swatches('background', 'background', BACKGROUNDS);
  range('opacity', 'opacity', 0, 100, 5, '%');
  options('align', ['left', 'center', 'right'], ['left', 'center', 'right'], setting('align'), change('align'), 'apart');
  options('sentences', [1, 2, 3, 4], null, setting('sentences'), function (value) { change('sentences')(value); bridge.adjust({ settled: true }); });
  toggle('keep', 'keep');
  // A place is gone to, not kept: the window can be dragged away from it.
  options('place', ['top', 'middle', 'bottom', 'wide'], ['top', 'middle', 'bottom', 'wide'], function () { return null; }, function (value) { bridge.adjust({ place: value }); }, 'apart');
  function enable(node, on) { node.setAttribute('aria-disabled', String(!on)); node.querySelectorAll('button, input').forEach(function (one) { one.disabled = !on; }); }

  bridge.onView(function (next) {
    view = next;
    document.getElementById('title').textContent = view.texts.panelTitle;
    var close = document.getElementById('close');
    close.title = view.texts.close;
    close.setAttribute('aria-label', view.texts.close);
    document.getElementById('reset').textContent = view.texts.reset;
    refresh.forEach(function (one) { one(); });
    // What the window does not show has nothing to set.
    enable(first, view.display === 'bilingual');
    enable(sourceSize, view.display === 'bilingual');
    enable(color, view.display !== 'source');
    enable(sourceColor, view.display !== 'target');
    var height = Math.ceil(sheet.scrollHeight);
    if (height !== sentHeight) { sentHeight = height; bridge.adjust({ height: height }); }
  });
  document.getElementById('close').addEventListener('click', function () { bridge.adjust({ close: true }); });
  document.getElementById('reset').addEventListener('click', function () { bridge.adjust({ reset: true }); });
  addEventListener('keydown', function (event) { if (event.key === 'Escape') bridge.adjust({ close: true }); });
  addEventListener('contextmenu', function (event) { event.preventDefault(); });
  bridge.ready();
})();
