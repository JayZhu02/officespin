# 参与贡献

[English](./CONTRIBUTING.en.md) | **简体中文**

感谢你帮助改进办公唱机（OfficeSpin）。提交代码前，请先阅读本项目的运行边界：它面向一台办公室 Windows 播放电脑，网页控制台默认只绑定回环地址，不应直接暴露到局域网或公网。

## 开始开发

1. Fork 仓库并从最新的 `main` 创建分支。
2. 安装 Node.js 20.19 或更高版本。
3. 安装依赖并准备本地配置：

   ```powershell
   npm.cmd ci
   Copy-Item .env.example .env
   ```

4. 如需连接真实服务，只在本机 `.env` 中填写凭证。不要提交 token、用户/群 ID、真实日志或 `data/` 中的文件。

## 提交变更

- 保持改动聚焦，并为新增或修复的行为补充测试。
- 用户可见文案优先使用简明中文；代码、类型和提交信息保持清晰一致。
- 修改面向开发者的文档时，同时更新对应的英文版。
- 不要放宽 `SERVER_HOST=127.0.0.1` 的安全边界，除非同时设计并实现认证、HTTPS、CSRF 防护和审计。
- 提交前运行完整检查：

  ```powershell
  npm.cmd run check
  ```

- Pull Request 说明应写清改动内容、原因、用户影响和验证方式。

安全问题不要提交公开 Issue，请按 [SECURITY.md](./SECURITY.md) 私下报告。
