/** Chooses the whole recording or its current position for a shared link. */
export function shareLink(
  url: string,
  timestampedUrl: string | undefined,
  includeTimestamp: boolean,
) {
  return includeTimestamp && timestampedUrl ? timestampedUrl : url;
}
