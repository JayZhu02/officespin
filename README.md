<p align="center">
  <img src="./web/public/officespin-mark.svg" width="96" height="96" alt="办公唱机图标">
</p>

<p align="center"><strong>简体中文</strong> · <a href="./README.en.md">English</a></p>

<h1 align="center">办公唱机（OfficeSpin）</h1>

<p align="center"><strong>群里点歌，桌面开唱。</strong></p>
<p align="center">飞书 / 钉钉 / 企业微信长连接点歌 · 8 大音乐平台搜歌与链接解析 · Spotify Connect 公放</p>

<p align="center">
  <a href="https://github.com/JayZhu02/officespin/actions/workflows/ci.yml"><img src="https://github.com/JayZhu02/officespin/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="MIT + NO CLAUDE License (MITNC-1.0)"></a>
</p>

办公唱机（OfficeSpin）是一个运行在办公室 Windows 播放电脑上的本机应用：同事可以在**飞书、钉钉或企业微信**群里直接 `@机器人 晴天 周杰伦`，也可以指定 **Spotify、Apple Music、网易云音乐、QQ 音乐、酷狗音乐、酷我音乐、B站音乐/视频、YouTube / YouTube Music** 的来源或粘贴单曲链接。应用通过三大办公平台的官方 WebSocket 长连接 SDK 接收命令（无需公网服务器），经简繁/华语歌手别名匹配、限流、去重和内容过滤后，将可信的 Spotify 对应版本加入指定 Spotify Connect 设备。播放电脑同时提供深色网页控制台，用于配置聊天平台与 Spotify、搜索点歌、查看持续累计点歌榜（总榜 / 近 30 天 / 近 7 天 / 今日）与最近点歌、切换设备和控制播放。

项目的命名、图标含义和使用规范见[品牌与图标](./docs/brand.md)。

```text
Apple Music / 网易云 / QQ / 酷狗 / 酷我 / B站 / YouTube 元数据 ── 保守曲目匹配 ──┐
飞书 / 钉钉 / 企业微信 @点歌机器人 ── 官方长连接 SDK ────────────────────────────┤
                                                                                 ├── Node 控制台/API ── Spotify Web API
本机浏览器 ── React 播放台（队列 / 搜歌 / 历史 / 点歌榜）─────────────────────────┘                         │
                                                                                                           ▼
                                                                                                Spotify 桌面客户端
```

## 已实现

- `搜索+<歌名/歌手/专辑>` / `搜歌 <关键词>` / 飞书直接 `@机器人 <歌名 歌手>`：飞书群未命中系统命令时也会自动搜歌，一次缓存最多 10 条候选结果并弹出可翻页（「换一批（6-10）」）的交互卡片；内置 OpenCC 简繁互转与 150+ 华语歌手中英文别名映射（如 `爱在西元前 周杰伦` 自动匹配 Spotify 上的 `愛在西元前 — Jay Chou`），飞书卡片统一以简体中文展示华语歌手名
- **歌单批量点歌 & 11 个多元化场景歌单**：支持直接发送 Spotify 歌单链接，或发送 `来点轻音乐`、`纯音乐`、`lofi`、`午休歌单`、`专注歌单`、`工作歌单`、`提神歌单`、`下班歌单`、`华语经典`、`爵士歌单`、`咖啡馆` 等场景词，每个歌单内置 12+ 独立检索词池、自动主歌手去重与时长过滤，一次随机批量加入 3 首不重复曲目
- **飞书 Card 2.0 完整交互体系**：
  - `实时面板` / `电台大屏`：可置顶的实时电台总控卡片，自动定时刷新封面、进度条、切歌/暂停/音量与氛围快捷入口；置顶卡片点按钮会自动发新卡片，不覆写置顶原卡
  - `歌词` / `设备` / `自动化` / `状态`：均以交互卡片呈现，支持卡片内下拉切设备、开关办公自动化与直达点歌
  - **引用回复点歌 & 表情互动 & 欢迎卡 & 底部悬浮菜单**：引用同事发的音乐链接回复 `@机器人 点歌` 即可入队；收到消息自动贴 👀 表情，给播放卡贴 `⏭️ / 👎` 表情可直接触发切歌/投票；机器人进群或首次单聊自动发欢迎卡；支持飞书自定义菜单（`application.bot.menu_v6`）一键触发播放控制、氛围歌单与管理功能
- 空 `@机器人`：飞书群只 `@机器人` 不输入文字时，直接回复快捷帮助卡片（附「当前播放」「查看队列」「点歌榜」「随机一首」「切歌」按钮及卡片内搜歌框）
- **可选投票切歌 & 开播播报**：`.env` 支持 `SKIP_VOTE_THRESHOLD`（设为 `2+` 需 N 位不同同事投票才切歌，管理员直切）及 `FEISHU_ANNOUNCE_NOW_PLAYING=true`（点播歌曲轮到播放时在原飞书群发送开播提醒卡片）
- `点歌 <歌名/歌手/Spotify 链接>`：Spotify/网易云/QQ 单曲链接直接入队排到当前歌曲之后；飞书群关键词点歌会先弹出搜索结果卡片供选择（钉钉保持高置信自动入队，歧义结果转为 5 个候选）
- `点歌 网易云/QQ音乐/Apple Music/酷狗/酷我/B站 <关键词>`：限定来源平台搜索；支持直接粘贴 **Spotify、Apple Music、网易云、QQ 音乐、酷狗、酷我、B站（BV/au）与 YouTube / YouTube Music** 的单曲链接，也支持直接粘贴手机 App 分享整段文案与短链（如 `163cn.tv`、`c6.y.qq.com`、`b23.tv`、`t1~t4.kugou.com`、`spotify.link`、`youtu.be`），自动安全解跳并匹配 Spotify（海外平台与海外短链自动复用 `SPOTIFY_PROXY_URL`）
- **飞书 / 企微交互卡片**：飞书搜索卡片支持一键切源（Spotify / 网易云 / QQ 音乐 / Apple Music / 酷狗 / 酷我）与分页；企业微信支持原生 `button_interaction` 模板卡片（含 6–10 分页、原地刷新、切歌二次确认与点击选歌）
- **同步歌词 + 全屏大屏模式 + 进度/歌词跳播**：网页播放台内置 LRCLIB 同步 LRC 歌词（`GET /api/lyrics`）与全屏「大屏模式」（毛玻璃封面背景、滚动高亮歌词、点歌人徽章与下三首预告）；支持点击/拖动进度条或点击任意一句同步歌词直接跳播（`PUT /api/player/seek`，支持 `Shift+←/→` 快退/快进 10 秒）
- **办公自动化日程 + 禁播黑名单 + 下班总结**：在 `/settings` 的「办公自动化」页可配置歌荒自动续播（Auto-DJ）、午休/静音时段自动降音与恢复、下班定时自动暂停、下班自动向今日活跃飞书/企微群推送「今日办公室点歌总结」卡片，以及公放禁播黑名单（按歌名关键词、歌手或 Spotify URI 拦截）
- 所有外部音乐来源均按歌名、歌手、专辑和时长保守匹配 Spotify；找不到可信对应版本时明确拒绝，不会把同名歌曲误加入队列
- 入队成功后反馈预计第几首轮到，以及按当前曲目剩余时长和前方队列估算的等待分钟数；飞书卡片和网页播放台都会展示点歌人姓名
- `我的点歌`（别名 `我的`、`额度`）：以交互卡片查看最近 3 首、当前排位和预计等待时间；`点歌榜`（别名 `总榜`、`热歌`、`排行榜`、`top`，另支持 `月榜` / `周榜` / `今日点歌榜`）以独立持久化的 `data/leaderboard-history.json` 持续累计记录，卡片与网页控制台均支持一键切换 **总榜 / 近 30 天 / 近 7 天 / 今日**
- `当前`、`队列`、`状态`、`设备`、`取消选择`、`帮助`；所有人可用 `切歌`（飞书卡片上的「切歌」带二次确认防误触弹窗，并显示「由 xxx 切到下一首」；可通过 `SKIP_COOLDOWN_SECONDS` 可选开启非管理员切歌冷却）；飞书卡片曲目自动附带 Spotify 直达链接
- 管理员命令：`暂停`、`继续`、`音量 35`
- 飞书、钉钉与企业微信配置分别保存，同一时间只启用一个平台；切换时先连接新平台，失败则保留旧连接
- 飞书群消息默认必须 `@机器人`，私聊可直接发送命令；使用 `我的ID` 可查询当前平台的管理员 ID
- 默认过滤 Explicit 曲目，取消每人点歌数量限制，同时保留最近曲目去重和消息串行处理
- Spotify OAuth 自动刷新；token 仅保存在本机 `data/`
- 本机网页播放台（支持右侧栏「搜歌点歌」含专辑封面与可选署名、「最近点歌」一键再点，以及空格播放/暂停、`→` 切歌快捷键）、独立 `/settings` 管理页、设备选择、播放控制、队列刷新和 `/health` 健康检查
- Web 中保存的 App Secret / Client Secret 使用 Windows CurrentUser DPAPI 加密，接口只返回是否已配置，不返回密钥原文
- Spotify 播放/队列/设备读取分别缓存 5/15/60 秒，并发读取合并；断网时使用熔断和退避保护上游与日志
- 钉钉业务队列默认最多 100 条；超载消息仍立即 ACK，同群 60 秒最多收到一次繁忙提示

## 运行前提

- Node.js **20.19 或更高版本**（也支持较新的 Node.js 22/24 LTS）
- Spotify Premium 账号、Spotify Developer 应用和保持在线的 Spotify Connect 设备
- 飞书自建应用（长连接模式）、钉钉企业内部应用（Stream 模式）或企业微信智能机器人（WebSocket 长连接模式）
- 播放电脑能够访问 Spotify API，以及所启用聊天平台的出站 WebSocket
- 使用国内平台来源时，播放电脑还需要能够访问 `music.163.com` 和 `c.y.qq.com` 的公开歌曲元数据接口

Spotify 将普通服务限定为个人、非商业使用，也限制在商业场所公开播放。公司使用前应自行确认音乐公开播放授权；正式商用环境应改用具备相应场所授权的音乐服务。本项目的钉钉机器人和规则层可以继续复用。

## 1. 准备 Spotify

1. 打开 [Spotify Developer Dashboard](https://developer.spotify.com/dashboard)，创建应用。
2. 在应用的 Redirect URIs 中精确添加：

   ```text
   http://127.0.0.1:3000/auth/spotify/callback
   ```

   必须使用 `127.0.0.1`，不要改成 `localhost`。开发环境的浏览器入口仍是 `3000`，Vite 会把 OAuth 回调转发到开发后端。
3. 记下 Client ID 和 Client Secret。
4. 在播放电脑上安装并登录 Spotify，建议先手动播放一首歌，让设备成为活跃设备。

Spotify Development Mode 对应用所有者、Premium 状态及授权用户数量可能有限制。此应用只需授权办公室使用的播放账号。

## 2. 准备聊天机器人

钉钉与飞书可以同时配置，但运行时只启用一个。之后可在 `/settings` 中安全切换。

### 钉钉

1. 在[钉钉开放平台](https://open-dev.dingtalk.com/)创建“企业内部应用”。
2. 添加“机器人”能力，并将消息接收模式设为 **Stream 模式**。
3. 记下 AppKey（对应 `DINGTALK_CLIENT_ID`）和 AppSecret。
4. 发布应用，并将机器人加入目标群。
5. 群成员需要 `@机器人` 才能触发命令，这是钉钉平台规则。

官方参考：[钉钉 Stream 机器人教程](https://opensource.dingtalk.com/developerpedia/docs/explore/tutorials/stream/overview/)。

项目精确锁定 `dingtalk-stream@2.1.6-beta.1`。官方仓库虽有 `v2.1.6` 标签，但 npm 尚未发布可安装的稳定 `2.1.6` 包；当前 npm 版本包含重连风暴的指数退避与并发保护修复。应用只观察 SDK 的连接状态，不叠加第二套重连器。

### 飞书（默认）

1. 在[飞书开放平台](https://open.feishu.cn/)创建企业自建应用，并启用机器人能力。
2. 在 **事件与回调**：
   - **事件配置**：订阅方式选择 **使用长连接接收事件**，必选 `im.message.receive_v1`（接收消息）；推荐按需同时订阅 `im.chat.member.bot.added_v1`（进群欢迎卡）、`im.chat.access_event.bot_p2p_chat_entered_v1`（单聊欢迎卡）、`im.message.reaction.created_v1`（表情切歌/点赞）与 `application.bot.menu_v6`（自定义悬浮菜单）。
   - **回调配置**：订阅方式选择 **使用长连接接收回调**，添加回调 `card.action.trigger`（卡片回传交互，搜索卡片选歌、刷新队列、卡片切歌、切换榜单周期等按钮必需）。
3. 在 **权限管理** 开通以下应用权限并发布应用：
   - `im:message`（获取与发送单聊、群组消息）
   - `im:message:send_as_bot`（以机器人身份发送消息）
   - `im:message.group_at_msg:readonly`（读取群聊中 `@机器人` 的消息）
   - `im:message.p2p_msg:readonly`（读取单聊消息）
   - `im:message:update`（更新已发送的交互卡片，用于搜索占位卡原地刷新、实时电台自动刷新及慢响应异步更新）
   - `im:message:readonly`（可选但推荐：引用回复他人分享的音乐链接时读取原消息内容）
   - `im:message.reactions:write_only`（可选但推荐：收到消息时自动贴 👀 表情确认）
   - `contact:user.base:readonly`（可选但推荐：获取点歌人真实姓名，也可改用 `im:chat.members:read` 读取群成员昵称；未开通时将显示为“飞书群友”）
   - `im:resource`（可选：上传并缓存 Spotify 专辑封面缩略图到飞书卡片；未开通时自动优雅降级为无图卡片，不影响使用）
4. （可选）在 **应用能力 → 机器人 → 自定义菜单** 开启 **悬浮菜单**，将子菜单响应动作设为 **推送事件**，常用 Event Key 包括：`show_radio`、`show_current`、`show_queue`、`show_lyrics`、`skip_track`、`mood_chinese`、`mood_energy`、`mood_chill`、`mood_lunch`、`mood_work`、`mood_focus`、`mood_offwork`、`mood_lofi`、`mood_instrumental`、`mood_jazz`、`mood_cafe`、`random_pick`、`show_mine`、`show_leaderboard`、`show_devices`、`show_automation`、`show_status`、`show_help`。
5. 记下 App ID 和 App Secret，发布应用版本并把机器人加入目标群。
6. 群聊默认只有 `@机器人` 的文本消息会触发命令；私聊默认可直接发送。两项策略及引用回复/贴表情开关都可在 Web `/settings` 页面热生效调整。

> 交互卡片行为：在飞书群里直接发 `@机器人 晴天 周杰伦`（兼容富文本 `post` 消息），机器人会先秒回「🔎 正在搜歌…」占位卡再原地刷新为带「换一批（6-10）」与「改搜网易云 / 改搜QQ音乐 / 改搜Apple Music / 改搜酷狗 / 改搜酷我」切源按钮的搜索卡片（取消按钮仅发起人或管理员可点）；空 `@机器人` 弹出的帮助卡片与队列/当前播放/点歌榜卡片底部均内嵌「卡片内搜歌框」，可置顶当群固定点歌台；`点歌榜` 与 `我的点歌` 卡片支持一键「再点」；`当前` 卡片带文本进度条及管理员「暂停/继续」「音量 ±10%」控台；如需防群刷屏可在 `.env` 开启 `FEISHU_REPLY_IN_THREAD=true`。

飞书接入使用官方 [`@larksuiteoapi/node-sdk`](https://github.com/larksuite/node-sdk)；长连接配置可参考[飞书官方长连接模式说明](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/long-connection-mode)。

### 企业微信（WebSocket 长连接）

1. 在企业微信管理后台创建 **智能机器人**，选择 **API 模式 → 使用长连接**，无需配置公网回调 URL 或加解密密钥。
2. 记下机器人 **Bot ID**（对应 `WECOM_BOT_ID`）和 **Secret**（对应 `WECOM_BOT_SECRET`）。
3. 将机器人拉入目标群聊或在单聊中发消息即可点歌；内置官方 [`@wecom/aibot-node-sdk`](https://github.com/WecomTeam/aibot-node-sdk) 实现交互式模板卡片（选歌、翻页、切歌确认、原地刷新）、流式 Markdown 回复、心跳保活与自动重连，可在 `/settings` 中填写并测试连接。

## 3. 配置环境

在 PowerShell 中执行：

```powershell
Copy-Item .env.example .env
npm.cmd ci
```

有两种配置方式：

1. **Web 设置（推荐）**：保持凭证为空，先运行应用，然后打开 `http://127.0.0.1:3000/settings`。填写钉钉或飞书、Spotify 凭证，先测试聊天平台连接，再“保存并启用”。
2. **环境变量**：在 `.env` 中填写 Spotify 凭证，以及钉钉或飞书中的一组凭证。例如：

```dotenv
ACTIVE_CHAT_PLATFORM=feishu
FEISHU_APP_ID=
FEISHU_APP_SECRET=
# 若改用钉钉，则改为 ACTIVE_CHAT_PLATFORM=dingtalk 并填写：
# DINGTALK_CLIENT_ID=
# DINGTALK_CLIENT_SECRET=
SPOTIFY_CLIENT_ID=
SPOTIFY_CLIENT_SECRET=
SPOTIFY_REDIRECT_URI=http://127.0.0.1:3000/auth/spotify/callback
SERVER_HOST=127.0.0.1
PORT=3000
```

可选配置：

- `SPOTIFY_DEVICE_NAME`：Spotify Connect 中显示的播放设备名，不区分大小写。
- `DINGTALK_ADMIN_USER_IDS` / `FEISHU_ADMIN_USER_IDS`：允许执行暂停、继续和音量命令的用户 ID，多个值用英文逗号分隔；为空时没有管理员命令使用者。
- `SPOTIFY_PROXY_URL`：Spotify 需要经过 Clash Verge 等代理时，填写 HTTP/mixed 代理，例如 `http://127.0.0.1:7897`。
- 去重、Explicit 过滤和数据目录等设置见 [.env.example](./.env.example)。

Web 设置会覆盖对应的环境默认值；“恢复环境变量”可重新继承 `.env`。普通配置写入 `data/admin-settings.json`，密钥写入 `data/admin-secrets.dpapi.json` 并由当前 Windows 用户的 DPAPI 保护。密钥文件迁移到另一台电脑或换一个 Windows 用户后无法解密，需要重新填写。`SERVER_HOST`、`PORT`、`DATA_DIR` 和日志参数仍只由环境变量控制。

不要提交 `.env`、`data/` 中的 token 或管理配置文件。

## 4. 开发运行

一条命令同时启动后端和 React/Vite：

```powershell
npm.cmd run dev
```

开发端口固定如下：

| 地址 | 用途 |
| --- | --- |
| `http://127.0.0.1:3000/` | Vite 网页入口；代理 `/api`、`/auth`、`/health` |
| `http://127.0.0.1:3001/` | Node 开发后端，仅供 Vite 代理使用 |

`dev:server` 会使用 `cross-env` 临时把后端 `PORT` 覆盖为 `3001`，不会改变 `.env` 中生产环境使用的 `PORT=3000`。端口被占用时 Vite 会直接报错，不会悄悄切换端口，以免 OAuth 回调地址失效。

浏览器打开 `http://127.0.0.1:3000/settings` 完成配置，再回到 `http://127.0.0.1:3000/` 点击“连接 Spotify”完成授权。随后可在已启用的钉钉或飞书群测试：

```text
@点歌机器人 点歌 晴天 周杰伦
@点歌机器人 搜歌 稻香 周杰伦
@点歌机器人 搜索+晴天 周杰伦
@点歌机器人 1
@点歌机器人 我的点歌
@点歌机器人 我的ID
@点歌机器人 状态
@点歌机器人 取消选择
@点歌机器人 当前
@点歌机器人 队列
@点歌机器人 切歌
```

搜索结果按“群 + 用户”隔离，默认 10 分钟内有效，最多保留 1000 个会话并确定性淘汰最旧会话；新搜索会替换旧候选，多人同时搜索不会串单。

### 网易云与 QQ 音乐点歌

不需要填写网易云或 QQ 音乐账号、Cookie，也不会获取、代理或缓存两家平台的音频。它们在本项目中是“点歌来源”：服务端读取公开歌曲元数据，再把高置信度的对应版本交给 Spotify Connect 播放。

```text
@点歌机器人 点歌 网易云 晴天 周杰伦
@点歌机器人 搜索 QQ音乐 稻香 周杰伦
@点歌机器人 https://music.163.com/song?id=185709
@点歌机器人 https://y.qq.com/n/ryqq/songDetail/003aAYrm3GE0Ac
```

支持网易云 `music.163.com/song?id=...`、`y.music.163.com/m/song?id=...`，以及 QQ 音乐 `y.qq.com/n/ryqq/songDetail/...`、`i.y.qq.com/v8/playsong.html?songmid=...` 等标准单曲地址。歌单、专辑、用户主页和不含歌曲 ID 的短链不会被当成单曲。

最终能否播放仍取决于 Spotify 账号地区、版权和 Explicit 策略。如果某首歌仅存在于网易云或 QQ 音乐、Spotify 没有可靠对应版本，机器人会提示无法匹配；不会绕过会员或版权限制获取音源。

## 断网与同步行为

- 网页通过单个 `GET /api/snapshot` 同步播放、队列和设备：播放中每 5 秒，暂停或空闲时每 15 秒；页面隐藏后停止轮询，重新可见时立即刷新。
- Spotify 传输连续失败 3 次后开启全局熔断，按 30、60、120、300 秒逐级退避，每个窗口最多放行一个半开探测。GET 网络错误仅重试一次；播放、切歌、音量、入队和设备切换不会自动重试。
- 传输熔断期间全进程只有一条 5 秒 TCP 连通检查链；只有真正观察到“不可达 → 可达”后才提前放行一个半开 Spotify 请求。TCP 始终可达但 API 失败时继续原退避；429 期间完全停用提前探测。
- Spotify 返回 429 时严格遵守 `Retry-After`。熔断或限流期间只返回内存中的最后成功数据；进程重启后没有缓存时会明确显示空状态，不伪造播放器数据。
- 网页会严格校验 v1 快照；坏 JSON、缺字段或未来版本都会保留最后成功数据，不卸载播放器。播放状态超过 15 秒后禁用播放、切歌和音量；设备状态超过 60 秒后才禁用设备切换；队列过期只显示提示。手动刷新仍可用，但不会绕过服务端熔断或限流窗口。
- 队列标题显示完整首数和总等待时间，单曲 ETA 会按本地时钟递减，并在新快照到达时校准；页头同时显示当前聊天平台、积压和丢弃计数。
- `/health` 始终以 HTTP 200 表示进程存活；Spotify、当前聊天平台或点歌账本存储异常时正文返回 `status: "degraded"`，并附组件状态、发布版本、进程运行时间和无个人信息的请求计数。单纯缓存 TTL 到期不会被当成依赖故障。

如需绕过钉钉直接验证 Spotify，可在完成 OAuth 后执行：

```powershell
npm.cmd run simulate -- "点歌 Viva La Vida Coldplay"
npm.cmd run simulate -- "当前"
```

## 5. 测试与验收

```powershell
# 后端与前端类型检查
npm.cmd run typecheck

# Node 测试 + Vitest/jsdom 前端测试
npm.cmd test

# 类型检查、全部测试和生产构建
npm.cmd run check
```

生产构建会把后端编译到 `dist/`，把 React 静态资源构建到 `web-dist/`；两个目录均不提交到 Git。

## 6. 生产运行

普通本地启动仍可使用 `npm.cmd run build` 和 `npm.cmd start`。受控生产发布建议使用：

```powershell
# 不输出密钥，只检查环境、构建、回环绑定和运行状态
npm.cmd run doctor

# 首次接管已有旧进程时必须明确给出实际监听 3000 的 PID；
# FallbackRef 是该旧进程对应的已知 Git 提交（省略时默认 HEAD^）
npm.cmd run ops:deploy -- -AdoptPid <PID> -FallbackRef <旧提交>

# 后续版本由 .runtime/current.json 精确管理，无需 AdoptPid
npm.cmd run ops:deploy
npm.cmd run ops:status -- -Json
```

生产环境只启动一个 Node 进程，使用 `.env` 中的 `PORT`（默认 `3000`），同时提供网页、OAuth、API 和健康检查：

```text
http://127.0.0.1:3000/
http://127.0.0.1:3000/health
```

发布脚本要求 Git 工作区干净，通过 `git archive` 在 `.runtime/releases/<时间>-<提交>` 中执行 `npm ci`、完整检查和构建，然后才停止已验证的旧 PID。首次接管还会先从 `FallbackRef` 构建独立、不可变的回滚版本；候选健康门禁会同时校验 JSON 契约、发布 ID、PID、命令路径与端口所有权。失败时恢复该回滚版本；不会执行 `git reset`，也不会把 `.env`、`data/` 或旧日志复制进发布目录。

常用恢复与验收命令：

```powershell
npm.cmd run ops:rollback
# 默认 Observe 只采样；在线空闲、播放和人工断网使用各自门槛
npm.cmd run ops:soak -- -DurationMinutes 10 -Scenario Observe
npm.cmd run ops:soak -- -DurationMinutes 10 -Scenario OnlineIdle
npm.cmd run ops:soak -- -DurationMinutes 10 -Scenario OnlinePlaying
npm.cmd run ops:soak -- -DurationMinutes 10 -Scenario Outage
npm.cmd run ops:quarantine-logs -- -WhatIf
```

浸泡汇总会统计真实的 `jukebox-*.jsonl` 增长、Spotify 故障事件数、API/TCP 计数增量、PID、HTTP 200 和工作集变化。`Outage` 才使用 10 次 API 尝试上限；`OnlineIdle` 和 `OnlinePlaying` 分别使用 105 和 195 次上限，避免把正常的 5/15/60 秒缓存刷新误判为请求风暴；`Observe` 不判定 API 次数。应用日志按每日或 10 MiB 轮转，保留 14 天且总量不超过 200 MiB。旧版根目录日志可先用 `-WhatIf` 核对，再移动到 `.runtime/quarantine/`；脚本会逐文件关闭 ACL 继承并校验，不会删除它们。

### Windows 常驻运行

#### 方式一：一键注册当前用户登录自启与 5 分钟巡检自愈（推荐办公室本机使用）

先执行一次 `npm.cmd run build`，再使用内置脚本注册 Windows 任务计划程序（当前用户登录后后台静默单实例启动，每 5 分钟自动巡检，服务健康则毫秒级跳过、异常退出自动拉起，无需管理员权限）：

```powershell
# 注册登录自启 + 5 分钟看门狗（可选附加 -- -EnsureSpotify 在开机时自动拉起 Spotify 桌面端）
npm.cmd run ops:autostart:install

# 查看自启任务与看门狗状态
npm.cmd run ops:autostart:status

# 手动以独立后台单实例方式启动本机服务（支持 -EnsureSpotify）
npm.cmd run ops:run-local

# 如需取消开机自启
npm.cmd run ops:autostart:uninstall
```

#### 方式二：配合 `ops:deploy` 发布目录运行

1. 先完成一次 `npm.cmd run ops:deploy`。
2. 新建“计算机启动时”或“用户登录时”触发的任务。
3. “程序或脚本”填写 `powershell.exe`。
4. “添加参数”填写 `-NoProfile -ExecutionPolicy Bypass -File "<项目绝对路径>\scripts\start.ps1"`。
5. “起始于”填写本项目的绝对目录，并设置“已有实例正在运行时不启动新实例”。
6. 看门狗只能在本地端口连续 3 次无响应时重启；不得因 `/health` 正文为 `degraded` 而重启。

也可以使用组织已经批准的 PM2 或 Windows 服务管理工具，但仍应保持单实例，并沿用 `/health` 的存活与依赖状态分离语义。

## 本机访问安全边界

本项目按单台办公室 Windows 电脑设计。保持 `SERVER_HOST=127.0.0.1`：控制台只允许绑定回环地址，不应改成 `0.0.0.0`、局域网 IP 或公网地址。Web 管理页没有单独登录，因为它只能从本机访问；服务不开启 CORS，所有写操作要求同源。Spotify token 保存在本机，Web 密钥使用 Windows CurrentUser DPAPI 加密。

不要通过端口转发、反向代理或路由器映射把 `3000`/`3001` 暴露到局域网或公网。如未来需要多人网页访问，应先单独设计登录、权限、HTTPS、CSRF 防护、密钥托管和审计，不能直接放宽当前绑定地址。

## 常见问题

- **`3000` 或 `3001` 端口已占用**：运行 `netstat -ano | findstr :3000`（或 `:3001`）找到进程，关闭冲突程序后再启动。不要改用随机端口，否则 Spotify Redirect URI 不匹配。
- **`redirect_uri_mismatch`**：确认 Dashboard 与 `.env` 都是 `http://127.0.0.1:3000/auth/spotify/callback`，包括协议、端口和路径。
- **网页提示未连接 / 控制操作返回 401**：在网页点击“连接 Spotify”重新授权，确认 `data/` 可写且系统时间正确。
- **没有可用设备或设备离线**：打开 Spotify 桌面端，使用授权账号登录并先手动播放一首歌；检查 `SPOTIFY_DEVICE_NAME` 是否匹配。
- **403 / Premium required**：确认播放账号和 Spotify Developer 应用所有者满足当前 Premium/Development Mode 要求。
- **429 或同步失败**：查看网页倒计时或 `/health` 的 `spotify.nextRetryAt`，等待窗口结束；不要启动多个实例轮询同一账号。刷新按钮不会绕过限流。
- **Spotify 无法访问**：确认外网连接；需要代理时配置 `SPOTIFY_PROXY_URL`，代理必须支持 HTTP CONNECT。日志中的 `SPOTIFY_NETWORK_FAILURE` 只在首次失败记录，持续故障每 60 秒汇总一次，恢复时会记录中断时长和累计次数。
- **网易云/QQ 搜索暂不可用**：确认播放电脑能访问 `music.163.com` / `c.y.qq.com`；这两个来源只在使用相应命令或链接时请求，不影响普通 Spotify 点歌与播放器控制。
- **提示“Spotify 中没有可靠匹配”**：来源歌曲的歌名或歌手与 Spotify 候选不一致，或该版本不在 Spotify 当前账号地区可播。请改用 Spotify 链接，或换一个歌曲版本；系统不会自动选择低置信度同名曲。
- **机器人收不到消息**：确认应用已发布、机器人已入群并使用了 `@机器人`。钉钉需启用 Stream；飞书需启用长连接并订阅 `im.message.receive_v1`。查看 `/health` 的当前平台状态；日志只记录脱敏后的连接状态，不输出原始用户、群或消息 ID。
- **Web 保存的密钥无法读取**：确认应用仍由最初保存密钥的同一 Windows 用户在同一电脑上运行；换用户或迁移机器后请在 `/settings` 重新填写。
- **生产页面空白或 404**：先执行 `npm.cmd run build`，确认 `web-dist/index.html` 存在，并从项目根目录启动。
- **`dist/index.js` 不存在**：生产后端尚未构建，执行 `npm.cmd run build:server`；完整发布建议执行 `npm.cmd run check`。
- **管理员命令不可用**：先发送 `我的ID`，再把返回的 ID 加入 Web 设置中的对应平台管理员列表；使用环境变量时填写 `DINGTALK_ADMIN_USER_IDS` 或 `FEISHU_ADMIN_USER_IDS` 并重启。`切歌`不要求管理员权限。

## 开源与贡献

办公唱机（OfficeSpin）采用 [MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE) 许可协议。欢迎通过 [Issues](https://github.com/JayZhu02/officespin/issues) 反馈问题，或按 [CONTRIBUTING.md](./CONTRIBUTING.md) 提交改进。

发现安全问题时请遵循 [SECURITY.md](./SECURITY.md)，不要在公开 Issue 中披露漏洞细节或真实凭证。飞书、钉钉、企业微信与 Spotify 等是本项目集成的第三方服务，各自的商标、服务条款和内容许可仍归其权利人所有。
