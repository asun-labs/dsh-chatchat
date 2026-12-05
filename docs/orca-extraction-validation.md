# Orca 模块独立提取验证报告

日期：2026-12-04

范围：第 1–8 节保留 2026-12-04 的首轮历史结论；后续增量见第 9 节。首轮为开发方案 P0 中的模块提取验证；不包含完整现有功能/数据基线，不代表整个 P0 或源码整合已经完成。

固定源码：stablyai/orca @ aaec2627345edf09d6b53cc429183264a43d78b9。

## 1. 结论

**Orca 有可实际复用的独立模块，方案可以继续推进。建议按进程基础、Pi 协议、终端分层、远程客户端逐项接入。**

| 模块 | 首轮结论 | 已取得的证据 | 接入时仍要做的工作 |
| --- | --- | --- | --- |
| 进程管理 | 可提取，优先接入 | 原始代码单独构建；参数、输出界限、错误、超时、取消和子孙进程清理通过 | 整理公开导出、全局注册与平台策略，保留来源和原测试 |
| Pi | 协议与轮次模块可提取；完整适配器需拆分依赖 | 原始 JSONL 传输、轮次、启动参数代码在假进程中工作 | 替换工具、存储、账号、监督进程和日志接口，接回 ChatChat 会话与事件 |
| 终端 | 原生桥接和仿真器可提取；完整宿主仍需适配 | Windows Rust 编译/测试、真实 ConPTY 输入/尺寸/进程查询及快照测试通过；TerminalHost 单独构建通过 | 接入独立 Daemon、资源发现、所有权和恢复；单独验收保活与更新 |
| 远程 | 连接、加密客户端可提取；整套远程服务尚未验证 | 本机 WebSocket 上的加密令牌认证、RPC 往返、错误令牌拒绝与关闭通过 | 适配 ChatChat 协议及身份、验证 v2、服务端、配对撤销与真实远端 |

这里的可提取表示已验证的模块和行为能够独立构建/执行，不表示整个 Orca 产品可以直接变成核心 SDK。

## 2. 方法与环境

- Windows x64；Node 25.6.0；Rust/Cargo 1.97.1。esbuild 目标为 Node 22，但没有在 Node 22/24 或 macOS/Linux 上重跑。
- 下载固定提交的完整树索引，按运行时导入下载源文件。已校验 1,229 个源文件的 Git blob SHA-1，并记录 SHA-256；不是复制完整 Orca 仓库后从相邻源码运行。
- 所有提取模块保持原文件内容，不给上游内部导入塞假实现。额外 npm 依赖明确安装在验证目录内，生产工程的依赖和锁文件没有变化。
- 原始源码、LICENSE、依赖、编译产物及报告都保存在临时目录。测试子进程的用户目录、CLI 配置、缓存和临时路径全部重定向；不继承真实 Provider 凭据。
- 假 Pi 进程只产生受控 JSONL 事件。远程服务只绑定 127.0.0.1，不连接真实远端或官方云，不调用模型。
- 完成首次下载后，以 --offline 重新构建和执行行为探针，结果通过。

实测依赖：

| 依赖 | 版本 |
| --- | --- |
| esbuild | 0.25.12 |
| zod | 4.6.7 |
| ws | 8.18.3 |
| tweetnacl | 1.0.3 |
| proper-lockfile | 4.1.2 |
| smol-toml | 1.9.1 |
| @xterm/headless | 6.1.0-beta.338 |
| @xterm/addon-serialize | 0.15.0-beta.334 |
| @xterm/addon-unicode11 | 0.10.0-beta.334 |
| node-pty | 1.1.0 |

依赖只服务提取验证；这不是批准全部依赖原样进入生产核心，尤其 xterm 的 beta 组合需要固定版本和平台验收。

## 3. 构建结果

下列文件数为 esbuild 解析到的源码数量，包含可能被摇树删除的代码。共享文件不能把各行相加；它也不等于生产接入必须搬走的文件数量。

| 样例入口 | 文件数 | 构建 | 实际执行覆盖 |
| --- | --- | --- | --- |
| process-host/run-process.ts | 21 | passed，CommonJS | 参数、输出、退出、超时、取消、子孙进程 |
| pi/rpc/rpc-turns.ts | 107 | passed，CommonJS | 连续两轮、消息、工具、重试、压缩、取消状态与隔离 |
| pi/rpc/launch/rpc-launch.ts | 333 | passed，CommonJS | 原生 session/职责参数、冲突参数拒绝、完整访问限制 |
| jsonl-rpc/peer.ts | 14 | passed，CommonJS | 假进程传输、分帧与 Unicode 行分隔符 |
| pairing/paired-runtime-connection.ts | 1 | passed，CommonJS | 配对信息转成连接参数 |
| remote-runtime-passthrough-socket.ts | 41 | passed，CommonJS | 加密认证与 RPC、错误令牌、关闭后发送拒绝 |
| paired-e2ee-node-primitives.ts | 3 | passed，CommonJS | loopback 对端密钥与加解密 |
| paired-e2ee-client-handshake.ts | 5 | passed，CommonJS | legacy 帧的独立握手与通道 |
| daemon/emulation/headless-emulator.ts | 38 | passed，CommonJS | 快照恢复、备用屏、尺寸、查询回复隔离 |
| daemon/terminal-host/terminal-host.ts | 466 | passed，CommonJS | 仅构建，未运行完整宿主和后台 Daemon |
| pi/rpc/rpc-session-adapter.ts | 1,180 个触达路径 | blocked，受控边界审查 | 没有执行完整适配器 |

### 3.1 完整 Pi 适配器的耦合

完整适配器以 1,000 个源文件解析预算审查；触发预算后，已排队依赖使触达路径达到 1,180 个，部分没有下载或构建。审查同时发现工具 OAuth/MCP SDK、JSONC、PTY、账号配置、CLI 安装管理、历史和 Daemon 等依赖。

这是本次验证边界，不是“Pi 适配器无法复用”的证明，也不是完整依赖闭包已经找全。无需为完成提取试验安装全部 Orca 子系统；应把已经验证的小模块接入自己的端口，再提取需要的适配器逻辑。

建议切分点：

1. JSONL 传输、轮次/重试/压缩和事件转换保持独立。
2. 启动参数生成保留协议规则，安装发现和程序位置改为显式输入；将常量与大型宿主模块拆开，缩小启动模块的依赖闭包。
3. 账号/会话路径、工具扩展、日志、持久化和进程监督通过 ChatChat 端口提供。
4. 维持 Pi 的真实能力声明，暂不提供其后端不能保证的逐项审批。

### 3.2 ESM 与 CommonJS 的实际限制

最初直接生成 ESM 时，部分构建能通过，但执行失败：Pi 启动和远程客户端的依赖使用 __dirname；xterm 的 CommonJS 模块不能按当前方式作为 ESM 命名导出加载。

将同样的未改动源文件按 CommonJS 构建后，对应行为检查通过。因此可先提供受控 CommonJS 内部适配层，再由 ESM core 导入；或者在提取时显式整理路径解析与第三方模块互操作。不能宣称源文件直接复制到 ESM core 即可运行。

探针开发中也修正了两处夹具字段假设：终端快照字段为 snapshotAnsi，认证拒绝码位于 error.code；这些是探针问题，不作为上游缺陷。

## 4. 行为结果

最终离线轮次 **13 组行为检查全部 passed**：

| 检查 | 观察到的行为 |
| --- | --- |
| 环境隔离 | 无真实 Provider 凭据，HOME 和 CLI 路径进入样例目录 |
| 参数/字符/输出 | 空格、引号、反斜杠、中文与 emoji 正确传递；stdout/stderr 分离 |
| 退出与启动错误 | 非零退出保留为结果，程序不存在返回错误 |
| 有界输出 | 超量输出被限制并标记截断 |
| 超时/取消 | 自有长运行 Node 进程结束，区分超时与主动取消 |
| 进程树取消 | 实际启动子进程及孙进程，取消后孙进程不再存活 |
| Pi 连续对话和传输 | 上游传输加轮次模块运行两轮；7 字节碎片、中文、emoji、U+2028/U+2029 不误分行；工具事件保留 |
| Pi 稳定完成 | agent_end、自动重试和压缩不提前结束；稳定结束并确认空闲后交付 |
| Pi 隔离和取消状态 | 两个独立假进程分别维护运行，取消一方不使另一方完成 |
| Pi 启动约束 | RPC、session 和指令参数正确；冲突参数和非完整访问模式被拒绝 |
| 终端仿真 | 快照回放一致、备用屏切换、尺寸变化和查询回复隔离正常 |
| Windows 原生 PTY | 中文/emoji 输入、调整尺寸、查询相同进程成功；桥接 EOF 后子进程退出 |
| 远程客户端 | 自有 loopback WebSocket 完成加密令牌认证与 RPC；错误令牌拒绝；关闭后不能继续发送 |

Pi 的取消检查验证轮次取消结果与上下文隔离，没有验证完整 Pi 适配器向真实 CLI 发出 abort；session 检查验证参数规则，没有验证真实 Pi 的模型与原生历史恢复。

远程样例使用原始客户端、加密原语和通道，配套一个最小测试服务端；服务端的令牌比对由夹具实现，不等同完整 Orca 服务端的认证、设备撤销和授权都已验收。

## 5. Windows 原生终端结果

执行原生源码的 cargo test --locked：**5 个单元测试和 2 个集成测试 passed**。

- Windows 环境块、PATHEXT 和命令行转义测试通过。
- 二进制协议往返、超长及截断拒绝测试通过。
- 版本/ping、快速创建取消与后续正常创建通过。
- 额外 Node 探针连接真实生成的 orca-terminal-host.exe，验证中文输入、尺寸、进程身份和 EOF 清理。

这还确认了文档与代码层次的边界：当前原生程序是 pty-bridge-v1 进程桥接。它的输入流关闭后会清理所管理的进程，**本身没有提供脱离控制进程的持久 Daemon**。后台保活需要外层 Daemon 持有该桥接；控制服务/界面退出、外层服务升级与原进程重接，仍需单独测试。

屏幕快照恢复和原进程保活是两个不同结果，本报告没有将前者当作后者。

## 6. 对开发方案的具体影响

1. P1 可以开始定义宿主、存储、工具和执行监督端口，接口依据本轮发现的真实耦合制定。
2. P3 的 Pi 先复用 JSONL + 轮次 + 启动规则，接现有 ChatChat 会话和工具；避免一开始搬走整个适配器依赖树。
3. P4 优先使用已验证的进程包、原生 PTY 桥接和仿真器。TerminalHost 已通过独立构建，接着拆除宿主资源/安装路径与进程策略耦合，再验证完整 Daemon。
4. P5 可复用远程客户端与加密通道，服务端和身份端口独立适配；不依赖 Orca 官方账号/云作为前提。v2、撤销、多客户端和真实网络另行验收。
5. 多引擎 Bot 仍先于完整终端和远程交付。Codex/Claude 现有驱动保持可用，后续逐个做行为对照，不能用本轮 Pi 结果代表全部引擎通过。

## 7. 复现与证据位置

可审阅工具：[验证器](../scripts/orca-p0/verify.mjs)、[行为探针](../scripts/orca-p0/probes.mjs)、[假 Pi 进程](../scripts/orca-p0/fake-pi.mjs)、[原生终端探针](../scripts/orca-p0/native-probe.mjs)。完整准备和运行方式见[验证说明](../scripts/orca-p0/README.md)。

本机临时验证目录：

```text
%TEMP%/chatchat-orca-p0-06b9c37a04c1477b924bfc129e91fe35
```

其中 report.json 记录逐项构建、行为结果、历史探针轮次、依赖版本和源文件哈希；tools/artifacts/*.meta.json 记录构建输入；source/LICENSE 保留上游许可。临时目录可能被系统清理，长期依据为本报告、固定提交和可重跑脚本。

最终执行的核心命令：

```powershell
node scripts/orca-p0/verify.mjs --workdir %TEMP%/chatchat-orca-p0-06b9c37a04c1477b924bfc129e91fe35 --offline --only process,pi-turns,pi-launch,jsonl-peer,remote-connection,remote-socket,remote-primitives,remote-handshake,terminal-emulator,terminal-host --probes
```

原生测试使用显式 manifest、临时 CARGO_HOME 和 CARGO_TARGET_DIR 执行，未在生产工程安装或替换依赖。验证源码和产物没有进入插件包。

## 8. 尚未验收

| 项目 | 状态与原因 |
| --- | --- |
| 完整 Pi 适配器独立闭包 | blocked：受控预算及未安装的应用级依赖；需先拆边界 |
| 完整 TerminalHost / Daemon 运行 | not run：目前只有独立构建及底层桥接/仿真器实测 |
| 控制服务升级/退出后的原进程重接 | not run：桥接 EOF 清理已验证，持久服务链尚未接入 |
| 远程 v2、完整服务端与授权撤销 | not run：本轮为 legacy 客户端和最小 loopback 对端 |
| SSH/AA、跨机器及手机真机 | not run：未连接真实设备或远程机器 |
| 真实 Pi/Codex/Claude 模型与工具 | not run：没有调用真实模型或使用真实账号 |
| 完整 Orca TypeScript/Vitest 测试 | not run：仅运行选定模块构建、行为探针和 Rust 测试 |
| 组合产物中的进程包单例/策略注册 | not run：本轮入口分别构建；生产整合必须统一模块实例与全局策略 |
| Node 22/24、macOS/Linux | not run：本轮只在现有 Windows/Node 25 环境执行 |
| 现有插件全量构建/回归/发布包 | not run：生产入口与依赖未修改，未进行功能整合 |
| P0 现有功能与数据迁移基线 | 尚未完成：与本轮模块验证分开跟踪 |

所有“passed”只覆盖表中观察到的行为，不扩大为真实模型、完整产品或其他平台的支持承诺。


## 9. 2026-12-05 增量：v2 双端独立提取与 ChatChat 端口

固定提交未变。验证器新增 remote-v2-client 和 remote-v2-server 入口，原始依赖闭包分别为 3／9 份源文件，独立 CommonJS 构建通过；客户端仅外置 tweetnacl，服务端仅外置 Node crypto／tweetnacl。不是搬运 Orca 应用、登录或云服务。

Core 0.1.25 已将双端 Session 与 Node 原语的 10 份新增原文件纳入来源清单（共 102 份），逐个校验 Git blob 和 SHA-256，保留原许可。公开可选 chatchat/remote Node SDK；DSH 0.1.38 显式启动端口转接原 Bot handler。Core 93 项及真实 Native 2 项、DSH 161 项集成和 1898 项旧行为检查通过；另补 auth-boundary 12 项／remote-host 5 项回归，非一次全量运行。实际 Electron Node 24 从最终独立包完成加密 RPC。安装 DSH 后团队与 16 份 Native 历史不变。具体失败复现、最终包摘要、命令日志与 GUI 证据见[基线第 34 节](chatchat-baseline.md#34-显式远程-v2-端口接入现有-botcore-0125dsh-0138)。

本机 loopback 已验证 v2 固定公钥、错误令牌／密文重放／明文和 legacy 拒绝、两设备并发原审批、异步设备撤销、过期断开及插件卸载。实际协商 xsalsa20-poly1305，未验收 AES。Host 仍负责授权数据和业务；disconnectDevice 只是断开已连接设备，撤销凭据必须先由 Host 完成。没有默认开启监听。

第 8 节的 not run 是首轮历史记录。当前仍未完成完整配对与设备管理产品、持久密钥／授权、长期终端断线清理、全部资源与变更审查、快照／游标 SDK、AA／SSH、真实网络／手机／跨平台。完整 Orca 测试与真实模型未运行，不能把本增量称为完整远程交付。


2026-12-05 后续产品接线：Core 0.1.27／DSH 0.1.40 已以 Host 凭据端口接通持久设备授权和独立 DSH 设置页，真实 Native 及隔离 GUI 已验证创建／撤销、重启重连和排空期间撤销；不依赖 Orca 官方服务。新增部分是 ChatChat 的 Host 适配，不冒称为完整 Orca 配对产品原样提取。范围、修复、最终摘要和未验收项见[基线第 36 节](chatchat-baseline.md#36-持久设备授权与-dsh-配对设置core-0127dsh-0140)。


后续状态同步验证见拆分基线第 37 节（Core 0.1.28／DSH 0.1.41）：在已采用的 Orca v2 加密和有界 JSON 基础上，ChatChat 以原生状态／feed 实现分页和游标，没有引入 Orca 云或第二套业务。Core 两处 110 项、Native 各 3 项、DSH 两处 176 项与最终安装 Native 同步路径通过。有限在途尾部、首次桌面超时未定位、手机／文件／真实网络未完成的边界均保留，不将该局部验证扩大为完整 P5 通过。


第 38 节继续验证 Core 0.1.29／DSH 0.1.42 的文件与长连接边界：复用既有 Orca v2 传输，并通过 Native FileUploads／attachments 处理字节、图片和 Session 回执。Core 两处 123 项、Native 各 3 项、DSH 两处 181 项通过；最终安装包的 Native 文件／图片／备份／交接也实际运行。没有引入 Orca 文件库或云服务，有序 ID 仅为已加密 RPC 的可协商能力，旧客户端／旧 Host 兼容另有回归。完整 P5、手机和真实网络仍未完成。
