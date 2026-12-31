/** Schedule completed translations by the audio timeline, not by the order of HTTP replies.
 * Retire only rows actually visible for a reading interval. The archive is independent. */
(function () {
  'use strict';
  window.createSubtitlePlayout = function () {
    var state = new Map(), display, focus, retryAt;
    function ready(u) { return u.translation && u.translation.state === 'done'; }
    function waiting(u) { return u.translation && (u.translation.state === 'waiting' || u.translation.state === 'running'); }
    function utterance(u) { return u.id.split('.')[0]; }
    function choose(view, now) {
      var count = view.style.sentences, units = view.units;
      var reset = view.preview || display !== view.display || view.display === 'source' || !view.style.visible;
      display = view.display;
      focus = null;
      retryAt = 0;
      if (reset) state.clear();
      var current = new Set(units.map(function (u) { return u.id; }));
      state.forEach(function (_, id) { if (!current.has(id)) state.delete(id); });
      units.forEach(function (unit) {
        if (!waiting(unit) && !ready(unit)) { state.delete(unit.id); return; }
        if (!state.has(unit.id)) state.set(unit.id, { since: now, read: reset && ready(unit), until: 0, expired: false });
        var row = state.get(unit.id);
        if (row.until && now >= row.until) row.read = true;
      });
      if (reset) return units.slice(-count);
      var queue = units.filter(function (u) { var r = state.get(u.id); return r && !r.read; });
      var firstDone = queue.find(ready);
      while (firstDone && queue[0] && waiting(queue[0])) {
        var first = queue[0], hold = state.get(first.id);
        // A split is one turn, so give it longer than a previous, unrelated sentence.
        var end = hold.since + (utterance(first) === utterance(firstDone) ? 4000 : 1250);
        if (now < end) {
          retryAt = end;
          // Keep the original and a live partial visible. Do not reveal a later translation
          // before its predecessor just because it was shorter to translate.
          return units.filter(function (u) { var r = state.get(u.id); return (!r || !r.expired) && (!ready(u) || r.read); }).slice(-count);
        }
        // A hung request must not freeze live captions. Its late reply goes to history only.
        hold.read = hold.expired = true;
        queue.shift();
      }
      var visible = units.filter(function (u) { var r = state.get(u.id); return !r || !r.expired; });
      if (!firstDone) return visible.slice(-count);
      focus = firstDone.id;
      var index = visible.indexOf(firstDone), page = [];
      for (var i = index; i < visible.length && page.length < count; i++) {
        var next = visible[i];
        page.push(next);
        if (!ready(next)) break;
      }
      if (page.length < count && index > 0) page = visible.slice(Math.max(0, index - count + page.length), index).concat(page);
      return page;
    }
    function displayed(id, now, chars) {
      var row = state.get(id);
      if (!row || row.read) return;
      if (!row.until) row.until = now + Math.min(1900, 1000 + 25 * chars);
      retryAt = retryAt ? Math.min(retryAt, row.until) : row.until;
    }
    return { choose: choose, displayed: displayed,
      due: function (now) { return !!retryAt && now >= retryAt; },
      focus: function () { return focus; } };
  };
})();
