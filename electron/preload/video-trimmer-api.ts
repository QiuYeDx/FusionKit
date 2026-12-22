import { mediaConverterSupported } from '../../src/media-converter/contract';
import type { TrimmerApi } from '../../src/media-editing/contract';

export function createTrimmerApi(ipc: Pick<Electron.IpcRenderer, 'invoke'>, files: { getPathForFile(file: File): string }): TrimmerApi {
  const call = (name: string, data?: unknown) => ipc.invoke('video-trimmer:' + name, data);
  return {
    supported: mediaConverterSupported(process.platform, process.arch),
    resume: () => call('resume'), pick: restore => call('pick', restore),
    drop: file => call('drop', files.getPathForFile(file)),
    save: request => call('save', request), frame: request => call('frame', request), snapshot: request => call('snapshot', request),
    peaks: request => call('peaks', request),
    preview: request => call('preview', request), stopPreview: () => call('stop-preview'),
    captions: request => call('captions', request), saveText: request => call('save-text', request),
    directory: () => call('directory'), start: request => call('start', request),
    status: () => call('status'), cancel: () => call('cancel'), reveal: index => call('reveal', index),
  };
}
