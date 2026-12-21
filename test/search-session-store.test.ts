import assert from "node:assert/strict";
import test from "node:test";

import { UserVisibleError } from "../src/errors.js";
import { SearchSessionStore, type SearchSessionContext } from "../src/search-session-store.js";
import type { SpotifyTrack } from "../src/spotify-types.js";

test("uses an injected clock and expires a session exactly at its boundary", () => {
  let now = 1_000;
  const store = new SearchSessionStore(1, { now: () => now });
  const context = session("user-1");
  store.save(context, "first", [track("first")]);

  now = 60_999;
  assert.equal(store.get(context, 1).id, "first");

  now = 61_000;
  assert.throws(
    () => store.get(context, 1),
    (error: unknown) => isSearchError(error, "SEARCH_SESSION_EXPIRED"),
  );
  assert.equal(store.cancel(context), false);
});

test("defaults to 1000 sessions and deterministically evicts the stable lowest key on a tie", () => {
  const store = new SearchSessionStore(10, { now: () => 5_000 });

  for (let index = 1_000; index >= 0; index -= 1) {
    const suffix = String(index).padStart(4, "0");
    store.save(session(`user-${suffix}`), suffix, [track(suffix)]);
  }

  assert.throws(
    () => store.get(session("user-0000"), 1),
    (error: unknown) => isSearchError(error, "SEARCH_SESSION_NOT_FOUND"),
  );
  assert.equal(store.get(session("user-1000"), 1).id, "1000");
});

test("replacing a key updates its eviction order and its selected track", () => {
  let now = 10_000;
  const store = new SearchSessionStore(10, { capacity: 2, now: () => now });
  const first = session("user-a");
  const second = session("user-b");
  const third = session("user-c");

  store.save(first, "old", [track("old")]);
  now += 1;
  store.save(second, "second", [track("second")]);
  now += 1;
  store.save(first, "new", [track("new")]);
  now += 1;
  store.save(third, "third", [track("third")]);

  assert.equal(store.get(first, 1).id, "new");
  assert.throws(
    () => store.get(second, 1),
    (error: unknown) => isSearchError(error, "SEARCH_SESSION_NOT_FOUND"),
  );
  assert.equal(store.get(third, 1).id, "third");
});

test("cancel and clear report existence while keeping users and conversations isolated", () => {
  const store = new SearchSessionStore(10, { now: () => 20_000 });
  const owner = session("user-1", "group-1");
  const otherUser = session("user-2", "group-1");
  const otherGroup = session("user-1", "group-2");
  store.save(owner, "owner", [track("owner")]);
  store.save(otherUser, "other-user", [track("other-user")]);
  store.save(otherGroup, "other-group", [track("other-group")]);

  assert.equal(store.cancel(owner), true);
  assert.equal(store.cancel(owner), false);
  assert.throws(
    () => store.get(owner, 1),
    (error: unknown) => isSearchError(error, "SEARCH_SESSION_NOT_FOUND"),
  );
  assert.equal(store.get(otherUser, 1).id, "other-user");
  assert.equal(store.clear(otherGroup), true);
  assert.equal(store.clear(otherGroup), false);
});

test("looks up, consumes, and cancels search sessions by sessionId across multiple cards", () => {
  let now = 1_000;
  let seq = 0;
  const store = new SearchSessionStore(5, {
    now: () => now,
    createSessionId: () => `sess_${++seq}`,
  });
  const owner = session("user-1", "group-1");
  const first = store.save(owner, "first query", [track("first-1"), track("first-2")]);
  now += 10;
  const second = store.save(owner, "second query", [track("second-1")]);

  assert.equal(first.sessionId, "sess_1");
  assert.equal(second.sessionId, "sess_2");

  // Plain-text numeric lookup still resolves the latest session.
  assert.equal(store.get(owner, 1).id, "second-1");

  // Older card remains clickable by sessionId until consumed or expired.
  assert.equal(store.getBySessionId("sess_1", 2).track.id, "first-2");
  assert.equal(store.consumeBySessionId("sess_1"), true);
  assert.equal(store.consumeBySessionId("sess_1"), false);
  assert.throws(
    () => store.getBySessionId("sess_1", 1),
    (error: unknown) => isSearchError(error, "SEARCH_SESSION_NOT_FOUND"),
  );

  // Consuming an older card does not disturb the newer active session.
  assert.equal(store.get(owner, 1).id, "second-1");
  assert.equal(store.cancelBySessionId("sess_2"), true);
  assert.equal(store.cancelBySessionId("sess_2"), false);
  assert.throws(
    () => store.get(owner, 1),
    (error: unknown) => isSearchError(error, "SEARCH_SESSION_NOT_FOUND"),
  );
});

test("expires and evicts sessionId entries cleanly", () => {
  let now = 1_000;
  let seq = 0;
  const store = new SearchSessionStore(1, {
    capacity: 2,
    now: () => now,
    createSessionId: () => `sess_${++seq}`,
  });
  const user = session("user-1");

  store.save(user, "q1", [track("t1")]);
  now += 1;
  store.save(user, "q2", [track("t2")]);
  now += 1;
  store.save(user, "q3", [track("t3")]);

  // sess_1 was evicted by sessionsById capacity=2.
  assert.throws(
    () => store.getBySessionId("sess_1", 1),
    (error: unknown) => isSearchError(error, "SEARCH_SESSION_NOT_FOUND"),
  );
  assert.equal(store.getBySessionId("sess_2", 1).track.id, "t2");
  assert.equal(store.getBySessionId("sess_3", 1).track.id, "t3");

  now = 61_002;
  assert.throws(
    () => store.getBySessionId("sess_3", 1),
    (error: unknown) => isSearchError(error, "SEARCH_SESSION_EXPIRED"),
  );
});

test("getSessionById returns active sessions for pagination and enforces expiration", () => {
  let now = 10_000;
  const store = new SearchSessionStore(1, {
    now: () => now,
    createSessionId: () => "sess_page",
  });
  const saved = store.save(session("user-1"), "周杰伦", [track("t1"), track("t2")]);
  assert.equal(store.getSessionById(saved.sessionId).tracks.length, 2);

  now = 70_000;
  assert.throws(
    () => store.getSessionById(saved.sessionId),
    (error: unknown) => isSearchError(error, "SEARCH_SESSION_EXPIRED"),
  );
});

function session(userId: string, conversationId = "group"): SearchSessionContext {
  return { userId, conversationId };
}

function track(id: string): SpotifyTrack {
  return {
    id,
    uri: `spotify:track:${id}`,
    name: `Track ${id}`,
    duration_ms: 180_000,
    explicit: false,
    artists: [{ id: `artist-${id}`, name: "Artist" }],
    album: { name: "Album" },
  };
}

function isSearchError(error: unknown, code: string): boolean {
  return error instanceof UserVisibleError && error.code === code;
}
