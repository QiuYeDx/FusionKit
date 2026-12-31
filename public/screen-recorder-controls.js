// The floating controls of a screen recording. The main process sends what they show and does what they ask for.
(function () {
  'use strict';
  var bridge = window.screenControls;
  var clock = document.getElementById('clock'), rate = document.getElementById('rate');
  var pause = document.getElementById('pause'), mute = document.getElementById('mute'), stop = document.getElementById('stop');
  function name(button, text) { if (button.title !== text) { button.title = text; button.setAttribute('aria-label', text); } }
  bridge.onState(function (state) {
    var waiting = state.phase === 'countdown', busy = state.phase === 'stopping';
    document.body.dataset.phase = state.phase;
    document.body.dataset.muted = String(state.muted === true);
    clock.textContent = state.clock;
    rate.textContent = state.rate ? state.rate.fps + ' fps' : '';
    rate.dataset.slow = String(!!state.rate && state.rate.slow);
    pause.hidden = waiting;
    mute.hidden = waiting || state.muted === null;
    pause.disabled = mute.disabled = stop.disabled = busy;
    name(pause, state.phase === 'paused' ? state.texts.resume : state.texts.pause);
    name(mute, state.muted ? state.texts.unmute : state.texts.mute);
    name(stop, waiting ? state.texts.cancel : state.texts.stop);
  });
  addEventListener('click', function (event) {
    var button = event.target.closest ? event.target.closest('button') : null;
    if (button && !button.disabled) bridge.press(button.dataset.action);
  });
  addEventListener('contextmenu', function (event) { event.preventDefault(); });
  bridge.ready();
})();
