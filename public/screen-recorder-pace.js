// Keeps a screen recording within what the encoder can do (docs/features/screen-recorder/design.md §4).
// MediaRecorder accepts every frame and says nothing when its encoder falls behind; frames still waiting when it
// stops are thrown away. So the file it writes is read as it grows: how far its picture has come tells how far
// behind the encoder is. No page API is used here, so that every rule runs in a unit test.
(function (root) {
  'use strict';

  /** Follows the length of the picture in the fragments of an MP4. 0 while nothing came out, null when they cannot be read. */
  function createFragmentReader() {
    var timescale = 0, track = 0, end = 0, broken = false;
    function boxes(view, from, to, visit) {
      while (from + 8 <= to) {
        var size = view.getUint32(from), head = 8;
        if (size === 1) { size = Number(view.getBigUint64(from + 8)); head = 16; }
        // The pieces hold whole boxes; anything else is not what this was written for.
        if (size < head || from + size > to) throw new Error('A box is cut.');
        visit(view.getUint32(from + 4), from + head, from + size);
        from += size;
      }
      if (from !== to) throw new Error('A box is cut.');
    }
    var MOOV = 0x6d6f6f76, TRAK = 0x7472616b, TKHD = 0x746b6864, MDIA = 0x6d646961, MDHD = 0x6d646864, HDLR = 0x68646c72, VIDE = 0x76696465;
    var MOOF = 0x6d6f6f66, TRAF = 0x74726166, TFHD = 0x74666864, TFDT = 0x74666474, TRUN = 0x7472756e;
    function describe(view, from, to) {
      boxes(view, from, to, function (type, from, to) {
        if (type !== TRAK) return;
        var id = 0, scale = 0, video = false;
        boxes(view, from, to, function (type, from, to) {
          if (type === TKHD) id = view.getUint32(from + (view.getUint8(from) === 1 ? 20 : 12));
          else if (type === MDIA) boxes(view, from, to, function (type, from) {
            if (type === MDHD) scale = view.getUint32(from + (view.getUint8(from) === 1 ? 20 : 12));
            else if (type === HDLR) video = view.getUint32(from + 8) === VIDE;
          });
        });
        if (video) { track = id; timescale = scale; }
      });
    }
    function fragment(view, from, to) {
      var id = 0, usual = 0, time = 0;
      boxes(view, from, to, function (type, from) {
        var flags = view.getUint32(from) & 0xffffff;
        if (type === TFHD) {
          id = view.getUint32(from + 4);
          var at = from + 8 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0);
          if (flags & 8) usual = view.getUint32(at);
        } else if (type === TFDT) time = view.getUint8(from) === 1 ? Number(view.getBigUint64(from + 4)) : view.getUint32(from + 4);
        else if (type === TRUN && id === track) {
          var count = view.getUint32(from + 4), entry = from + 8 + (flags & 1 ? 4 : 0) + (flags & 4 ? 4 : 0);
          var step = (flags & 0x100 ? 4 : 0) + (flags & 0x200 ? 4 : 0) + (flags & 0x400 ? 4 : 0) + (flags & 0x800 ? 4 : 0);
          for (var i = 0; i < count; i++) time += flags & 0x100 ? view.getUint32(entry + i * step) : usual;
          end = Math.max(end, time);
        }
      });
    }
    return {
      add: function (buffer) {
        if (broken) return;
        try {
          var view = new DataView(buffer);
          boxes(view, 0, buffer.byteLength, function (type, from, to) {
            if (type === MOOV) describe(view, from, to);
            else if (type === MOOF) boxes(view, from, to, function (type, from, to) { if (type === TRAF) fragment(view, from, to); });
          });
        } catch (error) { broken = true; }
      },
      /** The head of the file came out: the encoder has begun. */
      started: function () { return timescale > 0; },
      milliseconds: function () { return broken ? null : timescale ? end / timescale * 1000 : 0; },
    };
  }

  /** The file grows by one group of pictures at a time, so an encoder that keeps up is still up to this far behind. */
  var USUAL_MS = 3200;
  /** Before its first group is out. */
  var FIRST_MS = 5200;
  var FAR_MS = 9000;
  var STEP_MS = 1500;
  var LOWEST_FPS = 5;
  var MAX_PATIENCE_MS = 120000;

  /**
   * How many frames a second to hand over. It halves while the encoder is too far behind, passes hardly any when it
   * is very far behind, and tries the next higher rate after a while without trouble, less eagerly each time that fails.
   */
  function createPace(fps) {
    var steps = [fps];
    while (steps[steps.length - 1] / 2 >= LOWEST_FPS) steps.push(steps[steps.length - 1] / 2);
    var level = 0, far = false, changedAt = 0, calmSince = 0, raisedAt = -Infinity, patience = 10000;
    /** Of the last two pieces of the file: when they came and how far the picture was. */
    var before = null, latest = null;
    return {
      /** A piece came out: the recording was `recordedMs` long and the picture in the file `pictureMs`. */
      wrote: function (recordedMs, pictureMs) {
        if (latest && pictureMs <= latest.picture) return;
        before = latest;
        latest = { at: recordedMs, picture: pictureMs };
      },
      update: function (recordedMs, pictureMs) {
        var behind = recordedMs - pictureMs;
        far = behind > FAR_MS;
        if (behind > (pictureMs > 0 ? USUAL_MS : FIRST_MS)) {
          calmSince = recordedMs;
          if (level < steps.length - 1 && (level === 0 || recordedMs - changedAt >= STEP_MS)) {
            if (recordedMs - raisedAt < 15000) patience = Math.min(MAX_PATIENCE_MS, patience * 2);
            level += 1;
            changedAt = recordedMs;
          }
        } else if (level && recordedMs - Math.max(calmSince, changedAt) >= patience) {
          level -= 1;
          changedAt = raisedAt = recordedMs;
        }
      },
      /** The least time between two frames; 0: every one. */
      interval: function () { return far ? 1000 : level ? 1000 / steps[level] : 0; },
      slowedTo: function () { return far ? 1 : level ? Math.round(steps[level]) : null; },
      /** How long the encoder needs for what it was already given, once nothing more comes. */
      rest: function (recordedMs, pictureMs, most, started) {
        // The head comes after about two seconds. A shorter recording cannot tell yet, so it waits a little.
        if (!started && recordedMs < 2600) return Math.min(most, 700);
        var overdue = !started || recordedMs - pictureMs > (pictureMs > 0 ? USUAL_MS : FIRST_MS);
        // At the moment a piece comes out an encoder that keeps up is less than half a second behind.
        var behind = overdue ? recordedMs - pictureMs : latest ? latest.at - latest.picture : 0;
        if (behind < 500 && !level && !far) return 100;
        var speed = before && latest && latest.at > before.at ? (latest.picture - before.picture) / (latest.at - before.at) : 0.25;
        return Math.round(Math.min(most, 1000 + behind / Math.min(1, Math.max(0.1, speed))));
      },
    };
  }

  /** Fewer new pictures a second than this: little happens on the screen, and that says nothing about the capture. */
  var MOVING_FPS = 10;
  var SLOW_SHARE = 0.75;
  var SLOW_SECONDS = 5;

  /**
   * How many new pictures a second the system delivers. Most captures send one only when something changed, so a low
   * number alone is no trouble: `slow` needs a picture that moves all the time and still comes too seldom. A film
   * with fewer frames than the recording looks the same, which is why this is a hint and never changes anything.
   */
  function createArrival(fps) {
    var count = 0, since = null, seconds = [];
    return {
      frame: function () { count += 1; },
      /** Begins anew, also after a pause. */
      reset: function (now) { count = 0; since = now; seconds = []; },
      tick: function (now) {
        if (since === null || now - since < 1000) return;
        seconds.push(count * 1000 / (now - since));
        if (seconds.length > SLOW_SECONDS) seconds.shift();
        count = 0; since = now;
      },
      rate: function () {
        var last = seconds.slice(-2);
        return last.length ? Math.min(fps, Math.round(last.reduce(function (sum, value) { return sum + value; }, 0) / last.length)) : null;
      },
      slow: function () { return seconds.length === SLOW_SECONDS && seconds.every(function (value) { return value >= MOVING_FPS && value < fps * SLOW_SHARE; }); },
    };
  }

  var SILENT_MS = 10000;
  var MAX_SILENT_MS = 60000;
  /**
   * When to open the system sound again because nothing at all is heard. On Windows it belongs to the output that was
   * the default when it was opened, and after a change that one is perfectly silent. Real silence looks the same, so
   * it is tried less and less often.
   */
  function createSilence() {
    var from = null, wait = SILENT_MS;
    return { update: function (peak, now) {
      if (peak > 0) { from = null; wait = SILENT_MS; return false; }
      if (from === null) { from = now; return false; }
      if (now - from < wait) return false;
      from = now; wait = Math.min(MAX_SILENT_MS, wait * 2);
      return true;
    } };
  }

  var api = { createFragmentReader: createFragmentReader, createPace: createPace, createArrival: createArrival, createSilence: createSilence };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.screenPace = api;
})(this);
