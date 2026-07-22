import assert from "node:assert/strict";
import test from "node:test";

import {
  isSpotifyTrackReference,
  parseSpotifyTrackReference,
} from "../src/spotify-track-reference.js";

const ID = "4uLU6hMCjMI75M1A2tKUQC";

test("parses every supported Spotify track reference through one contract", () => {
  const accepted = [
    `spotify:track:${ID}`,
    ` https://open.spotify.com/track/${ID}?si=sample `,
    `https://open.spotify.com/intl-zh/track/${ID}`,
    `https://open.spotify.com/embed/track/${ID}`,
    `https://open.spotify.com/intl-zh/embed/track/${ID}#details`,
  ];
  accepted.forEach((value) => {
    assert.equal(parseSpotifyTrackReference(value), ID);
    assert.equal(isSpotifyTrackReference(value), true);
  });
});

test("rejects insecure, deceptive, and non-track Spotify references", () => {
  const rejected = [
    `http://open.spotify.com/track/${ID}`,
    `https://example.com/track/${ID}`,
    `https://open.spotify.com.evil.test/track/${ID}`,
    `https://user:pass@open.spotify.com/track/${ID}`,
    `https://open.spotify.com:444/track/${ID}`,
    `https://open.spotify.com/album/${ID}`,
    `https://open.spotify.com/not-track/track/${ID}`,
    `https://open.spotify.com/track/${ID}/extra`,
    "spotify:album:4uLU6hMCjMI75M1A2tKUQC",
  ];
  rejected.forEach((value) => {
    assert.equal(parseSpotifyTrackReference(value), null);
    assert.equal(isSpotifyTrackReference(value), false);
  });
});
