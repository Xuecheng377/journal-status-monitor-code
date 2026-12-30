# 部署步骤

从零开始，把云端监控装到你自己的 GitHub 和 Cloudflare 账号上。两边的免费额度一般够用。装好后，电脑关着也会定时检查，并给你发邮件。

只想在浏览器里看进度的话，不用部署，装上[浏览器扩展](browser-extension/README.md)就行。

需要准备：

- GitHub 账号和 Cloudflare 账号
- 投稿系统的登录邮箱、密码和网址，例如 `https://mc.manuscriptcentral.com/tie-ieee`
- 一个用来发信的邮箱，以及它的 SMTP 授权码（不是登录密码）
- 装好 Node.js 的电脑（只在第 5 步用一次）

## 1. 准备两个仓库

| 仓库 | 放什么 | 怎么建 |
| --- | --- | --- |
| 监控仓库 | 本项目的代码 | 在 [GitHub 的导入页面](https://github.com/new/import)填本仓库的地址，选 **Private** |
| 数据仓库 | 稿件状态 | [新建](https://github.com/new)一个 **Private** 仓库，名字用 `data_storage` |

不要用 Fork：公开仓库的 Fork 也是公开的，别人能看到你的运行日志。

在数据仓库里新建文件 `data/manuscripts.json`，内容只写一对花括号：

```json
{}
```

数据仓库用了别的名字时，在监控仓库的 `Settings` -> `Secrets and variables` -> `Actions` -> `Variables` 里加一个变量 `STATE_REPO`，值写成 `用户名/仓库名`。

## 2. 让监控仓库能读写数据仓库

1. 打开 [GitHub 的新建 Token 页面](https://github.com/settings/personal-access-tokens/new)（Fine-grained token）。
2. Repository access 选 **Only select repositories**，只勾选数据仓库。
3. Permissions 里把 **Contents** 设为 **Read and write**，生成并复制 Token。
4. 在监控仓库的 `Settings` -> `Secrets and variables` -> `Actions` 里点 **New repository secret**，名字填 `STATE_REPO_TOKEN`，值填刚才的 Token。

## 3. 填投稿账号和邮件

推荐用扩展填：

1. 按[扩展说明](browser-extension/README.md)安装，并连接 GitHub。这里要用另外一个 Token，说明里写了需要哪些权限。
2. 在“投稿账号”页添加账号，勾选“GitHub 云端”。
3. 在“云端监控”页填发件邮箱、授权码和收件邮箱，保存后点“发测试邮件”。

不用扩展的话，按 [README 的表格](README.md#github-secrets)手工添加 Secrets。

授权码在邮箱网页版的设置里生成：

| 邮箱 | 位置 |
| --- | --- |
| QQ 邮箱 | 设置 -> 账号 -> 开启 IMAP/SMTP 服务 -> 生成授权码 |
| 163、126 邮箱 | 设置 -> POP3/SMTP/IMAP -> 开启 IMAP/SMTP 服务 -> 新增授权密码 |
| Gmail | 先开启两步验证，再到 [应用专用密码](https://myaccount.google.com/apppasswords)生成 |

## 4. 试运行

在监控仓库的 **Actions** 页面，如果看到启用工作流的提示，先点启用。然后选 **Journal Status Monitor**，点 **Run workflow**：

1. 先选 `test`，收到测试邮件说明邮件设置正确。
2. 再选 `normal`，真正检查一次。第一次会为每篇在投稿件各记一条，合成一封“新稿提醒”邮件。

出错时点开那次运行，看标红的步骤和页面上方的说明。

## 5. 装上定时器

按 [`cloudflare-scheduler/README.md`](cloudflare-scheduler/README.md) 操作。先把 `wrangler.toml` 里的 `GITHUB_OWNER` 和 `GITHUB_REPO` 改成你的监控仓库，再部署。它要用第三个 Token，只给监控仓库的 **Actions: Read and write** 和 **Variables: Read-only**。

默认每 4 小时检查一次，每周一 08:17 发周报，都是北京时间。改时间在扩展的“云端监控”页，不用重新部署。

## 以后会用到的

- **Token 到期：** 三个 Token 都有有效期。到期后，`STATE_REPO_TOKEN` 会让运行变红；定时器的 Token 会让检查停下来，`Timer Watchdog` 会发邮件提醒；扩展会直接显示 Token 过期。
- **暂停：** 在 Actions 页面选 `Journal Status Monitor`，点右上角的 `…`，选 **Disable workflow**。恢复时点 **Enable workflow**。
- **更新代码：** 把本仓库的新版本合并到你的监控仓库。`cloudflare-scheduler/` 有变化时，要重新运行一次 `wrangler deploy`。

其他问题见 [README 的常见问题](README.md#常见问题)。
