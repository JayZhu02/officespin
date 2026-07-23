# 安全政策

[English](./SECURITY.en.md) | **简体中文**

## 支持范围

当前仅维护 `main` 分支的最新版本。历史提交和个人部署不会单独提供安全更新。

## 报告漏洞

请不要在公开 Issue、讨论区或 Pull Request 中披露漏洞细节、凭证、token、用户/群 ID 或真实日志。

优先通过仓库 **Security → Report a vulnerability** 提交私密报告：

<https://github.com/JayZhu02/dingbeat-jukebox/security/advisories/new>

报告中请包含受影响版本、复现条件、潜在影响和建议修复方向。维护者会先确认收到，再根据严重程度安排验证与修复。在修复发布前，请勿公开利用细节。

如果私密报告入口暂不可用，可创建一个不含漏洞细节的普通 Issue，请求维护者建立私下联系渠道。

## 本机管理边界

Web 管理页只支持监听本机回环地址，不提供远程登录能力，也不应经端口转发或反向代理暴露。所有配置写入请求必须来自同源页面。

通过 Web 保存的钉钉、飞书和 Spotify 密钥使用 Windows CurrentUser DPAPI 加密，只有同一台电脑上的同一 Windows 用户能够解密。`data/admin-secrets.dpapi.json`、Spotify token、`.env` 和运行日志都可能包含敏感运行信息，不应提交到 Git 或发送到公开问题中。迁移电脑、切换 Windows 用户或损坏 DPAPI 数据后，应删除不可恢复的密钥文件并在本机重新填写凭证。
