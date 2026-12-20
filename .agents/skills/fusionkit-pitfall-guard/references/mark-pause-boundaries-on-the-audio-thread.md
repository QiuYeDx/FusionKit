# FK-PIT-0213 — Mark pause boundaries on the audio thread

## Area
Recorder / capture privacy

## Triggers
Pause, resume, microphone, pre-roll, AudioWorklet, delayed PCM, paired sources.

## Symptoms
Brief speech during a pause is audible at resume even if every complete block received while paused was discarded.

## Root cause
The worklet accumulates roughly 100 ms of PCM. A partial block can span a transition. Messages already queued can arrive after a second transition.

## Do
Reset partial audio on both edges, skip accumulation while paused and stamp blocks on the audio thread. Validate the sender and current generation before accepting PCM. Carry the paused state through reconnects.

## Avoid
Labelling an old message with the current generation at delivery can make it appear fresh. Watching the UI clock alone misses leaked samples.

## Validation
Inject a distinct marker for 18 quanta of 128 frames while paused. Verify zero marker samples in the mix, each stem and single-source WAV. Exercise pre-roll, rapid toggles and delayed delivery.

## Related files
- public/audio-recorder-worklet.js
- public/audio-recorder-host.js
- electron/main/audio-recorder/host.ts
- test/audio-recorder/service.test.ts
- test/audio-recorder/host.test.ts
