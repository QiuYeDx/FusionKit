// The hidden capture page of the audio recorder (docs/features/audio-recorder/design.md §5).
// It only captures and reports PCM; every decision is made by the main process.
// `window.recorderHost` is the narrow bridge of electron/preload/audio-recorder-host.ts.
(function () {
  'use strict';
  var bridge = window.recorderHost;
  var SAMPLE_RATE = 48000;
  var context = null;
  var track = null;
  var nodes = [];
  var generation = 0;
  var watchInputs = null;

  function release() {
    generation += 1;
    if (watchInputs) { navigator.mediaDevices.removeEventListener('devicechange', watchInputs); watchInputs = null; }
    nodes.forEach(function (node) { try { node.disconnect(); } catch (error) { /* already gone */ } });
    nodes = [];
    if (track) { try { track.stop(); } catch (error) { /* already stopped */ } track = null; }
    if (context) { var closing = context; context = null; closing.close().catch(function () {}); }
  }

  // Test builds only: a tone instead of the system sound, so the whole chain can be tested without a sound card.
  function syntheticTrack(ctx) {
    var oscillator = ctx.createOscillator();
    oscillator.frequency.value = 1000;
    var gain = ctx.createGain();
    gain.gain.value = 0.25;
    var destination = ctx.createMediaStreamDestination();
    oscillator.connect(gain);
    gain.connect(destination);
    oscillator.start();
    nodes.push(oscillator, gain, destination);
    return destination.stream.getAudioTracks()[0];
  }

  // The list never opens a stream. Names can be unavailable until audio access is granted.
  async function inputs(synthetic) {
    if (synthetic) return [{ id: 'mic-test', label: 'USB Microphone' }, { id: 'line-test', label: 'Line In' }];
    var devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(function (device) {
      return device.kind === 'audioinput' && device.deviceId && !['default', 'communications'].includes(device.deviceId);
    }).slice(0, 256).map(function (device) { return { id: device.deviceId, label: device.label.slice(0, 256) }; });
  }

  async function start(command) {
    release();
    var mine = generation;
    try {
      context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
      var inputId = command.inputId;
      var inputLabel;
      if (command.synthetic) {
        if (inputId) {
          var fake = await inputs(true);
          var chosen = inputId === 'default' ? fake[0] : fake.find(function (d) { return d.id === inputId; });
          if (!chosen) throw new DOMException('Input missing', 'NotFoundError');
          inputId = chosen.id;
          inputLabel = chosen.label;
        }
        track = syntheticTrack(context);
      } else if (inputId) {
        // Pin the current default to its actual endpoint when Chromium exposes the group.
        if (inputId === 'default') {
          var devices = (await navigator.mediaDevices.enumerateDevices()).filter(function (d) { return d.kind === 'audioinput'; });
          var alias = devices.find(function (d) { return d.deviceId === 'default'; });
          var endpoint = devices.find(function (d) {
            return alias && alias.groupId && d.groupId === alias.groupId && d.deviceId !== 'default' && d.deviceId !== 'communications';
          });
          if (endpoint) inputId = endpoint.deviceId;
        }
        if (mine !== generation) return;
        var constraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } };
        if (inputId !== 'default') constraints.deviceId = { exact: inputId };
        var mic = await navigator.mediaDevices.getUserMedia({ video: false, audio: constraints });
        if (mine !== generation) { mic.getTracks().forEach(function (t) { t.stop(); }); return; }
        track = mic.getAudioTracks()[0];
        var actual = track.getSettings().deviceId;
        if (inputId !== 'default' && actual !== inputId) throw new DOMException('Input changed', 'NotFoundError');
        inputId = actual || inputId;
        inputLabel = track.label.slice(0, 256);
        watchInputs = async function () {
          var current = await inputs(false).catch(function () { return null; });
          if (mine !== generation || !current) return;
          if (inputId === 'default' || !current.some(function (d) { return d.id === inputId; })) {
            release();
            bridge.ended('track_ended');
          }
        };
        navigator.mediaDevices.addEventListener('devicechange', watchInputs);
      } else {
        // Chromium needs a video track to answer; the main process hands this very page over as the
        // video source (no screen is captured) and the track is dropped at once.
        var stream = await navigator.mediaDevices.getDisplayMedia({
          video: true,
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: !!command.restrictOwnAudio },
        });
        if (mine !== generation) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
        stream.getVideoTracks().forEach(function (videoTrack) { videoTrack.stop(); });
        track = stream.getAudioTracks()[0] || null;
      }
      if (!track) throw new Error('The capture has no audio track.');
      // macOS without the permission: the request succeeds, but the track is over before it begins.
      if (track.readyState === 'ended') { var refused = new Error('The capture track ended at once.'); refused.name = 'TrackRefusedError'; throw refused; }
      await context.audioWorklet.addModule('./audio-recorder-worklet.js');
      if (mine !== generation) return;
      var source = context.createMediaStreamSource(new MediaStream([track]));
      var worklet = new AudioWorkletNode(context, 'recorder-capture', {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit',
      });
      worklet.port.onmessage = function (message) { if (mine === generation) bridge.pcm(message.data); };
      // A node nobody pulls is not processed: send it to the output at zero volume.
      var silent = context.createGain();
      silent.gain.value = 0;
      source.connect(worklet);
      worklet.connect(silent);
      silent.connect(context.destination);
      nodes.push(source, worklet, silent);
      track.addEventListener('ended', function () { if (mine === generation) bridge.ended('track_ended'); });
      await context.resume();
      if (mine !== generation) return;
      // What the system says it delivers (may be missing); the recording itself is what the context runs at.
      var settings = typeof track.getSettings === 'function' ? track.getSettings() : {};
      bridge.started({
        inputId: inputId, inputLabel: inputLabel,
        sampleRate: context.sampleRate, channels: 2,
        originSampleRate: typeof settings.sampleRate === 'number' ? settings.sampleRate : null,
        originChannels: typeof settings.channelCount === 'number' ? settings.channelCount : null,
      });
    } catch (error) {
      if (mine !== generation) return;
      release();
      bridge.failed(String((error && error.name) || 'Error') + ': ' + String((error && error.message) || ''));
    }
  }

  bridge.onCommand(function (command) {
    if (command && command.type === 'list') {
      inputs(command.synthetic).then(bridge.inputs, function () { bridge.failed('Cannot enumerate inputs'); });
      return;
    }
    if (command && command.type === 'start') { void start(command); }
    else if (command && command.type === 'stop') { release(); }
  });
  bridge.ready();
})();
