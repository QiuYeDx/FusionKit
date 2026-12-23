/** How the page reads media the main process offers. `host` is the tool that serves it (see `stream.ts`). */
export const MEDIA_SCHEME = "fusionkit-media";
export const mediaUrl = (host: string, id: string) => `${MEDIA_SCHEME}://${host}/${id}/`;
