import assert from "node:assert/strict";
import test from "node:test";

import { UserVisibleError } from "../src/errors.js";
import {
  NeteaseMusicCatalog,
  QqMusicCatalog,
  type CatalogHttpClient,
  type CatalogHttpRequest,
} from "../src/external-music-catalog.js";

test("normalizes 网易云 search and detail responses", async () => {
  const requests: CatalogHttpRequest[] = [];
  const httpClient: CatalogHttpClient = async (request) => {
    requests.push(request);
    if (request.url.includes("/api/search/")) {
      return {
        status: 200,
        data: {
          result: {
            songs: [{
              id: 347230,
              name: "海阔天空",
              duration: 326_000,
              artists: [{ name: "Beyond" }],
              album: { name: "乐与怒" },
            }],
          },
        },
      };
    }
    return {
      status: 200,
      data: {
        songs: [{
          id: 347230,
          name: "海阔天空",
          dt: 326_000,
          ar: [{ name: "Beyond" }],
          al: { name: "乐与怒" },
        }],
      },
    };
  };
  const catalog = new NeteaseMusicCatalog({ httpClient, timeoutMs: 1_234 });

  assert.deepEqual(await catalog.searchTracks("海阔天空 Beyond", 5), [{
    provider: "netease",
    id: "347230",
    name: "海阔天空",
    durationMs: 326_000,
    artists: ["Beyond"],
    album: "乐与怒",
    externalUrl: "https://music.163.com/song?id=347230",
  }]);
  assert.equal((await catalog.getTrack("347230"))?.name, "海阔天空");
  assert.equal(requests[0]?.timeoutMs, 1_234);
  assert.equal(new URL(requests[0]?.url ?? "").searchParams.get("s"), "海阔天空 Beyond");
  assert.equal(new URL(requests[1]?.url ?? "").searchParams.get("ids"), "[347230]");
});

test("normalizes QQ music search and detail responses", async () => {
  const requests: CatalogHttpRequest[] = [];
  const httpClient: CatalogHttpClient = async (request) => {
    requests.push(request);
    if (request.url.includes("client_search_cp")) {
      return {
        status: 200,
        data: {
          data: {
            song: {
              list: [{
                songmid: "003aAYrm3GE0Ac",
                songname: "稻香 &amp; Demo",
                interval: 223,
                singer: [{ name: "周杰伦" }],
                albumname: "魔杰座",
              }],
            },
          },
        },
      };
    }
    return {
      status: 200,
      data: {
        data: [{
          mid: "003aAYrm3GE0Ac",
          name: "稻香",
          interval: 223,
          singer: [{ name: "周杰伦" }],
          album: { name: "魔杰座" },
        }],
      },
    };
  };
  const catalog = new QqMusicCatalog({ httpClient });

  const results = await catalog.searchTracks("稻香 周杰伦", 20);
  assert.equal(results[0]?.name, "稻香 & Demo");
  assert.equal(results[0]?.durationMs, 223_000);
  assert.equal(results[0]?.externalUrl, "https://y.qq.com/n/ryqq/songDetail/003aAYrm3GE0Ac");
  assert.equal((await catalog.getTrack("003aAYrm3GE0Ac"))?.album, "魔杰座");
  assert.equal(new URL(requests[0]?.url ?? "").searchParams.get("n"), "10");
});

test("turns catalog transport and HTTP failures into safe user-visible errors", async () => {
  const network = new NeteaseMusicCatalog({
    httpClient: async () => {
      throw new Error("secret response payload");
    },
  });
  await assert.rejects(
    network.searchTracks("test", 1),
    (error: unknown) => error instanceof UserVisibleError
      && error.code === "NETEASE_MUSIC_NETWORK"
      && !error.message.includes("secret"),
  );

  const upstream = new QqMusicCatalog({
    httpClient: async () => ({ status: 503, data: { token: "secret" } }),
  });
  await assert.rejects(
    upstream.searchTracks("test", 1),
    (error: unknown) => error instanceof UserVisibleError
      && error.code === "QQ_MUSIC_UPSTREAM"
      && /503/.test(error.message)
      && !error.message.includes("secret"),
  );
});
