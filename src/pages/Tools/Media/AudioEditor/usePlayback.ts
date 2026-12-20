import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Draft } from "@/audio-editor/contract";
import { duration, length, PREVIEW, RATE, seam } from "@/audio-editor/timeline";
import { showToast } from "@/utils/toast";

type Mode = "play" | "selection" | "seam";

export function usePlayback(draft: Draft, channels: number, recording: boolean) {
  const { t } = useTranslation("recorder");
  const context = useRef<AudioContext | null>(null);
  const [playing, setPlaying] = useState<Mode | null>(null);
  const [position, setPosition] = useState<number | null>(null);
  const release = useCallback(() => {
    if (!context.current) return;
    void context.current.close();
    context.current = null;
    void window.audioEditor!.stopPreview().catch(() => undefined);
  }, []);
  const stop = useCallback(() => {
    release();
    setPlaying(null);
    setPosition(null);
  }, [release]);
  useEffect(() => release, [release]);
  useEffect(() => { if (recording) stop(); }, [recording, stop]);

  async function play(mode: Mode) {
    stop();
    const { edit } = draft;
    const total = duration(edit.parts);
    const plan = mode === "seam" ? seam(edit) : mode === "selection" ? { edit, ...edit.selection }
      : { edit, start: edit.cursor < total ? edit.cursor : 0, end: total };
    if (recording || !plan || plan.start >= plan.end) return;
    const audio = new AudioContext({ sampleRate: RATE });
    context.current = audio;
    setPlaying(mode);
    try {
      await audio.resume();
      if (context.current !== audio) return;
      let nextTime = 0;
      const queue = async (start: number) => {
        const end = Math.min(start + PREVIEW, plan.end);
        const data = await window.audioEditor!.preview({ ...draft, edit: plan.edit, start, end });
        if (context.current !== audio) return;
        if (data === "recording") { stop(); showToast(t("editor.recording"), "error"); return; }
        const samples = new Int16Array(data.buffer, data.byteOffset, data.byteLength / 2);
        const buffer = audio.createBuffer(channels, end - start, RATE);
        for (let channel = 0; channel < channels; channel++) {
          const values = buffer.getChannelData(channel);
          for (let i = 0; i < values.length; i++) values[i] = samples[i * channels + channel] / 32768;
        }
        const node = audio.createBufferSource();
        node.buffer = buffer;
        node.connect(audio.destination);
        const at = Math.max(nextTime, audio.currentTime);
        nextTime = at + buffer.duration;
        node.start(at);
        const tick = () => {
          if (context.current !== audio) return;
          if (audio.currentTime >= at) {
            const frame = Math.min(end, start + Math.round((audio.currentTime - at) * RATE));
            setPosition(mode === "seam" && frame >= edit.selection.start ? frame + length(edit.selection) : frame);
          }
          if (audio.currentTime < at + buffer.duration) requestAnimationFrame(tick);
        };
        tick();
        if (end === plan.end) node.onended = () => { if (context.current === audio) stop(); };
        else window.setTimeout(() => {
          if (context.current === audio) void queue(end).catch(fail);
        }, Math.max(0, (nextTime - audio.currentTime - 2) * 1000));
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
