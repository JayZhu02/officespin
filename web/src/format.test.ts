import { describe, expect, it } from "vitest";
import { formatDuration, itemAlbum, itemArtist, itemArtwork } from "./format";
import { track } from "./test/fixtures";

describe("player formatting", () => {
  it("formats safe minute and second values", () => {
    expect(formatDuration(269_999)).toBe("4:29");
    expect(formatDuration(-1)).toBe("0:00");
    expect(formatDuration(Number.NaN)).toBe("0:00");
  });

  it("reads the stable camelCase item contract", () => {
    expect(itemArtist(track)).toBe("周杰伦");
    expect(itemAlbum(track)).toBe("叶惠美");
    expect(itemArtwork(track)).toBe("https://images.example/track-1.jpg");
  });

  it("uses an episode subtitle when there is no album", () => {
    const episode = { ...track, type: "episode" as const, album: null, subtitle: "科技播客" };
    expect(itemAlbum(episode)).toBe("科技播客");
  });
});
