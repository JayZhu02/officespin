const TRACK_ID = /^[A-Za-z0-9]{10,32}$/;
const LOCALIZED_SEGMENT = /^intl-[A-Za-z]{2,8}(?:-[A-Za-z0-9]{2,8})?$/;

/** Parses the supported Spotify URI and HTTPS URL forms into one track ID. */
export function parseSpotifyTrackReference(value: string): string | null {
  const input = value.trim();
  const uri = input.match(/^spotify:track:([A-Za-z0-9]{10,32})$/i);
  if (uri?.[1]) return uri[1];

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:"
    || url.hostname !== "open.spotify.com"
    || (url.port !== "" && url.port !== "443")
    || url.username !== ""
    || url.password !== ""
  ) return null;

  const segments = url.pathname.split("/").filter(Boolean);
  if (segments[0] && LOCALIZED_SEGMENT.test(segments[0])) segments.shift();
  if (segments[0] === "embed") segments.shift();
  if (segments.length !== 2 || segments[0] !== "track") return null;
  const id = segments[1];
  return id && TRACK_ID.test(id) ? id : null;
}

export function isSpotifyTrackReference(value: string): boolean {
  return parseSpotifyTrackReference(value) !== null;
}

/** Parses Spotify playlist URI (`spotify:playlist:...`) and HTTPS URL forms into a playlist ID. */
export function parseSpotifyPlaylistReference(value: string): string | null {
  const input = value.trim();
  const uri = input.match(/^spotify:playlist:([A-Za-z0-9]{10,32})$/i);
  if (uri?.[1]) return uri[1];

  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:"
    || url.hostname !== "open.spotify.com"
    || (url.port !== "" && url.port !== "443")
    || url.username !== ""
    || url.password !== ""
  ) return null;

  const segments = url.pathname.split("/").filter(Boolean);
  if (segments[0] && LOCALIZED_SEGMENT.test(segments[0])) segments.shift();
  if (segments[0] === "embed") segments.shift();
  if (segments.length !== 2 || segments[0] !== "playlist") return null;
  const id = segments[1];
  return id && TRACK_ID.test(id) ? id : null;
}

export function isSpotifyPlaylistReference(value: string): boolean {
  return parseSpotifyPlaylistReference(value) !== null;
}
