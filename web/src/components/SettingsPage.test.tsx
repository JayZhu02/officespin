import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminApi, ApiError } from "../api";
import type { AdminSettingsResponse, UpdateAdminSettingsRequest } from "../types";
import { SettingsPage } from "./SettingsPage";

function settingsFixture(): AdminSettingsResponse {
  return {
    schemaVersion: 1,
    revision: 7,
    settings: {
      activeChatPlatform: "dingtalk",
      feishu: {
        appId: "cli_feishu_app",
        requireMention: true,
        allowDirectMessages: false,
        adminOpenIds: ["ou_feishu_admin"],
      },
      dingtalk: {
        clientId: "ding-client-id",
        adminIds: ["ding-admin"],
        queueLimit: 100,
        busyCooldownSeconds: 12,
      },
      spotify: {
        clientId: "spotify-client-id",
        deviceName: "办公室音箱",
        proxyUrl: "",
      },
      requestPolicy: {
        allowExplicit: false,
        deduplicateWindowMinutes: 30,
        searchSessionMinutes: 10,
      },
    },
    secrets: {
      "feishu.appSecret": {
        configured: true,
        source: "web",
        environmentConfigured: false,
      },
      "dingtalk.clientSecret": {
        configured: true,
        source: "environment",
        environmentConfigured: true,
      },
      "spotify.clientSecret": {
        configured: true,
        source: "environment",
        environmentConfigured: true,
      },
    },
    platforms: [
      { platform: "dingtalk", active: true, connected: true },
      { platform: "feishu", active: false, connected: false },
    ],
    bootstrap: {
      host: "127.0.0.1",
      port: 3000,
      dataDir: "C:\\officespin\\data",
      logDir: "C:\\officespin\\logs",
    },
    runtime: {
      appVersion: "0.2.0",
      nodeVersion: "v22.15.0",
      uptimeSeconds: 3_900,
    },
    spotifyAuthorized: true,
  };
}

function mockSuccessfulSave() {
  const base = settingsFixture();
  let savedSettings = base.settings;
  const update = vi.spyOn(adminApi, "updateSettings").mockImplementation(async (payload) => {
    savedSettings = payload.settings;
    return {
      ...base,
      revision: 8,
      settings: payload.settings,
    };
  });
  const activate = vi.spyOn(adminApi, "activateChatPlatform").mockImplementation(
    async (platform, revision) => ({
      ...base,
      revision,
      settings: { ...savedSettings, activeChatPlatform: platform },
      platforms: base.platforms.map((item) => ({
        ...item,
        active: item.platform === platform,
      })),
    }),
  );
  return { activate, update };
}

function setNumber(label: string, value: number) {
  fireEvent.change(screen.getByLabelText(label), {
    target: { value: String(value) },
  });
}

beforeEach(() => {
  vi.spyOn(adminApi, "getSettings").mockResolvedValue(settingsFixture());
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SettingsPage", () => {
  it("renders all settings categories and only redacted secret state", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);

    expect(await screen.findByRole("heading", { name: "集成与平台" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /集成与平台/ })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: /点歌规则/ })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("button", { name: /播放设置/ })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("button", { name: /系统信息/ })).not.toHaveAttribute("aria-current");
    expect(screen.queryByRole("textbox", { name: "新的飞书 App Secret" })).not.toBeInTheDocument();
    const dingTalkSecretMode = screen.getByLabelText("钉钉 Client Secret操作");
    expect(dingTalkSecretMode).toHaveValue("keep");
    expect(dingTalkSecretMode.closest(".secret-editor")).toHaveTextContent("已配置 · 环境变量");

    const spotifySummary = screen.getByText("Spotify 授权").closest("summary");
    const spotifyDetails = spotifySummary?.closest("details");
    expect(spotifyDetails).not.toHaveAttribute("open");
    await user.click(spotifySummary!);
    expect(spotifyDetails).toHaveAttribute("open");
    expect(screen.getByLabelText("Spotify Client Secret操作")).toHaveValue("keep");
  });

  it("renders only the selected settings category panel", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);

    expect(await screen.findByRole("region", { name: "集成与平台" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "点歌规则" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "播放设置" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "系统信息" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "播放设置" }));

    expect(screen.getByRole("heading", { name: "播放设置" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "播放设置" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "集成与平台" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: /钉钉/ })).not.toBeInTheDocument();
    expect(screen.getByLabelText("默认设备名称")).toBeInTheDocument();
  });

  it("returns to playback settings and focuses an invalid proxy after saving elsewhere", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    await user.click(screen.getByRole("button", { name: "播放设置" }));
    const proxyUrl = screen.getByLabelText("Spotify 代理");
    await user.type(proxyUrl, "ftp://proxy.invalid");
    await user.click(screen.getByRole("button", { name: "系统信息" }));

    expect(screen.queryByLabelText("Spotify 代理")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "保存并启用" }));

    expect(await screen.findByRole("heading", { name: "播放设置" })).toBeInTheDocument();
    const revealedProxyUrl = screen.getByLabelText("Spotify 代理");
    expect(await screen.findByText(
      "代理地址须以 http:// 或 https:// 开头，且不能包含账号密码",
    )).toBeInTheDocument();
    await waitFor(() => expect(revealedProxyUrl).toHaveFocus());
  });

  it("expands Spotify and focuses a mismatched credential field on save", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    const spotifySummary = screen.getByText("Spotify 授权").closest("summary");
    const spotifyDetails = spotifySummary?.closest("details");
    await user.click(spotifySummary!);
    const clientId = spotifyDetails!.querySelector<HTMLInputElement>("#spotify-client-id")!;
    await user.clear(clientId);
    await user.click(spotifySummary!);
    expect(spotifyDetails).not.toHaveAttribute("open");

    await user.click(screen.getByRole("button", { name: "保存并启用" }));

    await waitFor(() => expect(spotifyDetails).toHaveAttribute("open"));
    expect(await screen.findByText(
      "已配置 Client Secret 时也需要 Spotify Client ID",
    )).toBeInTheDocument();
    await waitFor(() => expect(clientId).toHaveFocus());
  });

  it("tests the unsaved Feishu candidate without changing the active connection", async () => {
    const user = userEvent.setup();
    const testPlatform = vi.spyOn(adminApi, "testChatPlatform").mockResolvedValue({
      ok: true,
      message: "飞书连接成功",
    });
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    await user.click(screen.getByRole("radio", { name: /飞书/ }));
    await screen.findByDisplayValue("cli_feishu_app");
    await user.click(screen.getByRole("button", { name: "测试连接" }));

    await waitFor(() => expect(testPlatform).toHaveBeenCalledWith(
      "feishu",
      expect.objectContaining({
        settings: expect.objectContaining({ activeChatPlatform: "feishu" }),
      }),
    ));
    expect(await screen.findByText("飞书连接成功")).toBeInTheDocument();
  });

  it("tests Feishu with persisted DingTalk settings despite an invalid DingTalk draft", async () => {
    const user = userEvent.setup();
    const testPlatform = vi.spyOn(adminApi, "testChatPlatform").mockResolvedValue({
      ok: true,
      message: "飞书连接成功",
    });
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    setNumber("队列上限", 10_001);
    await user.click(screen.getByRole("radio", { name: /飞书/ }));
    await screen.findByDisplayValue("cli_feishu_app");
    await user.click(screen.getByRole("button", { name: "测试连接" }));

    await waitFor(() => expect(testPlatform).toHaveBeenCalledWith(
      "feishu",
      {
        settings: expect.objectContaining({
          activeChatPlatform: "feishu",
          dingtalk: {
            clientId: "ding-client-id",
            adminIds: ["ding-admin"],
            queueLimit: 100,
            busyCooldownSeconds: 12,
          },
        }),
        secrets: {
          "feishu.appSecret": { mode: "keep" },
        },
      },
    ));
    expect(await screen.findByText("飞书连接成功")).toBeInTheDocument();
  });

  it("can test a chat platform before Spotify is configured", async () => {
    const user = userEvent.setup();
    const fixture = settingsFixture();
    vi.mocked(adminApi.getSettings).mockResolvedValue({
      ...fixture,
      settings: {
        ...fixture.settings,
        spotify: { clientId: "", deviceName: "", proxyUrl: "" },
      },
      secrets: {
        ...fixture.secrets,
        "spotify.clientSecret": {
          configured: false,
          source: "unset",
          environmentConfigured: false,
        },
      },
    });
    const testPlatform = vi.spyOn(adminApi, "testChatPlatform").mockResolvedValue({
      ok: true,
      message: "飞书连接成功",
    });
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    await user.click(screen.getByRole("radio", { name: /飞书/ }));
    await screen.findByDisplayValue("cli_feishu_app");
    await user.click(screen.getByRole("button", { name: "测试连接" }));

    await waitFor(() => expect(testPlatform).toHaveBeenCalledOnce());
  });

  it("shows inline validation and does not save an invalid active platform", async () => {
    const user = userEvent.setup();
    const updateSettings = vi.spyOn(adminApi, "updateSettings");
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    await user.click(screen.getByRole("radio", { name: /飞书/ }));
    const appId = await screen.findByLabelText("App ID");
    await user.clear(appId);
    await user.click(screen.getByRole("button", { name: "保存并启用" }));

    expect(await screen.findByText("请输入飞书 App ID")).toBeInTheDocument();
    expect(appId).toHaveAttribute("aria-invalid", "true");
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it("saves a replacement secret and activates the selected platform at the new revision", async () => {
    const user = userEvent.setup();
    const base = settingsFixture();
    const updateSettings = vi.spyOn(adminApi, "updateSettings").mockImplementation(
      async (payload: UpdateAdminSettingsRequest) => ({
        ...base,
        revision: 8,
        settings: payload.settings,
        secrets: {
          ...base.secrets,
          "feishu.appSecret": { configured: true, source: "web" },
        },
      }),
    );
    const activate = vi.spyOn(adminApi, "activateChatPlatform").mockImplementation(
      async (platform, revision) => ({
        ...base,
        revision,
        settings: { ...base.settings, activeChatPlatform: platform },
        platforms: base.platforms.map((item) => ({
          ...item,
          active: item.platform === platform,
        })),
      }),
    );
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    await user.click(screen.getByRole("radio", { name: /飞书/ }));
    await screen.findByDisplayValue("cli_feishu_app");
    await user.selectOptions(screen.getByLabelText("飞书 App Secret操作"), "replace");
    await user.type(screen.getByLabelText("新的飞书 App Secret"), "fresh-secret");
    await user.click(screen.getByRole("button", { name: "保存并启用" }));

    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith(expect.objectContaining({
      revision: 7,
      settings: expect.objectContaining({ activeChatPlatform: "feishu" }),
      secrets: expect.objectContaining({
        "feishu.appSecret": { mode: "replace", value: "fresh-secret" },
      }),
    })));
    expect(activate).toHaveBeenCalledWith("feishu", 8);
    expect(await screen.findByText("飞书配置已保存并启用。")).toBeInTheDocument();
  });

  it("keeps the previous platform and allows a direct activation retry", async () => {
    const user = userEvent.setup();
    const base = settingsFixture();
    vi.spyOn(adminApi, "updateSettings").mockImplementation(async (payload) => ({
      ...base,
      revision: 8,
      settings: payload.settings,
    }));
    const activate = vi.spyOn(adminApi, "activateChatPlatform")
      .mockRejectedValueOnce(
        new ApiError("飞书凭证校验失败", 400, "FEISHU_AUTH_FAILED"),
      )
      .mockResolvedValueOnce({
        ...base,
        revision: 8,
        settings: { ...base.settings, activeChatPlatform: "feishu" },
        platforms: base.platforms.map((item) => ({
          ...item,
          active: item.platform === "feishu",
          connected: item.platform === "feishu",
        })),
      });
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    await user.click(screen.getByRole("radio", { name: /飞书/ }));
    await screen.findByDisplayValue("cli_feishu_app");
    await user.click(screen.getByRole("button", { name: "保存并启用" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "飞书凭证校验失败；配置已保存，旧平台仍保持连接，可直接重试。",
    );
    const retry = await screen.findByRole("button", { name: "重试启用" });
    await user.click(retry);
    await waitFor(() => expect(activate).toHaveBeenCalledTimes(2));
  });

  it("supports inherit and clear operations without rendering a secret value", async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    const secretMode = screen.getByLabelText("钉钉 Client Secret操作");
    await user.selectOptions(secretMode, "inherit");
    expect(screen.getByText("保存后移除 Web 覆盖并读取环境变量。")).toBeInTheDocument();
    await user.selectOptions(secretMode, "clear");
    expect(screen.getByText("保存后将移除当前密钥。")).toBeInTheDocument();
    expect(screen.queryByLabelText("新的钉钉 Client Secret")).not.toBeInTheDocument();
  });

  it("allows empty administrator lists and an empty preferred device name", async () => {
    const user = userEvent.setup();
    const { update } = mockSuccessfulSave();
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    await user.clear(screen.getByLabelText("管理员用户 ID"));
    await user.click(screen.getByRole("radio", { name: /飞书/ }));
    await user.clear(await screen.findByLabelText("管理员 Open ID"));
    await user.click(screen.getByRole("button", { name: "播放设置" }));
    await user.clear(screen.getByLabelText("默认设备名称"));
    await user.click(screen.getByRole("button", { name: "保存并启用" }));

    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({
        feishu: expect.objectContaining({ adminOpenIds: [] }),
        dingtalk: expect.objectContaining({ adminIds: [] }),
        spotify: expect.objectContaining({ deviceName: "" }),
      }),
    })));
    expect(screen.queryByText(/至少填写一个管理员/)).not.toBeInTheDocument();
    expect(screen.queryByText("请输入默认播放设备名称")).not.toBeInTheDocument();
  });

  it.each([
    {
      name: "lower limits",
      queueLimit: 1,
      busyCooldownSeconds: 1,
      deduplicateWindowMinutes: 0,
      searchSessionMinutes: 1,
    },
    {
      name: "upper limits",
      queueLimit: 10_000,
      busyCooldownSeconds: 3_600,
      deduplicateWindowMinutes: 10_080,
      searchSessionMinutes: 60,
    },
  ])("accepts the latest numeric $name", async ({
    queueLimit,
    busyCooldownSeconds,
    deduplicateWindowMinutes,
    searchSessionMinutes,
  }) => {
    const user = userEvent.setup();
    const { update } = mockSuccessfulSave();
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    setNumber("队列上限", queueLimit);
    setNumber("繁忙冷却（秒）", busyCooldownSeconds);
    await user.click(screen.getByRole("button", { name: "点歌规则" }));
    setNumber("去重时间（分钟）", deduplicateWindowMinutes);
    setNumber("搜索有效期（分钟）", searchSessionMinutes);
    await user.click(screen.getByRole("button", { name: "保存并启用" }));

    await waitFor(() => expect(update).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({
        dingtalk: expect.objectContaining({ queueLimit, busyCooldownSeconds }),
        requestPolicy: expect.objectContaining({
          deduplicateWindowMinutes,
          searchSessionMinutes,
        }),
      }),
    })));
  });

  it("rejects numeric values immediately outside the latest limits", async () => {
    const user = userEvent.setup();
    const update = vi.spyOn(adminApi, "updateSettings");
    render(<SettingsPage />);

    await screen.findByDisplayValue("ding-client-id");
    setNumber("队列上限", 10_001);
    setNumber("繁忙冷却（秒）", 0);
    expect(screen.getByLabelText("队列上限")).toBeInvalid();
    expect(screen.getByLabelText("繁忙冷却（秒）")).toBeInvalid();
    await user.click(screen.getByRole("button", { name: "点歌规则" }));
    setNumber("去重时间（分钟）", 10_081);
    setNumber("搜索有效期（分钟）", 61);
    expect(screen.getByLabelText("去重时间（分钟）")).toBeInvalid();
    expect(screen.getByLabelText("搜索有效期（分钟）")).toBeInvalid();
    await user.click(screen.getByRole("button", { name: "保存并启用" }));

    expect(update).not.toHaveBeenCalled();
  });

  it("supports configuring WeCom credentials and saving office automation with blocklist", async () => {
    const user = userEvent.setup();
    vi.spyOn(adminApi, "getAutomation").mockResolvedValue({
      autoDjEnabled: false,
      autoDjMood: "轻音乐",
      quietHoursEnabled: false,
      quietStart: "12:00",
      quietEnd: "13:30",
      quietVolume: 20,
      autoPauseEnabled: false,
      autoPauseTime: "19:00",
      dailySummaryEnabled: false,
      blockedTerms: ["旧禁播词"],
    });
    const updateAutomation = vi.spyOn(adminApi, "updateAutomation").mockImplementation(async (payload) => payload);

    render(<SettingsPage />);
    await screen.findByDisplayValue("ding-client-id");

    // Switch to WeCom platform radio and verify Bot ID input renders.
    await user.click(screen.getByRole("radio", { name: /企业微信/ }));
    expect(screen.getByLabelText("Bot ID")).toBeInTheDocument();

    // Open Office Automation section, verify loaded blocklist, toggle daily summary & save.
    await user.click(screen.getByRole("button", { name: /办公自动化/ }));
    const blocklistBox = await screen.findByLabelText("公放禁播黑名单");
    expect(blocklistBox).toHaveValue("旧禁播词");

    await user.clear(blocklistBox);
    await user.type(blocklistBox, "学猫叫\nspotify:track:blocked1");
    const summaryCheckbox = screen.getByText("下班推送「今日点歌总结」")
      .closest(".settings-row")
      ?.querySelector("input[type='checkbox']") as HTMLInputElement;
    await user.click(summaryCheckbox);
    await user.click(screen.getByRole("button", { name: "保存自动化日程" }));

    await waitFor(() => expect(updateAutomation).toHaveBeenCalledWith(expect.objectContaining({
      dailySummaryEnabled: true,
      blockedTerms: ["学猫叫", "spotify:track:blocked1"],
    })));
  });
});
