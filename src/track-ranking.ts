import type { SpotifyTrack } from "./spotify-types.js";

interface ScoredTrack {
  track: SpotifyTrack;
  score: number;
  originalIndex: number;
}

const VERSION_MARKERS = [
  ["live", "现场", "現場"],
  ["remix", "mix", "混音"],
  ["instrumental", "伴奏", "纯音乐", "純音樂", "karaoke"],
  ["remaster", "remastered", "重制", "重製"],
] as const;

export function normalizeTrackText(value: string): string {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function rankTracks(query: string, tracks: readonly SpotifyTrack[]): SpotifyTrack[] {
  const normalizedQuery = normalizeTrackText(query);
  return tracks
    .filter((track) => track.is_playable !== false)
    .map((track, originalIndex): ScoredTrack => ({
      track,
      originalIndex,
      score: scoreTrack(normalizedQuery, track),
    }))
    .sort((left, right) => right.score - left.score || left.originalIndex - right.originalIndex)
    .map(({ track }) => track);
}

export function shouldAutoSelectTrack(
  query: string,
  rankedTracks: readonly SpotifyTrack[],
): boolean {
  const first = rankedTracks[0];
  if (!first) return false;

  const normalizedQuery = normalizeTrackText(query);
  const title = normalizeTrackText(first.name);
  if (!normalizedQuery || !title) return false;

  const matchedArtists = first.artists
    .map((artist) => normalizeTrackText(artist.name))
    .filter((artist) => artist.length > 0 && containsPhrase(normalizedQuery, artist));

  if (containsPhrase(normalizedQuery, title) && matchedArtists.length > 0) {
    const sameTitleAndArtist = rankedTracks.filter((candidate) => {
      if (normalizeTrackText(candidate.name) !== title) return false;
      const candidateArtists = new Set(
        candidate.artists.map((artist) => normalizeTrackText(artist.name)),
      );
      return matchedArtists.some((artist) => candidateArtists.has(artist));
    });
    if (sameTitleAndArtist.length === 1) return true;
  }

  if (normalizedQuery !== title) return false;
  const sameTitleInTopFive = rankedTracks
    .slice(0, 5)
    .filter((candidate) => normalizeTrackText(candidate.name) === title);
  return sameTitleInTopFive.length === 1;
}

export function isSpotifyTrackReference(value: string): boolean {
  const input = value.trim();
  if (/^spotify:track:[A-Za-z0-9]{10,32}$/i.test(input)) return true;
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.hostname !== "open.spotify.com") return false;
    const parts = url.pathname.split("/").filter(Boolean);
    const trackIndex = parts.findIndex((part) => part === "track");
    const id = trackIndex >= 0 ? parts[trackIndex + 1] : undefined;
    return Boolean(id && /^[A-Za-z0-9]{10,32}$/.test(id));
  } catch {
    return false;
  }
}

function scoreTrack(normalizedQuery: string, track: SpotifyTrack): number {
  const title = normalizeTrackText(track.name);
  const artists = track.artists.map((artist) => normalizeTrackText(artist.name));
  const album = normalizeTrackText(track.album?.name ?? "");
  const queryTokens = tokens(normalizedQuery);
  let score = 0;

  if (normalizedQuery === title) score += 1_200;
  else if (containsPhrase(normalizedQuery, title)) score += 800;
  else if (containsPhrase(title, normalizedQuery)) score += 550;
  score += overlapScore(queryTokens, tokens(title), 60);

  for (const artist of artists) {
    if (normalizedQuery === artist) score += 500;
    else if (containsPhrase(normalizedQuery, artist)) score += 400;
    score += overlapScore(queryTokens, tokens(artist), 30);
  }

  if (album) {
    if (normalizedQuery === album) score += 250;
    else if (containsPhrase(normalizedQuery, album)) score += 180;
    score += overlapScore(queryTokens, tokens(album), 15);
  }

  const candidateText = [title, album].filter(Boolean).join(" ");
  for (const markers of VERSION_MARKERS) {
    const queryHasMarker = markers.some((marker) => containsMarker(normalizedQuery, marker));
    const candidateHasMarker = markers.some((marker) => containsMarker(candidateText, marker));
    if (!queryHasMarker && candidateHasMarker) score -= 500;
  }

  return score;
}

function containsPhrase(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(needle)) {
    return haystack.replace(/\s+/g, "").includes(needle.replace(/\s+/g, ""));
  }
  return (" " + haystack + " ").includes(" " + needle + " ");
}

function containsMarker(value: string, marker: string): boolean {
  const normalizedMarker = normalizeTrackText(marker);
  return containsPhrase(value, normalizedMarker);
}

function tokens(value: string): Set<string> {
  return new Set(value.split(" ").filter(Boolean));
}

function overlapScore(left: ReadonlySet<string>, right: ReadonlySet<string>, weight: number): number {
  let matches = 0;
  for (const value of left) {
    if (right.has(value)) matches += 1;
  }
  return matches * weight;
}
