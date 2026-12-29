# 隐私政策：期刊稿件状态

更新日期：2026-12-29

“期刊稿件状态”是一个浏览器扩展，用你自己的投稿账号查看你自己的稿件进度。开发者没有服务器，收不到你的任何数据。扩展不含广告，也不统计使用情况。

## 扩展处理哪些数据

| 数据 | 用途 | 保存在哪里 |
| --- | --- | --- |
| 投稿账号的邮箱或用户名、期刊网址 | 登录你选的投稿网站 | 本机浏览器 |
| 投稿账号的密码 | 同上 | 本机浏览器，用 AES-GCM 加密 |
| 稿件号、题目、状态、投稿日期 | 显示进度，发现变化时提醒 | 本机浏览器 |
| GitHub Token 和仓库名（可选，由你填写） | 读取和设置你自己的监控仓库 | 本机浏览器，没有加密 |
| 通知邮件的发件邮箱、收件邮箱和发信服务器（可选） | 让你自己的监控仓库给你发邮件 | 本机浏览器，没有加密；你自己仓库的 Secrets |
| 发件邮箱的授权码（可选） | 同上 | 只在你自己仓库的 Secrets，本机不保存 |

## 数据会发给谁

- **投稿网站**（`manuscriptcentral.com`）：登录时发送账号和密码。
- **GitHub**（`api.github.com`）：只有你主动连接 GitHub 后才会访问。扩展从你自己的仓库读取稿件列表。你勾选“GitHub 云端”时，账号加密后存进你自己仓库的 Secrets；你填写通知邮件的设置时也一样。你在“云端监控”页改的检查时间和选项存成仓库变量，点“恢复跟踪”会修改你仓库里那篇稿件的记录。浏览器检查后，还会写入检查时间和结果的摘要，其中不含账号、稿件号和题目。

除此以外，不发给任何人，也不出售或用于其他目的。

## 怎样删除

- 删除一个账号：在“投稿账号”页点“删除”。
- 删除全部：在“设置”页点“清除本机数据”，或卸载扩展。
- 你存在自己 GitHub 仓库里的内容不受影响，需要在 GitHub 上删除。

## 请留意

密码虽然加密保存，但能登录这台电脑并使用同一个浏览器的人，仍可以让扩展用它登录。请不要在公用电脑上保存账号。

本扩展与 IEEE、ScholarOne、GitHub 没有隶属或合作关系。

## 联系

有问题请在 GitHub 上提出：<https://github.com/Xuecheng377/journal-status-monitor-code/issues>。那里的内容所有人可见，请不要写账号、密码或稿件信息。

---

# Privacy policy (English summary)

This extension shows the status of your own manuscripts, using your own account. The developer runs no server and receives no data. There are no ads and no analytics.

- **Stored only in your browser:** account name, journal address, password (encrypted with AES-GCM), manuscript numbers, titles, statuses and dates, and, if you enter them, a GitHub token, repository names, and the sender, recipients and server of your notification mails.
- **Sent to the submission site** (`manuscriptcentral.com`): your account name and password, to sign in.
- **Sent to GitHub** (`api.github.com`), only if you connect it: requests to your own repositories; your account and your mail settings including the mail password, encrypted, if you choose to store them in your repository's Secrets; the check times and options you set; the record of a paper you resume; and the time and a digest of the last check.
- Nothing is sold, shared or used for any other purpose.
- **Delete everything** with “清除本机数据” on the settings page, or by removing the extension.

Not affiliated with IEEE, ScholarOne or GitHub.

Questions: <https://github.com/Xuecheng377/journal-status-monitor-code/issues> (public, so please leave out accounts, passwords and manuscript details).
