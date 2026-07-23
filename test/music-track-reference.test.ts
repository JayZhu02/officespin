import assert from "node:assert/strict";
import test from "node:test";

import {
  isMusicTrackReference,
  parseMusicTrackReference,
} from "../src/music-track-reference.js";

test("parses supported Spotify, 网易云, and QQ music track references", () => {
  assert.deepEqual(parseMusicTrackReference("spotify:track:4uLU6hMCjMI75M1A2tKUQC"), {
    provider: "spotify",
    id: "4uLU6hMCjMI75M1A2tKUQC",
  });
  assert.deepEqual(parseMusicTrackReference("https://music.163.com/song?id=347230"), {
    provider: "netease",
    id: "347230",
  });
  assert.deepEqual(parseMusicTrackReference("https://music.163.com/#/song?id=347230"), {
    provider: "netease",
    id: "347230",
  });
  assert.deepEqual(parseMusicTrackReference("https://y.music.163.com/m/song?id=347230&uct2=test"), {
    provider: "netease",
    id: "347230",
  });
  assert.deepEqual(parseMusicTrackReference("https://music.163.com/f/song?id=347230"), {
    provider: "netease",
    id: "347230",
  });
  assert.deepEqual(
    parseMusicTrackReference("https://y.qq.com/n/ryqq/songDetail/003aAYrm3GE0Ac"),
    { provider: "qq", id: "003aAYrm3GE0Ac" },
  );
  assert.deepEqual(
    parseMusicTrackReference("https://i.y.qq.com/v8/playsong.html?songmid=003aAYrm3GE0Ac"),
    { provider: "qq", id: "003aAYrm3GE0Ac" },
  );
});

test("rejects insecure, deceptive, non-track, and malformed music links", () => {
  const rejected = [
    "http://music.163.com/song?id=347230",
    "https://music.163.com.evil.test/song?id=347230",
    "https://user:pass@music.163.com/song?id=347230",
    "https://music.163.com:444/song?id=347230",
    "https://music.163.com/album?id=347230",
    "https://music.163.com/not-a-track/song?id=347230",
    "https://y.qq.com/n/ryqq/albumDetail/003aAYrm3GE0Ac",
    "https://y.qq.com/not-a-track?songmid=003aAYrm3GE0Ac",
    "https://y.qq.com/n/ryqq/songDetail/short",
    "https://c.y.qq.com/base/fcgi-bin/u?__=short-link",
  ];
  for (const value of rejected) {
    assert.equal(parseMusicTrackReference(value), null, value);
    assert.equal(isMusicTrackReference(value), false, value);
  }
});
