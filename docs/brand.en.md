# OfficeSpin Brand and Icon

**English** | [简体中文](./brand.md)

## Brand definition

| Item | Standard |
| --- | --- |
| Chinese name | **办公唱机** |
| English and technical name | **OfficeSpin** |
| npm package name | `officespin` |
| Tagline | **Request in chat. Play on desktop.** |

“OfficeSpin” (办公唱机) evokes a shared office turntable/jukebox that works across Feishu, DingTalk, and WeCom without being tied to a single chat platform. User-facing Chinese pages and documentation consistently use “办公唱机”; generic `jukebox` terminology in code, logs, and APIs does not need to be renamed for branding purposes.

## Icon

<p align="center">
  <img src="../web/public/officespin-mark.svg" width="128" height="128" alt="OfficeSpin icon: a double musical note inside a chat bubble">
</p>

The original mark combines a chat bubble with a double musical note. The bubble represents group-chat requests; the notes represent the shared queue and continuous playback. It does not reproduce Feishu's, DingTalk's, WeCom's, or Spotify's official marks and should not imply official sponsorship.

The primary asset is [`web/public/officespin-mark.svg`](../web/public/officespin-mark.svg). It is also used in the web header, browser favicon, and project README.

## Colors and usage

| Purpose | Value |
| --- | --- |
| Near-black background | `#111612` |
| Brand green | `#63DB8D` |
| Primary text | `#F1F4F0` |

- Use the icon together with “OfficeSpin” or “办公唱机” in a full header; use the icon alone for favicons and compact entry points.
- The recommended minimum icon size is `16 × 16 px`. Keep clear space of at least one quarter of the icon width on every side.
- Do not stretch, rotate, add gradients to, or replace the mark with any third-party platform icon.
- Preserve the official names “Feishu”, “DingTalk”, “WeCom”, and “Spotify” when referring to external platforms, and treat them as integrations rather than part of the project name.
