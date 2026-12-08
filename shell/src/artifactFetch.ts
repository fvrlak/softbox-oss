export class ArtifactTemporarilyUnavailable extends Error {}

// A runner restart can interrupt artifact reads without invalidating a build.
export async function fetchArtifact(url: string | URL, init?: RequestInit) {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    if (error instanceof TypeError)
      throw new ArtifactTemporarilyUnavailable("Waiting for the app machine.");
    throw error;
  }
  if ([502, 503, 504].includes(response.status)) {
    await response.body?.cancel();
    throw new ArtifactTemporarilyUnavailable("Waiting for the app machine.");
  }
  return response;
}
