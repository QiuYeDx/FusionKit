# FK-PIT-0207 Keep recovery in its own audio gap

## Area

Subtitle Studio, Japanese ASMR timing and recognition.

## Triggers

A job appears to fail during recognition with invalid_input. Enabling a second pass changes previously good words or adds subtitles over a short reply.

## Symptoms

The transcript cannot be published because one start time precedes the previous end. A stricter text filter can hide the timing bug whenever it removes one of the two lines.

## Root cause

A 120 ms detected word plus two 100 ms guards is shorter than the 480 ms merge threshold. Merging the weak candidates separately can therefore bridge a detected interval. Text acceptance can change across model runs. Interleaving recovery requests also changes the request history seen by the native decoder.

## Do

Order all detected and candidate intervals before merging adjacent intervals of the same kind. Keep primary recognition in its original order, then retry and restore chronological order. Verify the raw plan as well as the accepted cues and document.

## Avoid

Do not relax the document time check or assume successful publication proves the original plan was disjoint. Do not infer the failure stage from the last UI percentage.

## Validation

Use a 100–260 ms word flanked by weak speech and force all three decodes to produce valid words. Check ordered output, separate retry contexts and preserved primary text. Also check ordinary merging within a single gap.

## Related files

- electron/main/subtitle-studio/transcription/native/japanese-asmr-segmentation.ts
- electron/main/subtitle-studio/transcription/transcript-executor.ts
- test/subtitle-studio/transcription/japaneseAsmrSegmentation.test.ts
- test/subtitle-studio/transcription/productionExecutor.test.ts
