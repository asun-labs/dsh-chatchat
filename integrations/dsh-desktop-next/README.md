# DSH NEXT 私有交接通道

此补丁针对 [DSH Desktop v2.0.24-next](https://github.com/anywhere-labs/dsh-desktop/tree/1224167a8b480cbdd143197051a60bcb9039d7d8)，SDK 为 0.2.2-rc.5。源码基线、原始文件的 LF 摘要和补丁摘要见 manifest.json；MIT 来源保留在 LICENSE.desktop。

它是桌面宿主的适配工作包，不会由 ChatChat 安装脚本自动应用，增加匹配版本桌面的可选团队运行方式设置。普通插件安装不会替换 DSH 可执行文件、原生客户端或 SDK。

补丁让原有 DesktopHostProcess 通过 controlTeam(action, drainId) 调用同一 Native Host 内的 ChatChat 生命周期端口。action 为 status、drain、resume、finish；仅 finish 可长期等待，等待期间允许并发查询和取消。旧 drainId、错误回复、断开的 Host 和不支持的版本被拒绝。finish 只在原端口确认 Agent／Job／终端和保存完成后关闭 Native composition；现有 stop 继续负责最后的进程退出。没有复制 Bot、群聊、审批或工具规则。

ready 的 teamHandover: true 表示宿主具有这条私有 IPC 通道。插件是否支持协议由每次请求重新读取 chatchatHandover.protocolVersion 判断，支持热加载；旧版或缺失插件返回 bot/unavailable。ChatChat 0.1.33 开始显式公布协议 1。不支持该通道的旧 Host 保持原有 ready 返回值和 stop 行为。

在匹配源码的独立目录先运行 git apply --check，再应用 handover.patch 并按桌面工程规则构建。不要向不同 SDK 版本或旧版源码强行套用。主分支、标签、现有桌面数据和源码不由本插件切换。

开发验证需要显式的匹配源码、已安装 SDK 和 Electron，可执行：

```powershell
$env:CHATCHAT_TEST_DESKTOP_SOURCE = '匹配提交的源码绝对路径'
$env:CHATCHAT_TEST_INSTALLATION_ANCHOR = '已安装 DSH 的 package.json 绝对路径'
$env:CHATCHAT_TEST_ELECTRON = 'DSH NEXT.exe 的绝对路径'
npm run test:desktop-handover
```

检查只在新建临时目录应用补丁和编译，原始源码不被修改。SDK 布局钩子将这个隔离构建指向显式安装根，并将 Host 和 WebServer 放在同一共享模块图中；没有改写受测交接逻辑。模型、Job 和用户目录均为隔离夹具。真实 Native Job 检查超过普通 10 秒请求期限的等待、并发取消、原有子进程保留、旧编号拒绝、完成后正常退出；假子进程另检查旧 Host、坏回复和中途断线。未据此宣称真实权限设备、Office、全部桌面门禁或模式切换界面已经验收。


0.1.34 的补丁还导出原生操作诊断校验器和实际子进程 pid，供可选 Desktop 服务保留原校验及确认团队写入者。createDesktopServiceClient 是给桌面主进程使用的开发接线，不是普通网页 API。它要求明确的安装根、匹配补丁编译出的 host-process 模块、完整 Runtime 和团队目录；客户端与服务端均通过原有私有 Core IPC。运行 CHATCHAT_TEST_DESKTOP_SERVICE=1 的同一检查可以验证真正的脱离 UI／同进程重连及 Job 保留；Office 和硬件限制仍适用。0.1.35 的同一补丁接入团队运行方式设置，必须按下面说明应用和构建，普通插件安装仍不能只改一个值启用。


### 0.1.35 团队运行方式

匹配补丁构建后，在桌面设置的通用页选择“随桌面运行”或“后台服务”。默认仍随桌面运行；未安装或未更新插件时该项不可用。切换复用现有 Native 交接端口，等待任务完成，等待期间支持取消；完成后停止写入者，在两个源目录之外校验离线备份，再原子保存每个 Profile 的 desktop-team-mode.json 并启动目标运行方式。缺少该文件的旧 Profile 不会被写入默认值，未知字段保留，不支持的版本或损坏文件拒绝覆盖。

正常退出桌面仅断开后台服务，重新打开后使用同一 Native Host；显式配置重启、修复和故障清理则停止服务。Native 启动仍受桌面原有启动预算约束，加载期间可查询插件；取消连接不会等待无限的 readiness 请求。本补丁未改变桌面通用偏好文件，也未增加另一个 Bot、文件或权限 UI。失败时保留已完成的备份供人工检查，手动恢复副本见下节。

桌面构建、类型检查、Focused 生命周期及真实 Native 协议检查的证据以拆分基线第 31 节为准。全量平台与打包门禁、实际 GUI 服务模式验收不能由这些检查替代。

备份默认保存在数据目录旁边；自定义团队目录包含该父目录时继续向上选择外部位置。团队目录为所在盘根目录而无法选到外部位置时，在排空前拒绝切换。没有自动恢复或自动发布桌面安装器。

### 0.1.47 离线恢复副本

插件服务入口导出 `restoreTeamBackup({ backupDirectory, restoreDirectory })`，只接受经 `verifyTeamBackup()` 校验的 v1／v2 快照，目标必须是不存在的全新目录。返回 `directory`、`teamHome`、`dshHome` 和摘要；不会覆盖当前数据、导入备份中的 Runtime 锁、采用该目录或启动 Host。未知字段、原生会话、v2 附件保持原始字节，v1 不包含附件。

匹配桌面补丁在数据设置提供手动恢复副本入口：选择备份、选择目标父目录、默认取消的明确确认，成功后显示副本位置。旧插件没有恢复 API 时只提示升级，不影响原有团队运行方式。

备份可能含团队密钥、浏览器资料或连接器授权，应按私密数据保管；它不包含完整宿主 Profile／模型配置、外部 CLI 会话与环境、实际工作区文件。恢复副本不会自动续跑；之后手动采用并启动时，保存的未完成任务可能继续。换路径后远程设备需要重新配对。恢复入口与最终产物验证状态见拆分基线第47节，普通插件安装仍不会自动替换桌面可执行文件。
