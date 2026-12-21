# Security Policy

**English** | [简体中文](./SECURITY.md)

## Supported versions

Only the latest version on the `main` branch is currently maintained. Historical commits and personal deployments do not receive separate security updates.

## Reporting a vulnerability

Do not disclose vulnerability details, credentials, tokens, user or group IDs, or real logs in a public issue, discussion, or pull request.

Prefer a private report through **Security → Report a vulnerability** in this repository:

<https://github.com/JayZhu02/officespin/security/advisories/new>

Include the affected version, reproduction conditions, potential impact, and any suggested remediation. The maintainer will acknowledge the report and schedule validation and remediation according to severity. Do not publish exploitation details before a fix is released.

If private reporting is temporarily unavailable, open a regular issue without vulnerability details and ask the maintainer to establish a private communication channel.

## Local administration boundary

The web administration page supports only a loopback listener. It has no remote-login capability and must not be exposed through port forwarding or a reverse proxy. Every configuration write request must originate from the same site.

Feishu, DingTalk, WeCom, and Spotify secrets saved through the web UI are encrypted with Windows CurrentUser DPAPI and can be decrypted only by the same Windows user on the same computer. `data/admin-secrets.dpapi.json`, Spotify tokens, `.env`, and runtime logs may contain sensitive operational information and must not be committed to Git or attached to a public report. After moving computers, switching Windows users, or losing the DPAPI data, delete the unrecoverable secret file and enter the credentials again locally.
