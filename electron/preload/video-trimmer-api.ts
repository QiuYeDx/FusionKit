import { mediaConverterSupported } from '../../src/media-converter/contract';
import type { TrimmerApi } from '../../src/media-editing/contract';

export function createTrimmerApi(ipc: Pick<Electron.IpcRenderer, 'invoke'>, files: { getPathForFile(file: File): string }): TrimmerApi {
  const call = (name: string, data?: unknown) => ipc.invoke('video-trimmer:' + name, data);
  return {
    supported: mediaConverterSupported(process.platform, process.arch),
    opening: () => call('opening'), cancelOpening: id => call('cancel-opening', id),
    resume: () => call('resume'), pick: restore => call('pick', restore),
    drop: file => call('drop', files.getPathForFile(file)),
    open: path => call('drop', path), recent: () => call('recent'), reopen: request => call('reopen', request), forget: key => call('forget', key),
    save: request => call('save', request), frame: request => call('frame', request), snapshot: request => call('snapshot', request),
    peaks: request => call('peaks', request), capturing: () => call('capturing'),
    captions: request => call('captions', request), saveText: request => call('save-text', request),
    directory: () => call('directory'), start: request => call('start', request),
    status: () => call('status'), cancel: () => call('cancel'), reveal: index => call('reveal', index),
    output: action => call('output', action), sourcePath: id => call('source-path', id),
    prepareTranscription: request => call('prepare-transcription', request),
    acceptTranscript: request => call('accept-transcript', request),
    exports: id => call('exports', id), exportFile: request => call('export-file', request),
    transcriptionFiles: request => call('transcription-files', request),
  };
}
