<p align="center">
  <img src="docs/media/hero.svg" alt="DSH ChatChat — 让 Bot 各司其职，让协作发生。" width="100%">
</p>

<h1 align="center">DSH ChatChat</h1>

<p align="center"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

<p align="center">
  <strong>把独立的 Bot，组织成一起工作的 AI 团队。</strong><br>
  为 DSH 带来专属 Bot、多人群聊与清晰的团队侧栏，沿用原生会话与工作能力。
</p>

<p align="center">
  <a href="https://github.com/asun-labs/dsh-chatchat/releases"><img src="https://img.shields.io/github/v/release/asun-labs/dsh-chatchat?style=flat-square&amp;color=6578F8&amp;label=release" alt="GitHub Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-64748b?style=flat-square" alt="Apache-2.0 license"></a>
  <img src="https://img.shields.io/badge/DSH-0.2.2--rc.3-64748b?style=flat-square" alt="面向 DSH 0.2.2-rc.3 SDK">
</p>

<p align="center">
  <a href="#先看看它能做什么">功能展示</a> ·
  <a href="#三步开始">安装使用</a> ·
  <a href="https://github.com/asun-labs/dsh-chatchat/releases">下载与更新</a> ·
  <a href="docs/development.md">开发文档</a> ·
  <a href="https://github.com/asun-labs/dsh-chatchat/issues">反馈问题</a>
</p>

## 先看看它能做什么

为写作、研究或日常任务创建不同的 Bot，给它们各自的名字、头像和长期职责。独立对话，或者拉进一个群里协作。

<img src="docs/media/team.jpg" alt="ChatChat 团队侧栏与 Bot 详情：研究助手、内容编辑和产品发布小组，以及内容编辑的角色和职责。" width="100%">

<table>
  <tr>
    <td width="50%" valign="top"><h3>各司其职的 Bot</h3><p>头像、名称和职责分别配置；每个 Bot 使用原生 DSH 会话，保留自己的上下文与长期记忆。</p></td>
    <td width="50%" valign="top"><h3>把协作放进群聊</h3><p>选择管理员和成员，在同一个群里交流、分派与协作。通过 <code>@</code> 指定交流对象。</p></td>
  </tr>
  <tr>
    <td valign="top"><h3>沿用原生工作能力</h3><p>复用 DSH 消息与输入、<code>@</code> 引用、<code>/</code> 命令和文件交付；浏览器、终端与工作区能力由宿主提供。</p></td>
    <td valign="top"><h3>看得见的团队动态</h3><p>侧栏集中展示 Bot、群聊与工作状态；打开 Bot 详情，查看角色、职责与当前动态。</p></td>
  </tr>
</table>

### 先定职责，再开始对话

选择头像、给 Bot 起个名字，写下它应该做什么、怎样做。创建后仍可在设置中调整职责、模型、权限与工作文件夹。

<img src="docs/media/create-bot.jpg" alt="新建 Bot 表单：头像选择、名称、长期职责和模型选择。" width="100%">

<sub>展示图使用插件现有组件与虚构演示数据，未连接真实模型；用于展示界面，不代表模型实测结果。宿主版本、配置和主题可能影响最终显示。</sub>

## 三步开始

**1. 准备 DSH**

插件当前面向 **DSH 0.2.2-rc.3 SDK**。先在宿主中配置需要使用的模型与服务。

**2. 安装预编译插件包**

打开 DSH 插件管理器，添加 [Releases](https://github.com/asun-labs/dsh-chatchat/releases) 中对应版本的 `.tgz` 下载地址。例如：

```text
https://github.com/asun-labs/dsh-chatchat/releases/download/v0.1.18/dsh-chatchat-0.1.18.tgz
```

也可下载 `.tgz` 与同版本 `.sha256`，核对后从本地文件安装。普通用户安装预编译包即可，无需编译源码。

**3. 启用，创建你的团队**

在原生插件管理器中启用，按原生提示停止 Profile 或重启 DSH。独立安装后默认进入 ChatChat：从加号创建 Bot 或群聊；左上角返回 DSH 原生界面，原生侧栏顶部的 **ChatChat** 入口可再次进入。

> **升级说明：** 当前 tarball 安装不支持原生自动查新或一键升级。先停用并移除旧包，再安装明确的新版本；停用不删除 Bot 数据。完整说明见 [安装与升级](docs/installation.md)。

在 DSH 桌面端或 Seal 的 Bot 会话右侧打开网页后，可以直接让 Bot 阅读当前页面、填写普通文本、点击、滚动或切换已打开的浏览器标签。插件通过 `sidebar_browser` 操作当前会话的 WebView，登录及验证码请手动完成。普通网页端的跨域 iframe 不支持此操作。

语音、浏览器、MCP 与 Computer Use 等能力，需要宿主提供相应服务并完成授权。ChatChat 是插件，不是独立桌面安装器。

## 按需继续了解

| 我想了解 | 从这里开始 |
| --- | --- |
| 安装、启停与升级 | [安装与升级](docs/installation.md) |
| 编译源码、运行测试、打包发布 | [开发与验证](docs/development.md) |
| 核心拆分、Orca 复用与多引擎 Bot 建设 | [ChatChat Core 开发方案](docs/chatchat-development-plan.md) |
| Orca 哪些模块已验证可以提取、哪些仍需适配 | [模块提取验证报告](docs/orca-extraction-validation.md) |
| 将插件加载到其他宿主、旧数据兼容 | [宿主加载与兼容](docs/host-integration.md) |
| 每个版本改了什么 | [发布记录](https://github.com/asun-labs/dsh-chatchat/releases) |
| 报告问题或提出建议 | [GitHub Issues](https://github.com/asun-labs/dsh-chatchat/issues) |

DSH ChatChat 是独立维护和发布的 DSH 插件。其他产品可以加载插件包，宿主接入与旧数据兼容的边界见对应文档。

---

## 来源与许可

基于 [DS-Bot](https://github.com/Fei-Craft/DS-Bot)，遵循 [Apache-2.0](LICENSE)。本项目的修改见[修改声明](MODIFICATIONS.md)，第三方版权与许可见 [NOTICE](NOTICE)。

### ChatChat 终端（0.1.24）

Bot/群聊的原生会话页签中新增「ChatChat 终端」，窄窗口可从「更多视图」打开。点击「新建终端」才会在当前会话的工作目录启动本机默认 shell；打开页签不会自动启动命令。已有终端先以只读方式接回，点击「接管终端输入」后可输入；释放输入与停止终端分别处理。关闭页签或桌面后终端继续运行，回到原会话可重连，旧对话和原生草稿保留。

终端视图复用固定版本的 xterm.js 与 Core Runtime，宿主控制认证、会话归属、程序和目录。首批包包含已构建的 Windows x64 PTY 及依赖许可；其他平台、完整终端升级、调色板历史、二进制鼠标、删除会话后的孤儿进程清理和账号进程撤销仍待验收。Windows ConPTY 的查询投影与纯仿真器分别测试，不能据此宣称所有 TUI/平台协议都已覆盖。完整团队后台与远程仍按开发计划继续。

### 可选团队后台（0.1.28 开发入口）

独立服务现在可装配完整 DSH 原生 profile，使 Bot、群聊、工具和原生会话由同一后台 Host 持有；浏览器关闭后可继续执行，并通过原生界面重连。默认安装仍沿用嵌入模式，匹配版本桌面的模式选择与任务交接通过可选补丁提供，普通插件安装不替换桌面。开发 API 与无真实模型的宿主检查见[开发说明](docs/development.md#可选完整团队宿主)。

0.1.30 为可选团队服务增加可取消的排空和交接开发接口：保留在途协作、审批和原生定时任务，确认会话与团队写盘后退出旧宿主。0.1.31 进一步等待原生后台 Job 完成及原生终端明确关闭，取消交接保留原任务。0.1.32 增加显式离线数据备份与校验接口，可在启动服务前保存团队与原生会话；桌面切换和备份恢复界面仍在开发。0.1.33 补充固定版本的桌面私有交接通道工作包，见 [DSH NEXT 适配说明](integrations/dsh-desktop-next/README.md)；安装插件不会自动修改桌面程序。默认嵌入模式保持原入口。详见[服务交接说明](docs/development.md#服务宿主的排空与交接0130)。


0.1.34 提供显式的桌面团队服务连接 API（./service 的 createDesktopServiceClient／startDesktopTeamService），复用匹配版本的 DesktopHostProcess、原生 IPC、权限、文件拖拽、登录和通知端口。客户端 detach 保留后台 Host；重新连接使用同一后台进程和私有渲染令牌。依赖随包固定的 Core 0.1.22 和更新后的可选桌面补丁；普通安装仍不自动替换 DSH 桌面，0.1.35 的可选补丁增加运行模式设置与切换，需单独应用并构建匹配版本桌面。Native 功能和设备验收的范围见开发记录。


### 远程连接（独立 DSH）

在 Bot 设置的「远程连接」页选择本机监听地址和端口，明确开启后再为设备创建连接凭据。回环地址供本机／隧道使用，其他局域网设备需选择本机局域网地址。凭据只在创建时显示，设备授权默认 30 天，可在同页撤销；宿主密钥和令牌摘要使用 DSH 凭据存储，团队文件不保存它们。重启后监听默认关闭，设备授权仍保留。

连接凭据供支持 ChatChat 远程协议的客户端使用，当前已验证 Node SDK；手机导入界面、AA／SSH 和跨机器验收尚未完成。集成 Seal 时仍由宿主提供平台远程设置，不在 Bot 设置中重复建立入口。

0.1.41 的同步开发接口沿用原生团队状态和消息流，支持首次分页读取、断线后的事件游标，以及游标过期／Host 重启后的重新同步；不会自动重发聊天、创建 Bot 等操作。正在生成的文字仅保留订阅后观察到的有限片段，不完整的前缀会明确标记。当前仍需客户端连接适配，不能据此认为手机界面或全部文件传输已经完成。


0.1.42 的远程 SDK 支持按有界数据块上传／下载原生附件。上传继续使用 DSH 的流式文件／图片校验和当前会话回执，再通过原生消息接口发送；文件与图片不变成另一份聊天存储。没有原生流式上传服务的旧 Host 会如实报告能力不可用，原桌面文件功能保持原实现。已准入上传在模式交接时等待完成或取消，新上传在排空期间拒绝。

离线快照 v2 现在包含原生 attachments 目录，避免会话保留而附件缺失；既有 v1 快照仍可只读校验，不原地改写。旧版校验器不支持 v2，恢复及降级应选择匹配版本，不能删去附件冒充 v1。仍未提供完整备份恢复界面。
