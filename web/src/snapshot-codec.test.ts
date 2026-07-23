import { describe, expect, it } from "vitest";
import {
  decodeJukeboxSnapshot,
  SnapshotDecodeError,
} from "./snapshot-codec";
import { jukeboxSnapshot } from "./test/fixtures";

describe("snapshot codec", () => {
  it("decodes the strict v1 contract and keeps the full queue count", () => {
    const snapshot = jukeboxSnapshot();
    const input = {
      ...snapshot,
      queue: { ...snapshot.queue, totalItems: 31 },
    };

    expect(decodeJukeboxSnapshot(input)).toMatchObject({
      schemaVersion: 1,
      queue: { totalItems: 31 },
      bot: { status: "connected" },
    });
  });

  it("decodes a Feishu bot platform", () => {
    const snapshot = jukeboxSnapshot();
    const input = {
      ...snapshot,
      bot: {
        ...snapshot.bot,
        platform: "feishu",
      },
    };

    expect(decodeJukeboxSnapshot(input).bot).toMatchObject({
      platform: "feishu",
      connected: true,
      status: "connected",
    });
  });

  it("rejects an unknown bot platform", () => {
    const snapshot = jukeboxSnapshot();
    const input = {
      ...snapshot,
      bot: {
        ...snapshot.bot,
        platform: "wechat",
      },
    };

    expect(() => decodeJukeboxSnapshot(input)).toThrowError(
      expect.objectContaining({ code: "INVALID_SNAPSHOT" }),
    );
  });

  it("rejects a future schema version with a safe error", () => {
    const input = { ...jukeboxSnapshot(), schemaVersion: 2 };

    expect(() => decodeJukeboxSnapshot(input)).toThrowError(SnapshotDecodeError);
    try {
      decodeJukeboxSnapshot(input);
    } catch (error) {
      expect(error).toMatchObject({ code: "UNSUPPORTED_SNAPSHOT_VERSION" });
      expect(String(error)).not.toContain(JSON.stringify(input));
    }
  });

  it("rejects missing and malformed nested fields before state can be committed", () => {
    const { sync: _sync, ...missingSync } = jukeboxSnapshot();
    const { totalItems: _totalItems, ...queueWithoutTotal } = jukeboxSnapshot().queue;
    const missingQueueTotal = { ...jukeboxSnapshot(), queue: queueWithoutTotal };
    const invalidQueue = {
      ...jukeboxSnapshot(),
      queue: { ...jukeboxSnapshot().queue, items: [{ name: "incomplete" }] },
    };

    expect(() => decodeJukeboxSnapshot(missingSync)).toThrowError(
      expect.objectContaining({ code: "INVALID_SNAPSHOT" }),
    );
    expect(() => decodeJukeboxSnapshot(invalidQueue)).toThrowError(
      expect.objectContaining({ code: "INVALID_SNAPSHOT" }),
    );
    expect(() => decodeJukeboxSnapshot(missingQueueTotal)).toThrowError(
      expect.objectContaining({ code: "INVALID_SNAPSHOT" }),
    );
  });
});
