# FK-PIT-0226 Subtitle Studio / setup

## Area
Subtitle Studio, onboarding, resource management and agent transcription.

## Triggers
Japanese/ASMR, standard model, one-click prepare, a missing VAD, interrupted setup, an agent changing the page.

## Symptoms
A fresh profile downloads the standard pair and still cannot start its first Japanese transcription. Preparing or dismissing a tool request changes later, unrelated jobs.

## Root cause
The shared setup service chose the catalog default independently of the caller. Tool invocations used durable settings as temporary request storage. A runtime repair or another view can change those settings while a request is pending.

## Do
- Bind the selected pipeline when the user asks to prepare. Use its two resource IDs for missing size, download, progress and runtime repair. Keep the hidden standard config when preparing Japanese/ASMR.
- Honor a saved standard selection. Resolve assistant defaults separately. Check readiness and submit with the same batch configuration and knowledge generation.

## Avoid
Falling back to the standard pair when the ASMR catalog is missing, writing tool overrides into persistent settings, or treating a pending request as a page edit.

## Validation
Exercise fresh and upgraded profiles, one missing model, a runtime repair after switching modes, cancellation and a pending assistant card. Confirm the original preferences survive a restart.

## Related files
- src/services/subtitle-studio/local-preparation.ts
- src/services/subtitle-studio/transcription-controller.ts
- src/agent/modern-tools.ts
- test/subtitle-studio/transcription-controller.test.ts
