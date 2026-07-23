# DingBeat Brand and Icon

**English** | [简体中文](./brand.md)

## Brand definition

| Item | Standard |
| --- | --- |
| Chinese name | **叮歌台** |
| English and technical name | **DingBeat** |
| npm package name | `dingbeat-jukebox` |
| Tagline | **Request in chat. Play on desktop.** |

The Chinese character “叮” evokes the light notification sound of an incoming group message and also references DingTalk, the project's primary entry point. “歌台” directly describes a shared song-request and playback console. User-facing Chinese pages and documentation consistently use “叮歌台”; generic `jukebox` terminology in code, logs, and APIs does not need to be renamed for branding purposes.

## Icon

<p align="center">
  <img src="../web/public/dingbeat-mark.svg" width="128" height="128" alt="DingBeat icon: a double musical note inside a chat bubble">
</p>

The original mark combines a chat bubble with a double musical note. The bubble represents group-chat requests; the notes represent the shared queue and continuous playback. It does not reproduce DingTalk's or Spotify's official marks and should not imply that either company officially sponsors the project.

The primary asset is [`web/public/dingbeat-mark.svg`](../web/public/dingbeat-mark.svg). It is also used in the web header, browser favicon, and project README.

## Colors and usage

| Purpose | Value |
| --- | --- |
| Near-black background | `#111612` |
| Brand green | `#63DB8D` |
| Primary text | `#F1F4F0` |

- Use the icon together with “DingBeat” or “叮歌台” in a full header; use the icon alone for favicons and compact entry points.
- The recommended minimum icon size is `16 × 16 px`. Keep clear space of at least one quarter of the icon width on every side.
- Do not stretch, rotate, add gradients to, or replace the mark with DingTalk's or Spotify's official icon.
- Preserve the official names “DingTalk” and “Spotify” when referring to external platforms, and treat them as integrations rather than part of the project name.
