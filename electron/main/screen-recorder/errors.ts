import type { ScreenErrorCode } from '../../../src/screen-recorder/contract';

export class ScreenRecorderError extends Error {
  constructor(readonly code: ScreenErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ScreenRecorderError';
  }
}
