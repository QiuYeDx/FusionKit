// The hidden page that captures and encodes a screen recording (docs/features/screen-recorder/design.md §4).
// The main process decides everything; `window.screenHost` is the narrow bridge of
// electron/preload/screen-recorder-host.ts.
(function () {
  'use strict';
  var bridge = window.screenHost;
  var SAMPLE_RATE = 48000;
  /** A picture that does not change sends no frames. One is repeated this often, so that the file keeps growing and ends on time. */
  var BEAT_MS = 500;
  var KEYFRAME_MS = 2000;
  /** The most a stop waits for frames the encoder still has. */
  var REST_MS = 10000;
  /** The first the browser can write is used. MP4 with H.264 and AAC plays everywhere; the others are for a system without those encoders. */
  var TYPES = [
    { mime: 'video/mp4;codecs=avc1.640033,mp4a.40.2', silent: 'video/mp4;codecs=avc1.640033', container: 'mp4', audio: 'aac' },
    { mime: 'video/mp4;codecs=avc1.640033,opus', silent: 'video/mp4;codecs=avc1.640033', container: 'mp4', audio: 'opus' },
    { mime: 'video/webm;codecs=vp9,opus', silent: 'video/webm;codecs=vp9', container: 'webm', audio: 'opus' },
    { mime: 'video/webm;codecs=vp8,opus', silent: 'video/webm;codecs=vp8', container: 'webm', audio: 'opus' },
  ];
  /** The capture that is open now; a newer command replaces it and everything late then belongs to nobody. */
  var current = null;

  function problem(name, message) { var error = new Error(message); error.name = name; return error; }

  function release(session) {
    if (!session || session.released) return;
    session.released = true;
    if (current === session) current = null;
    session.cleanups.reverse().forEach(function (clean) { try { clean(); } catch (error) { /* already gone */ } });
  }

  async function inputs(synthetic) {
    if (synthetic) return [{ id: 'mic-test', label: 'USB Microphone' }];
    var devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(function (d) { return d.kind === 'audioinput' && d.deviceId && !['default', 'communications'].includes(d.deviceId); })
      .slice(0, 256).map(function (d) { return { id: d.deviceId, label: d.label.slice(0, 256) }; });
  }

  // Test builds only: a moving picture and tones, so that the whole chain runs without a screen or a sound card.
  function syntheticPicture(session) {
    var canvas = document.createElement('canvas');
    canvas.width = 1280; canvas.height = 720;
    var paint = canvas.getContext('2d');
    var count = 0;
    function draw() {
      count += 1;
      // Quarters of one colour each: a test can tell which part of the picture a region kept.
      [['#c02020', 0, 0], ['#20a040', 640, 0], ['#2040c0', 0, 360], ['#d0b020', 640, 360]].forEach(function (q) { paint.fillStyle = q[0]; paint.fillRect(q[1], q[2], 640, 360); });
      paint.fillStyle = '#fff';
      paint.fillRect((count * 8) % 1280, 340, 40, 40);
    }
    draw();
    var timer = setInterval(draw, 1000 / 30);
    session.cleanups.push(function () { clearInterval(timer); });
    return canvas.captureStream(30).getVideoTracks()[0];
  }
  function syntheticTone(context, frequency) {
    var oscillator = context.createOscillator();
    oscillator.frequency.value = frequency;
    var gain = context.createGain();
    gain.gain.value = 0.25;
    var out = context.createMediaStreamDestination();
    oscillator.connect(gain); gain.connect(out); oscillator.start();
    return out.stream.getAudioTracks()[0];
  }

  async function openPicture(session, command) {
    if (command.synthetic) return syntheticPicture(session);
    var video = { frameRate: { ideal: command.fps, max: command.fps } };
    // A region is cut from the full picture, so only a whole one may be delivered smaller.
    if (!command.region) { video.width = { max: command.longSide }; video.height = { max: command.longSide }; }
    var stream = await navigator.mediaDevices.getDisplayMedia({ video: video, audio: false });
    var track = stream.getVideoTracks()[0];
    // macOS without the permission: the request can succeed with a track that is over before it begins.
    if (!track || track.readyState === 'ended') throw problem('NotAllowedError', 'The picture ended at once.');
    return track;
  }

  async function openSystemSound(command, context) {
    // Every time it is opened it sounds higher, so that a test can hear that it was.
    if (command.synthetic) return syntheticTone(context, 440 + 220 * (command.opened = (command.opened || 0) + 1) - 220);
    // The main process hands this very page over as the picture of this request: no second screen capture.
    var stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    stream.getVideoTracks().forEach(function (t) { t.stop(); });
    var track = stream.getAudioTracks()[0];
    if (!track || track.readyState === 'ended') { if (track) track.stop(); throw problem('NotAllowedError', 'The system sound ended at once.'); }
    return track;
  }

  async function openMicrophone(command, context, id) {
    if (command.synthetic) return syntheticTone(context, 1000);
    var audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } };
    if (id !== 'default') audio.deviceId = { exact: id };
    var stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: audio });
    return stream.getAudioTracks()[0];
  }

  /** Which output the system plays to now; null when the browser does not say. */
  async function defaultOutput(command) {
    if (command.synthetic) return null;
    var devices = await navigator.mediaDevices.enumerateDevices().catch(function () { return []; });
    var output = devices.find(function (d) { return d.kind === 'audiooutput' && d.deviceId === 'default'; });
    return output && (output.label || output.groupId) ? output.label + '|' + output.groupId : null;
  }

  /** The sounds on one clock. One that ends is opened again; the recording goes on without it meanwhile. */
  async function openSound(session, command) {
    if (!command.systemSound && !command.microphoneId) return null;
    var context = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'playback' });
    session.cleanups.push(function () { void context.close(); });
    var out = context.createMediaStreamDestination();
    var both = command.systemSound && command.microphoneId;
    async function line(name, open) {
      var state = { track: null, node: null, lost: false, trying: false };
      var gain = context.createGain();
      gain.gain.value = both ? 0.7 : 1;
      var meter = context.createAnalyser();
      meter.fftSize = 2048;
      gain.connect(meter); gain.connect(out);
      function attach(track) {
        var before = { track: state.track, node: state.node };
        state.track = track;
        state.node = context.createMediaStreamSource(new MediaStream([track]));
        state.node.connect(gain);
        state.lost = false;
        // The new one is heard already: nothing is missing in between.
        if (before.node) before.node.disconnect();
        if (before.track) before.track.stop();
        track.addEventListener('ended', function () { if (!session.released && state.track === track) void again(); });
      }
      async function again() {
        if (state.trying) return;
        state.trying = true;
        state.lost = true;
        if (state.node) state.node.disconnect();
        if (state.track) state.track.stop();
        for (var attempt = 1; attempt <= 5 && !session.released; attempt++) {
          await new Promise(function (resolve) { setTimeout(resolve, 500 * attempt); });
          if (session.released) return;
          try {
            var next = await open();
            if (session.released) { next.stop(); return; }
            attach(next);
            break;
          } catch (error) { /* the next attempt, or a device that comes back */ }
        }
        state.trying = false;
      }
      /** Opens the sound anew while the old one still runs. */
      state.renew = async function () {
        if (state.trying || state.lost || session.released) return;
        state.trying = true;
        try {
          var next = await open();
          if (session.released) next.stop(); else attach(next);
        } catch (error) { /* the old one stays */ }
        state.trying = false;
        if (!session.released && state.track.readyState === 'ended') void again();
      };
      try {
        var first = await open();
        if (session.released) { first.stop(); throw problem('AbortError', 'Closed.'); }
        attach(first);
      } catch (error) { error.stage = name; throw error; }
      function changed() { if (state.lost) void again(); }
      navigator.mediaDevices.addEventListener('devicechange', changed);
      session.cleanups.push(function () { navigator.mediaDevices.removeEventListener('devicechange', changed); if (state.track) state.track.stop(); });
      var samples = new Float32Array(meter.fftSize);
      // Ramped, because a jump would be heard as a click.
      state.mute = function (muted) { gain.gain.setTargetAtTime(muted ? 0 : both ? 0.7 : 1, context.currentTime, 0.01); };
      state.peak = function () {
        meter.getFloatTimeDomainData(samples);
        var top = 0;
        for (var i = 0; i < samples.length; i++) top = Math.max(top, Math.abs(samples[i]));
        return Math.min(1, top);
      };
      return state;
    }
    session.system = command.systemSound ? await line('sound', function () { return openSystemSound(command, context); }) : null;
    if (session.system) await followOutput(session, command);
    session.microphone = command.microphoneId ? await line('microphone', function () { return openMicrophone(command, context, command.microphoneId); }) : null;
    await context.resume();
    return out.stream.getAudioTracks()[0];
  }

  /** The system sound is taken from one output. When the user changes to another, a headset for example, it goes along. */
  async function followOutput(session, command) {
    var known = await defaultOutput(command), timer = null;
    function changed() {
      // A headset that is plugged in is announced several times.
      clearTimeout(timer);
      timer = setTimeout(async function () {
        var now = await defaultOutput(command);
        if (session.released || now !== null && now === known) return;
        known = now;
        void session.system.renew();
      }, 500);
    }
    navigator.mediaDevices.addEventListener('devicechange', changed);
    session.cleanups.push(function () { clearTimeout(timer); navigator.mediaDevices.removeEventListener('devicechange', changed); });
    if (command.platform === 'win32') session.silence = window.screenPace.createSilence();
  }

  function evenSize(width, height, command) {
    var box = width >= height ? [command.box.width, command.box.height] : [command.box.height, command.box.width];
    var scale = Math.min(1, box[0] / width, box[1] / height);
    function even(value) { return Math.max(2, Math.floor(value * scale / 2 + 1e-6) * 2); }
    return { width: even(width), height: even(height) };
  }

  /**
   * Turns what is captured into frames of one size that never stop: a window that changes its size keeps
   * its shape inside the first one, a region is cut out, an odd size is made even (H.264 needs that), and
   * a still picture is repeated. Resolves with the size once the first frame is there.
   */
  function openFrames(session, track, command) {
    var reader = new MediaStreamTrackProcessor({ track: track, maxBufferSize: 2 }).readable.getReader();
    var output = new MediaStreamTrackGenerator({ kind: 'video' });
    var writer = output.writable.getWriter();
    var size = null, canvas = null, paint = null, last = null, lastAt = 0;
    function stamp() { return Math.round(performance.now() * 1000); }
    function send(frame) {
      // Less than asked for while the encoder is behind; the newest picture is kept, and repeated if none follows.
      if (session.pace && performance.now() - lastAt < session.pace.interval() * 0.9) { frame.close(); return; }
      lastAt = performance.now();
      // The encoder is behind: this frame is left out rather than queued.
      if (session.released || writer.desiredSize <= 0) { frame.close(); return; }
      writer.write(frame).catch(function () { /* released meanwhile */ });
    }
    function repeat() { if (last && !session.released) send(new VideoFrame(last, { timestamp: stamp() })); }
    var beat = setInterval(function () { if (performance.now() - lastAt >= BEAT_MS) repeat(); }, 100);
    session.repeat = repeat;
    session.cleanups.push(function () {
      clearInterval(beat);
      reader.cancel().catch(function () {});
      writer.close().catch(function () {});
      track.stop(); output.stop();
      if (last) { last.close(); last = null; }
    });
    function shape(frame) {
      var width = frame.displayWidth, height = frame.displayHeight, region = command.region;
      var part = region ? [region.x * width, region.y * height, region.width * width, region.height * height] : [0, 0, width, height];
      if (!size) size = evenSize(part[2], part[3], command);
      if (!region && width === size.width && height === size.height) return new VideoFrame(frame, { timestamp: stamp() });
      if (!canvas) {
        canvas = new OffscreenCanvas(size.width, size.height);
        paint = canvas.getContext('2d', { alpha: false });
        paint.imageSmoothingQuality = 'high';
      }
      var scale = Math.min(size.width / part[2], size.height / part[3]);
      // Less than two pixels are the rounding to an even size, not a border.
      var wide = Math.abs(size.width - part[2] * scale) < 2 ? size.width : part[2] * scale;
      var tall = Math.abs(size.height - part[3] * scale) < 2 ? size.height : part[3] * scale;
      paint.fillStyle = '#000';
      paint.fillRect(0, 0, size.width, size.height);
      paint.drawImage(frame, part[0], part[1], part[2], part[3], (size.width - wide) / 2, (size.height - tall) / 2, wide, tall);
      return new VideoFrame(canvas, { timestamp: stamp() });
    }
    return new Promise(function (resolve, reject) {
      (async function () {
        for (;;) {
          var next = await reader.read();
          if (next.done || session.released) { if (next.value) next.value.close(); break; }
          if (session.arrival) session.arrival.frame();
          var ready;
          try { ready = shape(next.value); } finally { next.value.close(); }
          if (last) last.close();
          last = ready.clone();
          send(ready);
          resolve({ track: output, size: size });
        }
        if (!session.released) { reject(problem('NotReadableError', 'The picture ended.')); if (session.lost) session.lost(); }
      })().catch(function (error) { reject(error); if (!session.released && session.lost) session.lost(); });
    });
  }

  async function acquire(command) {
    release(current);
    var session = current = { released: false, cleanups: [], system: null, microphone: null, lost: null, repeat: null, recorder: null, pace: null, arrival: null, silence: null, fps: command.fps };
    var stage = 'picture';
    try {
      var picture = await openPicture(session, command);
      if (session.released) { picture.stop(); return; }
      session.cleanups.push(function () { picture.stop(); });
      var frames = await openFrames(session, picture, command);
      if (session.released) return;
      stage = 'sound';
      var sound = await openSound(session, command);
      if (session.released) return;
      stage = 'encoder';
      var type = TYPES.find(function (t) { return MediaRecorder.isTypeSupported(sound ? t.mime : t.silent); });
      if (!type) throw problem('NotSupportedError', 'No encoder.');
      var bits = Math.round(Math.min(command.maxBits, Math.max(1e6, frames.size.width * frames.size.height * command.bitsPerPixelSecond)));
      session.recorder = new MediaRecorder(new MediaStream(sound ? [frames.track, sound] : [frames.track]), {
        mimeType: sound ? type.mime : type.silent, videoBitsPerSecond: bits, audioBitsPerSecond: 192000, videoKeyFrameIntervalDuration: KEYFRAME_MS,
      });
      session.lost = function () { bridge.ended({ reason: 'picture' }); };
      bridge.acquired({ width: frames.size.width, height: frames.size.height, container: type.container, audio: sound ? type.audio : null });
    } catch (error) {
      if (session.released) return;
      release(session);
      bridge.failed({ stage: (error && error.stage) || stage, name: String((error && error.name) || 'Error'), message: String((error && error.message) || '') });
    }
  }

  function begin(session) {
    var recorder = session.recorder;
    var sequence = 0, writes = Promise.resolve();
    var recorded = 0, since = performance.now();
    var file = window.screenPace.createFragmentReader();
    session.pace = window.screenPace.createPace(session.fps);
    session.arrival = window.screenPace.createArrival(session.fps);
    session.arrival.reset(since);
    session.elapsed = function () { return Math.round(recorded + (since === null ? 0 : performance.now() - since)); };
    session.pause = function () { if (recorder.state === 'recording') { recorder.pause(); recorded = session.elapsed(); since = null; } };
    session.resume = function () { if (recorder.state === 'paused') { recorder.resume(); session.repeat(); since = performance.now(); session.arrival.reset(since); } };
    recorder.ondataavailable = function (event) {
      if (!event.data.size) return;
      var blob = event.data;
      writes = writes.then(async function () {
        var data = await blob.arrayBuffer();
        file.add(data);
        if (file.milliseconds() !== null) session.pace.wrote(session.elapsed(), file.milliseconds());
        bridge.chunk({ sequence: sequence++, data: data });
      });
    };
    recorder.onerror = function () { bridge.ended({ reason: 'encoder' }); };
    session.finish = function () {
      var durationMs = session.elapsed();
      clearInterval(session.meter);
      return new Promise(function (resolve) {
        if (recorder.state === 'inactive') { resolve(); return; }
        // The last frame again, so that a still picture lasts until now.
        if (recorder.state === 'recording') session.repeat();
        setTimeout(function () {
          if (recorder.state === 'inactive') { resolve(); return; }
          // Stopping throws away what the encoder has not come to. While paused it gets nothing new and finishes that.
          if (recorder.state === 'recording') recorder.pause();
          setTimeout(function () {
            // An encoder that hangs must not hold back what is already written.
            var timer = setTimeout(resolve, 8000);
            recorder.onstop = function () { clearTimeout(timer); resolve(); };
            if (recorder.state === 'inactive') { clearTimeout(timer); resolve(); } else recorder.stop();
          }, file.milliseconds() === null ? 100 : session.pace.rest(durationMs, file.milliseconds(), REST_MS, file.started()));
        }, 60);
      }).then(function () { return writes; }).then(function () { bridge.stopped({ durationMs: durationMs }); });
    };
    recorder.start(1000);
    since = performance.now();
    session.meter = setInterval(function () {
      if (since !== null && file.milliseconds() !== null) session.pace.update(session.elapsed(), file.milliseconds());
      if (since !== null) session.arrival.tick(performance.now());
      var system = session.system && session.system.peak();
      if (session.silence && session.silence.update(system, performance.now())) void session.system.renew();
      bridge.progress({
        recordedMs: session.elapsed(), slowedTo: session.pace.slowedTo(), capturedFps: session.arrival.rate(), captureSlow: since !== null && session.arrival.slow(),
        system: system, microphone: session.microphone && session.microphone.peak(),
        systemLost: !!(session.system && session.system.lost), microphoneLost: !!(session.microphone && session.microphone.lost),
      });
    }, 100);
    session.cleanups.push(function () { clearInterval(session.meter); if (recorder.state !== 'inactive') recorder.stop(); });
  }

  bridge.onCommand(function (command) {
    var session = current;
    switch (command && command.type) {
      case 'inputs':
        inputs(command.synthetic).then(bridge.inputs, function () { bridge.inputs([]); });
        break;
      case 'acquire': void acquire(command); break;
      case 'begin':
        if (session && session.recorder && !session.finish) {
          try { begin(session); } catch (error) { bridge.ended({ reason: 'encoder' }); }
        }
        break;
      case 'pause': if (session && session.pause) session.pause(); break;
      case 'resume': if (session && session.resume) session.resume(); break;
      case 'mute': if (session && session.microphone) session.microphone.mute(command.muted === true); break;
      case 'stop':
        if (session && session.finish) void session.finish().finally(function () { release(session); });
        else bridge.stopped({ durationMs: 0 });
        break;
    }
  });
  bridge.ready();
})();
