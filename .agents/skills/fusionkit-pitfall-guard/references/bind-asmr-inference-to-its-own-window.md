# FK-PIT-0228 Bind ASMR inference to its own window

## Area

Subtitle Studio / Japanese ASMR timing and recall diagnostics

## Triggers

Reading PCM ahead of ONNX inference, reusing the five-second overlap, reviewing probabilities by source time.

## Symptoms

A delayed first-pass result can be reported against the next window. A primary result can look like a recovery pass, even when the model returned the correct probabilities.

## Root cause

The old diagnostic reader stored the most recent read offset in a mutable variable. A read can now complete before inference on the previous window returns. Also, the next fresh PCM range starts after the overlap, so even its initial offset is not the logical window start.

## Do

Pass the logical start sample with each inference. Preserve the original waveform for recovery. Keep exactly one in-flight model request and at most one additional read. Join both before closing the worker and removing the normalized file.

## Avoid

Do not use the last completed read to position results, infer the logical start from the new bytes, or reuse a buffer still referenced by inference.

## Validation

Use two overlapping windows with different scores and a delayed first response. Confirm both probe ranges, the primary/recovery classification, the exact PCM samples, and cleanup on read or model failure.

## Related files

- electron/main/subtitle-studio/transcription/native/japanese-asmr-segmentation.ts
- test/subtitle-studio/transcription/japaneseAsmrSegmentation.test.ts
- test/asr-quality/asmr-recall.ts
- test/asr-quality/asmr-recall.test.ts
