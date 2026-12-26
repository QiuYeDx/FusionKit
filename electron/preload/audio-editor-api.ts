import type { EditorApi } from '../../src/audio-editor/contract';
import { mediaConverterSupported } from '../../src/media-converter/contract';

export function assertLegacyEditorChannelAllowed(channel: string) {
  if (channel.startsWith('audio-editor:') || channel.startsWith('video-trimmer:')) throw new Error('Restricted audio editor channel.');
}

export function createAudioEditorApi(ipc: Pick<Electron.IpcRenderer, 'invoke'>, files: { getPathForFile(file: File): string }): EditorApi {
  const call = (name: string, data?: unknown) => ipc.invoke('audio-editor:' + name, data);
  return {
    supported: mediaConverterSupported(process.platform, process.arch),
    resume: () => call('resume'), pick: relink => call('pick', relink),
    drop: file => call('drop', files.getPathForFile(file)), recording: (id, marks) => call('recording', { id, marks }),
    open: path => call('drop', path), recent: () => call('recent'), reopen: request => call('reopen', request), forget: key => call('forget', key),
    save: request => call('save', request), peaks: request => call('peaks', request),
    preview: request => call('preview', request), stopPreview: () => call('stop-preview'),
    captions: request => call('captions', request), saveText: request => call('save-text', request),
    directory: () => call('directory'), sourcePath: id => call('source-path', id),
    exportCopy: request => call('export', request), status: () => call('status'),
    cancel: () => call('cancel'), output: action => call('output', action),
    transcriptionFiles: request => call('transcription-files', request),
  };
}
