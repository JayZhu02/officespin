import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { Header } from "./Header";
import { NowPlaying } from "./NowPlaying";
import { PanelErrorBoundary } from "./PanelErrorBoundary";
import { QueueRail } from "./QueueRail";
import { SyncBanner } from "./SyncBanner";
import { activeDevice, nextTrack, playback, speakerDevice } from "../test/fixtures";

describe("player states", () => {
  it("offers real Spotify authorization and an unauthorized queue state", () => {
    const { rerender } = render(
      <NowPlaying
        authorized={false}
        loading={false}
        playback={null}
        deviceIssue={null}
        busyAction={null}
        controlsDisabled={false}
        onAction={vi.fn()}
        onVolume={vi.fn()}
      />,
    );

    expect(screen.getByRole("link", { name: "连接 Spotify" })).toHaveAttribute("href", "/auth/spotify");
    expect(screen.getByRole("button", { name: "播放" })).toBeDisabled();

    rerender(
      <QueueRail authorized={false} items={[]} loading={false} refreshing={false} onRefresh={vi.fn()} />,
    );
    expect(screen.getByText("连接 Spotify 后查看队列")).toBeInTheDocument();
  });

  it("shows empty and device-unavailable states", () => {
    const { rerender } = render(
      <QueueRail authorized items={[]} loading={false} refreshing={false} onRefresh={vi.fn()} />,
    );
    expect(screen.getByText("队列还是空的")).toBeInTheDocument();

    rerender(
      <NowPlaying
        authorized
        loading={false}
        playback={playback}
        deviceIssue="offline"
        busyAction={null}
        controlsDisabled={false}
        onAction={vi.fn()}
        onVolume={vi.fn()}
      />,
    );
    expect(screen.getByText("已选设备当前离线")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "暂停" })).toBeDisabled();
  });

  it("renders queue DTO data and refresh busy state", () => {
    render(
      <QueueRail authorized items={[nextTrack]} loading={false} refreshing onRefresh={vi.fn()} />,
    );
    expect(screen.getByText("夜曲")).toBeInTheDocument();
    expect(screen.getByText("3:46")).toBeInTheDocument();
    expect(screen.getByText("由 小林 点 · 约 2 分钟后")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "正在刷新播放队列" })).toBeDisabled();
  });

  it("decrements the total and per-item ETA from the snapshot timestamp", () => {
    const estimatedAt = "2026-07-21T06:00:00.000Z";
    const { rerender } = render(
      <QueueRail
        authorized
        items={[nextTrack]}
        totalItems={31}
        estimatedAt={estimatedAt}
        totalEstimatedWaitMs={301_000}
        now={Date.parse(estimatedAt) + 90_000}
        isPlaying
        loading={false}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.getByText("共 31 首 · 约 4 分钟")).toBeInTheDocument();
    expect(screen.getByText("由 小林 点 · 即将播放")).toBeInTheDocument();

    const calibratedAt = "2026-07-21T06:02:00.000Z";
    rerender(
      <QueueRail
        authorized
        items={[{ ...nextTrack, estimatedWaitMs: 180_000 }]}
        totalItems={1}
        estimatedAt={calibratedAt}
        totalEstimatedWaitMs={420_000}
        now={Date.parse(calibratedAt)}
        isPlaying
        loading={false}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(screen.getByText("共 1 首 · 约 7 分钟")).toBeInTheDocument();
    expect(screen.getByText("由 小林 点 · 约 3 分钟后")).toBeInTheDocument();
  });

  it("shows the requester attribution on the currently playing track when available", () => {
    render(
      <NowPlaying
        authorized
        loading={false}
        playback={{ ...playback, requestedByName: "Alice" }}
        deviceIssue={null}
        busyAction={null}
        controlsDisabled={false}
        onAction={vi.fn()}
        onVolume={vi.fn()}
      />,
    );
    expect(screen.getByText("由 Alice 点播")).toBeInTheDocument();
  });

  it("keeps the player mounted when the queue panel throws", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    function BrokenQueue(): ReactElement {
      throw new Error("test queue failure");
    }

    render(
      <>
        <NowPlaying
          authorized
          loading={false}
          playback={playback}
          deviceIssue={null}
          busyAction={null}
          controlsDisabled={false}
          onAction={vi.fn()}
          onVolume={vi.fn()}
        />
        <PanelErrorBoundary fallback={<div>队列暂时无法显示</div>}>
          <BrokenQueue />
        </PanelErrorBoundary>
      </>,
    );

    expect(screen.getByRole("button", { name: "暂停" })).toBeInTheDocument();
    expect(screen.getByText("队列暂时无法显示")).toBeInTheDocument();
    consoleError.mockRestore();
  });

  it("keeps the visual retry countdown outside the live status region", () => {
    const { rerender } = render(
      <SyncBanner
        status="waiting"
        serverStatus="offline"
        lastSuccessfulAt="2026-07-21T06:00:00.000Z"
        secondsUntilRetry={5}
        playbackDisabled
        deviceDisabled={false}
        queueStale
        error={null}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );
    const liveStatus = screen.getByRole("status");
    expect(liveStatus).toHaveTextContent("正在等待安全重试");
    expect(within(liveStatus).queryByText(/5 秒/)).not.toBeInTheDocument();
    expect(screen.getByText(/5 秒后重试/)).toBeInTheDocument();

    rerender(
      <SyncBanner
        status="waiting"
        serverStatus="offline"
        lastSuccessfulAt="2026-07-21T06:00:00.000Z"
        secondsUntilRetry={4}
        playbackDisabled
        deviceDisabled={false}
        queueStale
        error={null}
        refreshing={false}
        onRefresh={vi.fn()}
      />,
    );
    expect(liveStatus).toHaveTextContent("正在等待安全重试");
    expect(screen.getByText(/4 秒后重试/)).toBeInTheDocument();
  });

  it("supports in-browser search, queue-add, and recent request history tabs in QueueRail", async () => {
    const onSearchTracks = vi.fn().mockResolvedValue([
      {
        id: "t1",
        uri: "spotify:track:t1",
        name: "晴天",
        artists: "周杰伦",
        album: "叶惠美",
        imageUrl: "https://i.scdn.co/image/sample-cover",
        durationMs: 269_000,
        externalUrl: null,
        explicit: false,
        sourceLabel: "网易云音乐",
      },
    ]);
    const onAddToQueue = vi.fn().mockResolvedValue({
      ok: true,
      alreadyQueued: false,
      trackName: "晴天",
      artists: "周杰伦",
      deviceName: "办公室音箱",
      requestedByName: "前台同事",
      position: 1,
      estimatedWaitMs: 60_000,
      message: "已将“晴天”加入播放队列",
    });
    const onLoadHistory = vi.fn().mockResolvedValue([
      {
        trackUri: "spotify:track:h1",
        trackName: "稻香",
        artists: "周杰伦",
        requestedByName: "阿哲",
        requestedAt: "2026-12-21T06:00:00.000Z",
      },
    ]);

    render(
      <QueueRail
        authorized
        items={[nextTrack]}
        loading={false}
        refreshing={false}
        onRefresh={vi.fn()}
        onSearchTracks={onSearchTracks}
        onAddToQueue={onAddToQueue}
        onLoadHistory={onLoadHistory}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "搜歌点歌" }));
    fireEvent.change(screen.getByRole("textbox", { name: "点歌署名" }), {
      target: { value: "前台同事" },
    });
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索歌曲" }), {
      target: { value: "晴天 周杰伦" },
    });
    fireEvent.submit(screen.getByRole("searchbox", { name: "搜索歌曲" }).closest("form")!);

    expect(await screen.findByText("晴天")).toBeInTheDocument();
    expect(screen.getByText("网易云音乐")).toBeInTheDocument();
    expect(document.querySelector(".queue-search-cover")).toHaveAttribute(
      "src",
      "https://i.scdn.co/image/sample-cover",
    );
    expect(onSearchTracks).toHaveBeenCalledWith("晴天 周杰伦");

    fireEvent.click(screen.getByRole("button", { name: "将 晴天 加入队列" }));
    expect(await screen.findByText("已入队")).toBeInTheDocument();
    expect(onAddToQueue).toHaveBeenCalledWith(
      expect.objectContaining({ uri: "spotify:track:t1" }),
      "前台同事",
    );

    fireEvent.click(screen.getByRole("tab", { name: "最近点歌" }));
    expect(await screen.findByText("稻香")).toBeInTheDocument();
    expect(screen.getByText(/由 阿哲 点/)).toBeInTheDocument();
    expect(onLoadHistory).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "再次点播 稻香" }));
    expect(onAddToQueue).toHaveBeenLastCalledWith(
      { uri: "spotify:track:h1", name: "稻香" },
      "前台同事",
    );
  });

  it("supports volume mute/unmute toggle and Spotify link in NowPlaying", () => {
    const onVolume = vi.fn();
    const { rerender } = render(
      <NowPlaying
        authorized
        loading={false}
        playback={{
          ...playback,
          item: playback.item
            ? { ...playback.item, externalUrl: "https://open.spotify.com/track/demo" }
            : null,
          device: playback.device ? { ...playback.device, volumePercent: 60 } : null,
        }}
        deviceIssue={null}
        busyAction={null}
        controlsDisabled={false}
        onAction={vi.fn()}
        onVolume={onVolume}
      />,
    );

    expect(screen.getByRole("link", { name: "在 Spotify 打开" })).toHaveAttribute(
      "href",
      "https://open.spotify.com/track/demo",
    );
    fireEvent.click(screen.getByRole("button", { name: "静音" }));
    expect(onVolume).toHaveBeenLastCalledWith(0);

    rerender(
      <NowPlaying
        authorized
        loading={false}
        playback={{
          ...playback,
          device: playback.device ? { ...playback.device, volumePercent: 0 } : null,
        }}
        deviceIssue={null}
        busyAction={null}
        controlsDisabled={false}
        onAction={vi.fn()}
        onVolume={onVolume}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "取消静音" }));
    expect(onVolume).toHaveBeenLastCalledWith(60);
  });

  it("supports inline synced lyrics toggle and full-screen kiosk display mode in NowPlaying", async () => {
    const onLoadLyrics = vi.fn().mockResolvedValue({
      found: true,
      synced: true,
      lines: [
        { timeMs: 0, text: "故事的小黄花" },
        { timeMs: 90_000, text: "从出生那年就飘着" },
      ],
      plainLyrics: "故事的小黄花\n从出生那年就飘着",
      source: "lrclib",
    });

    render(
      <NowPlaying
        authorized
        loading={false}
        playback={{ ...playback, progressMs: 10_000, requestedByName: "小林" }}
        queue={[nextTrack]}
        deviceIssue={null}
        busyAction={null}
        controlsDisabled={false}
        onAction={vi.fn()}
        onVolume={vi.fn()}
        onLoadLyrics={onLoadLyrics}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "歌词" }));
    expect(await screen.findByText("故事的小黄花")).toBeInTheDocument();
    expect(onLoadLyrics).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "进入大屏模式" }));
    expect(screen.getByRole("dialog", { name: "大屏公放展示模式" })).toBeInTheDocument();
    expect(screen.getByText(/接下来/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "退出大屏模式" }));
    expect(screen.queryByRole("dialog", { name: "大屏公放展示模式" })).not.toBeInTheDocument();
  });

  it("supports leaderboard tab, random pick, and mood playlist chips in QueueRail", async () => {
    window.localStorage.clear();
    const onLoadLeaderboard = vi.fn().mockImplementation(async (period = "all") => ({
      period,
      sinceAt: "2026-12-20T00:00:00.000Z",
      totalRequests: period === "today" ? 2 : 5,
      topTracks: [
        { trackUri: "spotify:track:top1", trackName: "爱在西元前", artists: "周杰伦", count: period === "today" ? 1 : 3 },
      ],
      topRequesters: [{ requestedByName: "小林", count: period === "today" ? 2 : 4 }],
    }));
    const onRandomPick = vi.fn().mockResolvedValue({
      ok: true,
      alreadyQueued: false,
      trackName: "晴天",
      artists: "周杰伦",
      deviceName: "办公室音箱",
      requestedByName: null,
      position: 1,
      estimatedWaitMs: 60_000,
      message: "随机入队",
    });
    const onQueuePlaylist = vi.fn().mockResolvedValue({
      ok: true,
      sourceTitle: "轻音乐场景",
      tracks: [],
      skippedCount: 0,
      deviceName: "办公室音箱",
      requestedByName: null,
      message: "已批量入队",
    });
    const onAddToQueue = vi.fn().mockResolvedValue({
      ok: true,
      alreadyQueued: false,
      trackName: "爱在西元前",
      artists: "周杰伦",
      deviceName: "办公室音箱",
      requestedByName: null,
      position: 1,
      estimatedWaitMs: 60_000,
      message: "已入队",
    });

    render(
      <QueueRail
        authorized
        items={[]}
        loading={false}
        refreshing={false}
        onRefresh={vi.fn()}
        onAddToQueue={onAddToQueue}
        onLoadLeaderboard={onLoadLeaderboard}
        onRandomPick={onRandomPick}
        onQueuePlaylist={onQueuePlaylist}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "随机一首" }));
    expect(onRandomPick).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "轻音乐" })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole("button", { name: "轻音乐" }));
    expect(onQueuePlaylist).toHaveBeenCalledWith("轻音乐", undefined);

    fireEvent.click(screen.getByRole("tab", { name: "点歌榜" }));
    expect(await screen.findByText("爱在西元前")).toBeInTheDocument();
    expect(screen.getByText(/小林/)).toBeInTheDocument();
    expect(onLoadLeaderboard).toHaveBeenCalledWith("all");

    fireEvent.click(screen.getByRole("button", { name: "今日" }));
    await waitFor(() => {
      expect(onLoadLeaderboard).toHaveBeenCalledWith("today");
    });

    fireEvent.click(screen.getByRole("button", { name: "再次点播热歌 爱在西元前" }));
    expect(onAddToQueue).toHaveBeenCalledWith(
      { uri: "spotify:track:top1", name: "爱在西元前" },
      undefined,
    );
  });
});

describe("device picker", () => {
  it("keeps restricted devices disabled and switches an available device", () => {
    const onSelectDevice = vi.fn();
    const restrictedDevice = { ...speakerDevice, id: "restricted", isRestricted: true };
    render(
      <Header
        authorized
        devices={[activeDevice, speakerDevice, restrictedDevice]}
        selectedDeviceId={activeDevice.id}
        busyDeviceId={null}
        devicesLoading={false}
        syncStatus="fresh"
        bot={null}
        deviceControlsDisabled={false}
        onSelectDevice={onSelectDevice}
      />,
    );

    expect(screen.getByRole("link", { name: "办公唱机首页" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "重新连接 Spotify" })).toHaveAttribute("href", "/auth/spotify");
    expect(screen.getByRole("option", { name: /受限/ })).toBeDisabled();
    fireEvent.change(screen.getByRole("combobox", { name: "选择 Spotify 播放设备" }), {
      target: { value: "device-speaker" },
    });
    expect(onSelectDevice).toHaveBeenCalledWith("device-speaker");
  });

  it("labels a remembered device that is offline", () => {
    render(
      <Header
        authorized
        devices={[speakerDevice]}
        selectedDeviceId="missing-device"
        busyDeviceId={null}
        devicesLoading={false}
        syncStatus="fresh"
        bot={null}
        deviceControlsDisabled={false}
        onSelectDevice={vi.fn()}
      />,
    );
    expect(screen.getByText("已选设备离线", { selector: "small" })).toBeInTheDocument();
  });

  it("shows a normalized DingTalk connection as online", () => {
    render(
      <Header
        authorized
        devices={[activeDevice]}
        selectedDeviceId={activeDevice.id}
        busyDeviceId={null}
        devicesLoading={false}
        syncStatus="fresh"
        bot={{
          connected: true,
          reconnecting: false,
          queuedMessages: 0,
          droppedMessages: 0,
          status: "connected",
        }}
        deviceControlsDisabled={false}
        onSelectDevice={vi.fn()}
      />,
    );

    const botStatus = screen.getByLabelText("钉钉已连接");
    expect(botStatus).toHaveClass("bot-connection-state", "is-online");
    expect(botStatus).not.toHaveClass("has-warning");
    expect(screen.queryByText("钉钉重连中")).not.toBeInTheDocument();
  });

  it("shows the active Feishu connection status", () => {
    render(
      <Header
        authorized
        devices={[activeDevice]}
        selectedDeviceId={activeDevice.id}
        busyDeviceId={null}
        devicesLoading={false}
        syncStatus="fresh"
        bot={{
          platform: "feishu",
          connected: true,
          reconnecting: false,
          queuedMessages: 0,
          droppedMessages: 0,
          status: "connected",
        }}
        deviceControlsDisabled={false}
        onSelectDevice={vi.fn()}
      />,
    );

    const botStatus = screen.getByLabelText("飞书已连接");
    expect(botStatus).toHaveClass("bot-connection-state", "is-online");
    expect(screen.queryByText("钉钉已连接")).not.toBeInTheDocument();
  });

  it("shows DingTalk reconnection, backlog, and dropped-message counts", () => {
    render(
      <Header
        authorized
        devices={[activeDevice]}
        selectedDeviceId={activeDevice.id}
        busyDeviceId={null}
        devicesLoading={false}
        syncStatus="waiting"
        bot={{
          connected: false,
          reconnecting: true,
          queuedMessages: 12,
          droppedMessages: 2,
          status: "reconnecting",
        }}
        deviceControlsDisabled={false}
        onSelectDevice={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("钉钉重连中 · 积压 12 · 丢弃 2")).toBeInTheDocument();
    expect(screen.getByText("积压 12")).toBeInTheDocument();
    expect(screen.getByText("丢弃 2")).toBeInTheDocument();
  });

  it("supports seeking via progress bar and clicking synced lyric lines", async () => {
    const onSeek = vi.fn();
    const onLoadLyrics = vi.fn().mockResolvedValue({
      found: true,
      synced: true,
      lines: [
        { timeMs: 12_000, text: "故事的小黄花" },
        { timeMs: 28_500, text: "从出生那年就飘着" },
      ],
      plainLyrics: null,
      source: "lrclib",
    });

    render(
      <NowPlaying
        authorized
        loading={false}
        playback={playback}
        deviceIssue={null}
        busyAction={null}
        controlsDisabled={false}
        onAction={vi.fn()}
        onVolume={vi.fn()}
        onSeek={onSeek}
        onLoadLyrics={onLoadLyrics}
      />,
    );

    const slider = screen.getByLabelText("调整播放进度");
    fireEvent.change(slider, { target: { value: "90000" } });
    expect(onSeek).toHaveBeenLastCalledWith(90_000);

    fireEvent.click(screen.getByRole("button", { name: "歌词" }));
    const lyricBtn = await screen.findByRole("button", { name: "从出生那年就飘着" });
    fireEvent.click(lyricBtn);
    expect(onSeek).toHaveBeenLastCalledWith(28_500);
  });
});
