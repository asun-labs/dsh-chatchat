# 开发与验证

[返回首页](../README.md) · [宿主加载与兼容](host-integration.md)

## 开发与构建

需要 Node.js `^22.19.0 || >=24.0.0`；正式发布打包使用 npm `11.21.3`，与线上发布流程一致。在本仓库执行：

```sh
npm ci --ignore-scripts
npm run core:install -- /absolute/path/chatchat-0.1.32.tgz
npm run build
npm run test:package
npm run pack:release
```

先在独立 chatchat 工程运行 `npm ci --ignore-scripts`、`npm run build`、`npm test`、`npm run pack:release`，取得 tgz。适配器只接收 `chatchat.lock.json` 固定版本与 SHA-256 的产物，不探测相邻工程或下载最新源码。`core:install` 用系统 tar 解开已校验的归档，放进忽略的 `lib/core/`；构建前校验文件清单，缺失、版本不符或被修改时拒绝继续。原 `src/core/` 入口只重导出这份产物，不再拥有业务实现。Core 目前尚未发布到远程制品源。

`npm ci --ignore-scripts` 根据 `package-lock.json` 安装开发依赖，先跳过依赖核心产物的 `prepare`。`npm run build` 使用固定的 esbuild 0.25.12，生成 Client Loader 格式的 `lib/client.js`、source map 和 `office.js`。React、React DOM 与 DSH Client UI primitives 由宿主提供；`deep-view`、二维码和纯工作区地址工具打入 Client，不引入第二份 React。

Git 仓库仅保存源码、资源、锁文件与许可证，忽略 `lib/`、`office.js`、`node_modules/` 和 `dist/`。源码开发的 `prepare` 与 `prepack` 会构建；面向用户的 `npm run pack:release` 则先构建，再把已编译 Client、Host、资源、bundle patch 和声明装入 `dist/dsh-chatchat-<version>.tgz`，同时生成 SHA-256 与 SHA-512 完整性摘要。发布包剔除全部安装/构建脚本和开发依赖，内含 `npm-shrinkwrap.json` 固定运行依赖；安装该包不执行源码编译。

线上发布使用 GitHub Actions 的 **Build and release ChatChat** 工作流，从 `main` 手动触发并输入 `package.json` 的版本号及固定 Core tgz 的 HTTPS 地址。下载后仍须通过锁文件的 SHA-256 校验；发布插件包内包含核心及其许可和来源记录，用户安装时不再下载 Core。流程校验版本与发布说明，执行构建及测试，通过后上传版本化 `.tgz`、校验文件与元数据到 GitHub Releases；已存在的版本不会被覆盖。本轮没有触发线上工作流或发布 Core。

## 测试

Pi 的固定版本、配置方式和当前验证范围见 [Pi Bot](pi-bots.md)。

```sh
npm test
npm run test:integration
npm run test:package
```

`npm test` 运行继承的兼容测试，历史产品差异与不可用 fixture 的逐项说明保留在 `test/profile-exclusions.json`，不算作已通过。`npm run test:integration` 运行本仓库新增的通用与集成回归；原生 SDK 测试需要对应 DSH 包，浏览器测试需要显式提供可用 Chromium，缺少的环境应单独报告。`npm run test:package` 验证实际构建依赖图、Client Loader、资源与 npm 包内容；`tests/release-package.test.mjs` 对真实发布 tarball 使用原生 DSH bundle/Profile 与插件管理器验证识别、启用、停用和重载，不访问真实用户目录或模型。

测试默认使用本包开发依赖，也可显式将 `DSH_HARNESS` 设为独立 SDK 安装根（其中应有 `package.json` 与所需 `node_modules`）。继承测试还支持本仓库 `dev/harness` 的单独安装；测试入口不会探测相邻 Seal checkout。SDK 路径只提供代码，不应指向真实用户资料。测试入口将 `DSH_HOME` 重定向到临时目录，测试不调用真实模型或读取用户凭据。

## 独立 CLI worker 试验模式

插件配置显式设置 `localAgentRuntime: worker` 时，CLI Bot 通过固定 Core 包的独立 worker 执行；省略或 `embedded` 继续使用原适配器。此配置暂不提供设置 UI，不在升级时自动开启。旧嵌入式 CLI 句柄不导入 worker，切换模式请使用新的会话段；历史记录保留。DSH AgentLoop、群聊协作、工具与审批仍由原生宿主负责。

worker 数据放在插件 home 下的 `runtime/cli-worker`。集成模式必须提供当前登录服务，并按账号及 epoch 的哈希隔离目录；状态变化中断旧调用的交付。宿主退出（disposed）仅断开；显式停止取消对应执行。原生 assistant/message 完整落盘后才确认 worker 结果，落盘失败保留未交付回执，重新加载会话后通过原生 sessionProjections 恢复确认；不依赖旧的 sessionController.inspect 接口。此路径不代表完整 Bot/群后台运行：跨宿主任务调度、账号撤销清理、进程树监督、远程及终端界面仍在计划中。

0.1.20 在执行前把请求标识、运行端及配置摘要写入原生可忽略插件记录并 flush。DSH 重启后的既有恢复流程携带这个标识接回原调用；原始时钟上下文不会遮住恢复消息。模型、权限、工作目录、指令或运行端不符时拒绝接回，缺失的运行也不自动重新提交。旧 worker 需先检查未完成工作再显式升级；没有接入记录的旧未交付运行不能自动重放。原生 DSH 模型任务仍受宿主生命周期约束，完整团队后台服务仍未完成。

接入记录先写入内存而 flush 失败时，同一标识重试仍须重新 flush，成功前不能启动 CLI。回归覆盖重复失败、成功重试及没有重复接入事件；完整历史测试与独立产物检查继续保留。

0.1.21 由 Core 持久保存原 group call batch 的调用方、未完成成员及已返回结果，派发前要求团队状态写入成功。DSH 退出保留批次，恢复中的尚未打开成员仍参与等待；旧会话的 interrupted 修复事件不清掉该等待标记。旧房间无需补字段；不支持或损坏的批次记录拒绝写入，前端房间快照不暴露内部批次。完整业务 daemon 与旧被中断 relay 的显示处理仍未完成。

## 可选完整团队宿主

当前只支持旧嵌入宿主已正常停止后的显式服务启动；不支持并发切换或把预检查当作在途任务交接。模式入口接线前还需要排空、备份和所有权转移。验证安装产物时，可将 `CHATCHAT_TEST_PLUGIN_ROOT` 显式指向已安装插件目录；夹具将从其公开 `./service` 导出和所含 Core 启动，而非从开发 checkout 启动业务。

`dsh-chatchat/service` 导出 `startTeamService` 和 `connectTeamService`。显式参数为 `profileDirectory`、`installationAnchor`（已安装 DSH 的 package.json）、`dshHome`、`teamHome` 和 `runtimeHome` 的绝对路径。调用返回 Core 认证连接；`team.connect` 给出本机原生 Web URL，`disconnect()` 仅断开控制连接，Core 的 `stopRuntime({ home: runtimeHome })` 停止服务。URL 含启动令牌，应按本机凭据处理。

服务 profile 必须已有 `@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app` 与 `dsh-chatchat` bundle。适配器使用安装锚点解析其声明的 DSH peers，然后调用公开的 `loadProfileDirectory`／`runProfile`，不依赖相邻源码；旧嵌入持有者仍存活时，在第二份原生 composition 启动前拒绝。服务就绪前检查原生 Bot API 已可写、实际团队锁属于本进程。profile、安装、数据目录、适配器版本与 Core 包 SHA 共同约束重连身份，版本不符需要显式停止旧服务再升级。当前没有自动迁移或模式选择 UI。

`npm run test:team-service` 是单独的原生宿主检查，需要显式提供 `CHATCHAT_TEST_INSTALLATION_ANCHOR`、`SEAL_TEST_CHROMIUM`；测试 Electron 安装时另设 `CHATCHAT_TEST_ELECTRON` 为可执行文件。命令生成独立 HOME／DSH／CLI 目录，只注册夹具模型，启动完整原生 profile、创建两名 Bot 和群聊、关闭全部浏览器与控制连接后放行成员工作，在没有 UI 时验证管理员汇总，再以原进程／代次重连原生界面并检查听写按钮。父夹具超时也会经自有认证控制目录停止后台；失败目录保留供诊断。此检查没有真实模型额度或真实语音证据。


### 服务宿主的排空与交接（0.1.30）

服务连接的 capabilities 包含 team-handover 时，可调用以下命令。省略这些命令仍保持原有“断开保活／显式停止可中断任务”的语义。

```js
const pending = await client.request('team.drain')
// 可从另一个认证控制连接查询 status，或取消本次排空：
await client.request('team.resume', { drainId: pending.id })
const next = await client.request('team.drain')
await client.request('team.handover', { drainId: next.id })
// 收到 closed 后，控制服务关闭；等待旧进程退出再启动后继宿主。
```

排空期间拒绝新的用户发送、Bot／群创建及原生远程 create/fork；已经接收的异步请求、Agent 内部协作、审批和交互卡片回答继续。现有原生定时任务仍可触发，不改写它们的暂停状态或到期时间；频繁任务可能延长排空，可用原生任务管理或取消本次排空处理。handover 等待 whole-agent whenIdle（包括状态显示 idle 的维护工作）、群等待者、已接收入口操作、原生会话持久化和 Core flushState；关闭 Native 后再次检查团队写盘，成功后才应答并关闭控制 IPC。缺失持久化确认或写盘失败不确认交接；旧 drainId 不能恢复或关闭新的排空。仅 handover 没有普通 RPC 的 10 秒超时，因为它可能等待用户审批。

控制服务是同一本机用户的认证入口，未新增网络 Bot API 管理命令或持久化字段。DSH 的 ctx.provide('chatchatHandover') 只提供宿主生命周期端口；Core 不导入 DSH SDK。完整 profile 就绪预算为 30 秒，轻量 worker、controller、holder 仍为 10 秒。桌面模式选择、升级备份、嵌入与服务间的完整接线仍未交付，不能把这些开发命令当作自动迁移界面。

原生专用夹具还验证取消排空、新用户及原生 Session 请求拒绝、到期提醒、真实 ApprovalService 在群成员回合中的审批、群完成后退出和后继进程加载同一团队原文。模型仍是进程内确定性夹具，不使用真实提供商额度。


0.1.31 的交接还检查原生 JobRegistry、Agent PTY 和原生 TerminalController。Job 的无参数 list 只列无主任务，因此按当前 Agent、会话和工作区的公开 Session id 合并检查并去重；running／stopping 都会等待。Agent PTY 的未完成创建也参与等待。原生终端即使已退出仍保留屏幕和宿主资源，需用户从原生入口明确关闭，交接不会自动关闭或取消。独立 Core terminal-holder 不在这些宿主资源注册表中，不由本检查停止。

排空期间新的 Job 启动和原生终端分配受到同一入口限制；在途 Agent 内部操作继续，原有终端的读取、输入与关闭不受此入口限制。Job start 保持同步返回 id。status.handover.resources 只在排空时列出阻塞项种类、id 和 Session id，不带命令或输出；正常 UI 轮询不扫描工作区资源。

长 handover 请求独占其控制连接。需要在等待期间取消时，使用另一个通过 connectTeamService(options) 建立的已认证控制连接调用 team.resume；不在同一连接排队后再等待取消。真实原生夹具覆盖取消后子进程继续、Job 结果交给原 Bot、终端明确关闭才释放宿主，以及原群聊／审批／定时任务跨交接仍保留。


### 服务启动前的离线数据备份（0.1.32）

普通 startTeamService(options) 保持既有启动语义。显式传入 backupDirectory 时，在旧宿主已经停止后取得团队写入锁，生成并验证备份，再启动新服务。目标必须是源目录以外、父目录已经存在的新目录；已有目录不会覆盖。同一身份的服务已经运行时直接重连，不重复备份；其他身份的服务拒绝连接。

```js
import { startTeamService, backupTeamService, verifyTeamBackup } from 'dsh-chatchat/service'

// 完成旧宿主 handover 并确认退出后调用；路径均由宿主明确提供。
const client = await startTeamService({ ...options, backupDirectory: selectedNewDirectory })
const checked = await verifyTeamBackup(selectedNewDirectory)
// 也可只备份，不启动任何服务：
const snapshot = await backupTeamService({ teamHome, dshHome, backupDirectory: anotherNewDirectory })
```

备份包含团队目录的状态、完整群日志、记忆、交接结果、私有配置及 DSH_HOME/sessions 的原生历史字节。state.lock 和独立 runtime 目录不复制；Runtime 的令牌、日志、进程与终端仍留在原位置，不属于宿主模式切换。外部工作目录、外部 CLI 配置和宿主全局账号/模型设置也不复制或改写。

数据只读复制至临时目录，源和副本逐个 SHA-256 校验、再次检查源内容和写入锁；写入 version:1 的 manifest 后校验完整目录，再发布目标。失败移除本次临时产物、释放自己的锁，保留原数据和已有目标。缺失 state.json、损坏/未来版本 manifest、内容篡改和符号链接都拒绝处理；不跟随链接复制外部内容。新备份根权限为 0700，manifest 为 0600；Windows 使用目标父目录继承的 ACL，应选择自己的本地数据目录。

这是本机的离线备份接口，尚无自动覆盖恢复。它不把当前活动 Runtime 复制成可恢复进程，不备份浏览器存储，也不证明桌面界面已能切换宿主。桌面适配、切换协调和回退入口仍在开发。对仍在写入的原生会话，先停止所属宿主；跨进程的非协作写入没有被文件复制转换成事务。


### DSH NEXT 桌面交接通道（0.1.33）

现有 chatchatHandover 端口显式提供 protocolVersion:1；该字段只在内存中，不修改团队数据。配套 [固定版本宿主补丁](../integrations/dsh-desktop-next/README.md) 让 DesktopHostProcess.controlTeam 在原有私有 IPC 中调用该端口。finish 没有普通控制请求的 10 秒期限，status 和 resume 可并发处理；新的请求号、旧 drainId 和 Host 退出分别按原有边界处理，错误保留原 code。旧 Host 缺少通道时拒绝调用，不改变其默认启动和关闭。

补丁来自 v2.0.24-next／SDK 0.2.2-rc.5，对应提交 1224167a8b480cbdd143197051a60bcb9039d7d8。源码与原安装版匹配后才验证；不把本机较旧的 2.0.20-next 源码重建覆盖到当前安装。测试通过 npm run test:desktop-handover 显式选择源码和安装根，在临时副本应用补丁、编译同一模块图，再用 DSH 的 Electron Node 模式运行真实 Native Host。这个独立检查不下载源码、不打开 GUI，也不使用真实模型和账号。

桌面后台模式的连接、配置选择与双向切换仍需接线；此通道不把普通 Host.stop 改为后台保活，也没有把原生能力转成第二套应用。完整桌面类型检查、发行门禁及 OS 权限硬件验证仍需在最终桌面工程中完成。


### Desktop 团队服务连接（0.1.34 开发接口）

./service 的 createDesktopServiceClient(options, callbacks) 提供原生 Host 的 start、detach、stop、状态／排空和既有桌面控制；options 明确 profileDirectory、installationAnchor、dshHome、teamHome、runtimeHome、desktopModule、runtimeDirectory、executable，可选 primaryRuntime、environment 和 backupDirectory。desktopModule 必须是与实际 Runtime 匹配、应用随包补丁后编译出的原生 host-process 模块。文件摘要和路径参与服务身份；新连接不携带或覆盖旧服务的渲染令牌。environment 只传到首次启动的子进程，不进入命令参数，不改变父进程。

原 Native Host 始终由 DesktopHostProcess 管理；服务仅转发已有权限、文件授权、登录、通知和控制端口。一次仅允许一个桌面控制附着；普通 Native Web 客户端仍由原协议承载。权限和拖拽取消使用另一个认证控制连接，避免长文件请求阻塞回答。附件租约失效后，旧回复无权继续；客户端断开取消其待处理能力请求，但不停止 Host。服务交接确认 Native composition 关闭及子进程正常退出之后才回复。首次启动可沿用显式离线备份；重连同一服务不重复复制。

当前没有模式设置 UI，普通嵌入启动保持原样。桌面补丁未自动应用，没有完成完整 Desktop typecheck／Vitest／发布构建。Native fixture 的 NODE_OPTIONS 仅用于显式安装布局重定向，不是生产必需设置；测试使用独立目录和确定性模型。


### Desktop 运行方式设置（0.1.35 可选补丁）

[匹配桌面补丁](../integrations/dsh-desktop-next/README.md) 现在复用桌面通用设置，提供“随桌面运行／后台服务”。先排空现有任务，允许取消等待；确认原写入者退出后，在团队与 Native 数据目录外创建并校验备份，再原子保存 Profile 的独立模式文件。正常退出只断开服务；显式配置重启和修复会停止服务。旧 Profile 没有该文件时保持嵌入且不写默认值，损坏与未来版本文件拒绝覆盖。运行方式不写进原通用偏好 JSON。

已在隔离 Windows DSH 开发构建中通过 UI 双向切换与退出／同进程重连；团队原文和全部 16 份 Native 会话逐字节保留。匹配源码的正式构建、类型检查、Native Host 与 Desktop runtime smokes 已运行；全量测试及 6 个原基线平台失败详见拆分基线第 31 节。普通插件包不自动应用补丁，不包含发布版桌面安装器；真实模型、硬件、Office 与自动恢复未由本轮验收覆盖。


### 客户端同步开发接口（0.1.41）

可选 Core `/sync` 导出 `createSyncHost`，Core `/client` 导出 `createSyncClient`。DSH 在原 `/api/bot` 通道与加密远程通道上使用同一组 `sync-info/open/page/events/close` 端点，返回原有 `{ ok, value }` 信封。传给客户端 SDK 的 request 端口应先检查 ok 并取出 value；不能将失败信封当成快照。

客户端先 snapshot() 得到 `{ state, cursor, execution }`，之后 events(cursor) 得到连续事件批次和新游标，more 为 true 时继续读取。revision／live 仍按原协议重新读取权威状态，message／stream 沿用原消息与流式投影。reset 为 true 的返回包含新 state 与 cursor，应整体替换原同步视图；不要再次发送创建、发送、文件写入等业务请求。Host 重启、账号代次变化和游标超出保留范围均走该路径，不能静默改为在客户端本机执行。

快照最大 4 MiB、每页 128 KiB，缓存最多 32 个／16 MiB、60 秒失效，票据绑定可信连接及身份检查，断线释放。事件最多保留 512 条／1 MiB，每批最多 256 KiB。SDK 对过期快照仅重读一次，其他网络失败直接交给调用方处理。execution.kind=host 及 name 标识实际执行电脑，不在 DTO 中暴露数据目录或凭据。

streaming.coverage=since-subscribe；在途文字仅保留订阅后观察到的尾部，每个流 64 KiB、总量 2 MiB，partial 为 true 时不能把该片段当作完整历史。结束后的记录仍从原生 chat／earlier 接口读取。这个接口没有新建会话存储或修改既有桌面输入／SSE 的字段。手机界面适配、所有业务资源／文件契约与完整 P5 仍需继续验收。


### 原生附件远程传输与快照 v2（0.1.42）

Core `/file-transfer` 的 `createFileTransferHost` 只维护连接所属的流句柄，Host 提供 upload／read／capabilities；浏览器安全 `/client` 导出 `createFileTransferClient`。DSH 通过原 Native FileUploads.uploadStream／uploadImageStream 保存和校验上传，返回原 Session 回执与 Native 文件／图片元数据。服务不存在时 info 如实列出可用能力，不退回另一份文件存储。接收端对原生图片解码及大小限额负责。

文件协议 v1：file-info、file-upload-open/chunk/finish、file-download-open/chunk、file-close。每块 64 KiB，最多 8 个并发句柄，60 秒无活动失效；声明精确字节数，输入使用 Native 流式背压，不整体聚合文件。票据绑定可信连接及捕获的账号／provider／写入者检查；断线或撤销中止未完成数据流，不在另一连接自动续传。Native 已开始提交的不可变对象可能保留在内容寻址存储中，但不会向已撤销客户端返回可用回执或执行消息。下载必须完整迭代到结束，Native 在 EOF 的完整性错误仍是失败；调用方应在成功后才提交本地临时文件。

SDK upload 接受 `{ sessionId, kind, name, mediaType, bytes, source }`，source 为 Uint8Array 或字节块的 AsyncIterable（例如 Blob.stream()），kind 默认 file；图片选择 image 并提供 mediaType。成功返回原 `{ receiptId, file/image, sessionId }`。之后 send 的 content 支持 text 与 `{ type: 'file', receiptId }`，文件和图片回执都经 Native 原 admission 进入正确 Session。不能用客户端提供的 attachment 引用冒充回执；会话分段变更导致回执不匹配时应明确重新上传，不重新派发旧请求。原 text 字段与桌面输入保留。

Native 在途上传作为 file-upload 资源参与既有排空；排空不再接纳新上传，已有 chunk／finish／close 可以完成或取消。Mode handover 等到存储操作实际结束，不能只等上传 RPC 返回。远端图片／文件读取只使用原 attachments 的验证接口，不提供客户端指定的 Host 任意路径读取。

传输认证中新增可协商 orderedRequestIds：双方支持时以严格递增安全整数拒绝重复／跳号，回放状态为常量大小，正常长连接不受旧版累计 4096 ID 的预算限制。旧 SDK 未声明能力或旧 Host 未确认时仍沿用旧随机 ID／4096 预算。E2EE v2、密钥与授权持久格式不变，不自动重试业务操作。

离线 backupTeamService 新建 manifest v2，包含 team、Native sessions 及 dshHome/attachments 的原始对象和别名；缓存、runtime 进程和额外账号凭据不在新增范围内。使用既有单写入者锁、双重清单校验、私有目录及原子发布。verifyTeamBackup 保持读取 v1，v1 的路径范围不扩张，也不修改旧文件；未知版本拒绝。旧版校验器不能读 v2，恢复／回退流程需选择匹配版本，不能删除附件改版本号。完整恢复 UI 继续按 P7 验收。
