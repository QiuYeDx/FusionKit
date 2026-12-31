import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { ScreenSettings } from '@/screen-recorder/contract';
import { useScreenChoice, useScreenRecorderPreferences, type ScreenRecorderPreferences } from '@/store/tools/media/useScreenRecorderPreferences';
import type { ScreenRecorderController } from './controller';

/** The settings of a recording as the main process takes them, with the words it shows. */
export const screenSettings = (preferences: ScreenRecorderPreferences, t: TFunction<'screen'>): ScreenSettings => ({
  systemSound: preferences.systemSound, microphoneId: preferences.microphone ? preferences.microphoneId : null,
  resolution: preferences.resolution, fps: preferences.fps, quality: preferences.quality, countdown: preferences.countdown, minimize: preferences.minimize, stopAfter: preferences.stopAfter,
  controls: preferences.controls ? { pause: t('record.pause'), resume: t('record.resume'), stop: t('record.stop'), cancel: t('common:action.cancel'),
    mute: t('sound.mute'), unmute: t('sound.unmute'), recording: t('status.recording'), paused: t('status.paused') } : null,
  namePrefix: t('file_prefix'),
});

/** Tells the main process what the start key records, on every page and after every change. */
export function useQuickStart(controller: ScreenRecorderController) {
  const { t } = useTranslation('screen');
  const preferences = useScreenRecorderPreferences();
  const { chosen, typingKey } = useScreenChoice();
  const { mode, region, startKey, regionKey } = preferences;
  const plan = JSON.stringify({
    key: typingKey ? null : startKey, regionKey: typingKey ? null : regionKey,
    regionTexts: { hint: t('region.quick_hint'), start: t('record.start'), cancel: t('common:action.cancel') },
    mode, region, sourceId: chosen[mode === 'window' ? 'window' : 'screen'] ?? null, settings: screenSettings(preferences, t),
  });
  useEffect(() => { controller.call('setQuickStart', JSON.parse(plan)).catch(error => console.warn('The start shortcut could not be set.', error)); }, [controller, plan]);
}
