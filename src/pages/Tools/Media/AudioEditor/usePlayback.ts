import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Draft } from "@/audio-editor/contract";
import { duration, length, PREVIEW, RATE, seam, slice, treated, untreated, type Edit } from "@/audio-editor/timeline";
import { Stretcher } from "@/audio-editor/stretch";
import { heardAt, stretches } from "@/media-editing/pace";
import { showToast } from "@/utils/toast";

type Mode = "play" | "selection" | "seam";

export function usePlayback(draft: Draft, channels: number, recording: boolean, original: boolean) {
  const { t } = useTranslation("recorder");
  const context = useRef<AudioContext | null>(null);
  /** Treated and untreated sound play together, one of them silent, so that comparing them has no gap. */
  const sides = useRef<{ result: GainNode; original: GainNode } | null>(null);
  const [playing, setPlaying] = useState<Mode | null>(null);
  const [position, setPosition] = useState<number | null>(null);
  const release = useCallback(() => {
    if (!context.current) return;
    void context.current.close();
    context.current = null;
    sides.current = null;
    void window.audioEditor!.stopPreview().catch(() => undefined);
  }, []);
  const stop = useCallback(() => {
    release();
    setPlaying(null);
    setPosition(null);
  }, [release]);
  useEffect(() => release, [release]);
  const heard = useRef(original);
  heard.current = original;
  useEffect(() => {
    if (!sides.current || !context.current) return;
    const now = context.current.currentTime;
    sides.current.result.gain.setTargetAtTime(original ? 0 : 1, now, 0.012);
    sides.current.original.gain.setTargetAtTime(original ? 1 : 0, now, 0.012);
  }, [original]);
  useEffect(() => { if (recording) stop(); }, [recording, stop]);

  async function play(mode: Mode, edit = draft.edit, options: { repeat?: boolean; ended?: () => void; dryEdges?: boolean } = {}) {
    stop();
    const total = duration(edit.parts);
    const plan = mode === "seam" ? seam(edit) : mode === "selection" ? { edit, ...edit.selection }
      : { edit, start: edit.cursor < total ? edit.cursor : 0, end: total };
    if (recording || !plan || plan.start >= plan.end) return;
    const audio = new AudioContext({ sampleRate: RATE });
    context.current = audio;
    const both = treated(plan.edit);
    const result = audio.createGain(), untouched = audio.createGain();
    result.gain.value = both && heard.current ? 0 : 1;
    untouched.gain.value = heard.current ? 1 : 0;
    result.connect(audio.destination);
    untouched.connect(audio.destination);
    sides.current = both ? { result, original: untouched } : null;
    setPlaying(mode);
    try {
      await audio.resume();
      if (context.current !== audio) return;
      let nextTime = 0;
      // The saved file has the same sound: it goes through the same change of speed.
      const list = stretches(slice(plan.edit.parts, plan.start, plan.end), plan.edit);
      let changed = new Stretcher(channels, list), unchanged = both ? new Stretcher(channels, list) : null;
      let given = 0;
      const queue = async (start: number) => {
        const end = Math.min(start + PREVIEW, plan.end);
        const read = async (edit: Edit, stretcher: Stretcher) => {
          const data = await window.audioEditor!.preview({ ...draft, edit, start, end,
            ...mode === "selection" && !options.dryEdges && edit.selectionFade && { selectionEdges: true as const } });
          if (context.current !== audio) return null;
          if (data === "recording") { stop(); showToast(t("editor.recording"), "error"); return null; }
          return stretcher.push(new Int16Array(data.buffer, data.byteOffset, data.byteLength / 2), 32768);
        };
        const bufferOf = (samples: Float32Array) => {
          const buffer = audio.createBuffer(channels, samples.length / channels, RATE);
          for (let channel = 0; channel < channels; channel++) {
            const values = buffer.getChannelData(channel);
            for (let i = 0; i < values.length; i++) values[i] = samples[i * channels + channel];
          }
          return buffer;
        };
        const sound = await read(plan.edit, changed);
        const compared = sound && unchanged ? await read(untreated(plan.edit), unchanged) : null;
        if (!sound || unchanged && !compared) return;
        // A change of speed can hold a very short piece back until it knows what follows.
        if (!sound.length) { if (end < plan.end) await queue(end); else stop(); return; }
        const buffer = bufferOf(sound);
        const other = compared && bufferOf(compared);
        const from = given;
        given += buffer.length;
        const node = audio.createBufferSource();
        node.buffer = buffer;
        node.connect(result);
        const pair = other && audio.createBufferSource();
        if (pair) { pair.buffer = other; pair.connect(untouched); }
        // A short loop stays in Web Audio. Long loops retain the same bounded read-ahead as normal playback.
        const localLoop = !!options.repeat && start === plan.start && end === plan.end;
        if (localLoop) { node.loop = true; if (pair) pair.loop = true; }
        const at = Math.max(nextTime, audio.currentTime);
        nextTime = at + buffer.duration;
        node.start(at);
        pair?.start(at);
        const tick = () => {
          if (context.current !== audio) return;
          if (audio.currentTime >= at) {
            const elapsed = Math.round((audio.currentTime - at) * RATE);
            const frame = Math.min(end, plan.start + heardAt(list, from + (localLoop ? elapsed % buffer.length : elapsed)));
            setPosition(mode === "seam" && frame >= edit.selection.start ? frame + length(edit.selection) : frame);
          }
          if (localLoop || audio.currentTime < at + buffer.duration) requestAnimationFrame(tick);
        };
        tick();
        if (localLoop) return;
        if (end === plan.end && !options.repeat) node.onended = () => {
          if (context.current === audio) { stop(); options.ended?.(); }
        };
        else window.setTimeout(() => {
          if (context.current !== audio) return;
          if (end === plan.end) {
            given = 0;
            changed = new Stretcher(channels, list);
            unchanged = both ? new Stretcher(channels, list) : null;
          }
          void queue(end === plan.end ? plan.start : end).catch(fail);
        }, Math.max(0, (nextTime - audio.currentTime - (both ? 4 : 2)) * 1000));
      };
      await queue(plan.start);
    } catch { fail(); }
    function fail() {
      if (context.current === audio) {
        stop();
        showToast(t("editor.decodeError"), "error");
      }
    }
  }
  return { playing, position, play, stop };
}
