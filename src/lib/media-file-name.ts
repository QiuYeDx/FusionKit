/** Strip one trailing media extension embedded before a subtitle extension. */
export function stripTrailingMediaExtension(baseName: string): string {
  return baseName.replace(/^(.+)\.(wav|mp3|flac|m4a|m4b|aac|ogg|oga|opus|wma|ac3|eac3|dts|amr|aiff|aif|caf|mka|mp2|wv|tta|w64|mp4|mkv|avi|mov|wmv|asf|flv|f4v|webm|m4v|ts|m2ts|mts|mpg|mpeg|vob|3gp|3g2)$/i, '$1');
}
