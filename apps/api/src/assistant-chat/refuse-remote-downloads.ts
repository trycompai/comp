/**
 * Download function for the AI SDK's `experimental_download` option.
 *
 * Chat messages come from the client, and by default the AI SDK downloads the
 * URL of every file part the model can't take as a URL, from the server
 * process. Refuse all remote URLs so a crafted message can't make the server
 * send requests into its own network. Inline `data:` URLs are decoded by the
 * SDK and never reach this function.
 */
export async function refuseRemoteDownloads(
  files: ReadonlyArray<{ url: URL }>,
): Promise<never[]> {
  if (files.length > 0) {
    throw new Error('Remote file URLs are not accepted in chat messages');
  }
  return [];
}
