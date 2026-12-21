# Contributing

**English** | [简体中文](./CONTRIBUTING.md)

Thank you for helping improve OfficeSpin. Before submitting code, understand the project's operating boundary: OfficeSpin is designed for one office Windows playback computer, and its web console binds to the loopback interface by default. It must not be exposed directly to a LAN or the internet.

## Set up a development environment

1. Fork the repository and create a branch from the latest `main`.
2. Install Node.js 20.19 or later.
3. Install dependencies and create a local configuration:

   ```powershell
   npm.cmd ci
   Copy-Item .env.example .env
   ```

4. If you need real service integrations, place credentials only in your local `.env`. Never commit tokens, user or group IDs, real logs, or files from `data/`.

## Submit a change

- Keep each change focused and add tests for new or corrected behavior.
- Use concise Chinese for user-facing copy by default. Keep code, types, and commit messages clear and consistent.
- When changing developer-facing documentation, update the corresponding Chinese and English files together.
- Do not weaken the `SERVER_HOST=127.0.0.1` security boundary unless the same change also designs and implements authentication, HTTPS, CSRF protection, and auditing.
- Run the full verification suite before submitting:

  ```powershell
  npm.cmd run check
  ```

- In the pull request, explain what changed, why it changed, its user or developer impact, and how it was verified.

Do not report security issues in a public issue. Follow [SECURITY.en.md](./SECURITY.en.md) to report them privately.
