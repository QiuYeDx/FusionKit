// The hidden capture page of the audio recorder (docs/features/audio-recorder/design.md §5).
// It only captures and reports PCM; every decision is made by the main process.
// `window.recorderHost` is the narrow bridge of electron/preload/audio-recorder-host.ts.
(function () {
  'use strict';
  var bridge = window.recorderHost;
  var SAMPLE_RATE = 48000;
  var context = null;
  var track = null;
  var paired = [];
  var nodes = [];
  var generation = 0;
  var captureNode;
  var gate;
  var watchInputs = null;

  function release() {
    captureNode = null;
    generation += 1;
    if (watchInputs) { navigator.mediaDevices.removeEventListener('devicechange', watchInputs); watchInputs = null; }
    nodes.forEach(function (node) { try { node.disconnect(); } catch (error) { /* already gone */ } });
    nodes = [];
    paired.forEach(function (t) { if (t) t.stop(); });
    paired = [];
    if (track) { try { track.stop(); } catch (error) { /* already stopped */ } track = null; }
    if (context) { var closing = context; context = null; closing.close().catch(function () {}); }
  }

  // Test builds only: a tone instead of the system sound, so the whole chain can be tested without a sound card.
  function syntheticTrack(ctx, frequency) {
    var oscillator = ctx.createOscillator();
    oscillator.frequency.value = frequency || 1000;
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

  // Both sources feed the same render quantum. Chromium resamples the independent clocks
  // before the worklet receives them. Replacing one source never rebuilds the shared clock.
  async function pair(command, mine, inputId, inputLabel) {
    var ctx = context;
    var sources = [];
    var mask = 0;
    var inFlight = [false, false];
    var worklet;
    paired = [null, track];
    async function acquire(index) {
      if (command.synthetic) return syntheticTrack(ctx, index ? 1000 : 440);
      var stream;
      if (index === 0) {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: {
          restrictOwnAudio: !!command.restrictOwnAudio, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        } });
        stream.getVideoTracks().forEach(t => t.stop());
      } else {
        if (!inputId || inputId === 'default' || inputId === 'communications') throw new Error('Unpinned input');
        stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: {
          deviceId: { exact: inputId }, channelCount: { ideal: 2 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
        } });
      }
      var next = stream.getAudioTracks()[0];
      if (mine !== generation || !next || next.readyState === 'ended' || (index && next.getSettings().deviceId !== inputId)) {
        stream.getTracks().forEach(t => t.stop());
        throw new DOMException('Unavailable track', 'NotAllowedError');
      }
      return next;
    }
    function install(index, next) {
      var node = ctx.createMediaStreamSource(new MediaStream([next]));
      node.connect(worklet, 0, index);
      sources[index] = node;
      paired[index] = next;
      function update() {
        if (mine !== generation || paired[index] !== next) return;
        if (next.muted) mask |= 1 << index;
        else mask &= ~(1 << index);
        worklet.port.postMessage(mask);
      }
      next.addEventListener('mute', update);
      next.addEventListener('unmute', update);
      update();
      next.addEventListener('ended', () => { if (mine === generation && paired[index] === next) void reconnect(index); });
    }
    async function reconnect(index) {
      if (mine !== generation || inFlight[index]) return;
      inFlight[index] = true;
      mask |= 1 << index;
      worklet.port.postMessage(mask);
      if (sources[index]) sources[index].disconnect();
      if (paired[index]) paired[index].stop();
      paired[index] = null;
      for (var attempt = 1; attempt <= 3; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 500 * attempt));
        if (mine !== generation) return;
        try {
          var next = await acquire(index);
          if (mine !== generation) { next.stop(); return; }
          install(index, next);
          break;
        } catch (error) { if (error.name === 'NotAllowedError') break; }
      }
      inFlight[index] = false;
      if (mine === generation && !paired[0] && !paired[1] && !inFlight[1 - index]) { release(); bridge.ended('track_ended'); }
    }
    var loopback;
    try { loopback = await acquire(0); }
    catch (error) { if (mine === generation) { release(); bridge.failed('System:' + error.name); } return; }
    if (mine !== generation) { loopback.stop(); return; }
    paired[0] = loopback;
    await ctx.audioWorklet.addModule('./audio-recorder-worklet.js');
    if (mine !== generation) return;
    if (track.readyState === 'ended' || loopback.readyState === 'ended') throw new Error('Source ended before recording');
    worklet = new AudioWorkletNode(ctx, 'recorder-capture', {
      numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit',
      processorOptions: { ...gate, dual: true },
    });
    captureNode = worklet;
    worklet.port.onmessage = e => { if (mine === generation) bridge.pcm(e.data); };
    install(0, loopback);
    install(1, track);
    var silent = ctx.createGain();
    silent.gain.value = 0;
    worklet.connect(silent);
    silent.connect(ctx.destination);
    nodes.push(worklet, silent);
    if (!command.synthetic) {
      watchInputs = async () => {
        var current = await inputs(false).catch(() => null);
        if (mine !== generation || !current) return;
        var present = current.some(d => d.id === inputId);
        if ((paired[1] && !present) || (!paired[1] && present)) void reconnect(1);
      };
      navigator.mediaDevices.addEventListener('devicechange', watchInputs);
    }
    await ctx.resume();
    if (mine === generation) bridge.started({ inputId, inputLabel, sampleRate: ctx.sampleRate, channels: 2 });
  }

  async function start(command) {
    release();
    gate = { paused: !!command.paused, epoch: command.epoch || 0 };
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
        if (!command.dual) navigator.mediaDevices.addEventListener('devicechange', watchInputs);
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
      if (command.dual) { await pair(command, mine, inputId, inputLabel); return; }
      await context.audioWorklet.addModule('./audio-recorder-worklet.js');
      if (mine !== generation) return;
      var source = context.createMediaStreamSource(new MediaStream([track]));
      var worklet = new AudioWorkletNode(context, 'recorder-capture', {
        processorOptions: gate,
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit',
      });
      captureNode = worklet;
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
    if (command && command.type === 'gate') {
      if (gate && command.epoch > gate.epoch) {
        gate = { paused: command.paused, epoch: command.epoch };
        captureNode?.port.postMessage(gate);
      }
      return;
    }
    if (command && command.type === 'list') {
      inputs(command.synthetic).then(bridge.inputs, function () { bridge.failed('Cannot enumerate inputs'); });
      return;
    }
    if (command && command.type === 'start') { void start(command); }
    else if (command && command.type === 'stop') { release(); }
  });
  bridge.ready();
})();
