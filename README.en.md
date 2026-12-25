<p align="center">
  <img src="./web/public/officespin-mark.svg" width="96" height="96" alt="OfficeSpin icon">
</p>

<p align="center"><a href="./README.md">简体中文</a> · <strong>English</strong></p>

<h1 align="center">OfficeSpin</h1>

<p align="center"><strong>Request in chat. Play on desktop.</strong></p>
<p align="center">Feishu / DingTalk / WeCom long-connection jukebox · 8 music discovery sources · Spotify Connect playback</p>

<p align="center">
  <a href="https://github.com/JayZhu02/officespin/actions/workflows/ci.yml"><img src="https://github.com/JayZhu02/officespin/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MITNC--1.0-red.svg" alt="MIT + NO CLAUDE License (MITNC-1.0)"></a>
</p>

OfficeSpin (办公唱机) is a local application designed to run on an office Windows playback computer. Coworkers can request songs in a **Feishu, DingTalk, or WeCom** group with messages such as `@bot 晴天 周杰伦`, search across **Spotify, Apple Music, NetEase Cloud Music, QQ Music, KuGou, KuWo, and Bilibili**, or paste single-track links from any of the 8 supported platforms (including **YouTube / YouTube Music**). The application receives commands through official WebSocket long-connection SDKs (no public server required), applies Simplified/Traditional Chinese & C-pop artist-alias matching, deduplication, and content filtering, and queues a trustworthy Spotify equivalent on a selected Spotify Connect device. The playback computer also hosts a dark web console with live queue, search, persistent cumulative charts (All-Time / 30d / 7d / Today), history, mood presets, device selection, and playback controls.

The bot command vocabulary is currently Chinese. Command examples in this document are intentionally left untranslated so they can be copied and used as written.

See [Brand and icon](./docs/brand.en.md) for the project name, icon rationale, and usage rules.

```text
Apple Music / NetEase / QQ / KuGou / KuWo / Bilibili / YouTube ── matching ──┐
Feishu / DingTalk / WeCom @request-bot ── official long connection ──────────┤
                                                                             ├── Node console/API ── Spotify Web API
Local browser ── React player (Queue / Search / History / Charts) ───────────┘                         │
                                                                                                       ▼
                                                                                            Spotify desktop app
```

## Implemented features

- `搜索+<title/artist/album>`, `搜歌 <keywords>`, or a bare Feishu `@bot <title artist>`: on Feishu, unrecognized non-volume text triggers search automatically and returns an interactive Card JSON 2.0 picker with up to 10 ranked candidates across two pages (`换一批（6-10）`). Built-in OpenCC Simplified/Traditional conversion and 150+ C-pop Chinese↔English artist aliases automatically resolve Mandarin queries (such as `爱在西元前 周杰伦` -> `愛在西元前 — Jay Chou`), and Feishu cards display Chinese artists in Simplified Chinese
- **Playlist batch queueing & 11 diversified mood presets:** paste a Spotify playlist URL or send mood commands (`来点轻音乐`, `纯音乐`, `lofi`, `午休歌单`, `专注歌单`, `工作歌单`, `提神歌单`, `下班歌单`, `华语经典`, `爵士歌单`, `咖啡馆`) — each backed by 12+ varied search queries, primary-artist deduplication, and track-duration filtering to queue 3 distinct tracks at once
- **Full Feishu Card 2.0 experience:**
  - **Live Radio Dashboard (`实时面板` / `电台大屏`):** pinnable auto-refreshing control card showing live cover art, progress bar, playback/volume controls, and quick mood presets; buttons on pinned cards spawn fresh replies without overwriting the pinned dashboard
  - **Dedicated interactive cards:** `歌词` (lyrics), `设备` (Spotify Connect device switcher), `自动化` (office automation toggles), `状态` (system health), and vote-to-skip progress cards
  - **Quote-reply requests, emoji reactions, welcome cards & floating bot menu:** quote a coworker's shared song link with `@bot 点歌` to queue it; automatic 👀 acknowledgment reaction and emoji-based skip voting; welcome cards on group add / P2P chat entry; custom floating menu (`application.bot.menu_v6`) support for one-tap controls and mood playlists
- Empty `@bot` mention on Feishu replies with a quick-help interactive card featuring an inline search form plus **Now Playing**, **Queue**, **Charts**, **Random**, and **Skip** buttons
- **Optional vote-to-skip & now-playing announcements:** set `SKIP_VOTE_THRESHOLD=2` (or higher) to require N distinct non-admin votes before skipping, and `FEISHU_ANNOUNCE_NOW_PLAYING=true` to announce when a colleague's requested track starts playing in Feishu
- `点歌 <title/artist/Spotify URL>` queues Spotify, NetEase, and QQ single-track links directly behind the current track; keyword requests on Feishu open the interactive search card first (DingTalk keeps high-confidence auto-queueing with five candidates on ambiguity)
- `点歌 网易云/QQ音乐/Apple Music/酷狗/酷我/B站 <keywords>` restricts a search to one source platform; supports single-track URLs from **Spotify, Apple Music, NetEase Cloud Music, QQ Music, KuGou, KuWo, Bilibili (`BV` / `au`), and YouTube / YouTube Music**, as well as pasted mobile share text & whitelisted short links (`163cn.tv`, `c6.y.qq.com`, `b23.tv`, `t1~t4.kugou.com`, `spotify.link`, `youtu.be`) with SSRF-safe resolution and automatic `SPOTIFY_PROXY_URL` forwarding for overseas platforms
- **Rich Feishu & WeCom interactive cards:** Feishu search cards support one-click source switching across Spotify, NetEase, QQ Music, Apple Music, KuGou, and KuWo plus pagination; WeCom supports native `button_interaction` template cards with pagination (6–10), in-place updates, skip confirmation, and one-click track selection
- **Synced lyrics, Full-Screen Kiosk Mode & click-to-seek:** the web console fetches synced LRC lyrics via LRCLIB (`GET /api/lyrics`), offers a full-screen Kiosk Display Mode (blurred cover backdrop, scrolling highlighted lyrics, requester badge, up-next strip), and supports clicking/dragging the progress bar or clicking any synced lyric line to seek (`PUT /api/player/seek`, plus `Shift+←/→` ±10s shortcuts)
- **Office automation, track blocklist & end-of-day summary:** configure Auto-DJ idle queue refill, lunch/quiet-hours automatic volume ducking & restoration, daily off-work auto-pause, optional end-of-day summary cards pushed to active Feishu/WeCom groups, and a track/artist/URI blocklist in `/settings` -> Office Automation
- External results are conservatively matched to Spotify by title, artist, album, and duration; if no trustworthy equivalent exists, OfficeSpin rejects the request instead of queuing an unrelated track with the same title
- Successful requests report the expected queue position, requester display name, and an estimated wait based on the current track's remaining time and the tracks ahead
- `我的点歌` (aliases: `我的`, `额度`) renders an interactive card showing the user's three most recent requests, queue position, and estimated wait; `点歌榜` (aliases: `总榜`, `热歌`, `排行榜`, `top`, plus `月榜` / `周榜` / `今日点歌榜`) is persisted continuously in `data/leaderboard-history.json` with one-click **All-Time / 30d / 7d / Today** switching in both Feishu cards and the Web console
- `当前`, `队列`, `状态`, `设备`, `取消选择`, and `帮助`; every user can also run `切歌` (Feishu card skip buttons include a native confirmation dialog and show `由 xxx 切到下一首`; optional non-admin cooldown via `SKIP_COOLDOWN_SECONDS`); Feishu cards include clickable Spotify track links
- Administrator commands: `暂停`, `继续`, and `音量 35`
- Feishu, DingTalk, and WeCom configurations are saved separately, with only one platform active at a time; switching connects the new platform first and keeps the old connection if the attempt fails
- Feishu group messages must mention the bot by default, while direct messages can contain commands without a mention; `我的ID` returns the administrator ID for the active platform
- Explicit tracks are filtered by default; there is no per-user request quota, while recent-track deduplication and serialized message processing remain enabled
- Spotify OAuth tokens refresh automatically and are stored only in the local `data/` directory
- Local web player with requester attribution, in-browser song search with album covers & optional requester signature (`GET /api/search`, `POST /api/queue/add`), 24-hour request history with one-click requeue (`GET /api/history`), desktop shortcuts (`Space` play/pause, `ArrowRight` skip), dedicated `/settings` administration page, device selection, playback controls, queue refresh, and `/health` endpoint
- App secrets and client secrets saved through the web UI are encrypted with Windows CurrentUser DPAPI; APIs report only whether a secret is configured and never return its plaintext
- Spotify playback, queue, and device reads are cached for 5, 15, and 60 seconds respectively; concurrent reads are coalesced, and circuit breaking plus backoff protect upstream services and logs during outages
- The DingTalk work queue holds up to 100 messages by default; overloaded messages are still acknowledged immediately, and a group receives at most one busy notice every 60 seconds

## Requirements

- Node.js **20.19 or later**; recent Node.js 22 and 24 LTS releases are also supported
- A Spotify Premium account, a Spotify Developer application, and an online Spotify Connect device
- A custom Feishu application (long connection), a DingTalk enterprise application (Stream mode), or a WeCom AI Bot (WebSocket long connection)
- Outbound access from the playback computer to the Spotify API and the enabled chat platform's WebSocket service
- When using Chinese music-platform sources, access to the public track-metadata endpoints at `music.163.com` and `c.y.qq.com`

Spotify limits its regular service to personal, non-commercial use and restricts public playback in commercial venues. Before using this project in a workplace, confirm that you have the necessary public-performance rights. For formal commercial deployments, use a music service licensed for the venue. The chat-bot and request-policy layers in this project can still be reused.

## 1. Prepare Spotify

1. Open the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) and create an application.
2. Add this exact value to the application's Redirect URIs:

   ```text
   http://127.0.0.1:3000/auth/spotify/callback
   ```

   Use `127.0.0.1`, not `localhost`. The development browser entry point remains on port `3000`; Vite forwards the OAuth callback to the development backend.
3. Save the Client ID and Client Secret.
4. Install and sign in to Spotify on the playback computer. It is helpful to play one track manually so the computer appears as an active device.

Spotify Development Mode may restrict application ownership, Premium eligibility, and the number of authorized users. OfficeSpin only needs authorization for the office playback account.

## 2. Prepare a chat bot

Feishu, DingTalk, and WeCom can all be configured, with one active at runtime. You can switch safely later from `/settings`.

### DingTalk

1. Create an internal enterprise application in the [DingTalk Open Platform](https://open-dev.dingtalk.com/).
2. Add the bot capability and set its message-receiving mode to **Stream mode**.
3. Save the AppKey, which maps to `DINGTALK_CLIENT_ID`, and the AppSecret.
4. Publish the application and add the bot to the target group.
5. Group members must mention the bot with `@bot` to trigger a command, as required by DingTalk.

Official reference: [DingTalk Stream bot tutorial](https://opensource.dingtalk.com/developerpedia/docs/explore/tutorials/stream/overview/).

The project pins `dingtalk-stream@2.1.6-beta.1`. Although the upstream repository has a `v2.1.6` tag, npm does not currently provide an installable stable `2.1.6` package. The pinned npm release includes exponential backoff and concurrency protection for reconnect storms. OfficeSpin observes the SDK connection state and does not layer a second reconnect loop on top of it.

### Feishu (default)

1. Create a custom enterprise application in the [Feishu Open Platform](https://open.feishu.cn/) and enable its bot capability.
2. Under **Events and Callbacks**:
   - **Events:** choose **Receive events through a long connection** and subscribe to `im.message.receive_v1` (required); optionally subscribe to `im.chat.member.bot.added_v1` (group welcome), `im.chat.access_event.bot_p2p_chat_entered_v1` (DM welcome), `im.message.reaction.created_v1` (emoji reactions), and `application.bot.menu_v6` (custom bot menu).
   - **Callbacks:** choose **Receive callbacks through a long connection** and subscribe to `card.action.trigger` (required for interactive search selection, pagination, queue refresh, leaderboard period switching, and card skip actions).
3. Grant the required permissions and publish the application:
   - `im:message`, `im:message:send_as_bot`, `im:message.group_at_msg:readonly`, `im:message.p2p_msg:readonly`
   - `im:message:update` (in-place patching for instant searching placeholders, live radio auto-refresh, and deferred card actions)
   - `im:message:readonly` (optional, recommended: reads quoted messages for quote-reply song requests)
   - `im:message.reactions:write_only` (optional, recommended: adds 👀 acknowledgment reactions on incoming requests)
   - `contact:user.base:readonly` (recommended for displaying real requester names; `im:chat.members:read` is also used as a group-member fallback, otherwise requesters appear as `飞书群友`)
   - `im:resource` (optional: uploads and caches Spotify album cover thumbnails for Feishu cards; gracefully degrades to text-only cards when not granted)
4. (Optional) Under **Features -> Bot -> Custom Menu**, enable **Floating Menu** with **Push Event** actions using built-in Event Keys: `show_radio`, `show_current`, `show_queue`, `show_lyrics`, `skip_track`, `mood_chinese`, `mood_energy`, `mood_chill`, `mood_lunch`, `mood_work`, `mood_focus`, `mood_offwork`, `mood_lofi`, `mood_instrumental`, `mood_jazz`, `mood_cafe`, `random_pick`, `show_mine`, `show_leaderboard`, `show_devices`, `show_automation`, `show_status`, `show_help`.
5. Save the App ID and App Secret, publish the version, and add the bot to the target group.
6. By default, only group messages that mention `@bot` trigger commands; direct messages can contain commands without a mention. Both policies and Feishu UX flags can be hot-reloaded from `/settings`.

> Interactive card behavior: sending `@bot 晴天 周杰伦` (including Feishu rich-text `post` messages) immediately replies with a `🔎 正在搜歌…` placeholder card and patches it in place into a paginated Card JSON 2.0 picker with one-click source switching (`改搜网易云` / `改搜QQ音乐` / `改搜Apple Music` / `改搜酷狗` / `改搜酷我`) and initiator/admin-guarded cancel. Help, Queue, Now Playing, and Leaderboard cards include an inline Card JSON 2.0 search form so a pinned card works as a permanent group jukebox; Leaderboard and My Requests cards support one-click requeue; Now Playing shows a progress bar plus admin play/pause and volume ±10% controls. Set `FEISHU_REPLY_IN_THREAD=true` in `.env` to fold replies into threads.

The Feishu integration uses the official [`@larksuiteoapi/node-sdk`](https://github.com/larksuite/node-sdk). See the [official Feishu long-connection guide](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/event-subscription-guide/long-connection-mode) for platform configuration.

### WeCom (WebSocket long connection)

1. Create an **AI Bot** in the WeCom admin console and choose **API Mode -> Long Connection** (no public callback URL or AES key required).
2. Save the **Bot ID** (`WECOM_BOT_ID`) and **Secret** (`WECOM_BOT_SECRET`).
3. Add the bot to a group or DM it directly; powered by the official [`@wecom/aibot-node-sdk`](https://github.com/WecomTeam/aibot-node-sdk) with interactive `button_interaction` template cards (selection, pagination, skip confirmation, in-place updates), streaming Markdown replies, heartbeat, and automatic reconnect. Configure and test it directly from `/settings`.

## 3. Configure the environment

Run the following commands in PowerShell:

```powershell
Copy-Item .env.example .env
npm.cmd ci
```

There are two supported configuration paths:

1. **Web settings (recommended):** leave credentials empty, start OfficeSpin, and open `http://127.0.0.1:3000/settings`. Enter Feishu, DingTalk, or WeCom and Spotify credentials, test the chat-platform connection, and then select **Save and enable**.
2. **Environment variables:** provide Spotify credentials and one set of DingTalk or Feishu credentials in `.env`. For example:

```dotenv
ACTIVE_CHAT_PLATFORM=feishu
FEISHU_APP_ID=
FEISHU_APP_SECRET=
# To use DingTalk instead, set ACTIVE_CHAT_PLATFORM=dingtalk and provide:
# DINGTALK_CLIENT_ID=
# DINGTALK_CLIENT_SECRET=
SPOTIFY_CLIENT_ID=
SPOTIFY_CLIENT_SECRET=
SPOTIFY_REDIRECT_URI=http://127.0.0.1:3000/auth/spotify/callback
SERVER_HOST=127.0.0.1
PORT=3000
```

Optional configuration:

- `SPOTIFY_DEVICE_NAME`: the Spotify Connect playback-device name, matched case-insensitively
- `DINGTALK_ADMIN_USER_IDS` / `FEISHU_ADMIN_USER_IDS`: user IDs allowed to pause, resume, and change volume; separate multiple values with commas; when empty, no user can run administrator commands
- `SPOTIFY_PROXY_URL`: an HTTP or mixed proxy, such as `http://127.0.0.1:7897`, when Spotify must be reached through a proxy such as Clash Verge
- See [.env.example](./.env.example) for deduplication, Explicit-content filtering, data-directory, and other settings

Web settings override the corresponding environment defaults. **Restore environment values** makes a field inherit from `.env` again. Ordinary settings are stored in `data/admin-settings.json`; secrets are stored in `data/admin-secrets.dpapi.json` and protected by DPAPI for the current Windows user. A secret file cannot be decrypted after moving it to another computer or switching Windows users, so the credentials must be entered again. `SERVER_HOST`, `PORT`, `DATA_DIR`, and logging options remain environment-only settings.

Never commit `.env`, tokens, or administration settings from `data/`.

## 4. Run in development

Start the backend and the React/Vite frontend together:

```powershell
npm.cmd run dev
```

Development ports are fixed:

| Address | Purpose |
| --- | --- |
| `http://127.0.0.1:3000/` | Vite web entry point; proxies `/api`, `/auth`, and `/health` |
| `http://127.0.0.1:3001/` | Node development backend, used only through the Vite proxy |

`dev:server` uses `cross-env` to override the backend `PORT` with `3001` for that process. It does not modify the production `PORT=3000` value in `.env`. If a port is occupied, Vite fails explicitly instead of silently selecting another port, which prevents the OAuth callback URI from drifting.

Open `http://127.0.0.1:3000/settings` to finish configuration, then return to `http://127.0.0.1:3000/` and select **Connect Spotify** to complete authorization. You can then test these commands in the active DingTalk or Feishu group:

```text
@点歌机器人 搜索+晴天 周杰伦
@点歌机器人 1
@点歌机器人 点歌 晴天 周杰伦
@点歌机器人 我的点歌
@点歌机器人 我的ID
@点歌机器人 状态
@点歌机器人 取消选择
@点歌机器人 当前
@点歌机器人 队列
@点歌机器人 切歌
```

Search results are isolated by group and user. They remain valid for ten minutes by default. At most 1,000 sessions are retained, with deterministic eviction of the oldest session. A new search replaces the user's previous candidate list, so concurrent searches by different users do not interfere with one another.

### Requesting from NetEase Cloud Music and QQ Music

No account or cookie is required for external discovery sources, and OfficeSpin does not retrieve, proxy, or cache audio from third-party platforms. They act only as metadata sources: the server reads public track metadata and passes a high-confidence Spotify equivalent to Spotify Connect for playback.

```text
@点歌机器人 点歌 网易云 晴天 周杰伦
@点歌机器人 搜索 QQ音乐 稻香 周杰伦
@点歌机器人 https://music.163.com/song?id=185709
@点歌机器人 https://y.qq.com/n/ryqq/songDetail/003aAYrm3GE0Ac
```

Supported single-track URLs include NetEase `music.163.com/song?id=...` and `y.music.163.com/m/song?id=...`, plus QQ Music `y.qq.com/n/ryqq/songDetail/...` and `i.y.qq.com/v8/playsong.html?songmid=...`. Playlists, albums, user pages, and short links without a track ID are not treated as single tracks.

Playback still depends on the Spotify account's region, licensing, and Explicit-content policy. If a track has no trustworthy Spotify equivalent, the bot reports that it cannot match the track. OfficeSpin does not bypass subscriptions or licensing restrictions to obtain audio.

## Network-outage and synchronization behavior

- The web app synchronizes playback, queue, and device state through a single `GET /api/snapshot` request: every 5 seconds during playback and every 15 seconds while paused or idle. Polling stops while the page is hidden and refreshes immediately when it becomes visible again.
- After three consecutive Spotify transport failures, a global circuit breaker opens and backs off for 30, 60, 120, and 300 seconds. Each window allows at most one half-open probe. GET network errors are retried once; playback, skip, volume, queue, and device-switching mutations are never retried automatically.
- While the transport circuit is open, the process maintains only one 5-second TCP reachability check chain. A single half-open Spotify request is admitted early only after a real unreachable-to-reachable transition is observed. If TCP remains reachable while the API fails, the original backoff remains in effect. Early probing is disabled entirely during a 429 window.
- Spotify 429 responses strictly honor `Retry-After`. During circuit-breaker or rate-limit windows, the server returns only the last successful in-memory state. If the process restarts without cached state, the UI explicitly shows an empty state instead of fabricating player data.
- The web app strictly validates v1 snapshots. Invalid JSON, missing fields, or future versions preserve the last successful data instead of unmounting the player. Playback controls are disabled after playback state is stale for 15 seconds; device switching is disabled only after device state is stale for 60 seconds. A stale queue shows a notice without disabling other controls. Manual refresh remains available but does not bypass server-side circuit-breaker or rate-limit windows.
- The queue heading shows the full track count and total wait time. Per-track ETAs count down against the local clock and recalibrate when a new snapshot arrives. The header also shows the active chat platform, backlog, and dropped-message counts.
- `/health` always returns HTTP 200 to indicate process liveness. Its body reports `status: "degraded"` when Spotify, the active chat platform, or the request-ledger store is unhealthy, together with component status, release version, process uptime, and request counters that contain no personal data. An expired cache TTL alone is not treated as a dependency failure.

To verify Spotify without going through DingTalk, complete OAuth and run:

```powershell
npm.cmd run simulate -- "点歌 Viva La Vida Coldplay"
npm.cmd run simulate -- "当前"
```

## 5. Test and verify

```powershell
# Type-check the backend and frontend
npm.cmd run typecheck

# Node tests plus Vitest/jsdom frontend tests
npm.cmd test

# Type checks, all tests, and the production build
npm.cmd run check
```

The production build compiles the backend into `dist/` and the React static assets into `web-dist/`. Neither directory is committed to Git.

## 6. Run in production

For a basic local start, use `npm.cmd run build` followed by `npm.cmd start`. For a controlled production release, use:

```powershell
# Check the environment, build, loopback binding, and runtime state without printing secrets
npm.cmd run doctor

# When adopting an existing process for the first time, provide the PID that actually
# listens on port 3000. FallbackRef is the known Git commit for that old process
# and defaults to HEAD^ when omitted.
npm.cmd run ops:deploy -- -AdoptPid <PID> -FallbackRef <previous-commit>

# Later releases are tracked precisely by .runtime/current.json and do not need AdoptPid
npm.cmd run ops:deploy
npm.cmd run ops:status -- -Json
```

Production runs a single Node process using `PORT` from `.env`, which defaults to `3000`. That process serves the web app, OAuth endpoints, API, and health check:

```text
http://127.0.0.1:3000/
http://127.0.0.1:3000/health
```

The deployment script requires a clean Git worktree. It uses `git archive` to create `.runtime/releases/<timestamp>-<commit>`, then runs `npm ci`, the full verification suite, and the build before stopping the verified old PID. During first-time adoption, it also builds a separate immutable rollback release from `FallbackRef`. The candidate health gate verifies the JSON contract, release ID, PID, command path, and port ownership. On failure, it restores the rollback release. It never runs `git reset` and never copies `.env`, `data/`, or old logs into a release directory.

Common recovery and acceptance commands:

```powershell
npm.cmd run ops:rollback
# Observe only samples by default; online idle, playback, and manual outage use separate thresholds
npm.cmd run ops:soak -- -DurationMinutes 10 -Scenario Observe
npm.cmd run ops:soak -- -DurationMinutes 10 -Scenario OnlineIdle
npm.cmd run ops:soak -- -DurationMinutes 10 -Scenario OnlinePlaying
npm.cmd run ops:soak -- -DurationMinutes 10 -Scenario Outage
npm.cmd run ops:quarantine-logs -- -WhatIf
```

Soak summaries measure actual `jukebox-*.jsonl` growth, Spotify failure events, API and TCP counter deltas, PID, HTTP 200 responses, and working-set changes. Only `Outage` uses a ten-attempt API ceiling. `OnlineIdle` and `OnlinePlaying` use ceilings of 105 and 195 attempts respectively, avoiding false positives caused by the normal 5/15/60-second cache refresh cadence. `Observe` does not enforce an API-attempt limit. Application logs rotate daily or at 10 MiB, are retained for 14 days, and are capped at 200 MiB in total. Legacy logs in the repository root can be reviewed with `-WhatIf` and then moved into `.runtime/quarantine/`; the script disables inherited ACLs and verifies each file without deleting it.

### Persistent operation on Windows

#### Option 1: One-click current-user logon autostart + 5-minute watchdog (recommended for office desktops)

Run `npm.cmd run build` once, then register a current-user Windows Scheduled Task (no UAC elevation required; runs at logon and checks every 5 minutes, skipping immediately if port `3000` is healthy and reviving the server if it stopped):

```powershell
# Register logon autostart + 5-minute watchdog (optionally pass -- -EnsureSpotify to launch Spotify desktop too)
npm.cmd run ops:autostart:install

# Inspect scheduled task and watchdog status
npm.cmd run ops:autostart:status

# Manually start a single hidden background instance from the workspace root (supports -EnsureSpotify)
npm.cmd run ops:run-local

# Remove logon autostart
npm.cmd run ops:autostart:uninstall
```

#### Option 2: Managed release directory (`ops:deploy`)

1. Complete one `npm.cmd run ops:deploy`.
2. Create a task triggered **At startup** or **At log on**.
3. Set **Program/script** to `powershell.exe`.
4. Set **Add arguments** to `-NoProfile -ExecutionPolicy Bypass -File "<absolute-project-path>\scripts\start.ps1"`.
5. Set **Start in** to the absolute project directory and configure the task not to start a new instance when one is already running.
6. The watchdog may restart the process only after the local port fails to respond three consecutive times. It must not restart merely because the `/health` body reports `degraded`.

You may also use an organization-approved PM2 or Windows service manager, but keep a single application instance and preserve the distinction between process liveness and dependency health in `/health`.

## Local-access security boundary

OfficeSpin is designed for one office Windows computer. Keep `SERVER_HOST=127.0.0.1`: the console must bind only to the loopback interface, not `0.0.0.0`, a LAN address, or a public address. The web administration page has no separate login because it is reachable only from the local computer. The service does not enable CORS, all write operations must be same-origin, Spotify tokens remain local, and secrets saved through the web UI are encrypted with Windows CurrentUser DPAPI.

Do not expose ports `3000` or `3001` to a LAN or the internet through port forwarding, a reverse proxy, or router mapping. Any future multi-user web deployment must first add authentication, authorization, HTTPS, CSRF protection, secret management, and auditing rather than simply widening the bind address.

## Troubleshooting

- **Port `3000` or `3001` is already in use:** run `netstat -ano | findstr :3000` or `:3001`, stop the conflicting process, and restart. Do not select a random port, because the Spotify redirect URI would no longer match.
- **`redirect_uri_mismatch`:** confirm that both the Spotify Dashboard and `.env` use `http://127.0.0.1:3000/auth/spotify/callback`, including protocol, port, and path.
- **The web app shows disconnected or a control request returns 401:** select **Connect Spotify** again, and confirm that `data/` is writable and the system clock is correct.
- **No available device or the device is offline:** open the Spotify desktop app, sign in with the authorized account, and play one track manually. Confirm that `SPOTIFY_DEVICE_NAME` matches.
- **403 or Premium required:** confirm that the playback account and Spotify Developer application owner satisfy the current Premium and Development Mode requirements.
- **429 or synchronization failure:** check the UI countdown or `/health` value at `spotify.nextRetryAt`, then wait for the window to end. Do not run multiple instances against the same account. The refresh control does not bypass rate limits.
- **Spotify is unreachable:** verify internet access. If a proxy is required, configure `SPOTIFY_PROXY_URL`; the proxy must support HTTP CONNECT. `SPOTIFY_NETWORK_FAILURE` is logged only for the first failure, ongoing outages are summarized every 60 seconds, and recovery records the outage duration and cumulative failure count.
- **NetEase or QQ search is temporarily unavailable:** confirm that the playback computer can reach `music.163.com` and `c.y.qq.com`. These sources are queried only for matching commands or links and do not affect ordinary Spotify requests or player controls.
- **The bot says that Spotify has no reliable match:** the source title or artist differs from Spotify candidates, or the version is unavailable in the Spotify account's region. Use a Spotify URL or another version. OfficeSpin will not automatically select a low-confidence track with the same title.
- **The bot receives no messages:** confirm that the application is published, the bot is in the group, and the message mentions `@bot`. DingTalk requires Stream mode; Feishu requires a long connection and `im.message.receive_v1`; WeCom requires AI Bot long-connection mode. Check the active platform's status in `/health`. Logs contain only redacted connection state and never raw user, group, or message IDs.
- **A secret saved through the web UI cannot be read:** confirm that OfficeSpin is still running on the same computer under the same Windows user who originally saved it. After changing users or moving computers, enter the credentials again in `/settings`.
- **The production page is blank or returns 404:** run `npm.cmd run build`, confirm that `web-dist/index.html` exists, and start the application from the project root.
- **`dist/index.js` does not exist:** the production backend has not been built. Run `npm.cmd run build:server`; for a full release, run `npm.cmd run check`.
- **Administrator commands are unavailable:** send `我的ID`, then add the returned ID to the corresponding platform's administrator list in the web settings. When using environment variables, set `DINGTALK_ADMIN_USER_IDS` or `FEISHU_ADMIN_USER_IDS` and restart. `切歌` does not require administrator permission.

## Open source and contributing

OfficeSpin is released under the [MIT + NO CLAUDE License (MITNC-1.0)](./LICENSE). Report ordinary problems through [Issues](https://github.com/JayZhu02/officespin/issues), or follow [CONTRIBUTING.en.md](./CONTRIBUTING.en.md) to propose an improvement.

For security issues, follow [SECURITY.en.md](./SECURITY.en.md) and do not disclose vulnerability details or real credentials in a public issue. Feishu, DingTalk, WeCom, and Spotify are third-party services integrated by this project; their trademarks, terms of service, and content licenses remain with their respective owners.
