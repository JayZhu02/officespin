import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Header } from "./Header";
import { NowPlaying } from "./NowPlaying";
import { QueueRail } from "./QueueRail";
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
        syncError={null}
        controlsDisabled={false}
        onSelectDevice={onSelectDevice}
      />,
    );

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
        syncError={null}
        controlsDisabled={false}
        onSelectDevice={vi.fn()}
      />,
    );
    expect(screen.getByText("已选设备离线", { selector: "small" })).toBeInTheDocument();
  });
});
