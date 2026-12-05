# ChatChat 拆分基线与当前边界

日期：2026-12-04。基线提交：b55e07e89323701769dead436e1a5d71e4b855be，插件 0.1.18，DSH SDK 0.2.2-rc.3。

推进方式：ponytail 5.3.3，默认 full。先复用并移动现有实现，保留旧入口、校验和错误处理；不预建空端口，不增加未要求的功能。阶段总范围仍见[开发方案](chatchat-development-plan.md)。

## 1. 改动前验证

| 命令 | 观察结果 |
| --- | --- |
| npm run build | passed |
| npm test | 1889 passed，0 failed，4 skipped；另有 18 个历史套件按现有清单排除 |
| npm run test:integration | 首次 91 passed、2 failed、1 skipped，失败发生于浏览器启动；修复测试环境后 97 passed、0 failed、0 skipped |
| npm run test:package | 6 passed，0 failed |

浏览器问题：部分用例硬编码系统 Chrome 或忽略其他测试已支持的 SEAL_TEST_CHROMIUM；另一个用例缺少默认 Playwright 浏览器。将这些调用统一到已有测试环境模块的 chromiumLaunchOptions，使用已安装的独立 Chromium 1223；临时浏览器配置不读取真实用户资料。没有新增跳过或扩大历史排除项。提取后的第一次集成回归复现了另一个硬编码 Chrome 的启动问题，修复的是同一测试环境边界。

测试的 HOME、USERPROFILE、APPDATA、XDG、DSH、Claude、Codex、Pi 配置指向临时目录；浏览器程序为只读安装文件。没有调用真实模型、使用真实 Provider 配置或覆盖用户数据。

## 2. 功能与验证入口

| 必须保留的能力 | 基线入口（后续提取见第 4 节） | 基线覆盖 |
| --- | --- | --- |
| Bot 创建、头像、名称、角色、设置 | Host roster、客户端创建与详情 | create-bot、avatar、bot-settings、bot-details、rename |
| 隐藏、删除和私有性 | Host roster、privacy、store | bot-mark、kept-private、privacy、own-keys |
| 原生输入、引用、命令、文件和对话 | DSH 会话与 Client 挂载 | mentions、at-menu、files、history-deliveries、conversation-layout |
| 群聊、管理员、成员与会话隔离 | Host groups、group-log、roster | groups、group-work、room-races、group-status |
| 委派、等待、取消和结果回传 | Host handoffs、requests、turns | handoff-results、handoff-abandon、follow-through、request-id |
| 重启、迟到事件、会话切换 | Host resume、parts、delivery | app-ready、rounds、switch-keeps-input、session-identity |
| 记忆、目标、上下文整理 | Host memory、goals、parts | memory、memory-history、group-goal、steward |
| 模型、权限、审批和工具作用域 | Host models、permissions、approvals、tools | models、permissions、approval-notices、scoped-tools-creation |
| Codex、Claude、ACP 及自定义 CLI | LocalAgentAdapter 和通用驱动 | local-agents、local-agents-discover、run-mode、local-agent-lifecycle |
| 导航、侧栏、返回、布局与主题 | Client、DSH/Seal 集成 | standalone-shell、embedded-shell、session-sidebar、sidebar-groups |
| 认证、账号切换与失效请求 | Host identity boundary、集成服务 | identity、auth-boundary、account-sign-out |
| 安装、包内容、启停与重载 | bundle patch、打包与原生插件管理 | package、release-package、client-loader-config |
| 语音、浏览器、连接器、IM 与 Office | 现有可选模块或宿主服务 | speech、voice、browser、capabilities、im-*、office；历史排除与平台条件仍需另列 |

上表是既有测试映射，不把夹具通过当成真实模型、真实设备或全部可选服务通过。排除清单保留在 [profile-exclusions.json](../test/profile-exclusions.json)，本轮未修改；不能把被排除套件计入通过数量。

## 3. 数据归属与不可变约束

| 数据 | 当前所有者与位置 | 拆分约束 |
| --- | --- | --- |
| 团队、Bot、群、任务、配置、CLI 会话映射 | ChatChat home/state.json；store 的版本、锁和原子保存 | 先保留格式与目录；单写入者、身份失效检查不删除 |
| 运行中工作与待恢复消息 | home/inflight.json、state 中的工作与投递记录 | 不把重连当重跑，不丢已入队/已完成结果 |
| 完整交接结果 | home/handoff-results | 保留结果文件与父子工作关系 |
| 群聊完整消息 | home/group-logs/*.jsonl | 不以 state 中的摘要替代完整历史 |
| 团队、群、私有 Bot 记忆 | home/memory 下分域文件与 journal | 保留隐私边界、日志和已审阅位置 |
| 用户凭据 | home/secrets.json 与宿主/CLI 各自配置 | 保持受保护的原有边界，不搬进测试或普通日志 |
| 原生会话、工作区及模型配置 | DSH/CLI 自己的存储，由映射关联 | 适配器负责访问，核心不擅自复制或改写宿主历史 |
| 浏览器偏好与旧标识 | Client storage、surface、frame-layout 等 | 保留旧键和 seal-dot 协议兼容，不借品牌调整清空设置 |

以上位置依据现有源码梳理，没有读取真实团队状态或真实凭据。

## 4. 首批提取与剩余工作

首批只把九个不含 DSH SDK 的实现移入 src/core：常量、文本、引擎注册、CLI 发现/启动、JSON-RPC、Loopback MCP、ACP、Codex、Claude。现有 Host 文件作为同一实现的兼容导出，保持模块实例一致。没有新依赖、状态字段、入口菜单或默认行为变更。

随后将现有本地 CLI 生命周期提取为核心工厂，由 DSH 薄入口绑定原生 LlmAdapter 基类和 LlmError 错误类型。会话映射、工具桥接、恢复、取消和审批逻辑继续使用原实现；没有加入通用接口框架或多份调度。DSH 的原生 prepareCall、图片目标等继承行为仍保留。

新增 [core-boundary.test.mjs](../tests/core-boundary.test.mjs)：检查旧入口与核心入口导出及实例相同；校验 DSH 原生继承与错误；将核心构建到无 DSH、无 npm 运行依赖的临时目录，通过核心控制器实际驱动假 ACP 子进程，验证两个会话不串线。三项均已通过。

本地 Agent 定向回归：86 passed、0 failed、1 skipped（既有条件跳过）。首批九个移动文件另逐一与基线比较，内容不变。

后续提取状态存储、文件替换、数据锁、请求身份作用域和委派。DSH 适配器仅提供实际用到的生命周期、会话归档/恢复和身份读取回调，核心不再读取 ctx；state.json 版本和写入流程保持原样。状态/锁/委派/认证定向检查 64 passed、0 failed，独立核心样例也已验证保存后重新打开同一状态。

CLI 生命周期与随后状态/委派这两批均分别完成完整回归：build passed；继承测试为 1889 passed、0 failed、4 skipped；集成与包检查 100 passed、0 failed、0 skipped。状态这一批另执行 pack:release，预编译包成功生成。历史排除项未修改。

群聊这一批将原有调度、回合、群消息和成员会话逻辑移入 src/core/groups.js；共享 @ 提及规则与 IM 来源元数据保持原实现、旧入口重导出。DSH 入口仅绑定实际用到的消息/工具构造、会话归档/刷盘、生命周期与流拦截回调。没有增加第二套调度器或改变群的持久化格式。

无 DSH 的独立核心样例进一步验证：两个成员复用各自会话、顺序回答，后一成员看到前者结果；群回合结束后无残留等待；群中继合成工具调用，不调用模型。核心边界三项通过，群/回合/工作/状态/竞态/目标/@规则定向检查 179 passed、0 failed、0 skipped。

群聊这一批完整回归：build passed；继承测试 1889 passed、0 failed、4 skipped；集成/包检查 100 passed、0 failed、0 skipped；pack:release passed。产物 SHA-256 为 5f249df82a5c978e2b12e6a8d1e098046bc5f6d653c392f0205184f6c72b9240（294 文件，5756120 字节）。日志位于 groups-home 下。

本批继续提取团队创建/修改/删除、启动恢复和群目标到 src/core/roster.js、resume.js、goals.js。DSH 适配器保留原生会话、标准预设选择、工作区初始化、品牌迁移、会话事件与历史读取的绑定；原有校验、竞态检查、删除失败收尾、消息恢复与目标验收规则没有重写。

核心样例移入 test/fixtures/core-boundary.mjs，再复制到没有 DSH/npm 运行依赖的临时目录执行。除原有 CLI/群回合检查外，新增验证：独立团队创建与头像/名称校验；隐藏 Bot 仍能建群、删除后成员关系及状态正确保留；已接收或仍在原生 inbox 的消息不重复投递；群目标仅管理员/主 Bot 可修改且未验收阶段不能完成。恢复测试用 Node 的模拟计时器推进，不调用真实模型。含群记录的状态需先安装团队模块再 load，与现有宿主组装顺序一致。

核心边界三项通过；团队、创建、更新、群竞态、运行模式、启动、工作恢复与品牌迁移定向检查 163 passed、0 failed、0 skipped。随后重新执行完整检查：build passed；继承全量测试 1889 passed、0 failed、4 skipped；集成/包检查 100 passed、0 failed、0 skipped；pack:release passed。产物 SHA-256 b3906147c554b82b45857bf04c60881d3ee5fdbc64451a10949ec32e735c7078（297 文件，5756678 字节）。日志位于 team-home 下。

记忆这一批将现有主模块、审阅、整理与五个纯辅助模块移入 src/core，保持 MEMORY.md、topic、pending.json、journal、reviewed.json、摘要和快照的原格式与位置。旧 Host 入口保持导出，DSH 只绑定实际用到的提示词挂载、生命周期/状态事件、工具/消息/错误构造及模型流。条目解析、检索排序、待完成写入记录和请求文案逐一与基线比较，内容未改；主模块仅更换导入与宿主调用边界。没有新增持久化字段或依赖。

独立核心夹具新增记忆检查：读取手写旧文件、会话提示词冻结/更新、私有 Bot 独立日志、群事实不进入私聊、团队写入与敏感信息拒绝、pending 写入重放、损坏 pending 阻断后续修改以及模型调用的会话标记。夹具不加载 DSH/npm 运行依赖，不访问真实模型。记忆/历史/中断恢复/核心边界定向检查 143 passed、0 failed、0 skipped；包含原有审阅、整理与模型预算重试用例。本批最终完整回归：build passed；继承测试 1889 passed、0 failed、4 skipped；集成/包检查 100 passed、0 failed、0 skipped；pack:release passed。产物 SHA-256 e2b66fcef9d39997759d4d61d35ad367a1b9e8bec671426d88064a765dae5227（305 文件，5757833 字节）。本批日志位于临时 chatchat-memory-check-f451a63e7a63411e9f6cc44f03ef3d18：focus.log 和 verified-home 下各命令日志；最终全量结果以 *-normalized.log 为准。 首次全量命令将隔离 HOME 设为正斜杠 Windows 路径，造成 avatar/work-dir 的三项路径断言失败（1886 passed、3 failed、4 skipped）；改用 Resolve-Path 返回的本机路径后，原 avatar/work-dir 两套件 62 passed、0 failed、1 skipped。只修正测试调用环境，未改动这些产品模块或断言。

消息链这一批继续提取 group-log、requests、delivery 与 turns。请求身份、指纹、持久回执、并发去重和不确定结果规则原样移动；群记录仍合并旧的近期消息与 JSONL，保留文件名、顺序、搜索和只读锁规则；消息仍先进入原生会话并刷盘，再记录已交付交换。模板准备、长消息文件、完整结果读取、回合等待/取消/迟到处理和运行中任务接管继续走原实现，没有第二套调度或新的状态字段。

DSH 适配器只绑定实际会话事件、解析/刷盘、附件读写、活跃 Agent 查询和子工作中断；Cordis carrier 的父会话解析留在适配器，core 收到明确父会话 id。原生 prompt 拒绝原因补丁也完整留在 DSH，逐字对比确认错误身份、敏感信息清洗与卸载恢复代码未改；链接与定时消息格式化通过现有实现回调传入。

独立核心夹具新增两组场景：并发请求只送一次、重启回执重放/未知结果拒绝重送、群会话 steer 不混入私聊交换、模板初始化、原生刷盘失败不误报交付、Unicode 分块附件完整往返、无附件服务的既有回退、旧群历史与截断尾行读取、只读锁；以及子工作每次运行独立标识、取消结果标注、重载后接管活跃工作、停止子工作不误伤用户 fork、迟到启动事件不恢复已停止等待。无 DSH/npm 运行依赖的 bundle 检查通过，测试不读取真实用户配置或调用真实模型。

消息/请求/群工作/记忆/核心边界定向检查 274 passed、0 failed、0 skipped。随后回合/群状态/委派/工作目录/核心边界检查中 129 passed、1 skipped；额外主动运行的 plugin-reload 历史套件因缺少 @deepseek-ai/dsh-agent-loop-testkit 在导入时 failed（环境 blocked），没有把该套件计为通过，也未扩大排除清单。它本来就在既有 18 项历史排除中。随后在独立临时 native-harness 安装固定 0.2.2-rc.3 的 SDK/testkit 后，使用显式 DSH_HARNESS 重跑原文件，8 passed、0 failed、0 skipped。七项验证共享宿主服务上的插件重载/工具重挂载，最后一项使用真实 DSH agent loop 与假 LlmAdapter，验证旧任务和重载后新输入的分离；不调用真实模型。没有修改项目依赖、测试内容或排除清单，这 8 项另列，不重复计入继承全量数量。它仍不能证明桌面 HMR 加载器及 GUI 安装没有问题。本批最终完整回归：build passed；继承测试 1889 passed、0 failed、4 skipped；集成/包检查 100 passed、0 failed、0 skipped；pack:release passed。产物 SHA-256 9c1d15b31ca6e7b895a3a21033ff984dd0dd17ba89e3692946c8c9f0a5e1f993（309 文件，5758442 字节）。日志位于临时 chatchat-delivery-check-613faefd32bb41379772e25e5a2d6b5d 的 focus.log、turns-focus.log 与 verified-home。

身份与配置这一批提取 prompt、workspace-ownership、permissions、folders、privacy 与 models。身份文案原样移动：只根据当前 Bot 的名称/职责/指令生成，群成员会话与其私聊共用身份前缀；主 Bot 规则仍只给主 Bot，群中继不冒充参与者。内部工作区归属、历史分段与私有归档会话的收集保留，Bot 使用普通用户工程不使该工程成为私有内部工作区。

权限最新请求胜出、失败回滚、群覆盖与 session-only Auto review 限制原样保留；私有 Bot 的路径/会话护栏、分享审批、归档保护仍沿用既有规则，没有扩大其可防护范围或新增 Computer Use 授权层。工作目录的 DSH/Seal 环境变量与数据根读取留在适配器，通过有限回调提供给核心；工作区、目录选择器、审批和沙箱策略依然由宿主提供。

模型目录、缺 Key 排除、CLI 必须显式选择、独立 Bot pin/effort、原生会话选择、用户默认模型回写恢复、凭据更新解封和 pre-step 路由校验原样保留。DSH 适配器绑定原服务/事件；所有六个实现与 HEAD 逐项比较，差异仅为导入、安装参数及宿主调用替换，没有重写业务算法或更换数据格式。

SDK-free 子进程增加 core-profile/core-models 场景：111 身份与主 Bot 隔离、群前缀一致、他人改名不改变自己的身份前缀、普通工作区归属、旧会话收集、权限更新竞态、群权限继承、工作目录护栏、私有分享允许/拒绝/不可询问、子会话与删除后归档保护；以及不隐式选 CLI/无 Key 模型、Bot pin/effort 不影响其他 Bot、会话选择不污染用户默认、变更路由拒绝旧请求、退出登录不误判修复。夹具没有 SDK/npm 运行依赖、真实账户配置或模型调用。

prompt/permissions/privacy/models/session-model/session-identity/run-mode/work-dir 与核心边界定向检查 170 passed、0 failed、1 skipped。本批 build passed；用先前临时固定 SDK/testkit 再跑原生重载文件，8 passed、0 failed、0 skipped。最终完整回归：npm test 为 1889 passed、0 failed、4 skipped；npm run test:integration 为 100 passed、0 failed、0 skipped；npm run pack:release passed。产物 SHA-256 5a5fc669fc950d1bdade1c79a33d90487fbcb3ca73dd64bcd3b2acb71ac1bcb3（315 文件，5759170 字节）。本批日志位于临时 chatchat-profile-check-d2145c611bc246eba58efb8da8311edb：focus.log 与 verified-home 下 build/test/test-integration/plugin-reload/pack-release 日志。

工具与分段这一批提取 tools、parts，以及原样移动的 avatar、links、steward、conversation-parts、shared/history-deliveries、shared/group-replies。团队工具定义、按归属注册/撤销、晚到工具补挂、原生工具屏蔽和普通会话不受影响的规则保持；DSH 适配器提供原生工具构造、作用域注册、schema/guard、事件与 goals 服务绑定。会话 checkpoint、上下文检查、handoff、重试/恢复、输入转交、历史分页和旧分段切换也保持原控制流，仅把 SDK 的模型、会话、计量、压缩后端、工作目录、日志/生命周期和投影入口换成已有语义的回调。没有重写新的会话管理或卡片实现。

六个辅助文件与 HEAD 逐一规范化比较，内容不变；tools/parts 的完整差异逐行检查，仅为导入及宿主边界调用。卡片继续使用已声明的 deep-view 0.1.2 的 core 入口。独立测试 bundle 允许的输入仅为 src/core 和 node_modules/deep-view/src/core，输出外部依赖仍只能是 Node 内置模块：复用纯卡片闭包，不加载该库的 DSH 插件或 React 入口，临时子进程不需要 node_modules。当前原始源码仍有这项已存在的 npm 导入，不能把 bundle 通过称作两个独立 npm 工程已验收；P2 打包还须处理该 npm 包整个插件的 SDK peer 元数据及许可证随包保留。

新增无 SDK 的 core-conversation 场景：Bot 专属工具与普通会话隔离、群中继只收 relay、晚到工具补挂、主机原生委派工具过滤、问题卡持久化与完整问题/答案历史、真正的 deep-view 卡片解析、冷的旧分段历史读取及文件 seq/turn/index 不变，以及先 unarchive、再迁移定时任务、最后 archive 的分段切换。新夹具的首次答案文本期望遗漏原有问题上下文，按既有完整格式修正了测试期望，未改生产格式。

核心/历史/fold/steward/工具作用域/归档分段/handoff 预算/问题卡/view/头像/链接定向检查 90 passed、0 failed、0 skipped。本批 build passed，固定临时 SDK/testkit 的重载检查 8 passed、0 failed、0 skipped。最终完整回归：npm test 为 1889 passed、0 failed、4 skipped；npm run test:integration 为 100 passed、0 failed、0 skipped；npm run pack:release passed。产物 SHA-256 b5b5ce827064a9c8107a05a301e5cfc3bce3afcda241dcd37cf20fe8fc421486（323 文件，5759976 字节）。本批日志位于临时 chatchat-parts-check-44ff7d38c41747b39d7491570b1b8865 的 core.log（首个夹具期望失败）、focus.log（修正后通过）与 verified-home 下各检查日志。

上述批次之后继续推进两个工程和客户端边界，最新状态以第 6 节为准；Pi、Runtime/Terminal、远程和最终 DSH 安装仍未验收。

原始日志位于本机临时目录 chatchat-baseline-086a1355b78e4a26b6179a270ee072ef；其中 post-* 为首批提取后的检查。临时目录可能被系统清理，应以实际命令结果及后续阶段记录为依据。

## 5. DSH 阶段安装检查

使用本机 DSH NEXT 2.0.24-next（Electron 44.7.0、Node 24.21.0、DSH 0.2.2-rc.5），通过原生插件管理器安装本地预编译包。DSH_DESKTOP_NEXT_HOME、HOME、USERPROFILE、APPDATA 与 LOCALAPPDATA 全部指向本轮临时 dsh-gui 目录，没有加载日常 Profile 或配置真实模型。用户明确允许前台测试。

这一轮安装包对应状态/委派提取完成时的源码，尚不含随后群聊提取。包为 dsh-chatchat-0.1.18.tgz，SHA-256 b62e1876e0a899e6894d72f63c61b0d1186bb7b6720bc44cb899db042fce3c61。

| 检查 | 观察结果 |
| --- | --- |
| 从本地 tgz 安装 | passed；管理器显示已安装 0.1.18，pnpm 成功退出 |
| 启用插件 | passed；ChatChat 接管侧栏，宿主日志 182 active、0 failed |
| 新建 Bot、选择头像与职责说明 | passed；创建“边界验收 Bot”，展示自己的无模型提示与设置页 |
| 新建两成员群与详情 | passed；显示 DSH Bot 管理员及测试 Bot；无模型时明确报错，无真实模型调用 |
| 状态落盘 | passed；临时 state.json 为 version 1，保存两个 Bot 的头像、群成员及管理员映射 |
| 右键菜单 | 菜单展示 passed；菜单项点击结果未确认，不能计为通过 |
| 输入、/ 候选与键盘操作 | blocked；自动化输入报告 text_delivery_stalled，未能完成，未据此更改产品代码 |
| 重启恢复、真实模型、最终群聊提取包安装 | not run；本轮安装检查不能代替这些验收 |

准备阶段曾因临时 AppData 目录不存在而启动失败，创建隔离目录后启动成功；安装源一次连接超时后自动重试成功。上述属于环境观察，不能当作插件缺陷修复。截图与安装日志位于本轮临时目录 dsh-gui，未提交生成产物。

随后通过管理器移除旧测试包，并从不同文件名重新安装群聊提取包（5f249df8…），避免相同 file: 地址被安装缓存复用。安装成功，已安装 src/core/groups.js 的 SHA-256 与源码相同（9138c80d6f04528854952939a0c0a8733f5d5df02bcc6406eba07d5a3ada553e）。但热启用失败，错误为 iconv_lite_1.default.getCodec is not a function；宿主栈包含 dsh-hmr 和 CommonJS 循环依赖警告。新包的 GUI 启用验收因此记为 failed，不能复用上一次通过结果。

另一次冷启动对照借用了原测试安装的依赖目录，因 DSH 的 SDK 解析边界无法找到 @deepseek-ai/dsh-scope 而失败；这个对照环境无效，不据此修改生产代码或判定独立安装失败。两种错误的最终原因仍待有效冷启动核实。自动化无法激活原生重启菜单，键盘输入报告 stalled；已请用户手动重启原始测试实例。先前 Bot/群数据仍在临时目录，重载后显示尚未验收。

团队/恢复/群目标这一批的新包 b3906147…尚未安装到 GUI 测试实例，不能把前述旧包截图当作本批的安装证据。阶段目标仍是完整两工程拆分与后续多引擎等交付；本记录中的绿色检查只证明已执行的边界和回归检查。

记忆提取包 e2b66fce…尚未安装到 DSH GUI 测试实例。原测试日志仍停留在前述热启用错误，未见新的有效重启证据。当前仅能确认本批独立核心、DSH 夹具、浏览器集成与预编译打包检查通过；没有用旧 GUI 结果替代新包验收，也未调用真实模型。

消息交付/回合包 9c1d15b3…尚未安装到 DSH GUI 测试实例。查询原测试日志仍未见新的有效冷启动/启用证据；前述图形界面限制继续成立。额外原生循环环境位于本批独立临时 native-harness，固定 SDK 与 testkit 0.2.2-rc.3；通过公开 registry 安装 231 个依赖包并禁用安装脚本，用户/全局 npm 配置也指向临时空配置。安装日志 install.log、测试日志 plugin-reload.log、固定结果 package-lock.json 均只在该临时目录。实际执行 node --import ./test/harness-resolve.mjs --test --test-timeout=30000 test/plugin-reload.test.js，8 passed、0 failed、0 skipped；HOME、DSH、APPDATA 和各 CLI 配置都保持隔离。生产包和项目清单未因此改变。

身份/模型/权限提取包 5a5fc669…尚未安装到 DSH GUI 测试实例；原隔离窗口的日志仍止于此前热启用失败，未见有效冷启动证据。当前绿色结果覆盖独立核心、DSH 原生循环夹具、浏览器集成及构建打包，不代表真实模型或桌面安装通过。两个独立工程与后续多引擎/运行时/远程阶段仍在完整目标内。

团队工具/会话分段提取包 b5b5ce82…尚未安装到 DSH GUI 测试实例；当前绿色检查不能替代有效冷启动、桌面启用或真实模型验收。完整两工程拆分、客户端边界、多引擎、运行时与远程阶段继续保留在目标内，未以本轮提取或独立 bundle 代替它们。

## 6. 独立核心工程与固定产物接入

核心源码现位于独立目录 ../chatchat，版本 0.1.0；未初始化 Git、创建远程仓库、提交或发布。原 src/core 的 54 个业务实现及现有确定性夹具迁入该工程，逐文件 SHA-256 来源记录与当前源码一致。原有版权、LICENSE、NOTICE、修改记录和 deep-view/core 许可随产物保留。

本轮先补齐普通 Agent 会话、审批竞争、steer、客户端状态/动作的边界。审批仍保留原生卡片和 Bot 自己的卡片竞态、AbortSignal 与错误传播；steer 仍使用原有即时输入、后台任务与结束通知；客户端仍使用原 RPC、历史分段、目录选择器与诊断回调，没有改写 UI 或创建第二套会话管理。新增 core-control 夹具和无 DOM/React/DSH 的客户端入口检查。本批提取完成时 build、1889 项继承测试（4 项既有 skip）、101 项集成与 8 项额外原生重载测试均通过；该中间包 afb48488…未安装 GUI。

DSH 随后改为使用独立 Core tgz：chatchat.lock.json 固定名称、版本和 SHA-256；core:install 显式接收归档并导入到忽略的 lib/core；构建前检查版本与文件清单。原 src/core 的 54 个文件只保留兼容导出，业务实现不再复制到插件源码。预编译插件包内含核心及其来源/许可，用户安装时无需另行下载 Core，不读取相邻 checkout 或其 node_modules。系统 tar 的用法沿用现有发布产物测试；没有添加新的 npm 运行依赖或用户数据字段。

新增 core-package 测试覆盖缺失、错误版本、文件篡改和错误归档拒绝，错误归档不会覆盖已导入的核心；发布包测试从实际 tgz 导入核心和客户端入口，并检查模块实例一致与来源/许可。已有 Core 边界四项继续通过。首次新检查暴露尚未替换的重复源码，完成兼容导出后通过；另一次仅因 Windows CRLF 的测试正则失败，修正换行兼容，未改业务行为。

| 独立构建与安装检查 | 观察结果 |
| --- | --- |
| Core 在另一非相邻干净目录 npm ci --offline --ignore-scripts | passed；只安装 3 个构建依赖包，无 DSH SDK peers |
| 独立 Core build、npm test、pack:release | passed；3 项产物测试，0 failed、0 skipped；临时无 node_modules 子进程运行全部核心夹具 |
| Core 重建可重复性 | passed；源目录和干净目录 tgz 字节相同，SHA-256 9c3c43d7a6603d351a947d867d1cebf415fc48add69d7d2270ba7afd4ccaa65d，683247 字节、226 文件 |
| 空项目只安装最终 Core tgz | passed；只安装 1 个包、无 SDK，全部核心夹具 exit 0 |
| 适配器在另一非相邻干净目录 npm ci --ignore-scripts | passed；固定锁文件，临时空 npm 配置，公开 registry 安装 328 包 |
| 干净适配器导入 Core、build、集成/包检查、pack:release | passed；103 passed、0 failed、0 skipped；核心通过显式 tgz 输入，未复制 lib/node_modules 或相邻源码 |

构建用的版本、Core 输入和来源元数据固定在源码及锁文件中；Core 目前没有线上下载地址。发布工作流已改为显式接收 HTTPS Core 产物地址并在下载后核验固定 SHA-256，再构建插件。没有执行远程工作流或发布操作，Linux/macOS 和线上下载步骤未实跑。

接入后的第一次完整继承回归为 1888 passed、1 failed、4 skipped，失败是 group-goal 的 stop-room-work 等待 goal.idle 超过其原 3 秒窗口。原测试单独复跑通过；未修改生产逻辑、等待时长或断言。随后同命令完整复跑 1889 passed、0 failed、4 skipped。尚不能排除该计时用例在并发负载下偶发失败，不能把首次失败抹掉或称作已定位修复。

本批日志位于临时 chatchat-package-check-t4u8m73a：test.log / group-goal-focus.log 保留首次失败与单独复跑，final-* 为最后检查；detached-* 为独立适配器，core-* 为独立核心重建与空项目安装。所有模型、HOME、APPDATA、DSH 和 CLI 路径均隔离；依赖下载不代表调用模型。

最新桌面安装仍未验收。再次用原生窗口 ID 选择原隔离 DSH 时，AX 不可用，截图却返回 Codex 界面；没有继续向不可靠的目标发送输入。之前的有效 GUI 启用只覆盖更早的状态/委派包，后续群聊包的 iconv-lite 热启用失败与无效冷启动对照仍按第 5 节记录，不以构建或夹具通过替代桌面验收。完整 P1/P2 验收、可选 UI 边界、Pi、多引擎、Runtime/Terminal、远程及 P7 仍在完整目标内。

最后接入检查：npm run build passed；npm test 为 1889 passed、0 failed、4 既有 skipped，18 项历史排除未改；npm run test:integration 为 103 passed、0 failed、0 skipped；显式临时 SDK/testkit 的 plugin-reload 为 8 passed、0 failed、0 skipped（真实 DSH agent loop 加假 LlmAdapter，无模型调用）；npm run pack:release passed。最后的插件包 SHA-256 3c58a1db61e9d6ed46d723f0559da0f79fd0f6733ab37688e2c5c329d234dc89，6164556 字节、557 文件，与干净非相邻目录生成的插件 tgz 字节一致。git diff --check 通过。上述插件包尚未在实际 DSH 桌面启用验收。

## 7. Pi 1.8.0 驱动与 DSH 路由

Core 升至 0.1.1，新增 PiEngine，DSH 的本地 Agent 分支显式派发到它。创建、头像、模型菜单、设置与原生会话仍使用原组件；Pi 使用 PI 字母徽标。Bot 权限选择仅提供明确支持的 Full access，并在创建/设置说明；原保存值与默认权限不自动改变。不兼容的 Bot 或群权限在启动前拒绝。图片没有接通，模型能力仅声明文本；其他引擎的能力不变。完整混合群协作和群权限 UI 仍未验收。

复用 Orca aaec2627345edf09d6b53cc429183264a43d78b9 的 18 个未改动 TS 源文件：JSONL 传输、有界写入/背压、UTF-8 LF 帧、稳定结束后的状态核查及会话 MCP 扩展。每个文件的 Git blob SHA-1、SHA-256 和 MIT 许可都保留在 Core third-party/orca。Zod 4.6.7 是这些原有协议校验的构建依赖，随包内联并保留 MIT 许可；Core 不新增 npm 运行依赖或 DSH SDK。没有引入 Orca 的完整会话适配器、账号或桌面应用。

ChatChat 的 Pi 会话分别拥有进程、原生 session 文件与随机命名的会话 MCP 服务器；团队工具按当前会话暴露。职责通过启动时的 append-system-prompt 文件及既有上下文传入，不让主 Bot 替代该 CLI。收尾依据 agent_settled 和 get_state，agent_end 不直接结束回合；重试/压缩会使旧的状态观察失效。保留 steer、abort、关闭及已存在的分段/会话管理。公共适配器开始等待异步进程关闭；原 Claude/Codex/ACP 回归继续通过。

新增确定性检查覆盖双 Bot、私聊/群成员独立会话、连续多轮、Unicode 与行/段分隔符、流式与完整消息、重试/压缩、取消后继续、原生会话恢复、CLI 版本/权限/会话丢失、模型探测不关闭已有会话、团队 MCP 工具及结果回传。DSH 检查实际安装原 Host 本地 Agent 模块，捕获真正的 SDK LocalAgentAdapter，用自己的 Pi shim 驱动假子进程，证明调用进入 Pi 路径，没有调用宿主模型代答。

本轮发现并处理的边界：

- 新增拒收重试检查先失败：Pi 在接收输入前拒绝时，旧的通用标记仍把它记为已交付。现只在该拒收分支回退标记，重试同一消息通过；已接收的输入不回退。
- 原生 Pi 在零模型/零消息时报告未来 sessionFile，但磁盘没有文件。现文件存在后才发出可保存的恢复标识；等待者在关闭时也会收尾。无模型原生检查已确认 durableResumeId 为 false。
- 新 Pi 从未使用无前缀旧路由，因此不能把原有 pi-cli 模型供应商迁移为 local-pi-cli。新增保护断言曾在旧的中间产物上失败；重新导入修复后的固定 Core 后通过。
- DSH 路由夹具首次超时，阶段日志定位为夹具复用同一消息 ID 表示不同内容，被既有去重阻止；修正夹具 ID 后通过，未为此改写去重规则。

实际 Pi 1.8.0 通过公开 npm registry 安装到临时 native-pi 目录，130 包、禁用安装脚本；HOME、各 CLI 目录、npm 用户/全局配置均隔离。只执行版本、状态、模型列表与自己的元数据命令，configuredModels 为 0；等待 MCP 异步连接后，实际 Pi 工具列表出现当前会话的团队工具。第一次探针未等待连接导致断言失败，补上等待后通过。没有发送模型任务，没有凭据或额度使用；握手与元数据通过不等于真实模型、原生上下文恢复或完整群聊实测。

| 最后检查 | 结果 |
| --- | --- |
| Core build / npm test / pack:release | passed；5 passed、0 failed、0 skipped，包含独立无 npm/SDK 运行依赖的 Pi 夹具 |
| Core 非相邻干净目录 offline ci / build / test / pack | passed；只安装 4 个构建依赖包，生成与源目录字节相同的 tgz |
| Core 0.1.1 产物 | SHA-256 256c961c5d58e706d8c188dbffd4f1a0527c6c60a5b1704ba91f268f0d786ac4；1071532 字节、253 文件 |
| DSH build | passed |
| DSH npm test | 1889 passed、0 failed、4 既有 skipped；18 项历史排除未改 |
| DSH test:integration | 105 passed、0 failed、0 skipped |
| 额外临时 SDK/testkit plugin-reload | 8 passed、0 failed、0 skipped；实际 agent loop 加假模型，不是桌面 HMR 验收 |
| 干净非相邻适配器 offline ci / Core 导入 / build / 集成 / pack | passed；105 passed、0 failed、0 skipped，源依赖从临时缓存安装 328 包 |

日志位于临时 chatchat-pi-check-345mko40：final-* 为最终检查，detached-adapter-* 为干净适配器；native-smoke-verified.log 与 native-tools-verified.log 为真实 Pi 无模型检查。dsh-integration.log 记录更新 Core 前的旧路由保护失败。使用说明见 [Pi Bot](pi-bots.md)。

最新 DSH 桌面安装仍受第 6 节原生窗口控制问题阻塞，未操作真实用户 Profile，也没有用协议/夹具检查代替桌面结果。P3 的完整混合群协作、图片及能力边界、真实模型，以及 P4–P7 继续保留在原目标中；本批不代表完整阶段完成。

收尾新增两项失败回归后修复：普通 Pi 状态/UI 通知不会让已稳定结束的 get_state 核查失效；实际运行活动才会使其失效。已打开 Pi 会话切换到不支持的权限时，每次调用前重新检查并关闭缓存会话，不依赖首次启动时的权限值。独立 Core 与 DSH 原生路由夹具均覆盖后者。

最终证据以 sealed-* 日志为准：源目录 DSH build / npm test / integration / pack 均 passed，1889 passed、4 既有 skipped；105 集成 passed；额外原生重载 8 passed。独立 Core 最终 5 passed，独立适配器最终 105 passed，两个 tgz 均与各自源目录重建字节一致。最后插件 SHA-256 460b584945e4c1547ffec94f9243a94130a89ef458fd90826855ee62f81cb64c，6558078 字节、586 文件。没有提交生成文件或发布操作。

另核对实际隔离 DSH 的本机入口：127.0.0.1:52148 仍在监听，所属 DSH NEXT 子进程的父进程为原测试实例 67780。在 Chrome 打开其根页面，明确显示“Browser access is disabled”，未进入令牌登录或插件管理器。没有绕过这个开关，测试标签已关闭；原生窗口仍不能可靠控制。因此本轮最新桌面安装仍是 blocked，不能以本机端口存活、SDK 或浏览器夹具通过替代。原手动重启请求尚未获得完成回复；前台测试的已有授权继续有效。

## 8. 四引擎混合群与权限边界

沿用原群聊与设置界面，没有新增团队状态格式或复制另一套会话管理。Core 0.1.2 在修改群成员之前校验有效的群权限覆盖；含 Pi 的群由用户明确选择完整访问，不能直接套用默认值或自动提升权限。普通模型提供商 `pi-cli/model` 不会误判成本地 Pi。旧的不兼容群仍可修改说明或清除覆盖。后端产物回归先复现 Missing expected rejection，再通过修复。

真实 DSH AgentLoop 经宿主原生 LlmAdapter 调用假 Codex app-server、Claude stream-json 和 Pi JSONL 子进程，以及假 DSH 后端。测试覆盖四种 Bot 的原生身份指令、两轮顺序群回复、前序结果传递、私聊/群聊底层会话隔离，以及管理员 @ 分工后的结果回收。首版夹具错误地要求 Codex 每会话一个进程；按现有 app-server 多线程机制改为检查独立 thread，Claude/Pi 仍检查独立进程。

新增混合群测试进一步复现：CLI 自带工具只产生展示活动，没有通知原群调度器，结果完成后不会再次唤醒管理员。修复只把实际工具活动接回已有 workRoomTurn；思考与重试提示不算工具工作，不伪造宿主工具调用。回归现在确认管理员读到结果后再次回复。

| 本批检查 | 结果 |
| --- | --- |
| Core build / npm test / pack:release | passed；5 passed、0 failed、0 skipped；55 个入口，仅 Node 内置外部依赖 |
| Core 干净非相邻目录 ci / build / test / pack | passed；与源码目录字节一致 |
| Core 0.1.2 | SHA-256 38c3bc647642c10b7c1b5dc874500f89175b6ce932acd2b4d00646f86d4324f4；1072349 字节、253 文件 |
| DSH build / npm test / integration / pack | passed；1889 passed、4 既有 skipped；107 集成 passed、0 skipped；18 项历史排除未改 |
| DSH 原生 AgentLoop 重载测试 | passed；8 passed；实际 loop 加假模型，不能代替桌面 HMR |
| 群权限 Chromium 测试 | passed；开关不自动写入、取消无写入、明确选择后保存、普通群与旧覆盖清除 |
| 干净非相邻 DSH 目录 ci / Core 导入 / build / integration / pack | passed；固定锁文件安装 335 包，107 集成 passed，重建插件包字节一致 |
| DSH 插件 0.1.18 | SHA-256 a36e415e03a0c99272386cb382ea274b6c81cf7033b4f87a54ce1f706218ea41；6568384 字节、586 文件 |

为测试使用固定 SDK rc.3 的官方 agent-loop-testkit 开发依赖，新增 7 个锁文件项，原有依赖版本没有变化；发布包不携带该测试依赖。所有检查重定向 HOME、CLI 配置和 npm 配置，未使用真实账号或模型额度。Orca 18 个固定源文件及许可保持原样。

本批生产修改位于 Core 的 local-agents/adapter.js、local-agents/engines.js、permissions.js、roster.js，以及 DSH 客户端 agent-routes.js、group-settings.js、i18n.js 和固定 Core 版本清单。回归入口为 Core 的 core-permissions.mjs / core-boundary.mjs、DSH 的 mixed-group.test.mjs / group-permissions.test.mjs，复用三种现有假 CLI。实际运行命令为两工程的 npm run build、npm test、npm run pack:release，DSH 的 npm run test:integration、显式 Core 导入及原生 plugin-reload 测试；git diff --check passed。

日志目录为临时 chatchat-mixed-check-t9c4dwy2：permissions-before.log、ui-before.log 与 mixed-admin.log 记录失败回归；core-final.log、mixed-after.log、mixed-identity.log、dsh-* 和 native-reload.log 记录通过结果。独立目录首次复制漏了 README，导致仅 README 不同；补齐后 Core 包一致。适配器首次 offline ci 缺少固定 zod 4.6.6 缓存，改用独立 npm 配置从官方 registry 按锁文件安装，版本未变。

再次读取原隔离 DSH 窗口 22086076，仍无可用辅助功能树，截图返回 Codex 画面；没有向错误窗口输入。最新桌面安装继续 blocked，前台授权已收到，不重复申请。真实模型 not run。P3 尚不能宣称完整验收，P4–P7 仍属于原目标，未提交、推送或发布。

## 9. 图片输入与引擎句柄隔离

Core 0.1.3 修复原通用适配器在 prompt 前仅保留文本的问题。宿主通过既有 attachment 服务读取规范化 request 图片，并沿用公开的图片句柄和卸载提示；Core 不依赖 SDK 或另一套上传服务。ACP 保留图片块，Codex 转为 data URL，Claude 转为 base64 source，Pi 使用固定 1.8.0 RPC 的 images 字段。首次、纯图片追问、有界历史回放、运行中追加与 ACP 队列均保留图片；读取失败不会推进 handedId，也不会提前回答正在等待用户的团队工具。

回归先在旧 Core 产物证明首张图片没有到达驱动，旧 DSH 适配器的纯图片追问则超时。另一项旧产物回归证明更换引擎后误用 foreign-native-id；现在只恢复 route 相符的记录，工作目录也不继承另一个引擎的记录。未修改持久化字段或用户配置。测试夹具曾错误共用一个 EventQueue，使多个假会话争抢事件；修正为每会话独立队列后才确认句柄失败原因，未把该夹具超时当成生产问题。

| 本批检查 | 结果 |
| --- | --- |
| Core build / npm test / pack:release | passed；5 passed、0 failed、0 skipped，新增 core-images.mjs 覆盖四引擎、回放范围、追加、队列、失败重试和跨路由句柄 |
| 独立 Core ci / build / test / pack | passed；最终夹具更新后独立测试再次 5 passed；重建包字节一致 |
| Core 0.1.3 | SHA-256 b7917811be00588645ef283602239208e09f670f3e0afe6292b7029339a19842；1073602 字节、253 文件 |
| DSH build / npm test / integration / pack | passed；1889 passed、4 既有 skipped；108 集成 passed、0 skipped；18 项历史排除未改 |
| DSH 原生 local adapter 图片子进程夹具 | passed；四种原生格式、纯图片、卸载不读字节、读取失败重试、中止及附件服务缺失 |
| 实际 Pi 1.8.0 图片输入 | passed；两个 RPC prompt 的图片字节均到达扩展 input 事件，含纯图片；扩展在模型执行前 handled，配置模型数为 0，模型请求数为 0 |
| DSH 原生 AgentLoop 重载 | passed；8 passed；未替代桌面 HMR 验收 |
| 独立 DSH ci / Core 导入 / build / integration / pack | passed；按锁文件安装 335 包，108 集成 passed；重建插件包字节一致 |
| DSH 插件 0.1.18 | SHA-256 7af7badd6bd2e4b5efa328b1ad6399eeca16d24c1d5f3fce0419b30d8f83a47b；6569797 字节、586 文件 |

本批生产修改限于 Core local-agents 下 adapter、engines、codex、claude、pi 五个模块和 DSH local-agents/index.js 附件端口；复用原生输入、文件句柄和语音转文本。来源记录、许可和固定 Core 清单已更新，Orca 18 个源文件未变。命令为两工程的 npm run build、npm test、npm run pack:release，DSH 的 npm run test:integration、显式 Core 导入及原生 plugin-reload；git diff --check passed。没有新增生产依赖或修改锁文件中的依赖版本。

日志目录为临时 chatchat-input-check-wef1ld24：images-before.log、host-images-before.log、route-record-before-fixed-fixture.log 记录旧行为；core-final-test.log、host-input-final.log、native-images.log、native-reload.log、dsh-* 与 detached-* 记录最终证据。独立安装的初次 offline ci 遇到临时缓存缺失/损坏，改用独立 npm 配置从官方 registry 按锁文件刷新；最终两工程 ci 均通过。

本轮未重新操作桌面窗口；上轮控制返回错误画面的问题仍待解决，不能宣称最新插件已安装到 DSH。真实视觉回答和其他真实模型请求 not run。工具输出图片、公共能力剩余边界、P4–P7 与最终安装验收仍保留在完整目标中，不以本批输入协议通过代替整体完成。没有提交、推送或发布。

## 10. 可选本地 Runtime 与原生终端底座

Core 0.1.4 增加六个独立 Runtime 模块：客户端、协议、服务、CLI、终端持有者与可选 emulator 导出。普通 Core 根入口不导入终端模块，DSH 的旧 55 个兼容入口仍全部保留；新 Runtime 通过独立公开导出使用，没有添加不使用的 DSH 代理层，也不在插件加载时自动启动后台进程。

复用固定 Orca 提交 aaec2627345edf09d6b53cc429183264a43d78b9 的 process-host、JSONL、Rust PTY/ConPTY 和 headless emulator 依赖闭包；现有 18 个加本批 74 个源文件，共 92 个文件逐个验证 Git blob 与 SHA-256，均未修改。新增三个固定 xterm 开发依赖只用于打包可选终端；保留对应精确提交的许可证和来源。原生构建脚本使用锁定 Cargo 依赖，生成平台清单、哈希与第三方许可。Core 的 Node tgz 不包含平台二进制，不能当作完整安装器。

本地服务要求明确的 Runtime 数据目录及原生程序路径，通过受保护 IPC、随机令牌及协议版本校验连接；终端输入与尺寸变更要求连接持有控制权，断开释放。客户端先订阅再取得快照，用 generation 与序号过滤重放。终端解析输出队列有界，支持快照、备用屏幕、中文及 emoji、尺寸变更、Ctrl+C；相同持有者内的同一终端 id 不重复运行命令。团队业务数据未接入此服务，仍由原适配器管理。

真实 Node 回显进程的测试确认：创建终端的控制客户端退出后，服务和同一个 PTY pid 保持运行；错误令牌和版本被拒绝；观察连接不能写入或夺取已占用控制权；重新连接不会创建未知终端；停止服务会清理仍在运行的自有 PTY。没有调用真实 AI 模型。

回归先复现两处接入问题：打包分块改变相对 CLI 路径，改为包自身公开导出解析；输出订阅回调异常使协议关闭、底层连接却仍占有控制权，最终修复两端关闭时销毁连接，并用真实子进程回归确认控制权可重新取得。早期实际 tgz 检查在临时文件清理时遇到 Windows EPERM，增加有界清理重试并保留原始测试错误；这项清理失败没有当作产品故障。兼容测试原先要求每个新增 Core 模块都有 DSH 代理，改为严格保留 55 个旧入口并检查所有实际代理，同时单独验证可选 Runtime 导出不启动终端。

| 本批检查 | 结果 |
| --- | --- |
| Core build / npm test / pack:release | passed；7 passed、0 failed、0 skipped；61 个构建入口，仅 Node 内置外部依赖 |
| Windows 原生 build:native / test:native | passed；Rust 5 项单元、2 项集成检查通过 |
| Core test:runtime / 实际 tgz 解包原生检查 | passed；真实进程保活、认证、重连、输入权、Unicode、尺寸、备用屏幕、Ctrl+C 与服务停止清理 |
| 独立 Core ci / build / test / Native build / Native test / Runtime / pack | passed；最终产物与源码目录字节一致 |
| Core 0.1.4 | SHA-256 bbcdb12b3a10bd647848f5fa3199584d3b4c48bb50875c2f79f97136f8827158；1572883 字节、356 文件 |
| Windows x64 原生桥接 | SHA-256 4475f8d700a72fe2c6994d0710c9b1fc1928d474ff431ec58b36b76d7e65d743；平台产物独立于 Node tgz |
| DSH Core 导入 / build / npm test / integration / pack | passed；1889 passed、4 既有 skipped；108 集成 passed、0 skipped；18 项历史排除未改 |
| 额外 DSH 原生 plugin-reload | passed；8 passed、0 failed、0 skipped；实际 AgentLoop 加假 LlmAdapter，不是桌面 HMR 验收 |
| 独立 DSH ci / Core 导入 / build / integration / pack | passed；最终 108 集成通过，插件包与源码目录字节一致 |
| DSH 插件 0.1.18 | SHA-256 856b7b7ef6d0c298da659600cc62e00feb274e2faa8458d84cfe379ac3a4118a；7075069 字节、689 文件 |

当前命令与日志保存在临时 chatchat-runtime-check-4o351mnv：core-repair-test.log、native-test.log、runtime-close-before.log、runtime-close-after.log、sealed-runtime-artifact.log、sealed-dsh-*、sealed-core-package-test.log、sealed-native-reload.log 和 sealed-detached-*。独立目录最终修复后重建，两份 Core 与适配器包分别一致；没有把修复前的包哈希用于最终证据。原生重载测试本身退出 0，外围 Python 打印日志时发生本机 GBK 编码错误，随后直接读取原始日志确认 8 项通过，不重跑已通过的测试。

再次读取原隔离 DSH 窗口时，工具报告 40372062 为“边界验收 Bot — DeepSeek Harness”，但辅助功能不可用、截图返回当前 Codex 画面；没有向错误窗口输入。前台授权继续有效，最新包的桌面安装仍为 blocked，真实模型 not run。

P4 尚未完成：任务/RunId 持久化与跨服务重启幂等、CLI worker 监督与恢复、原生输入写入背压、holder 故障/升级移交、终端视图与 DSH 接线、其他平台及跨用户 Windows ACL 验证仍待完成。当前服务自己持有原生桥接，不声明控制服务重启后仍能接回相同 PTY。P5–P7、工具输出图片及最终 DSH 安装验收继续保留；没有提交、推送、初始化 Core Git 仓库或发布。

## 11. 终端执行身份持久化与崩溃重试

Core 0.1.5 为可选 Runtime 增加 terminals.jsonl，不改变 Bot state.json、原生会话或 Runtime 令牌。首次 terminal.create 在启动前以 fsync 保存终端 id、随机 RunId、命令摘要和 starting；原生进程启动/退出时再保存状态。只保存摘要和有限进程元数据，不落盘命令、参数或环境变量原文。已存在 id 的相同请求返回原记录，命令不同则拒绝，重启不执行第二遍。

持有者丢失后，历史 starting/running 转为 interrupted；不根据旧 PID 判断是可接管进程，不向旧 PID 发送控制命令，不自动重试执行。完成和失败记录保持终态。没有日志的旧 Runtime home 从空记录开始，令牌不变；不能恢复旧版从未保存的执行。日志截断、未知版本、不合法状态转换、写入失败或运行中大小被外部改变时拒绝新执行，保留历史而不自动修复；并非对同用户文件篡改的完整检测。每个 home 有 4096 个运行标识、4 MiB 日志上限，达到上限明确拒绝，不静默清除幂等记录。活跃原生终端仍限制为 64 个。

先在旧 0.1.4 产物复现：正常停止再启动后，预期两条记录实际为零（journal-native-before.log）。新增日志单元场景首次因模块尚不存在而失败，只记为实施前检查，不作为上述行为复现。最终真实子进程场景同时验证正常重启、SIGKILL 持有者、同 id 重试、已退出记录、RunId 保持、命令副作用计数不增加、旧记录不能输入/快照，以及日志写入失败不启动新命令。测试故意用目录替换隔离日志位置，恢复文件后当前服务仍拒绝执行，避免在结果不确定时自动恢复写入。

Core 的 runtime.test.mjs 增加日志恢复、终态、原型名称 id、命令冲突、截断/未知版本/非法转换、持久化故障、外部大小变化、日志大小上限、旧 home 兼容和启动前拒绝损坏日志的检查；native-runtime.test.mjs 扩展真实进程重启与崩溃检查。生产变更限于新 runtime/journal.js、terminal.js 与 server.js 接线；无新依赖，92 个上游 Orca 文件保持原样。既有 DSH 入口与界面没有修改。

本批独立目录依赖按现有锁文件 npm ci --ignore-scripts --offline 成功；最终 Core 构建、9 项测试、真实 Runtime 测试和 pack:release 通过。实际 tgz 解包后再次通过真实 Runtime 测试；独立目录生成的 Core 包与源码目录字节一致。Core 0.1.5 的最终 SHA-256 为 6318eecde58571b2004060f5e871c1d2f38b649e23f651c5b69f88d98edcda9a，1578715 字节、360 文件、62 个入口，仅 Node 内置外部依赖。原生 Rust 源码和二进制未变，沿用第 10 节的原生构建/测试证据，没有重复称作本批新构建。

DSH 最终显式 Core 导入、build、npm test、test:integration、额外原生 plugin-reload 与 pack:release 均 passed：1889 passed、4 既有 skipped，108 集成 passed、0 skipped，8 原生重载 passed、0 skipped；18 项历史排除未改。独立适配器重新导入最终 Core，构建、108 集成与打包通过，插件 tgz 与源码目录字节一致。DSH 0.1.18 最终 SHA-256 为 4aedd42c78b0a11dbd39aeba4fef44f5c38b53c1833544ccfef07d4d7cdd7456，7077395 字节、693 文件。git diff --check passed。所有模型与 CLI 配置目录继续隔离，没有真实模型请求。

日志仍位于临时 chatchat-runtime-check-4o351mnv，journal-native-before.log 为旧行为失败，journal-sealed-core-*、journal-sealed-actual-tgz-runtime.log、journal-sealed-dsh-* 与 journal-sealed-detached-* 为最终检查；修复前的 d93fa044… 包不是最终产物。

本批只补终端执行身份，Bot 任务/待投递与完成结果的持久化、独立控制服务与 holder 分离、worker 接线/恢复、原生输入背压、终端视图及 P5–P7 仍未完成。未重新操作已确认返回错误画面的桌面窗口，最新 DSH 安装依旧 blocked；真实模型 not run。前台授权保留，没有提交、推送或发布。

## 12. 控制服务与终端持有者分离

Core 0.1.6 将已存在的终端 RPC 逻辑放入独立 holder，控制服务通过每客户端一条上游连接转接；不是多个客户端共用一条拥有输入权的连接。新增 connection.js、transport.js 与 holder.js，复用原 JSONL、认证、限额、令牌和原生桥接；没有新依赖或第二份 Bot 业务。控制服务退出只释放连接，终端持有者保留 PTY、emulator、快照和日志。

持有者继续持有原 runtime.lock，避免旧版本在控制服务缺席时成为第二个日志写入者。新控制服务持有 controller.lock；原令牌、日志和公共 IPC 路径不变，持有者使用独立 IPC 后缀。hello/status 中 pid 是控制服务、holderPid 是持有者；generation 表示终端状态代际，控制重启保持它和输出序号，controllerGeneration 单独表示控制进程代际。没有 role 的旧握手仍被接受，错误角色或协议响应被拒绝。

| 本批真实 Windows 检查 | 观察结果 |
| --- | --- |
| 控制客户端退出 | 原服务与 PTY 保活，原输入连接释放 |
| 控制进程 SIGKILL，再启动控制服务 | 同一个 holder/PTY PID 和 RunId、generation，100×30 尺寸、快照和序号保留，可继续输入并收到输出，命令副作用计数不增加 |
| 实际 CLI detach，再启动控制服务 | 持有者与 PTY 保活，原输出仍在快照；客户端重新连接及订阅 |
| 双客户端与订阅异常 | 观察者不能输入/夺权；前端断开后上游释放相应控制权，其他客户端不共享该输入身份 |
| 正常 stop | 控制服务、持有者和仍活跃的自有 PTY 退出 |
| holder SIGKILL | 控制服务随上游丢失关闭，旧 PTY 退出；新 holder 将旧运行标为 interrupted，同 id 不重跑 |
| 控制服务已 detach，再调用 SDK stopRuntime | 不启动新控制服务即可停止持有者及活跃 PTY |
| 两个端点的错误令牌 | 都拒绝认证；错误协议/角色握手不执行请求 |
| 旧版本写入锁 | 旧 homeLock 认出 holder 是 runtime.lock 的活跃持有者，不能取得写权限 |

第 11 节的 0.1.5 真实检查把单体服务丢失后的 PTY 退出作为旧边界；本批改为只有 holder 丢失才触发这项中断边界。实施前第一次新增重启试验还遇到已关闭管道的 JSONL EOF，未把这次 EOF 误报成 PID 断言结果。启动逻辑现将 typed stream-close 视为连接不可用，但认证/版本拒绝不触发新服务；没有自动重发执行请求。共享关闭流程先标记关闭再释放上游，避免上游断开回调再次进入关闭流程。

源码 Core 构建、10 项 Core 测试、真实 Runtime 检查及打包通过。独立非相邻目录按固定锁文件 npm ci --ignore-scripts --offline、构建、10 项检查、真实 Runtime 与打包通过，Core 包字节一致。实际 tgz 解包后再次通过真实 Runtime 检查。Core 0.1.6 的 SHA-256 为 cc232bf210f762da63543a47a3696ee68079a0b2730987ba94cb2836cb03aa2b，1584142 字节、372 文件、65 个入口。92 个上游文件、Rust 源码与原生二进制未变，沿用先前原生构建证据，没有将本批称作重编译原生桥接。

DSH 最终 Core 导入、build、npm test、test:integration、额外原生 plugin-reload 与 pack:release 均 passed：1889 passed、4 既有 skipped，108 集成 passed、0 skipped，8 原生重载 passed、0 skipped；18 项历史排除未变。独立适配器导入最终 Core 后构建、108 项集成与打包通过。两目录插件包逐字节一致，DSH 0.1.18 最终 SHA-256 为 48ce46628cb8de37e9cc109b69a55b68d19c3ce134d2d3f712f0c750ff2545be，7082593 字节、705 文件。git diff --check passed；没有用 SDK 回归替代桌面安装。检查运行后未见仍存活的 chatchat-runtime-native 测试服务进程。

日志位于临时 chatchat-runtime-check-4o351mnv：holder-separation-before.log 记录初次 EOF；holder-writer-*、holder-core-*、holder-actual-tgz-runtime.log、holder-dsh-* 与 holder-detached-* 记录最终检查。测试全程使用独立 HOME、DSH 和 CLI 配置；只运行 Node 回显进程及假模型，未使用真实模型额度。

仍未完成结构化 CLI worker 监督/恢复、Bot 任务/投递记录、原生输入背压、终端视图、Electron/宿主启动接线、跨平台及 holder 自身升级交接；控制进程重启证据不能代替这些项目，也没有实际整机重启实测。P5–P7 继续保留，当前包尚未在实际 DSH 桌面安装启用，窗口控制限制未解除；真实模型 not run。没有提交、推送或发布。

## 13. 结构化 CLI worker与真实 DSH 冷启动

Core 0.1.7 增加可选 worker 服务、WorkerJobs 和 RunJournal，复用原 createLocalAgentAdapter 及 Codex app-server、Claude stream-json、Pi RPC、ACP 驱动；不抓终端文字、不另写身份/工具桥接或 Bot/群调度。共享传输增加 worker 角色与独立写入锁，控制服务按每个前端、每种角色分别连接；根 Core 和 DSH 默认嵌入入口仍不启动后台服务。新增 startWorkerRuntime/connectWorkerRuntime、run.start/read/watch/cancel/ack/list 及服务状态查询；无新依赖。

worker.jsonl 在启动前同步保存请求身份、RunId 和摘要；输出/活动按序、终态和完整交付回执持久保存。客户端离线不等于取消，重新订阅通过 revision 区分相同输出序号后的完成事件。相同 requestId/内容返回原调用，冲突请求拒绝；明确新请求才允许后续工具结果继续。日志有界、私有、不可为符号链接，截断、外部尺寸变化或持久化失败后拒绝新执行，不自动截断修复。通用 DurableLog 同时保留原 terminals.jsonl 格式。此处 Run 指一次原 LlmAdapter 调用，不是业务层完整 Bot/群任务；宿主仍须负责业务映射、结果投递和游标去重。

原生 CLI 句柄按会话、引擎、工作目录、启动配置和用途隔离，保存启动进程 PID/worker generation；不落盘启动参数、环境或指令原文。worker 丢失后旧调用转 interrupted，不自动重发。显式 resume 还要求句柄存在、保存的启动进程已不存在；PID 仍存活或归属不明时拒绝，也不按旧 PID 杀进程。负向 PID 检查不能证明整个后代进程树已清理，Windows JobObject/通用 CLI 子树监督仍未完成。

本批先复现并修复三处共享旧驱动问题：Claude 读取了错误层级的 env，导致显式会话环境丢失；MCP 只公布工具目录，未拒绝目录外的工具调用；10 分钟空闲回收会关闭正在运行或等待工具/审批的会话。修复均在 Core 原实现，DSH 继续引用同一份；回收只释放真正 idle 会话，未增加替代路由或宽松重试。worker-claude-env-before.log、worker-mcp-before.log、worker-idle-before.log 分别保存修复前的行为失败。

| 本批检查 | 观察结果 |
| --- | --- |
| Core build / npm test / pack:release | passed；15 passed、0 failed、0 skipped；69 个 JS 入口，仅 Node 内置外部依赖 |
| 独立非相邻 Core ci --ignore-scripts --offline / build / test / test:runtime / pack | passed；最终 Core 包逐字节一致 |
| 实际 Core tgz 解包 worker / 原生 Runtime | passed；各 1 项进程级测试通过；不读取开发 checkout 或宿主 SDK |
| 四类 CLI 假协议 | passed；真实子进程、流式输出、身份/图片格式、工具/审批等待与继续、取消、客户端退出、回执及输出读取 |
| worker 崩溃与恢复 | passed；旧 requestId 不重跑；Pi 假协议显式原生恢复；保存 PID 仍活跃时拒绝恢复、无新进程也不杀 PID |
| 控制服务 SIGKILL / holder 丢失 / 显式 stop | passed；控制丢失时同一 worker 与任务保活，终端仍接原 PTY；子服务分别丢失的状态如实报告；stop 清理自有两类服务 |
| 源码 DSH Core 导入 / build / npm test / integration / pack | passed；1889 passed、4 既有 skipped，108 集成 passed；18 项历史排除未变 |
| 额外 DSH 原生 plugin-reload | passed；8 passed、0 failed、0 skipped；真实 AgentLoop 加假后端，不能替代桌面热安装检查 |
| 独立适配器重新导入 Core / build / integration / pack | passed；108 passed、0 skipped；最终插件包逐字节一致 |
| Core 0.1.7 | SHA-256 bead0e759f141841e175a0de8f8e9f1ea7025b905ed0a41d759c9a26d87af9f1；1604308 字节、388 文件 |
| DSH 插件 0.1.18 | SHA-256 a6dc770d209f8fa5ec36f58f1c512b255e974b6d095f31bdbd4af819a57985d4；7107604 字节、721 文件 |

92 个 Orca 文件哈希检查通过；Rust 源码/二进制未改，原生构建沿用第 10 节证据，没有宣称本批重新编译原生桥接。日志目录仍为临时 chatchat-runtime-check-4o351mnv；worker-core-*、worker-final-core-pack.log、worker-dsh-*、worker-detached-* 与 worker-actual-tgz-* 对应以上最终检查。最初 0.1.7 包哈希 4fbc6269… 在 README 修订后失效，最终以 bead0e75… 为准。

### 13.1 隔离的真实 DSH 桌面

用户已允许前台测试。此次改用 cua-driver 按真实 PID/窗口观察，取得正确 DSH 截图和 UIA 控件，未继续使用先前返回 Codex 画面的绑定。通过 DSH NEXT 2.0.24-next（DSH 0.2.2-rc.5）的插件管理器安装最终 tgz，热安装再次失败于 libmime/charset.js：iconv_lite_1.default.getCodec is not a function。普通 Node 25 与该桌面内置 Node 24.21 单独导入同一 mailparser 成功；只能将热安装关联列为证据，尚未确定完整 HMR 根因，没有删邮件功能来绕过。

已核验测试主进程与其 Host 子进程确属 dsh-gui 独立目录后，结束该测试进程树并使用原隔离环境冷启动；没有结束其他 DSH 或操作真实用户 profile。冷启动 Host ready，界面载入 ChatChat；安装后的 Core 388 个文件逐个验证匹配 manifest 和最终 SHA。原“边界验收 Bot”和双成员群、旧历史都保留；群中无模型错误仍如实显示，没有以真实模型补齐测试配置。热安装仍为 failed，冷启动加载为 passed，这两项不能合并为“热更新通过”。

桌面冒烟观察：创建表单保留头像选择；本地引擎列表可见 Codex、Claude；仅在临时测试 HOME/.local/bin 放入原假 Pi fixture/shim 后，重新打开表单可发现 Pi 并显示所需权限说明。创建 Core017-Pi验收 保留独立名称、说明、Pi 标记及设置；默认权限下自动欢迎调用被 LOCAL_AGENT_PERMISSION 拒绝，未退回 DSH 主 Bot，未更改应用安全/权限设置。右键菜单包含编辑、复制、隐藏、删除等原操作；原生输入实际键入 / 可展开指令/技能候选；原双成员群详情显示相同管理员及成员。听写/语音按钮仅确认入口存在，未录音或验收真实语音。没有真实 AI 对话或付费模型请求，也未将假 CLI、UI 入口和权限拒绝视作真实 Pi 模型验收。

测试配置仍在 chatchat-baseline-086a1355b78e4a26b6179a270ee072ef/dsh-gui；冷启动记录 worker-dsh-desktop-cold-start.log，界面证据及结果 worker-desktop-evidence.json 保存在本批日志目录。窗口保留为隔离测试实例。先前桌面 blocked 仅是历史状态，本批已经取得上述安装/冷启动和 UI 证据；完整 P7 多平台/升级验收仍未通过。

### 13.2 尚未完成的边界

DSH/Seal 服务模式、完整 Bot/群任务和待投递结果的宿主接线、活动通知及附件端口仍未完成；当前默认使用原嵌入适配器。Pi 假协议显式恢复不代表 Codex/ACP/Claude 原生句柄丢失后的身份重建已验证；引擎切换/等待工具恢复矩阵、进程树监督、原生输入写入背压、Electron 启动资源适配、终端视图、holder 自身升级、Windows 跨用户 ACL 和其他平台仍待完成。P5 远程/设备撤销/手机协议、P6 公共能力闭环、P7 平台产物及数据迁移仍完整保留。本批没有提交、推送、初始化 Core Git 或发布。

## 14. Worker 严格原生恢复与 Electron 服务启动

接入宿主后台前，先补齐两处执行边界。Core 0.1.8 只在结构化 worker 的原 LlmAdapter 上启用 strictResume：Codex thread/resume 或 ACP session/load 失败时，不再进入 thread/start 或 session/new；Claude 旧会话缺失时不自动重放，原句柄和失败记录保留。恢复响应中的 Codex/ACP 会话 id、Claude init id、Pi sessionFile 必须与原生句柄相符，否则失败；Pi 文件已丢失时保持 LOCAL_AGENT_SESSION_MISSING。其他原生恢复 API 错误用 LOCAL_AGENT_RESUME_FAILED，不能将所有 API 失败都误称会话不存在。没有给普通 DSH 嵌入调用增加这项策略，也没有修改其兼容重试方式。

实施前，假 Codex 明确拒绝 thread/resume 后，worker 却执行了替代会话并报告 completed；错误句柄响应也被报告 completed。worker-native-resume-before.log、worker-wrong-native-before.log 分别保留行为失败。最终四类假 CLI 均验证拒绝丢失/替换的句柄、保留旧句柄，以及没有自动进入替代会话重放。Claude 必须先发首条输入才能取得其 init；拒绝不匹配 init 证明的是停止该流并拒绝交付，不代表在任意错误 CLI 执行首条输入之前已有独立握手保证。真实模型和所有原生恢复表现仍需另外验收。

Electron 宿主的 process.execPath 是桌面程序。startService 现在只在 Electron 内向子进程显式设置 ELECTRON_RUN_AS_NODE=1，继续沿用原服务入口、绝对资源解析和独立数据目录；不改变宿主环境、普通 Node 启动或默认 DSH 模式。新 runtime-launch.test.mjs 先以假 spawn 复现缺少 Node 模式，阻止实际启动任何桌面窗口，再用显式 CHATCHAT_TEST_ELECTRON 指向 DSH NEXT 可执行文件，实际启动/查询/停止打包后的独立 worker；调用进程先清除自己的 Node 模式变量，确认子进程不依赖偶然继承。该项未指定 Electron 路径时明确 skipped，本批指定后通过。

审阅中将 Claude 已终止流的后续帧拒绝限制到严格 worker，避免改变普通嵌入流；此后重新构建并执行最终检查，没有将审阅前的包当作最终包。无新依赖、Bot 数据形态变化、JSONL 版本变化或 Orca 固定源码改动。

| 本批最终检查 | 结果 |
| --- | --- |
| Core build / npm test / pack | passed；17 passed、0 failed、0 skipped；69 个入口，仅 Node 内置外部依赖 |
| 独立非相邻 Core ci --ignore-scripts --offline / build / test / pack | passed；依赖锁未变，最终源码/测试与源目录匹配，最终包逐字节一致 |
| 最终 Core tgz 解包 worker / Electron | passed；3 passed、0 skipped；无 SDK 或 node_modules |
| 最终 Core tgz 加独立平台二进制的原生 Runtime | passed；1 passed、0 skipped；控制/holder/worker 边界继续通过 |
| DSH Core 导入 / build / npm test / integration / pack | passed；1889 passed、4 既有 skipped；108 集成 passed、0 skipped；18 项既有排除未变 |
| 额外原生 plugin-reload | passed；8 passed、0 failed、0 skipped |
| 独立 DSH 导入 / build / integration / pack | passed；108 passed、0 skipped；包与源目录和桌面安装副本三者逐字节一致 |
| Core 0.1.8 | SHA-256 96ad2f799dc4b7f32b223dd47d83f10cd5512f78e3d3168667c4f0f1d2821d71；1606551 字节、388 文件 |
| DSH 0.1.18 | SHA-256 daa191c29f4f1492c83a080a4307fd37723056c35c992ffec4db158645742e41；7108522 字节、721 文件 |

本批最初实际 tgz 的原生检查未指定平台二进制，在启动服务前即失败；补上 CHATCHAT_NATIVE_BINARY 指向已有独立 Windows 产物后通过，未当作产品故障修复。原生源码/二进制不变，仍沿用第 10 节构建证据，没有重新编译 Rust。0.1.8 的中间哈希 584d8a61… 在作用范围审阅后失效，最终为 96ad2f79…。最终日志为 resume-scoped-core-*、resume-scoped-dsh-*、resume-scoped-independent-*、resume-scoped-actual-*；修复前记录和早期未指定二进制的失败记录仍保留。

### 14.1 最新包的真实桌面安装

通过隔离 DSH 原生插件管理器安装最终包副本 dsh-chatchat018-96ad2f.tgz。第一次安装未成功：测试桌面上次重启继承了 Core 测试用 XDG_DATA_HOME，pnpm 要求的缓存路径与此前已安装依赖的 store 不同。仅设置该隔离 profile 的 store-dir 未解决；没有执行日志建议的全局配置修改或重装真实用户依赖。核验测试父进程及 Host 路径后，以原测试 HOME/USERPROFILE/APPDATA 启动，并移除错继承的测试 XDG/PNPM 变量，使用一致的临时缓存。先前临时新增而无效的 profile store-dir 文件也已移除。

随后原生插件管理器安装通过，pnpm 日志 operation-6SHoAt/pnpm.log 显示 added 1、Done in 4s，界面回到 ChatChat，未再次出现第 13 节的邮件依赖导入错误。这里只记录本次安装通过，不能据此宣称历史 HMR 错误的根因已修复。安装后 Core 388 文件逐个核对最终 manifest 与 SHA 成功。

再次结束已核验归属的隔离实例并冷启动，Host ready: desktop；当前测试主进程 29924，窗口 46863322。截图显示 ChatChat 正常加载，Core017-Pi验收、边界验收 Bot 和原双成员群仍保留；原生输入及语音入口仍可见。没有更改应用权限设置、真实用户数据或使用真实模型。该实例继续使用原嵌入适配器，不是后台模式的产品验收。证据为 resume-desktop-restart.log、resume-core018-cold.png、resume-desktop-evidence.json 及原隔离 profile 的插件管理器日志。

### 14.2 仍待完成

本批没有把 worker 结果接入 DSH/Seal 会话流、审批/工具回传、持久交付去重、账号切换及完整附件端口；完整 Bot/群后台运行仍待开发。原嵌入恢复语义保留不代表其原生会话丢失后的身份/历史重建矩阵已全部通过。进程树/Job Object 监督、原生输入背压、终端视图、holder 升级、Windows 跨用户 ACL、其他平台及 P5–P7 仍保留。没有提交、推送、初始化 Core Git 或发布。

## 15. DSH 到独立 worker 的显式适配

Core 0.1.9 导出独立的 WorkerAgentAdapter 工厂，DSH 0.1.19 绑定原 LlmAdapter/LlmError、附件、权限、工作目录、团队工具和取消原因。没有另写 Bot/群聊业务、工具执行器或会话 UI。省略 localAgentRuntime 时仍是原 embedded；只有显式 worker 才走后台 CLI 调用。该开关暂为插件配置，没有升级时自动切换或新增设置界面。旧嵌入句柄不导入、不覆盖，模式切换使用新会话段。

Worker 请求以持久用户/工具输入及执行配置识别，忽略尝试级 assistant 前缀和 runtime-context；重连读取原运行，不重复启动 CLI。图片先由原重放窗口选出，再由 Host 读取，过期且已移出窗口的图片不会再次读取。标题、压缩和模型目录继续复用原实现。模型/权限改变会重新打开 CLI；不支持的新权限明确失败，旧工具结果不能跨配置继续。集成身份缺失拒绝调用，账号/epoch 使用分离的哈希目录，旧账号回执不能在新目录确认。完整账号撤销/后台任务回收仍未完成。

退出宿主的 disposed 取消原因只断开连接；用户停止取消 worker。finish 使用原生 replayState 承载版本化回执；DSH 观察完整 assistant/message，先 await sessions.flush，再确认 run.ack。流结束或中断消息不能提前确认。若落盘失败，worker 保留未交付结果；agent/created 从现有 sessionProjections 的派生回执状态补发确认，保留 interrupted 事件判断；不读取已废弃的 Session 原始日志接口，也不依赖桌面未提供的旧 inspect。此为 CLI 调用层，不等于整个 Bot/群任务已迁到独立服务。

| 本批检查 | 观察结果 |
| --- | --- |
| Core build/test/pack | passed；70 入口，18 passed、0 failed、0 skipped，显式运行真实 Electron 启动测试 |
| 非相邻 Core ci --ignore-scripts --offline/build/test/pack | passed；18 passed；源目录与独立包逐字节一致，无 SDK/runtime npm 依赖 |
| 最终 Core tgz 独立解包 | worker、worker adapter、Electron 共 4 passed；加既有独立 Windows 二进制的终端 Runtime 1 passed |
| DSH build/test/integration/pack | passed；1889 passed、4 既有 skipped；111 集成 passed、0 skipped；18 项历史排除未改 |
| 最终新增混合群覆盖 | 原 mixed-group fixture 同时跑 embedded/worker，2 passed；真实 AgentLoop 验证 DSH/Codex/Claude/Pi 混合群、委派结果回交和私聊/群聊隔离 |
| 非相邻 DSH ci --ignore-scripts --offline/Core 导入/build/integration/pack | passed；111 集成 passed；原生投影与混合群回归全部包含；包与源目录及桌面安装副本一致 |
| 固定第三方源码 | 92 个 Orca 文件哈希未变；没有新依赖或原生源码变化，未重编译 Rust |
| Core 0.1.9 | SHA-256 3b5adc9478b20d388160bd64c0a1a72297f457caed95a9cd5cf7318a7fa46052；1615757 字节、390 文件 |
| DSH 0.1.19 | SHA-256 3f18b4973ac69dafda7c5bc238d074377ab9e5f945b1c7745f30d9e45c801baf；7122755 字节、725 文件 |

### 15.1 桌面安装与原生落盘证据

独立 profile 仍为第 14 节 dsh-gui。用户允许前台测试后，经原生插件管理器安装不可变副本 dsh-chatchat019-c9e7d5.tgz；operation-dTjT3l/pnpm.log 显示从 0.1.18 更新至 0.1.19、added 1、Done in 4.2s，390 个 Core 文件全部匹配最终 manifest。旧测试 Bot/群、原生输入与语音入口仍可见。本次没有重现先前邮件依赖热加载错误，不宣称修复其未知根因。

仅在这个隔离 profile 的 cordis.patch.yml 显式选 worker，并保存原空补丁。关闭窗口只隐藏了应用；Cua 拒绝强杀未由当前控制器启动的进程，没有改用 shell 绕过。改走原生“应用→退出”，active-run 确认为 clean，再以完整隔离环境启动；新测试父进程 44124、窗口 11343740。首次后台文本输入被拒绝，前台输入中途失去焦点后没有盲重发；安装地址改用 UIA ValuePattern 核验完整值，原生编辑器则在已获准的前台输入后核验内容并发送。

通过原 UI 新建 Core019-Worker验收，选择 Pi。未明确选择 Pi 所需权限的首轮正确记录 LOCAL_AGENT_PERMISSION；在这个假 CLI 验收 Bot 的设置中明确选择后，发送“worker019 独立会话验收”，worker completed，原生对话展示自己的 Bot 名称/身份及结果。独立读取 DSH 的压缩 session.v4.jsonl.zstd：复用其现有 Zstd 帧扫描/解压实现，9 帧完整无 torn，32 条记录，assistant/message seq 28 保存 worker 回执；runId b0a7fb24-e5da-49c3-9711-9551d84af8ff、sequence 5 与 worker.jsonl 的 completed/ack 对应。原嵌入句柄表仍为空，没有被 worker 改写。

重启补回执的额外验收在初版 c9e7d5cb… 中复现失败：停止空闲假 CLI worker，备份并仅移除该运行的最后一条 ack，保留原生消息；重启并打开这个 Bot 后仍没有 ack。bridge-desktop-recovery-before.json 保存失败证据。夹具原先提供旧 sessionController.inspect，掩盖了实际宿主差异；现改用原有 sessionProjections，夹具明确让旧 inspect 抛错。新增派生状态回归覆盖旧消息、interrupted 排除、回执去重与检查点校验。

日志和机器证据位于既有 chatchat-runtime-check-4o351mnv：bridge-final-core-*、bridge-independent-core-*、bridge-actual-*、bridge-final-dsh-*、bridge-reviewed-dsh-*、bridge-independent-dsh-*、bridge-mixed-group.log、bridge-native-persisted.json、bridge-desktop-evidence.json；截图 bridge-core019-cold.png、bridge-worker019-answer.png。先前测试夹具断言/清理失败、第一次仅解出压缩文件首帧的检查及中间包哈希不作为通过证据；最终已等待 worker 停止再清理，并按原生拼接帧读取。

最终修复包为上表 3f18b497…（此前 c9e7d5cb…、de014336… 为中间产物，不再用于最终验收）。打包核对还发现本批版本脚本以系统编码读取 package.json，导致插件描述乱码；已恢复原 UTF-8 描述，并核验最终 tarball 与桌面安装字段。此后源目录/独立目录重新打包逐字节一致，未改变代码行为；完整回归为最终投影实现的 1889 passed、4 既有 skipped 和 111 集成 passed、0 skipped。

再次经原生插件管理器安装 dsh-chatchat019-3f18b4.tgz，operation-LtoPyk/pnpm.log 显示 added 1、Done in 3.2s。原生菜单 clean 退出后重新启动，当前测试主进程 21624、窗口 19401692；打开原 Core019-Worker验收 即补回缺失 ack。修复后 worker.jsonl 的 JSON 记录与删除前备份逐条完全一致，只有那条 ack 被恢复，没有新增 created/CLI 执行记录。bridge-desktop-evidence.json 已更新最终包哈希、进程和恢复结果，截图 bridge-worker019-recovered.png 保留原生对话、自己的 Bot 身份、旧 Bot/群与输入/语音入口。独立 profile 继续显式 worker，原空 patch 备份保留；没有改动普通用户 profile 或产品默认模式。

### 15.2 仍待完成

完整 Bot/群任务后台调度、宿主重启后的业务重接/工具审批恢复矩阵、账号撤销清理、权限变化中的所有竞态和进程树监督仍是 P4 后续。原生输入背压、终端 UI、holder 升级、Windows 跨用户 ACL、其他平台、P5 远程、P6 公共能力闭环、P7 全矩阵继续保留，未缩减范围。真实模型、真实麦克风/语音服务未运行；本批全部 CLI 为确定性假进程，没有使用真实用户资料、提供商或额度。没有提交、推送、发布或初始化 Core Git。

## 16. DSH 重启接回原 worker 调用

Core 0.1.10／DSH 0.1.20 沿用现有 Core Resume、DSH AgentLoop、原生会话和 worker；没有增加第二套 Bot/群调度。执行 CLI 前先把不含提示原文的请求标识、运行端摘要和执行配置摘要写入原生可忽略插件记录，并 await flush。worker 的原创建记录增加可选 hostScope，旧 JSONL v1 仍可读；握手明确要求 durable-host-admission，旧 worker 不会被自动结束或静默升级。

私聊、群成员和委派恢复携带同一个接入标识，先 run.find，再读取原 RunId 的输出；没有找到原运行、会话/运行端/配置不符或 worker 未保存相同摘要时拒绝，不重新发送提示。原生与插件的时钟上下文不遮住恢复消息；既有 resumed 循环保护只对带原 worker 标识的重连接放行。原 DSH 模型任务和默认 embedded 路径继续走原有恢复。

新增原生请求投影：正常完整回答清除待恢复标识，disposed 和 interrupted 保留，用户停止清除。旧会话没有该记录时状态为空；发现没有宿主接入记录的旧未交付调用会要求检查，不能把自动重放当作恢复。新增共享可选 dsh-session peer 提供原生插件记录 API，Core 仍没有 DSH SDK 依赖。完整消息 flush 后才 run.ack 的第 15 节规则保持。

### 16.1 先失败、再修复的边界

- 原生持久化/卸载/重载夹具先复现缺少 workerRequestForResume；补齐后用真实 JSONL backend 和 AgentLoop 自动恢复同一个仍在运行的假 Pi 调用，没有手动发送恢复提示。
- 第一种自定义原生记录被 JSONL 恢复拒绝；改用 SDK 公开的 ignorable 插件记录。失败发生于临时夹具，未把该必需记录安装到测试桌面或写入真实用户会话。
- 加入宿主时钟上下文后，原恢复标识被遮住，触发重复占用 worker session；修复共享输入识别后通过。
- 最后审阅复现：原生接入事件已入内存而 flush 失败，同一请求重试提前 return，跳过持久化。现在相同标识仍重新 flush；回归断言连续两次失败、成功重试及只追加一条接入事件。修复为共享宿主入口的一行变化，未引入新存储。

### 16.2 最终产物与确定性检查

| 检查 | 结果 |
| --- | --- |
| Core ci/build/test/pack | passed；70 个入口，18 passed、0 failed、0 skipped，包含显式实际 Electron 启动 |
| 非相邻独立 Core ci --ignore-scripts --offline/build/test/pack | passed；18 passed、0 skipped；包与源目录逐字节一致 |
| 最终 Core tgz 解包测试 | passed；worker、worker adapter、实际 Electron 与原生终端 Runtime 共 5 passed、0 skipped |
| DSH 最终 build/test/integration/pack | passed；1889 passed、4 既有 skipped；113 集成 passed、0 skipped；18 项历史排除未改 |
| 独立 DSH ci/导入/build/integration/pack | passed；首次完整 ci --ignore-scripts --offline 后，最终一行修复和夹具同步，再跑 build、113 集成与 pack；不重复无变化的依赖安装 |
| 私聊/群/委派恢复与配置检查 | passed；原始标识、同 RunId、无第二次 CLI 输入、用户停止不再恢复、旧无标识调用拒绝重放、运行端/模型/会话/worker 摘要不符拒绝 |
| 第三方与原生 | 92 个 Orca 文件固定哈希通过；原生源码/二进制无变化，未重编译 Rust；实际 tgz 原生检查使用既有独立 Windows 二进制（3292a09c…，与其原构建日志/manifest 一致；源目录另一次构建为 4475f8d7…） |
| Core 0.1.10 | SHA-256 327654c8c622f43a30ecaf3c7c404d9ceeb74779facafe70e8ccafbddc0b4fcc；1619183 字节、390 文件 |
| DSH 0.1.20 最终包 | SHA-256 22dd2636c36106a1c757c824041607ec2493993254720cbf8ba80dcdf9cd682b；7127916 字节、725 文件；源目录、独立目录与安装副本一致 |

最终日志位于既有临时 chatchat-runtime-check-4o351mnv。Core 为 restart-scope-final-core-*、restart-independent-core-*、restart-final-artifact-tests.log；DSH 最终为 restart-retry-final-*、restart-retry-independent-*。restart-admission-retry-before.log 记录跳过 flush 的预期失败；之前的 restart-native-*、restart-host-* 与 restart-host-clock-before.log 保留边界复现。最初 0.1.20 包 e459cbff… 已被最终一行修复替换，不能与最终包混用。

### 16.3 最终包的真实桌面退出和恢复

继续使用隔离 dsh-gui profile 和显式 worker 配置，未改普通用户资料或产品默认值。原生插件管理器分别安装初版和最终不可变包；最终 operation-L3k4Hc/pnpm.log 显示 added 1、Done in 7.4s。最终桌面安装的 725 个包文件全部与 tgz 相同；Core 390 个文件逐个匹配 manifest 与固定 SHA。共享 SDK 的原生插件记录在实际桌面写入、恢复成功。

原 UI 新建 Core020-WorkerRecovery、选择假 Pi，并在其设置中明确选择所需权限；默认权限的首轮正确拒绝，没有自动放宽。第一次桌面验收因测试 shim 解析直启脚本而未执行外层环境设置，假 CLI 未收到 release 路径并超时；该次不是恢复通过。只修正隔离 fake-pi.mjs 的测试路径，再进行两次真实退出/恢复。此前失败历史保留，没有删记录来掩盖。

最终包验收：发送 release-gated-input Core020 最终包原调用恢复后，worker PID 50764、generation 4de98fa5-cb87-4b29-a954-f784ddfca072，RunId 5da18a2e-1f4b-480a-bd98-a715ca961ae5 为 running。通过原生“应用→退出”正常结束测试 DSH PID 32880，active-run 确认 clean；同一 worker 和 RunId 继续运行。在桌面关闭期间释放假 CLI，原运行 completed、未交付。

冷启动 DSH 后，在选择这个 Bot 前，原有自动恢复已接回并确认该结果；没有人工再发恢复消息。独立读取原生压缩会话，assistant/message seq 81 保存相同 requestId、RunId、sequence 5；worker 有且仅有一次 created 和相应 ack。该轮之前假 CLI 提示累计 1 条，恢复后累计 2 条，即最终这轮只增加一次，没有第二次执行。界面显示原 Bot 名称和结果，既有 Bot/群及原生输入、听写和语音入口仍可见。

证据为 restart-final-desktop-before.json、restart-final-desktop-after-exit.json、restart-final-desktop-completed-offline.json、restart-final-native-persisted.json、restart-final-desktop-evidence.json；截图 restart-final-core020-recovered.png。当前隔离测试实例 PID 56488、窗口 26152578 保留，进程标识仅为本次证据，不应在后续未经核验复用。

### 16.4 未完成范围

本批接回的是一次原 LlmAdapter 调用；CLI 可在 UI 退出后继续，不等于整个 Bot/群任务的调度、工具执行和审批已独立于宿主。完整业务服务、等待工具/审批中的跨宿主恢复矩阵、账号撤销清理、权限竞态、Windows Job Object/进程树监督、原生输入背压、Terminal UI、holder 升级、跨用户 ACL、其他平台及 P5–P7 继续保留。

真实模型、真实录音/语音服务、整机重启和 macOS/Linux 未运行；全部新增 CLI 验证为独立数据目录中的假协议进程，没有使用真实提供商、历史或额度。没有提交、推送、发布或初始化 Core Git；整套 P0–P7 尚未完成。

## 17. 并行群成员的跨宿主恢复与等待关系

本批先用完整 DSH Native AgentLoop、真实 JSONL backend 和现有 ChatChat Runtime 验证群聊。单成员恢复通过；两个被管理员同批调用的成员在 DSH 关闭后继续执行，冷启动只接回第一个结果时，管理员却提前被唤醒。group-parallel-restart-before.log 保存预期失败（调用数 2，预期 1）。这不是 CLI 重复执行，而是原 roomBatches/memberBatch 仅在内存，重启丢失了“本批还要等谁”。

Core 0.1.11 继续复用同一份群聊调度，在房间中增加可选 callBatches: {version: 1, items: [...]}，保存调用方、批次标识、pending/done 与原有 worked/answered 状态。派发成员前要求原团队状态写入成功；批次变化走原 state.json 单写入者和原子替换，不另建调度或任务数据库。Host 的 disposed 取消保留该批次及成员 worker；明确用户停止仍走原取消语义。恢复按原批次等齐，已返回成员的结果可以先展示，调用方只在原批次结束后继续。

DSH 冷启动可能先修复旧 Native turn，再开始恢复提示；interrupted 修复事件不能当作该成员已完成。Core Resume 在恢复提示被接收前，保留待恢复群成员的活动标记，避免尚未打开的另一个成员被 prune。审阅时对 interrupted 事件增加了失败复现和回归，记录 group-repair-barrier-before.log。

旧房间没有 callBatches 时保持原字段形态；SDK-free 旧夹具可继续读写，用户原 prefs 保留。新的批次字段带独立版本；损坏、重复成员或未来版本使团队只读，不能重置或覆盖原文件。夹具另验证一个成员已交回结果后再次重开，最后一个成员返回 PASS 仍能唤醒调用方。内部批次不会进入公开 room view；DSH 新增单独的 endpoint 回归覆盖存储保留与展示投影。

### 17.1 最终检查和产物

| 检查 | 观察结果 |
| --- | --- |
| Core build/test/pack | passed；71 个入口，18 passed、0 failed、0 skipped，含显式实际 Electron 启动 |
| 非相邻 Core ci --ignore-scripts --offline/build/test/pack | passed；最终审阅修复后同步对应源码/夹具，再跑 build/test/pack；包逐字节一致 |
| 实际 Core tgz | SDK-free 完整边界夹具 passed，含旧团队与部分完成批次；worker/adapter/Electron/原生 Runtime 共 5 passed、0 skipped |
| DSH build/原旧测试/integration/pack | passed；1889 passed、4 原有 skipped；115 集成 passed、0 skipped；18 项原有排除未变 |
| 新增公开房间投影测试 | passed；1 项单独执行于最终生产代码；原存储保留批次，公开 room 不带该字段。此前 1889 项全量通过，不把该新增项伪称已包含在此前全量命令中 |
| 原生群聊回归 | passed；6 项 Host/projection 外层测试内含单成员群恢复、并行群恢复；真实 Native Session，假 CLI，不使用真实模型 |
| 非相邻 DSH ci/Core 导入/build/integration/pack | passed；115 集成；最终 Core 固定后再次导入/build/integration/pack；源码包、独立包、桌面安装副本一致 |
| 来源与原生桥接 | Core 测试核对 92 个 Orca 文件固定哈希；无新 npm 依赖或原生源码变化，未重编译 Rust，实际 Runtime 使用既有独立 Windows 二进制 |
| Core 0.1.11 | SHA-256 a9bd4c23e7e519eed30906ded78039e34c374525dfd9737bfbd7d349cb450125；1621863 字节、394 文件 |
| DSH 0.1.21 | SHA-256 5172dbdd083607770c28d4262b905a22f16a2fe50eea14e973c3d91383654d69；7130897 字节、729 文件 |

Core 最终记录为 group-batches-reviewed-core-*、group-batches-reviewed-independent-core-*、group-batches-reviewed-artifact-*；DSH 最终为 group-batches-reviewed-dsh-*、group-batches-reviewed-independent-dsh-* 和 group-batches-public-view.log。此前在 Core pin 正在替换时，DSH 打包一致性检查拒绝不匹配产物（group-batches-final-dsh-pack.log）；该次 failed 不算通过，固定最终 Core 后重打包通过。中间 Core c5cf65d3… 不用于最终验收。

### 17.2 真实桌面并行群聊

原生插件管理器安装最终不可变 group-final-dsh-chatchat-0.1.21.tgz，operation-UsvKFC/pnpm.log 显示更新至 0.1.21、added 1、Done in 11s；安装后的 729 个包文件逐个匹配 tgz，394 个 Core 文件匹配 manifest 和固定 SHA。使用原隔离 dsh-gui profile，保留旧 Bot、群聊、历史及语音入口。只在该 profile 通过界面为 Core017-Pi验收 明确选择 Pi 所需权限，没有修改产品默认权限或真实资料。

通过原 UI 选择 Core020-WorkerRecovery 为管理员，Core019-Worker验收 和 Core017-Pi验收 为两个成员。全部为隔离 fake Pi，管理员返回两个 @ 调用，成员分别等待不同的文件信号；没有真实模型调用。首轮桌面脚本按 run.list 顺序推断成员身份，等错成员，导致一个假进程超时。group-desktop-* 保留该失败，不当作正常双成员完成证据。随后按房间持久 session 映射取得每个 RunId，隔离 fixture 允许五分钟操作时间，不改变生产超时。

最终群 session-b8139951-8b95-4ed9-b356-be144ff6deea，第一成员运行 5f13eafe-2dfa-4dae-b454-b91ef1337be7，第二成员运行 be50e8cf-878b-461c-b7a5-b4db3b516cd1。两者开始后保存同一批次、pending 两人。原生菜单 clean 退出 DSH PID 41596 后，原 worker PID 50764/generation 4de98fa5-cb87-4b29-a954-f784ddfca072 及两个运行仍为 running，磁盘批次仍有两人。

桌面关闭期间只放行第一成员，再冷启动。第一成员回执确认、原回答恢复，批次 pending 仅剩第二成员；第二运行尚无终态，CLI trace 仍是 3 条（管理员初次 1、成员各 1），管理员没有提前调用。再放行第二成员，最终 trace 为 4 条：两个成员各一次、管理员初次和最终各一次。群日志两条成员结果与一条汇总各出现一次，批次字段移除。独立解压两个原生压缩会话，均有且仅有一条携带对应原 RunId 的完整回答，与 worker 的单次 created/ack 对应。

group2-desktop-before.json、group2-desktop-after-exit.json、group2-desktop-first-restored.json、group2-native-first.json、group2-native-second.json、group2-desktop-evidence.json 保留机器证据，截图为 group2-desktop-recovered.png。当前隔离实例 PID 60328、窗口 10816464；后续操作须重新核验，不复用过期进程标识。

### 17.3 当前限制和后续

截图中旧被中断 group_relay 仍显示既有“群里的回复显示不出来”占位；恢复后的成员结果、管理员标识和最终汇总正常显示。本批没有修改这个旧轮次显示，不能把整个群聊 UI 的中断体验记为全部完成。它也进一步说明：CLI 独立保活加业务恢复仍不是完整团队业务 daemon；桌面关闭期间没有继续由宿主执行调度/工具。

完整 Bot/群服务的单写入者移交、审批/工具恢复与投递事务、账号撤销、进程树/Job Object、输入背压、Terminal UI、holder 升级及 P5–P7 继续保留。新增批次数据不承诺旧版本降级运行能保持恢复语义。真实模型、真实录音/语音、整机重启和其他操作系统未运行；没有提交、推送、发布或初始化 Core Git。完整目标尚未完成。


## 18. Windows worker CLI 进程树归属（Core 0.1.12／DSH 0.1.22）

本批补齐 P4 的一个执行边界，未把完整 P4 或 P0–P7 标记完成。只给显式 worker 模式的四类 CLI 与 Pi 版本探测接入 Windows 原生进程拥有者；原嵌入模式、宿主原生会话/界面及数据形态不变，无新增依赖，92 个 Orca 固定源码哈希仍通过。

### 实现与边界

Core 的 `native/cli-host` 是无第三方依赖的 Windows stdio 启动器，源码随 Apache-2.0 Core 包保留。它先暂停创建 CLI，将 CLI 放入非继承、禁止 breakaway、kill-on-close 的 Job Object，再恢复主线程。启动器持有实时 worker 进程的同步句柄，CLI、启动器或 worker 退出时结束该进程树；协议流直接使用原 stdin/stdout/stderr，不转成终端文本。不按历史保存的 PID 杀进程；保存 PID 的保守恢复检查保留。缺少原生启动器时拒绝 worker CLI 执行，不降级成无监督启动。

源码接线限于共享 CLI launch、四个驱动的 worker 标志、WorkerJobs 启动参数以及构建/打包。`build:native` 生成启动器，`build` 复制到 dist/native，Windows 打包检查该文件存在。正常 Node/DSH 导入不自动启动它。Windows 系统语义见 [Job Objects](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) 与 [CreateProcessW](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-createprocessw)。范围是普通 CreateProcess 后代，不承诺收回独立 Windows 服务、计划任务或 WMI 启动的进程；其他平台进程树监督仍待开发。

### 回归与产物

实施前的依赖-free Rust CLI 夹具实际复现：主 CLI 结束后后代进程残留。最初 Node CLI 夹具会带入 Node 自身的清理行为，不能证明该漏洞，故改用外部 Rust 程序；未把最初临时目录清理报错当成生产复现。最终检查覆盖原始 UTF-8 stdio、中文/空参数/引号/尾反斜杠、cwd/env、退出码、普通 batch 启动、启动器/worker 丢失、CLI 正常退出、无关兄弟进程继续存活，以及原生启动器缺失时不执行。进程已退出与 Node close 事件到达存在时间差，夹具最终等待 close 后才核对退出码。

| 检查 | 结果 |
| --- | --- |
| Core build / test / pack:release | passed；19 passed、0 failed、0 skipped，显式启用实际 Electron 启停 |
| 原生 build:native / test:native | passed；新启动器 1 项、既有桥 5 项单元与 2 项集成通过 |
| 独立 Core | offline ci --ignore-scripts、原生构建、build、19 项、pack passed |
| 实际 Core tgz 目录外检查 | 6 passed、0 failed、0 skipped；CLI 树、四驱动、worker adapter、Electron、原生终端 |
| DSH 最终旧功能回归 | 1890 passed、0 failed、4 既有 skipped；18 项历史排除不变 |
| DSH 最终集成 / 包 | 115 passed、0 skipped；build / pack passed |
| 独立适配器 | offline ci、导入固定 tgz、build、115 项、pack passed；插件包与源目录逐字节相同 |
| Core 0.1.12 | SHA-256 10bda873fb940a0d3bd3549da87411e16f5670d82e3c29fba510d43ef9f364d7；1693347 字节、399 文件 |
| DSH 0.1.22 | SHA-256 ef10332132916251425cf21af06ce1c3cc2a68c624e0f62da7da2cf16716583a；7196746 字节、734 文件 |

独立 Core 包 SHA 为 8992276ab45efbd4aafebedc757328e6ade747d996b6166f670d0e342a1a97ca。399 个文件中，仅独立编译的 chatchat-cli-host.exe 不同；两份 EXE 大小均 120832 字节，差异限于 PE 时间戳与调试标识。没有为了字节一致额外改造编译器。适配器均使用上表同一个固定源产物；两份 Core 原生构建分别通过检查。构建工具 rustfmt 未安装，格式化检查 not run；未更改全局 Rust 配置。一次错误的 npm exec 调用了 npm 的 node 包安装流程，只发生在隔离缓存；已停止该自有进程树，最终检查直接使用既有 Node，不把这次运行算作通过。

### DSH 实际安装与桌面检查

继续使用第 14–17 节隔离 dsh-gui profile。先通过 API 确认旧测试 worker 无 active / waiting-tools 任务，再正常停止它，使新启动采用当前包。原生插件管理器安装不可变 ownership-final-dsh-chatchat-0.1.22.tgz；operation-bK92EU/pnpm.log 显示从 0.1.21 更新至 0.1.22、added 1、Done in 8.7s。安装后 734 个文件与 tgz 全部相同，Core 399 个文件与固定 manifest 全部相同。旧 Bot、群聊、原生历史、输入与语音入口保留。

通过 Core020-WorkerRecovery 原生输入框发起受控假 Pi 调用，实际进程关系为 worker 60100 → chatchat-cli-host 12208 → CLI 16500 → 夹具子进程 49060。启动器路径确属安装包 lib/core/dist/native。使用应用菜单真正退出桌面 PID 60328 后，四个后台进程仍在，原 RunId 06f2498c-acd1-41eb-8a9b-e3b98af3f82c 仍 running。界面关闭时释放夹具，worker 完成原调用。冷启动桌面后，UI 显示 Ownership desktop result from the original run.；独立解码原生多帧 zstd 日志确认完整 assistant/message 恰好一条，携带同一 RunId，worker 已确认交付，CLI prompt trace 恰好一次。未重新发送模型任务。

最后确认测试 worker 无活动任务后正常 stop，worker、启动器、CLI、夹具子进程全部退出；隔离 fake-pi 已从备份恢复。当前隔离桌面 PID 29968、窗口 13965754 保留供查看，后续必须重新核验标识。真实用户 profile、其他 DSH 窗口和模型额度均未使用。

日志目录仍为 chatchat-runtime-check-4o351mnv：process-tree-before-rust.log 是旧行为失败；ownership-reviewed-core-*、ownership-reviewed-independent-core-*、ownership-actual-tgz-runtime.log、ownership-reviewed-dsh-*、ownership-independent-dsh-* 为最终检查。机器证据为 ownership-install-verification.json、ownership-desktop-before.json、ownership-desktop-after-exit.json、ownership-desktop-completed.json、ownership-native-persisted.json、ownership-desktop-evidence.json，截图 ownership-desktop-recovered.png。

完整团队业务仍由 Host 调度，尚不是“关掉 Host 后继续全部 Bot/群工作”的完整服务。单写者接管、工具/审批恢复矩阵、账号撤销、终端界面/输入背压、远程配对、能力矩阵和跨平台包仍需继续。真实模型、真实语音、其他系统和整机重启未验收；第 17 节旧 interrupted relay 显示提示仍待处理。


## 19. 失败锁只读、原生执行检查与状态同步（Core 0.1.13／DSH 0.1.23）

本批沿 P4 的接管路径修复现有存储与执行边界，未新增另一套团队引擎，也未把完整后台服务或 P4 标记完成。无新增依赖、用户持久化字段或第三方源码改动。默认嵌入模式保留。

### 失败复现与改动

1. 原 Core 获取 state.lock 失败后将 lockBroken 作为放行条件，仍持久化迁移和修改。SDK-free 夹具以合成 EACCES 复现 readOnly() 返回 undefined；旧 DSH 测试原本也明确期待无锁保存。现在锁获取/重新获取失败会明确只读，不持久化迁移、不递增保存 revision、不让排队写入越过最终检查；仍能读取及跟随其他写入者。修复文件系统后需重载插件/宿主运行时才恢复写入，仅刷新网页不重建运行时。
2. 原只读窗口仍能从 Bot 的原生输入调用到会话写入器。回归先证明 fixture/native-writer 被调用；现在统一 assertSessionWriter 在 DSH 原生 prompt 提交前检查，Store 的可选 onPreStep 端口也检查后台 follow-up。覆盖 Bot 私聊、群成员、群自己的会话、旧分段与所属 DSH Agent；普通原生会话保持原流程。实际 DSH AgentLoop 夹具确认只读时这些团队会话都不进入模型后端，普通会话可执行，安全接管后 Bot 可执行。
3. 首次桌面检查发现：已恢复写入，但侧栏仍显示旧只读提示。原因是所有权不改变团队 revision，原 state 增量没有携带该字段，客户端也没有在 live-only 回答中合并它。最终仅把 readOnly 加入已有 live 缓存与客户端增量合并；保持原完整回答字段，省略字段时不误清除状态，不为刷新提示写团队文件。服务端及真实 pull 函数的回归分别先失败再通过。

源码改动集中于 Core store.js；DSH 的 host/store.js、host/turns.js、host/channel.js、client/index.js 负责端口与界面同步。原生 Session、消息、输入和工具实现继续由宿主提供，未改写成第二套会话引擎。

### 最终检查与固定产物

| 检查 | 结果 |
| --- | --- |
| Core build / test / pack | passed；19 passed、0 failed、0 skipped，含实际 Electron、92 个 Orca 固定哈希与新增 SDK-free 旧数据/失败锁/执行检查 |
| 独立 Core | offline ci --ignore-scripts、build、19 项与 pack passed |
| 实际 Core tgz | 目录外 SDK-free 核心夹具 passed；运行时 6 passed、0 skipped |
| DSH 定向 | 存储/锁/原生提交 90 passed、1 既有 skipped；状态同步 84 passed、0 skipped；实际 AgentLoop 执行检查 passed，均在最终全量范围内，不重复相加 |
| DSH 最终旧功能 | 1895 passed、0 failed、4 既有 skipped；18 项历史排除未变 |
| DSH 最终集成 | 116 passed、0 failed、0 skipped；含实际 SDK 的所有权、旧 worker 私聊及串行/并行群恢复 |
| 独立适配器 | offline ci、固定 Core 导入、build、116 项、pack passed；最终插件包逐字节一致 |
| Core 0.1.13 | SHA-256 1cb2984668851b71ce5e0e33b08750df5bc762efab870a5b7ae913026e4b49a4；1694340 字节、399 文件 |
| DSH 0.1.23 最终包 | SHA-256 8167719775c080cdc621aa761269f1be15b49445aa9ba608471583146629f44b；7197882 字节、734 文件 |

独立 Core SHA 为 e613edf9ac7eaa3f7131704078f5933a6386b86fb0a4cb77770ea233d7073d6a；仍仅独立编译的 Windows CLI 启动器 PE 元数据不同，其他文件一致。原生 Rust 生产代码/二进制未改，不重复重编译原生套件；进程树和原生终端夹具本批仍通过。没有使用真实模型或额度。

### DSH 桌面安装与读写接管

沿用隔离 dsh-gui profile，未触碰其他 DSH 窗口或真实用户目录。首次原生插件管理器安装初版 0.1.23（a27327d5…，operation-3XYkX5，Done in 7.3s），734 文件核对一致。正常关闭桌面后，让独立测试进程 67672 持有团队锁，再冷启动隔离桌面。只读提示显示真实持有者；两次发送同一输入均在宿主提交前被拒绝，diagnostics.jsonl 有对应 bot/read-only 记录，团队文件、目标原生 zstd 会话文件哈希和 CLI trace 次数均未变。

正常释放该测试持有者后，再明确点击发送同一输入。worker 37740 的 RunId 34a798bf-c2c8-4c0b-9762-4be97b4fb201 完成并确认交付，CLI trace 从 4 增到 5；独立解码原生拼接 zstd 日志确认完整 assistant/message 恰好一条。桌面显示 Isolated private fixture response.，旧 Bot、群、历史和语音入口保留。然后停止无活动任务的自有测试 worker。

该过程发现只读提示缓存，最终包修复后经原生插件管理器再次安装不可变 team-owner-reviewed-dsh-chatchat-0.1.23.tgz（operation-LJI5a2，added 1，Done in 7.1s）。最终 734 文件全部匹配 tgz，Core 399 文件匹配固定 manifest；初版与最终包的 403 个 Core/提交检查相关文件逐字节一致，因此上述提交/执行证据仍适用于未变代码。初版 a27327d5… 不作为最终发布包。

最终包另做实时提示实测：在空闲隔离实例中，用受控夹具替换该 profile 的锁标记来模拟失去所有权，测试持有者为 32572；界面不重载即出现只读提示。释放夹具后，原宿主 16272 重新持锁，提示自动消失。全程团队文件哈希和 revision 109 不变。此夹具验证的是感知、拒绝和界面同步，不是 OS 级原子互斥接管。两种测试持有者和自有 worker 均已退出；当前桌面 PID 68532、窗口 30215388 保留，后续必须重新核验。

最终日志仍位于 chatchat-runtime-check-4o351mnv。team-owner-before.log、team-owner-native-admission-before.log、team-owner-live-client-before.log 记录旧行为失败；team-owner-final-core-*、team-owner-independent-core-*、team-owner-actual-tgz-*、team-owner-reviewed-dsh-*、team-owner-reviewed-independent-dsh-* 为最终检查。最终证据为 team-owner-reviewed-desktop-evidence.json、team-owner-desktop-refused.json、team-owner-native-persisted.json、team-owner-live-before.json、team-owner-live-after.json 与最终安装文件核对；截图 team-owner-desktop-refused.png、team-owner-desktop-recovered.png、team-owner-live-locked.png、team-owner-live-unlocked.png。最初客户端夹具因 CRLF 没匹配函数，只算夹具错误；统一换行后才复现真实的旧提示未更新。

未完成项仍包括完整团队后台服务、原子所有权交接与单写者恢复、工具/审批恢复矩阵、账号撤销、终端界面/背压、远程与平台包。真实模型、语音、其他系统及整机重启未验收；旧 interrupted group_relay 显示提示仍待处理。

## 20. Core 0.1.14 可选终端渲染边界（DSH 尚未接入）

本批只修改独立 Core 的浏览器可选入口、构建/产物检查、依赖许可与回归；DSH 生产代码、固定 Core 引用和已安装 0.1.23 均未改。默认 Node/纯客户端入口仍不加载 DOM、React 或宿主 SDK，现有业务执行与存储格式不变。Core 新入口 `chatchat/terminal-view` 使用固定 xterm 6.1.0-beta.340、FitAddon 0.12.0-beta.336 和已有 Unicode11/Orca Unicode provider，不另写终端模拟器。

### 已验证行为与修正

- 使用实际 holder 仿真器生成 normal、alternate 和残缺转义快照，再由真实 Chromium 中的渲染模块恢复；覆盖中文、ZWJ emoji、普通屏幕保留、备用屏幕退出和转义续接。
- 默认只读，授予显示端控制后才发送输入与尺寸；释放后拒绝键盘发送，恢复快照必须先释放控制。真实键盘 hello、Ctrl+C、方向键与 SGR 鼠标报告通过；粘贴及与 CPR 字节相同的修改 F3 输入通过。
- 快照和实时查询不产生显示端重复回复。最初按解析器拦截查询的方案，在补充的混合 OSC SET/query 回归中失败，会丢掉颜色设置；改用固定 xterm 的输入来源标识，保留显示副作用和真实按键。该内部 API 已明确标为版本兼容点，升级必须重验。
- 输出队列上限 8 MiB、尺寸上限 400×200、无效快照拒绝且保留已有画面；销毁拒绝未完成 write，释放观察器、事件、样式和终端，重复销毁安全。

### 本批证据

| 检查 | 结果 |
| --- | --- |
| Core build、完整 npm test、pack:release | passed；20 passed、0 failed、0 skipped，显式开启 Chromium 和既有 Electron Node 运行检查 |
| 独立目录 offline ci --ignore-scripts、build、完整 test、pack | passed；20 passed、0 failed、0 skipped |
| 两份实际 tgz | 逐字节一致；SHA-256 ab689a903b3eed58412107b3a13d7edbfd9f3db69e7c7d64039e78a75f5a2b6c；2135768 字节、403 文件 |
| 对比 Core 0.1.13 实际 tgz | 392 文件逐字节不变、0 删除；新增浏览器 JS/map 与两份许可；7 处清单/说明更新，原 Node 运行模块全部未改 |
| DSH 安装与本批旧功能套件 | 本批未运行；DSH 生产与固定产物未改，安装仍是第 19 节的 0.1.23/Core 0.1.13，不将旧证据记为本批新跑 |

日志位于 chatchat-runtime-check-4o351mnv：terminal-renderer-final-core-*、terminal-renderer-independent-*、terminal-renderer-view.log 与 terminal-renderer-evidence.json。terminal-renderer-mixed-colors-before.log 是真实的混合颜色回归失败。早期用打包 DSH EXE 运行任意 Electron 脚本超时、系统 Chrome 路径/调试策略检查失败仅属于测试运行器排查，最终使用显式 SEAL_TEST_CHROMIUM 指定的隔离 Chromium 通过。错误运行器未作为桌面验收，也未保留到测试实现。

### 仍需完成

浏览器组件尚未接上 Runtime 传输、资源授权、服务端输入租约和 DSH 终端页签，不能当作完整终端可用。后台颜色/主题查询权、原始二进制鼠标、平台 PTY 打包、输入背压与升级仍待验收；本批未启动或安装新的 DSH 插件，两个既有测试实例保留。完整团队后台、原子所有权、审批/工具恢复、账号撤销、远程与 P6/P7 继续保留在总计划中。没有真实模型/额度、真实语音、其他系统或整机重启实测。

## 21. DSH 终端接入与热升级验收（Core 0.1.16／DSH 0.1.25）

本批推进 P4 的终端闭环，继续复用 Core Runtime、Orca PTY/Unicode/颜色校验及宿主原生会话。只在现有 conversation.view 注册可选页签；不开页签不加载浏览器终端，打开页签不创建命令，点击新建才启动当前会话目录下的默认 shell。未引入第二套 Bot、群聊、文件、语音或模型服务，原嵌入执行默认不变，无用户 JSON/localStorage 格式迁移。

### 改动与回归边界

- Core 的 terminal-bridge 由宿主提供认证、会话归属、运行目录和程序；浏览器不能选择任意命令路径。集成身份/epoch、宿主销毁、会话删除和只读状态在请求及异步返回边界检查。只允许当前会话前缀的终端和对应 viewer；已有服务只能连接，缺失原生包时不回落到 PATH 或相邻仓库。
- 新建取得输入租约，重连只观察，接管、释放和停止分别处理。轮询重复回复可重放，输出缓存有界并在溢出后恢复快照；串行输入按 Unicode 字符分块，过量粘贴整批拒绝且不自动重发。切换 Bot、只读变化及关闭视图释放输入与订阅，终端继续运行。
- 前后台颜色查询权分开：holder 应用真实视图属性，渲染端保留 OSC 设置但抑制合成回复。真实 Windows ConPTY 只将本机实测可见的 CPR 交到 Node stdin；完整 OSC 精确回复在实际仿真器边界另验，不能把该分层证据扩大为所有 Windows TUI 协议通过。子 shell 去除宿主继承的 ELECTRON_RUN_AS_NODE，显式调用环境仍保留。
- 初版直接导入 xterm 使 4 项 Node/VM 集成检查因 navigator 缺失失败。改为页签挂载时懒加载，修复后全量通过，没有在测试里伪造 navigator。
- 实装 0.1.24 后，旧 Node 包导出缓存导致新建报 ERR_PACKAGE_PATH_NOT_EXPORTED，未创建终端进程。回归先缓存旧导出表再替换清单，复现失败；Core 0.1.16 改为通过一直存在的 package.json 导出定位并校验本机二进制。实际热升级 0.1.25 后创建和输入成功，不能把 0.1.24 当成通过桌面验收的最终包。

主要文件：Core src/runtime/native.js、terminal-bridge.js、holder.js、terminal.js、protocol.js、src/client/terminal.js 和对应测试；适配器 src/host/terminal.js、runtime-scope.js、channel.js、src/client/terminal.js、index.js 及 tests/terminal-host.test.mjs、terminal-view.test.mjs。CLI 既有作用域算法抽到 runtime-scope，原 worker 路径兼容。

### 检查与产物

| 检查 | 结果 |
| --- | --- |
| Core 0.1.16 build、完整 npm test、pack:release | passed；23 passed、0 failed、0 skipped，含显式 Chromium、Electron Node 和旧导出缓存回归 |
| Core Windows test:runtime | passed；2 项实际 native/PTY 测试，非 6 项；本批无 Rust 生产代码改动，复用已验的原生二进制 |
| 独立 Core build、完整 test、pack | passed；23 passed、0 skipped，与源码 tgz 逐字节一致。依赖未变，复用同目录此前通过的 offline ci，不记成 0.1.16 新跑 |
| DSH 0.1.25 build、test:integration、pack:release | passed；119 passed、0 failed、0 skipped |
| 独立 DSH offline ci --ignore-scripts、固定包导入、build、test:integration、pack | passed；119 passed、0 skipped，两份最终 tgz 逐字节一致 |
| DSH 旧功能 npm test | 本批 0.1.24 完整运行两次均 1895 passed、4 既有 skipped；18 项历史排除未变。0.1.25 仅 Core 路径热修复和版本/说明变化，复用这些未变业务检查，不虚报再次运行 |
| Core 0.1.16 | SHA-256 f7594187c1996abbd3fe8bc1d38fabc8f01a179f5bd50d6aeb8f451ca2d86eb7；2326022 字节、437 文件 |
| DSH 0.1.25 | SHA-256 1209427d2f6e19a04e0c80a8812fda0985459064675a9e3c888b14cb39b23dec；8768312 字节、777 文件 |

独立检查和 UI 回归使用隔离 HOME、DSH 数据、假 API 或回环服务；桌面安装时只读取本机 SDK/程序，未调用真实模型、真实账号或付费 Provider。一次 Python 日志打印因 GBK 编码中断发生在集成检查已通过之后；保留完整 UTF-8 结果，仅续跑尚未执行的打包步骤，没有将打印失败误记为产品失败或重跑未知命令。

### 真实 DSH 安装、退出与重连

继续使用隔离 dsh-gui，其他 DSH 窗口不动。原生插件管理器安装不可变 terminal-hot-reviewed-dsh-chatchat-0.1.25.tgz；操作 20d3ad5c-c0ca-4407-952f-c156b916b383 最终 applied/settled。安装目录 777 个文件逐个与 tgz 核对一致，Core 固定 SHA 同上。

Core020-WorkerRecovery 会话新建默认 cmd 后，真实键盘输入 echo CHATCHAT_TERMINAL_025，屏幕和后台快照均有执行结果。终端 PID 70028、RunId 259a0e45-e2b0-41c5-99d0-d3bba877e1b1；后台 runtime 65984、holder 44084、PTY bridge 36536。随后启动本地 Node 延时夹具，真正退出 GUI 68532 与 Host 16272。工具确认这些宿主进程消失而 cmd 仍在；夹具在退出观察后写完成记录，后台保留输出。菜单后台点击及 Ctrl+Q 没有完成退出，未当作成功；最终前台点击退出使精确目标窗口和宿主消失。

冷启动隔离 GUI 39948／窗口 33229438，回到同一 Bot 自动以观察者接回原 PID/RunId，屏幕显示退出期间输出。显式接管后再以真实键盘执行 echo CHATCHAT_025_REATTACHED，后台快照核实命令和结果。点击停止后状态 exited、cmd 消失；确认无活动运行后停止本批自有 Runtime，65984／44084／40272／36536／70028 均已退出。切回对话，旧结果、输入、添加文件、听写和语音对话按钮可见；未启动真实语音。最终隔离 GUI 留在原生对话供查看，另一 PID 58080 实例未操作。

旧数据核查：16 个原生记录文件仍在；3 个文件哈希随宿主重载/关闭改变，不能宣称全盘字节不变。逐个扫描 zstd 帧边界并用安装前 SHA-256 匹配，证明这 3 个文件的全部旧字节均为当前文件的完整前缀，仅追加记录，未覆盖原历史。目标会话从 123 到 124 条，只新增 session/end-seed，原 seq 119 的 durable answer 与前批保存结果完全相同。Bot 定义相同，原有群记录全部为新记录的完整前缀；一个原未配置模型的旧群在重载时追加 3 条相同失败通知，团队 revision 109 → 115，除该群 log/seq 和 revision 外其他顶层数据不变。此既有恢复现象及旧 interrupted relay 提示不属于本批终端修复，仍需后续处理。

证据仍在 chatchat-runtime-check-4o351mnv：terminal-bridge-reviewed-dsh-* 为旧功能完整检查；terminal-hot-final-core-*、terminal-hot-core-*、terminal-hot-dsh-*、terminal-hot-independent-dsh-* 为最终源码/独立检查。机器证据 terminal-hot-installed.json、terminal-hot-install-operations.json、terminal-hot-before-exit.json、terminal-hot-detached.json、terminal-hot-reconnected.json、terminal-hot-stop.log、terminal-hot-history-check.json、terminal-hot-team-check.json。截图 terminal-hot-input.png、terminal-hot-reconnected.png、terminal-hot-native-return.png。terminal-hot-upgrade-before.log 保留产品回归失败。

### 未完成及未运行

P4 整体仍进行中：完整团队业务后台、原子单写者接管、审批/工具恢复、账号授权撤销与进程终止、删除会话后的孤儿终端、调色板历史、原始二进制鼠标、完整终端升级矩阵仍待实现或验证；P5 远程/配对、P6 能力矩阵、P7 平台验收继续保留。真实模型/语音、macOS/Linux 包、手机与整机重启未运行。未提交、推送、发布或迁移真实用户数据。

## 22. 旧群恢复队列与中断轮次修复（Core 0.1.17／DSH 0.1.26）

本批处理第 17／21 节留下的两个真实验收问题，未扩充产品功能或改变存储格式。完整 P0–P7 范围保留；P4 后续仍是完整团队后台与单写者所有权交接。

### 根因与实现

1. 旧群创建消息 exchangeId 3b9a7249-6eb6-4423-a9dc-f52bbcbd2683 已被原生收件箱领取，但模型配置检查在 user/message 前失败。原恢复只在该消息事件或丢弃时清队列，所以每次重载又发送同一个 greeting，并追加无模型失败通知。Core src/resume.js 通过 Host 的原生 claimed 通知记住当前轮次的领取，在已结束的失败/完成/用户停止中清理对应队列；disposed／interrupted 的未投影输入继续保留，其他未领取消息不动。
2. 历史遗留队列由既有 turnOf／turnsOf 解析原生 inbox splices 与对应结束原因，再决定是否重发。取消、无效/不完整队列历史不被猜成领取；仍在原生 inbox 的消息优先保留。DSH src/host/resume.js 将已移除的 controller inspect 适配到既有 sessionQuery.observeSession，携带取消信号、projectionMode none，复制不可变事件后释放观察句柄；旧宿主保留原 inspect 回退。恢复仍沿用原有 Agent/inbox 检查流程，不另建历史库。
3. 旧 group_relay 的原生错误为 AbortError／ABORTED，UI 却将 Error: tool call aborted 当作回复 JSON，显示“群里的回复显示不出来”。src/client/cells.js 只对已知中断显示“本轮群聊已中断”，保留已有实时回复；真正的裁剪/损坏结果保留原解析和提示。翻译在 i18n.js；原始历史不改写。

同区域新增 Core test/resume-inbox.test.mjs 6 项，覆盖真实事件形态、旧队列、未投影输入、关闭/中断、未领取消息、取消/截断及缺少轮次编号的旧事件。适配器 tests/resume-admission.test.mjs 包含真实 DSH AgentLoop 的模型前失败与只读观察端口测试；test/tool-cells.test.js 新增已知中断与损坏提示的区分。原生测试没有注册任何模型后端或读取真实 Provider。

### 失败证据与最终检查

首次定向复现 3 项预期失败（另 2 项输入保留通过）；修复后通过。第一次完整旧功能检查又暴露兼容性错误：当 claim 与 turn 编号均缺失时，可选链两端同为 undefined，错误进入分支。10 项既有检查因此失败。补上独立的旧事件回归后仅加存在性判断，未把失败归为历史问题或增加排除项。最终重跑如下。

| 检查 | 结果 |
| --- | --- |
| Core 源码 build／npm test／pack:release | passed；29 passed、0 failed、0 skipped，显式 Chromium 与 Electron Node 检查开启 |
| 独立 Core build／完整 test／pack | passed；29 passed、0 skipped；两份 tgz 逐字节一致。依赖未变，复用此前 offline ci |
| DSH 定向恢复与真实 Native | passed；37 passed、0 skipped；工具 UI 文件 57 passed |
| DSH 完整 npm test | passed；1900 total、1896 passed、4 既有 skipped，23 suites；18 项历史排除未变，仍需在 P6 逐项复核其适用范围 |
| 源码／独立目录 build、test:integration、pack:release | passed；各 121 passed、0 failed、0 skipped，包含既有终端、私聊、串行/并行群和 worker 重启检查 |
| Core 0.1.17 | SHA-256 617702c4c3b27d1b2de6ff0556dbf778b09c83668dfc318c6f4ade10de858226；2327188 字节、437 文件 |
| DSH 0.1.26 | SHA-256 49c818b7dc4c2a52bf810d8e314142bbdf97511ae8aeb08aacd76267026b66a7；8770513 字节、777 文件，两份独立产物逐字节一致 |

未修改 Rust/PTY/Orca 固定源码或依赖，未重新编译原生套件；本批不是新一轮跨平台/真实模型验收。早期 c4eb6555… Core 和 4218e849… 适配器是旧事件修复前候选包，没有安装；最终产物以上表为准。

### DSH 原生安装和冷启动

安装前保留隔离 dsh-gui 的团队、inflight 与 16 个原生记录的哈希快照，未触碰其他 DSH 窗口。用原生管理器安装不可变 relay-reviewed-dsh-chatchat-0.1.26.tgz；操作 0b2090f7-d341-4efc-b9d9-5c77c0894436 为 applied／settled。安装后的 777 文件全部与 tgz 匹配，Core pin 与上表一致。

热升级后旧队列清空，旧群通知维持 26 条，团队完整状态与安装前相同（revision 115）。旧群界面由“群里的回复显示不出来”变为“本轮群聊已中断”，后续两名成员回复和管理员汇总仍显示。正常退出隔离 GUI 39948／Host 19760 后，重新启动 GUI 29724／Host 17160／窗口 12984274，再次确认上述显示、空恢复队列、26 条通知和完整团队状态不变。旧消息不会因为又一次冷启动被发送。

16 个原生文件保留，15 个哈希完全相同；1 个仅追加关闭记录。对变化文件按 zstd 帧边界匹配安装前 SHA，证明旧字节整体为新文件的完整前缀，未覆盖历史。旧 CLI worker 59796 属于隔离 profile 的 cli-worker 服务；查实所有运行均非 running/waiting-tools 后正常停止，PID 已退出。最终隔离 GUI 留在旧群供查看，另一 PID 58080 实例未操作。没有启动真实模型、语音、第三方远程服务或迁移真实用户数据。

证据目录仍为 chatchat-runtime-check-4o351mnv：relay-inbox-before.log、relay-interrupted-ui-before.log、relay-old-host-before.log 保留失败复现；relay-final-dsh-legacy.log 是第一次完整检查的失败，relay-reviewed-* 才是最终检查。机器证据为 relay-install-before.json、relay-hot-install-evidence.json、relay-cold-start-evidence.json、relay-final-native-evidence.json 与 relay-worker-cleanup.log；界面前后截图 relay-ui-before.png、relay-ui-fixed.png、relay-ui-cold.png。

完整团队后台服务、原子写入权交接、审批/工具恢复、账号/资源撤销、远程、手机与平台验收仍未完成。没有运行真实模型/额度、真实语音、macOS/Linux 或整机重启；没有提交、推送或发布。

## 23. 单写者文件租约与真实宿主交接（Core 0.1.18／DSH 0.1.27）

本批先修复完整团队后台所依赖的存储排他边界。原心跳过期允许夺取仍存活的写入者，同 PID 的不同 Runtime 也可能互相覆盖；过期删除过程还存在竞争窗口。首次定向测试保留 5 个预期失败，见 lease-before.log。

Core src/home-lock.js 在既有 state.lock 旁以 rename 发布已经写好唯一令牌的非空 state.lock.lease 目录。新协议竞争者只删除所观察到的已确认退出的本机令牌文件，再尝试非递归删除空目录，不能递归删除竞争胜者。旧 JSON 标记及心跳继续保留；不再把心跳年龄当作存活／复用 PID 或其他机器退出的证据。未知、损坏和外机持有者拒绝写入。此为新协议参与者之间的文件系统排他，不宣称 OS advisory lock、共享网络盘或新旧版本并行写入安全；旧版本持有者应先停止再升级。

未增加依赖或改变团队业务 JSON。新增租约元数据 version 1；旧标记夹具和未知团队字段保留测试覆盖。Core 新增 test/home-lock.test.mjs 8 项及真实进程夹具，覆盖暂停、同 PID、过期删除竞争、外机、损坏控制文件、旧标记、6 进程共 18 次串行写入、进程崩溃后恢复。DSH 两项原测试的预期改为拒绝不安全夺锁，其余原断言和历史排除不变。

### 检查与失败处理

| 检查 | 观察结果 |
| --- | --- |
| 源码 Core build／完整 npm test／真实 test:runtime | passed；37 passed、0 skipped；另 2 项原生 PTY／进程检查通过 |
| 独立 Core 最终完整 test／pack | passed；37 passed、0 skipped，Chromium 与实际 Electron 启动开启 |
| 最终源码 Electron 定向复核 | passed；2 passed、0 skipped |
| DSH 存储与原生写入边界定向 | passed；36 passed、0 skipped |
| DSH 完整 npm test | passed；1900 total、1896 passed、4 既有 skipped，23 suites；18 项历史排除未变 |
| 源码／独立 DSH build、test:integration、pack | passed；各 121 passed、0 skipped，两份包逐字节一致 |
| Core 0.1.18 | SHA-256 1d8321bd5c3b8c3130759efe8d59b873eb3881f421ddb873dc130001a922a5b7；2329223 字节、437 文件 |
| DSH 0.1.27 | SHA-256 2dbd2f2b003b924ef8e07c1708939ae738825eb065fa00629b999254c7eb982d；8771814 字节、777 文件 |

第一次独立 Core 完整检查在 Electron 临时目录清理时 EPERM，原始启动失败原因被 finally 覆盖，不能据此断言产品无故障。查明唯一遗留 worker 属于该次临时目录后停止，保留 lease-electron-cleanup-failure.json。测试补充清理前输出错误及父进程经认证停止自有临时 worker、等待退出；没有修改生产启动器。最终完整独立检查和源码 Electron 复核均通过。依赖未变，复用此前离线 ci，未宣称本批重新安装依赖或重新编译原生二进制。

### 真实 DSH 安装和交接

继续使用独立 dsh-gui。原生插件管理器安装不可变 lease-reviewed-dsh-chatchat-0.1.27.tgz，操作 5b9d9210-bcee-4f97-ad04-c4882b23c1da 最终 applied／settled。安装的 777 文件逐一匹配 tgz，Core pin 与上表相同；热升级保持完整团队状态 revision 115。

GUI 29724／Host 17160 存活时将本测试目录的旧标记心跳调旧 120 秒，再启动真实 Node 观察进程 57316。其 load 为只读，required save 和 Bot 原生执行前检查均拒绝；团队原文和原持有者令牌不变。正常退出该 GUI 与 Host 后，旧标记和租约均释放。

独立 Node 存储夹具 38460 随后获得同一目录，主动保存一次，revision 115 → 116，其他字段逐项相同；夹具只验证 Store，不启动另一个群调度器。第一次夹具缺少 keepGroupLine 端口而失败，未写团队；补齐夹具的短消息断言和名称端口后继续，不修改生产业务来迁就测试。重新启动 GUI 45744／Host 46428，界面实际显示另一进程占用、只能查看；夹具仍持有租约。通过该夹具的专用信号请求正常释放并确认其退出，DSH 自动取得新租约，只读提示消失。无需改写用户业务数据或重建会话。

最终完整团队除这次明确保存的 revision 外与安装前相同；16 份原生历史文件 SHA-256 全部相同，旧群的两名成员结果和管理员汇总仍显示。截图 lease-readonly.png、lease-reacquired.png；机器证据 lease-install-before.json、lease-hot-install-evidence.json、lease-live-observer.json、lease-holder.json、lease-handover-evidence.json，日志 lease-reviewed-*，均在 chatchat-runtime-check-4o351mnv。其他 DSH 实例未操作。

测试 CLI worker 21024 经本隔离目录的认证 API 正常停止并确认退出。清理脚本首次误读 status 而非 state，不能将该断言作为空闲证明；随后只读核查 worker.jsonl，16 个执行最终为 12 completed、4 failed，失败码为此前 LOCAL_AGENT_PERMISSION／LOCAL_AGENT_EXIT，无新增取消／中断。纠正记录见 lease-worker-cleanup-evidence.json；未修改生产逻辑。

该结果证明新版 Store 的排他和正常释放接管，不能替代完整团队后台、在途任务排空、工具／审批恢复或账号撤销的验收。P4 继续进行；P5 远程、P6 历史排除复核、P7 平台验收保留。真实模型额度、语音、macOS/Linux、手机和整机重启未运行；没有提交、推送或发布。

## 24. 可选完整原生团队宿主（Core 0.1.19／DSH 0.1.28）

本批把完整 DSH profile 装入一个自有后台进程。它继续运行同一 ChatChat Core 与原生 AgentLoop、会话、工具、审批和 Web 客户端，没有复制群调度器。服务仍是显式开发入口；默认插件启动保持嵌入方式，尚无桌面服务选择或并发模式切换。

### 代码与边界

Core src/runtime/team.js 提供 serveTeamRuntime／startTeamRuntime／connectTeamRuntime，复用既有 detached 启动、认证、有界传输、进程代次和文件锁，增加独立 team 角色、端点及 team.lock。适配器提供完整 Host 的 status／connection／close；Core 不导入 DSH SDK。重连校验显式应用身份，错误身份不会退回启动第二个服务。断开控制连接保留 Host，显式停止释放该 Host；在途 CLI worker 的取消、排空和交接仍需后续业务接线，不能把它们自动等同停止一次服务。

适配器 src/service/{index,profile,runner}.js 从显式 installationAnchor 解析已声明的可选 DSH peers，调用公开 loadProfileDirectory／runProfile；使用原生 profile 的 Web UI 和通信协议。启动前拒绝现存嵌入持有者，就绪时读取实际团队锁并调用新 runtime-status 只读接口；此接口不创建主 Bot、不发现模型。实际监听及公告 URL 必须同属本机回环 origin。profile、安装、Native／team 目录、适配器版本及 Core 包 SHA 参与身份校验。原生客户端 URL 含启动令牌，只经本机认证通道提供。

预检查要求旧嵌入 Host 已停止，不能作为并发切换或在途排空的证明。Native 会话和执行仍要求持有它们的 Host 存活；本批验证的是关闭浏览器／控制客户端后独立 Host 继续，未验证 Host 自身退出后原生模型调用仍存活。

### 失败复现与修复

1. Core 首个独立检查的计数夹具在截断写入窗口读到空值，固定 100ms 等待不能证明保活。改为记录断开前计数，在有界窗口内等待真实增长；未修改产品计时或删减断言。
2. 首轮群聊夹具假定快速纯文本回复会自动唤醒管理员。原群规则只对做过工具工作的完成批次等情形自动回报；本批保留原逻辑，成员改为明确 @管理员。此后原生后台完成了成员结果与管理员汇总，各一次，未修改 groups.js。
3. 一次原生启动超过既有 10s 预算。就绪检查原调用 state，会启动主 Bot 引导和模型目录发现；改为非引导的 runtime-status，并以回归验证原文不变、禁止调用模型目录。测试 PATH 也限制到本次执行程序与系统目录，防止探测维护者真实 CLI。
4. 非本机 URL 拒绝后的原生 profile 清理暴露晚到模型更新访问已卸载 llm。Core 新增 test/models-lifetime.test.mjs；DSH test/models.test.js 覆盖保留 uid 的 UNLOADING 状态，先失败再修复。Core 的模型目录／同步跨 await 检查 Host 生命周期，适配器按 Cordis LOADING／ACTIVE 状态判断。仅检查 uid 不足；FiberState 是 const enum，JS 没有同名运行导出，已按安装 SDK 的公开状态值适配。真实原生清理复测通过，最终错误保持本机地址策略拒绝。

### 最终检查

| 检查 | 观察结果 |
| --- | --- |
| Core 源码／独立目录 build、完整 test、pack | passed；各 39 passed、0 skipped，75 个编译入口，两份包逐字节一致 |
| 独立 Core offline ci --ignore-scripts | passed；未增加依赖，原生固定源码／二进制未改 |
| 本批 PTY／进程实测 | passed；2 项，模型生命周期修复不进入该执行路径，未重复编译原生套件 |
| DSH 独立 offline ci --ignore-scripts | passed；335 个安装包，未引入新的运行依赖；新增 SDK 声明为可选 peer |
| DSH 生命周期／只读就绪／服务定向 | passed；41 passed、0 skipped |
| 最终 DSH 完整 npm test | passed；1902 total、1898 passed、4 既有 skipped、23 suites；18 项历史排除未变 |
| 源码／独立 DSH test:integration | passed；各 123 passed、0 skipped |
| 最终源码／独立 pack | passed；两份 tgz 逐字节一致；最后仅补显式停止前提的注释，未变更执行代码 |
| Core 0.1.19 | SHA-256 62d3a34049d01e783bbf7aaa713fdade1a89865e9eca8f207509a84678708683；2332986 字节、439 文件 |
| DSH 0.1.28 | SHA-256 31ed230c1a869c4a4332a78ab632bd8ec556bcbc83eb9e43e596f30205c9cd4b；8776053 字节、783 文件 |

原生专用命令为 npm run test:team-service，需显式 SDK 安装锚点和 Chromium，Electron 安装另指定其可执行文件。它建立独立 HOME／DSH／CLI 目录，仅注册本机夹具模型。完整 Native profile 创建 Admin／Member／群，成员在文件门前等待；关闭真实 Chromium 和所有 Core 控制客户端，随后放行成员。没有 UI 时管理员完成汇总，再以同一 PID／generation 重连，原生页面显示结果且听写按钮存在。最后正常停止并用错误公告地址验证拒绝。父夹具即使超时，也经本次私有控制目录清理；不是实际语音、模型或跨平台验收。

### 实际安装包和冷启动

在原隔离 dsh-gui 的原生管理器安装不可变 team-host-reviewed-dsh-chatchat-0.1.28.tgz，操作 9ec6a86f-12e6-43ca-89d7-f25a8d0c72da 最终 applied／settled。安装后的 783 文件逐一匹配 tgz，Core pin 同上。热安装保持完整团队 revision 116、16 份 Native 文件哈希全部相同。

另外设置 CHATCHAT_TEST_PLUGIN_ROOT 指向上述已安装目录，从发布包公开 ./service 入口启动，而非开发源代码。完整原生后台群聊／重连／原生输入／地址拒绝检查再次通过，正向 Host PID 64828；自身测试 Host 均已停止。证据 team-host-installed-native-smoke.log。

正常退出 GUI 45744／Host 46428，再启动 GUI 22308／Host 13200／窗口 20188124。回到原群，旧中断提示、两名成员结果和管理员汇总仍显示，输入、添加文件、听写／语音入口保留。完整团队与安装前相同，16 份原生历史仍逐字节相同。隔离 CLI worker 72136 经认证确认所有记录为终态后正常停止并核验退出；其他 DSH 实例未操作。

日志与证据仍在 chatchat-runtime-check-4o351mnv：team-lifetime-core-*、team-lifetime-independent-core-* 为最终 Core；team-reviewed-final-dsh-* 为最终全量检查，team-release-*-pack 为最终包；team-lifetime-native-state-guard.log 记录原生关闭复测。机器记录 team-host-hot-install-evidence.json、team-host-cold-start-evidence.json、team-host-install-before.json 与安装前团队副本；截图 team-host-cold-ui.png。前期 team-host-reviewed-*／team-final-* 及保留夹具目录包含中间失败，不应与最终通过记录混用。

P4 仍需桌面模式入口、原生资源单持有者的排空与交接、工具／审批恢复、账号撤销及终端剩余矩阵；P5 远程／配对、P6 完整性与历史排除审查、P7 平台／升级验收继续保留。真实模型额度、实际语音、macOS/Linux、手机和整机重启未运行；没有提交、推送、发布或迁移真实用户数据。

## 25. 宿主关闭失败时保留所有权（Core 0.1.20／DSH 0.1.29）

本批先处理交接的一个数据安全边界，没有增加新依赖、业务调度器或持久化字段。DSH SDK 已有原生 Session 写入锁；AgentRegistry 的 initiator 排空仅供销毁内部使用，没有复用它的私有接口，也未据此宣称可逆模式切换完成。

Core runtime/transport 原先以 Promise.allSettled 忽略宿主关闭失败，随后仍释放所有权。同步抛错还可能让监听器关闭分支来不及执行。现在并行等待宿主与监听器清理，收集失败；失败关闭控制入口、保留原所有权并返回同一个 AggregateError，后台调用记录错误。只有全部清理成功才释放锁。保留失败锁是拒绝第二写者，不能被当成成功排空，也不应手工删锁绕过仍存活的旧宿主。

新增 test/transport-close.test.mjs 覆盖同步／异步清理失败、重复关闭、拒绝接管、关闭新控制连接，以及正常清理在完成前持锁、完成后可接管。先在旧编译产物复现两项失败；同步失败残留监听器，终止经过命令行核对的本次测试父／子 Node 后，修复再跑。未终止其他程序。

| 检查 | 观察结果 |
| --- | --- |
| Core 源码／独立 build、完整 test、pack | passed；各 42 passed、0 skipped；75 个入口，439 文件；独立包逐字节一致 |
| Core 原生 PTY／控制进程重启 | passed；2 passed、0 skipped；未改原生源码或重新编译 |
| DSH 完整 npm test | passed；1902 total、1898 passed、4 既有 skipped；18 项历史排除未变 |
| DSH 源码／独立 test:integration 和 pack | passed；各 123 passed、0 skipped；783 文件；独立包逐字节一致 |
| Core 0.1.20 | SHA-256 449552b2879c2e6dc99c6a1792f55414b2a434fad51a582f49160e211fd8ff31；2333440 字节 |
| DSH 0.1.29 | SHA-256 85b7dcdefbd33ef329de29157abdc9114f3726db1129eccaa2806b47343bc733；8777058 字节 |

源码原生团队检查再次通过，夹具 Host 53244：关闭 UI 与控制客户端后，成员结果、管理员汇总各一次；以同一 PID／generation 重连，原生输入保留；非本机公告地址被拒绝，测试 Host 正常退出。仅使用隔离目录和确定性模型，未访问真实提供商额度。

通过原隔离 DSH 22308 的原生插件管理器安装不可变 shutdown-reviewed-dsh-chatchat-0.1.29.tgz，783 个文件逐一等于包内字节，Core pin 同上。热安装前后完整团队原文相同（revision 116），16 份 Native 文件哈希全部相同。旧群两名成员结果及管理员汇总仍可在原生对话显示。证据 shutdown-hot-install-evidence.json。

已安装包公开 ./service 入口复测也通过（Host 9548），所有夹具 Host 均正常停止。随后经 DSH 的“退出并重启”执行冷启动：旧 GUI 22308／Host 13200 退出，新 GUI 51340／Host 31648／窗口 8260078 启动。团队 revision 116 及全部 16 份原生文件仍逐字节相同；机器证据 shutdown-cold-start-evidence.json。

本批复用既有 node_modules 与上一批离线 ci 结果，未重新执行 ci。所有日志及机器证据位于 chatchat-runtime-check-4o351mnv，前缀 shutdown-。完整在途任务排空／交接与桌面模式入口仍未完成，P4–P7 继续；真实模型、实际语音、macOS/Linux、手机及整机重启未测。没有提交、推送、发布或迁移真实用户数据。

## 26. 可取消排空与原生服务交接（Core 0.1.21／DSH 0.1.30）

本批实现服务宿主的显式 drain/resume/handover，继续复用同一团队业务、Native Agent、Session、ApprovalService 和原生定时任务；没有新调度器、运行依赖或用户持久化字段。默认仍为嵌入模式。桌面模式 UI、备份和嵌入／服务间接线尚未完成，P4 继续。

### 边界与失败处理

DSH src/host/handover.js 提供仅供宿主使用的 chatchatHandover 生命周期端口。排空关闭新用户发送、Bot／群创建及 Native 远程 create/fork 的接收；AsyncLocalStorage 只信任仍有效的已接收调用边界，异步返回后保留的旧引用不能绕过排空。内部 Agent 协作、在途请求、审批和交互卡片回答继续。原生定时任务按原规则触发，不临时改写任务状态或时间；频繁任务可能延长排空，用户可取消排空或通过原生任务管理处理。

交接等待入口操作、群等待者、所有 Native Agent.whenIdle（包含 status 已是 idle 的维护）、Native Session.flush 的明确确认、Core flushState；事件或 Agent 集合在检查中变化则再检查。最后一次检查到 Native 生命周期关闭之间没有 await，关闭后再次检查团队写盘。写盘失败拒绝确认；半关闭失败保持 failed，不能靠 resume 恢复成可写宿主。drainId 防止旧取消／完成操作影响新的排空。

Core flushState 只等待写入队列，不增加 revision 或重写文件；已失败的保存会继续使 flush 拒绝，直到一次保存成功。Core 团队控制新增可选 team-handover 能力、team.drain、team.resume、team.handover；只有适配器实现全部端口才公布。成功应答后才关闭控制 IPC。handover 使用现有 RPC 的无超时选项以等待审批，普通命令仍有界。完整 Native profile 的启动预算改为 30 秒，轻量角色仍为 10 秒。

### 复现与修复

1. 原生 Session 的调用身份是公开 ctx.invocation 属性，由调用 Context 遮蔽；ctx.get('invocation') 不会读到该属性。真实新建 Session 拒绝检查先失败，改为正确属性后通过。
2. 旧测试会暂存并不带 this 调用 Session create；包装器保留该形式。旧并行复制及移动／删除测试由此恢复；未放宽产品校验。
3. 订阅测试按监听器倒数第二个定位，新增事件计数监听后指错了函数。给现有 feed 回调命名，测试按该回调选择，消息／背压／视图过滤断言保留。
4. 原生审批夹具首次读取未注入属性而失败，改为明确 ctx.get 获取已存在的 ApprovalService／AgentRegistry，没有修改审批产品逻辑。
5. 并行校验触及原 10 秒 Native 启动预算；已核对该次 owned fixture PID 58384 退出后才重跑。独立 Host 测试延迟 11 秒发布就绪，验证 30 秒预算；另测交接超过普通 RPC 10 秒仍完整应答。

### 验证

| 检查 | 观察结果 |
| --- | --- |
| Core 源码／独立 build、完整 test、pack | passed；各 44 passed、0 skipped，75 个入口、439 文件，包逐字节相同 |
| Core Windows 原生终端／控制进程重启 | passed；2 passed、0 skipped，复用既有二进制，未改原生源码 |
| DSH 继承套件 | passed；1902 total、1898 passed、4 既有 skipped；18 项历史排除未变 |
| DSH 源码／独立最终 test:integration、pack | passed；各 130 passed、0 skipped；784 文件，包逐字节相同 |
| Core 0.1.21 | SHA-256 b1f42703045fe32315bb14c43a15268591b428ed1e03d18f01d875ea4e528e1f；2335000 字节 |
| DSH 0.1.30 | SHA-256 17f96a74f84d09f916d2526d1f668f7e201f8005894e4d104080930ef6fb6bf9；8782362 字节 |

继承套件通过后，最终 Core 仅调整 Native 角色启动预算；该路径由最终 Core 44 项与原生宿主检查覆盖，业务代码没有随后变更。未重新运行离线 ci，依赖图沿用上一批通过结果。所有检查使用隔离目录／确定性模型；未使用真实提供商额度。

源代码完整 Native profile 检查通过：全客户端断开后原群完成并同代次重连；第二轮拒绝新 Bot、Native prompt 和 Native create，取消后重开排空，旧 drainId 被拒；Native 到期任务在 draining 状态执行，成员的真实 ApprovalService 请求仍可从原 API 回答；成员结果与管理员汇总各一次后旧宿主退出，后继 PID／代次不同且完整团队原文不变。drain-native-team-accepted.log 的 hostPid 27796 是后继进程，夹具已正常停止。

日志和机器证据均在 chatchat-runtime-check-4o351mnv。drain-final-core-*／drain-final-independent-core-*、drain-reviewed-dsh-legacy.log、drain-final-dsh-*／drain-final-independent-dsh-* 是最终通过结果；drain-native-team-accepted.log 为源代码原生结果。早期 drain-* 的失败日志及留存临时目录保留用于复现，不应作为最终通过结果。

实际在原隔离 DSH GUI 51340 的插件管理器安装不可变 drain-reviewed-dsh-chatchat-0.1.30.tgz，784 文件逐一匹配，Core pin 同上。热安装团队原文保持 revision 116，16 份 Native 文件哈希完全相同，见 drain-hot-install-evidence.json。从该已安装目录的公开 ./service 导出再跑完整原生检查通过（后继 Host 67536），另验证原生到期任务在交接后仍是 finished，跨宿主只执行一次；所有夹具 Host 均已停止。日志 drain-installed-native-team.log。

从原生“退出并重启”正常停止 GUI 51340／Host 31648，再启动 GUI 43144／Host 24484／窗口 21237818。冷启动后仍为 0.1.30，完整团队 revision 116 和 16 份 Native 文件均保持原文；见 drain-cold-start-evidence.json。原生窗口的关闭确认因目标消失报告 foreground_unavailable，随后用窗口清单和进程退出状态确认实际已重启，未盲目重试点击。

冷启动 UI 再次打开原群，两名成员结果与管理员汇总仍显示，原生输入、添加文件与听写入口保留，ChatChat 终端页签存在。截图 drain-cold-ui.png 已视觉核对；选择群聊后完整团队及 16 份会话文件仍完全相同。

本批交接验收覆盖 Native Agent、群协作、定时任务和审批；独立原生后台 Job／原生终端资源的移交矩阵仍需核对，不能将本批扩大为全部 Native 后台资源无中断升级的声明。

桌面模式选择、备份与混合旧持有者接线、完整工具／账号撤销矩阵、终端剩余项、P5 远程、P6 历史排除复核及 P7 平台验收继续保留。真实模型、实际语音、其他系统、手机及整机重启未测；未提交、推送、发布或迁移真实用户资料。


## 27. 原生后台资源交接保护（Core 0.1.21／DSH 0.1.31）

本批修复第 26 节保留的一项真实风险：Native Agent.whenIdle 不包含独立后台 Job 与保留终端；直接退出宿主会取消 Job 和关闭终端。生产包相对 0.1.30 只有五个文件变化：宿主 handover.js、package.json、npm-shrinkwrap.json、README.md 和 MODIFICATIONS.md。Core、客户端构建与依赖图均未改变；没有新增持久化字段。

### 实现和已知边界

复用 DSH SDK 的公开 JobRegistry.list、TerminalSessionService.hasOwnerActivity 与 TerminalController.list；按当前 Agent、已加载会话、公开工作区及归档 Session id 检查。无参数 Job list 只返回无主任务，因此逐个所有者合并并按 Job id 去重。running／stopping Job、未完成 Agent PTY 分配及仍保留的原生终端都会阻止交接；终端即使退出或分配失败，也需明确关闭才释放宿主。交接不自动 kill、stop 或关闭终端。

关闭前等待 Agent、会话和团队保存，并同步再查资源；保存期间出现后台资源也不能漏过。排空期间的资源创建复用同一接收边界，允许在途 Agent 继续；Job start 保留同步 id，异步终端包装随 SDK 服务生命周期恢复。正常状态轮询不扫描工作区，排空状态只公开资源种类／id／Session id，不复制命令或输出。取消排空不改变任务和终端。

长交接 RPC 独占当前控制连接，取消用另一已认证控制连接；未改底层有界消息背压。该约束已写入 development。检查依赖 SDK 生产者释放资源的契约，不是对违反该契约、强制失败记录或孤儿进程的一般进程审计。独立 Core terminal-holder 不属于本机 Native Host 注册表，未新增宿主停止它的路径。

### 复现与验证

先补用例，原实现 7 passed、4 failed：有主 Job／PTY 等待缺失、保存期间创建 Job 后宿主仍关闭、无法检查资源时仍允许 begin。修复后针对性检查最终 13 passed、0 skipped，涵盖有主／无主去重、归档终端、取消、同步 Job API、分配入口及生命周期恢复。

| 检查 | 结果 |
| --- | --- |
| 源码 build／继承套件／集成／pack | passed；继承 1902 total、1898 passed、4 原有 skipped；集成 135 passed、0 skipped |
| 独立目录 build／集成／pack | passed；集成 135 passed、0 skipped；包逐字节一致 |
| 最后新增去重／归档用例后的聚焦检查 | passed；源码和独立目录各 13 passed；135 项集成先于这最后一个测试运行，没有声称完整 136 项重跑 |
| 源码完整 Native profile | passed；原后台群聊、审批、提醒、原生输入和后继团队检查保留 |
| 已安装包公开 service 导出检查 | passed；真实 SDK、真实受管理 Node 子进程和 Native 用户终端；后继 Host 69532 已停止 |
| 安装包 | DSH 0.1.31；SHA-256 cc12b27beb8f4ea2ed8f7781306e34acd82a3aabfb68c714bb267ec2e8650c55；8783354 字节、784 文件 |

真实 Native 用例先让 Agent 返回空闲，Job 子进程与用户终端继续。断开全部浏览器后，交接等待；从另一认证控制连接取消，原子进程仍存活。再次排空后释放生产者，等待 SDK 托管进程范围退出、job/settled 成功记录和 Job 输出交回原 Bot；用户终端仍阻止宿主退出，明确关闭它后才收到 closed。原群成员结果、管理员汇总、一次到期提醒和团队原文跨交接保持。

初次 Native 检查暴露测试夹具在同一长请求连接上排队 resume 的错误，改用既有独立认证连接；第二次暴露夹具重复关闭已释放浏览器。均未通过放宽生产校验解决。失败日志 resource-native-team.log／resource-native-team-final.log 保留，成功证据为 resource-native-team-accepted.log／resource-installed-native-team.log。测试使用确定性模型，没有提供商调用。

隔离 GUI 43144／Host 24484 安装 resource-reviewed-dsh-chatchat-0.1.31.tgz，784 文件逐一匹配；完整团队 revision 116 与 16 份 Native 文件哈希未变，见 resource-hot-install-evidence.json。原生重启后 GUI 3040／窗口 46468134，旧 GUI／Host 均已退出；冷启动文件检查仍保持原文，见 resource-cold-start-evidence.json。原生菜单和确认按钮调用报告 foreground_unavailable，但新对话框／新进程表明操作已经发生，按新窗口继续，没有盲目重放。

Core 与原生桥接二进制本批未改，沿用第 26 节通过证据；依赖未改，未重新运行 ci。桌面模式选择／升级备份／嵌入接线、剩余工具与账号撤销矩阵、P5 远程、P6 历史排除复核和 P7 跨平台继续保留。真实模型、语音硬件、手机、其他系统和整机重启未测；未提交、推送、发布或迁移真实用户资料。


## 28. 服务启动前的离线数据快照（Core 0.1.21／DSH 0.1.32）

本批继续 P4 的切换准备工作，新增显式 backupTeamService／verifyTeamBackup，并将可选 backupDirectory 接到 startTeamService。原本的嵌入入口、普通服务启动、Core 和客户端构建均不改变；没有新增依赖或应用设置字段。桌面桥接尚未完成，不能把这个开发接口等同于桌面模式选择已经交付。

现有 DSH NEXT 的客户端连接按启动时确定的载体安装，公开 reconnect 只重连当前载体；桌面桥公开 Profile 切换等命令，不提供外部团队服务接管接口。本机 dsh-desktop 源码为 2.0.20-next／SDK 0.2.1-rc.3，已安装运行时为 2.0.24-next／SDK 0.2.2-rc.5，不能直接重建旧源码覆盖当前安装来声称接线完成。按该工程的 CodeGraph 和 AGENTS 核对了 Host／客户端边界，未修改 Desktop、upstream 子模块或其依赖。

### 数据范围与失败处理

备份前要求旧团队 Host 停止，复用原 state.lock 单写入者租约；活跃、未知或其他机器的持有者不会被夺取。复制团队目录的状态、完整群消息、记忆、交接结果、私有配置及 DSH_HOME/sessions 的原生会话文件。state.lock／自身租约／独立 runtime 不复制；外部工作目录、外部 CLI 的账号和会话、宿主全局配置及浏览器存储留在原位置，本接口不宣称是整机备份。

目标必须是源目录外的新目录；通过 realpath 检查其已有父目录，junction 也不能把目标绕回源。只在本次临时目录复制；不跟随数据链接。内容以原字节哈希核对，检查原始清单、副本和再读取的源，并再次检查租约。version:1 manifest 校验通过后才发布目标。复制失败或来源变化不留下成功备份，也不删除源文件、已有目标或其他持有者的锁。新备份根在 POSIX 使用 0700，manifest 使用 0600，数据文件保留原权限；Windows 继承父目录 ACL。

verifyTeamBackup 拒绝未知版本、路径越界、缺失或多出文件、目录变化、内容损坏与链接。不提供自动覆盖恢复；恢复入口、桌面切换事务与回退矩阵继续归后续工作。startTeamService 明确要求备份时，先尝试重连同一身份的已有服务；已成功启动后的重试不会重复复制或覆盖备份，不同身份仍拒绝。

### 验证进度

先新增测试，原实现因备份模块不存在失败；实现后聚焦 backup／service 检查 12 passed、0 skipped，其中 10 项为新增备份行为。包括私有及未知数据、真实二进制原生历史、独立 Runtime 原位保留、存量目标、父目录 junction、源变化、复制失败清理、重复启动和未来 manifest 拒绝。发布前的租约再次校验先以失败用例复现遗漏，再修复；最终校验期间若租约变化，不能发布成功备份，也不删除新的持有者标记。

完整 Native SDK 夹具通过：原群聊／审批／提醒／后台 Job／终端交接检查保留；旧 Host 退出后，在新 Host 启动前生成并验证真实团队与 Native 历史备份，再启动后继服务，完整团队原文保持相同。模型为确定性夹具；没有调用真实提供商。日志 backup-native-team.log 的 hostPid 14776 是后继进程，夹具已正常停止。


源码 build、继承套件通过：1902 total、1898 passed、4 既有 skipped，18 项历史排除保持；最终源码与独立目录 test:integration 各 146 passed、0 skipped，pack 产物逐字节一致。新增租约检查之后完整重跑集成；较早的 backup-*-integration 145 项属于修复前候选，不作为最终通过证据。最终日志 backup-final-dsh-*／backup-final-independent-dsh-*，继承日志 backup-dsh-legacy.log。

DSH 0.1.32 包为 8785897 字节、785 文件，SHA-256 24ff8b9f205a5d3b64997d65e9952d45515f794a018de6828422fd97003fb14d。不可变副本 backup-reviewed-dsh-chatchat-0.1.32.tgz 与源码／独立包完全相同；较早的 3a1d2507 候选摘要已失效。相对 0.1.31，包中仅新增 service/backup.js 并修改 service/index.js、README、MODIFICATIONS、package.json 与 npm-shrinkwrap；客户端构建和 Core pin 都未变。

在隔离 GUI 3040／窗口 46468134 的原生插件管理器安装，785 文件逐个匹配。完整团队 revision 116 及 16 份 Native 会话文件保持原文，见 backup-hot-install-evidence.json。随后从实际安装目录的公开 service 导出运行完整 Native 夹具再次通过，包括启动前备份、真实 Native 历史和同一团队后继启动；后继 Host 13320 已停止。日志 backup-installed-native-team.log。


通过原生“退出并重启”停止 GUI 3040，新 GUI 53920／Host 48456／窗口 33688190 正常启动，仍为 0.1.32。完整团队 revision 116 和 16 份 Native 会话文件未变；再次打开原群后同样保持原文，原生输入、添加文件、听写入口和 ChatChat 终端页签可见，成员结果与管理员汇总仍在。见 backup-cold-start-evidence.json。确认按钮因目标随关闭消失报告 foreground_unavailable，窗口清单和旧进程退出证明操作已执行，没有重复点击旧目标。

本批未改 Core、客户端或依赖，沿用第 26 节 Core／原生桥接及依赖安装证据；未重新 ci。已检查 git diff --check、当前差异和状态；未提交、推送或发布。尚余桌面连接适配、双向模式切换和恢复界面、原生资源／账号撤销的剩余矩阵、P5 远程与 P6/P7 验收。真实模型、语音硬件、手机、其他平台和整机重启未测，未迁移真实用户数据。

## 29. 匹配版本的桌面私有交接通道（Core 0.1.21／DSH 0.1.33）

本批将现有 chatchatHandover 端口接入 DSH NEXT 原有父子进程 IPC，没有复制团队调度、替换原生客户端或改变普通 stop 语义。插件只增加 protocolVersion: 1；Core 和依赖图不变。桌面集成以 integrations/dsh-desktop-next 中的固定补丁、manifest、MIT 许可及说明交付；普通插件安装不会自动修改 DSH 可执行文件。

取得与本机安装匹配的 v2.0.24-next 源码，提交 1224167a8b480cbdd143197051a60bcb9039d7d8，SDK 0.2.2-rc.5。在独立临时 checkout 修改两处现有文件并增加 team-handover.ts，原有 dsh-desktop 2.0.20-next checkout、upstream 子模块及其他用户修改均未触碰。测试先核对原文件 LF 摘要，再在另一临时目录应用固定补丁；manifest 中的补丁 SHA-256 为 0dcf540d5a1eb0abfa30ff13a4b8c679eed082219fbf3d3be56ff896e4503404。

DesktopHostProcess.controlTeam 支持 status／drain／resume／finish。普通控制有 10 秒期限；finish 可以等待审批或后台资源，期间取消和状态查询可并发。请求编号复用原有控制序列，错误保留原端口 code；断线使未完成请求拒绝。ready 的可选标记仅公布 IPC 通道，实际插件协议在每次调用时动态检查，以支持热安装；旧 Host 保留原有 ready 形状和 stop 行为。新通道没有从公网或普通浏览器开放。

### 实际检查

新增显式 test:desktop-handover 开发命令及夹具，使用匹配源码、明确指定的安装 SDK 和 Electron。esbuild 将 Host、父进程及 WebServer 编译为共享模块图；测试布局钩子仅重定向临时构建的安装根，不改变受测交接逻辑。独立 HOME／DSH／CLI 路径和确定性模型隔离真实用户资料及提供商额度。

最终真实 Native Host PID 27424 检查通过：真实 SDK Job 的生产者运行时，finish 超过普通 10 秒期限仍等待；并发查询和取消成功且原有子进程继续；重新排空后旧 drainId 被拒；生产者完成后确认 closed，再正常退出 Host。另用三个实际假子进程检查不支持协议的旧 Host、坏回复及等待中的断线。缺失／旧协议、错误 action 和错误 status 也被拒绝。检查输出的九项断言全部为 true；夹具 Host 已正常停止。

源码 build、继承套件通过：1902 total、1898 passed、4 既有 skipped；18 项历史排除不变。源码和独立目录最终 test:integration 各 146 passed、0 skipped；13 项 handover 聚焦检查通过。最终证据位于 chatchat-runtime-check-4o351mnv，日志前缀 desktop-port-dsh-*／desktop-port-independent-dsh-*，真实 Native 检查为 desktop-port-final-native.log。较早 desktop-port-native-* 中间失败仅用于复现，不作为最终通过证据。

本批尚未增加桌面模式 UI、持久桌面 Host 接管或双向切换；现有桌面断开时的停止行为保持不变。没有运行完整匹配 Desktop 的 typecheck／Vitest／发布构建，不能称为 Desktop 发布验收。Native 检查的 Office 资源和设备能力未加载，不构成 Office、真实权限设备或实际语音验收。Core／原生桥接二进制未变，沿用前批证据，未重新 ci；P4–P7 继续。

最终 DSH 0.1.33 产物 8792717 字节、789 文件，SHA-256 a3e7f3aaad828c9604ed923a2347bb02f18465d6e23ed8f10de81c00434489a9；源码与独立包逐字节一致。不可变 desktop-port-reviewed-dsh-chatchat-0.1.33.tgz 经原隔离 GUI 53920 的原生管理器安装，789 文件全部匹配。完整团队 revision 116 和 16 份 Native 会话原文未变，见 desktop-port-hot-install-evidence.json。README 的子进程措辞修正后重新打包，两份最终包一致；之前 a79b245d 候选摘要已失效。

从该实际安装目录再次运行匹配源码的私有通道检查通过，Native Host PID 52688 已正常退出，日志 desktop-port-installed-native.log。受测 Host 在临时目录编译；这证明已安装 ChatChat 协议可用，不代表实际 GUI 的 Desktop 可执行文件已被补丁替换。

随后经原生“退出并重启”停止旧 GUI 53920／Host 48456，新 GUI 27576／Host 15008／窗口 20515804 正常启动。冷启动后仍为 0.1.33，团队 revision 116 和 16 份 Native 会话原文保持相同，见 desktop-port-cold-start-evidence.json。原群的两名成员结果及管理员汇总可见，原生输入、添加文件、听写和 ChatChat 终端页签保留；界面已实际截图核对。第一次后台菜单点击仅关闭菜单，没有据此称重启成功；重新观察后以前台路线打开确认框，随后正常重启，没有重复点击失效目标。

本批包相对 0.1.32 仅新增四份 integrations 文件，修改 handover.js、元数据及说明，共六份存量文件，没有删除文件或改变 Core／客户端构建。已核对最终差异、状态及 git diff --check；未提交、推送、发布或迁移真实用户资料。真实模型、语音硬件、手机、其他平台及整机重启未测。

## 30. 桌面后台 Host 重连与原生能力通道（Core 0.1.22／DSH 0.1.34）

本批把完整 Native Desktop Host 放到现有团队服务监督下，提供显式开发接线 createDesktopServiceClient／startDesktopTeamService／connectDesktopTeamService。继续由匹配补丁后的 DesktopHostProcess 负责原生 IPC 和关闭；Core 不导入 DSH 或 Desktop SDK，不另建业务调度。桌面设置和双向切换 UI 尚未接入，普通插件安装仍默认嵌入运行，不自动替换 Desktop 可执行文件。

Core 团队服务增加可选 host-channel 能力，由适配器校验命令、管理连接及发送定向事件。服务启动的显式环境覆盖只传给子进程，不进入命令行或修改父进程；原超时默认保留，原生文件授权可选择受校验的 15 秒请求期限。新增频道检查先在旧产物因能力缺失而失败，再通过。完整服务保持同一进程、代次和单写入者语义。

DSH 适配复用 Native 权限、文件授权、登录、通知、操作诊断和控制端口。桌面只附着一个控制连接；普通 Native Web 客户端仍由原协议承载。权限回答和拖拽取消走另一认证连接，避免长文件读取阻塞；附着租约在断开后失效，旧回复不能授权后继连接。detach 撤销该连接的待处理能力，但保留后台 Host。finish 等待已有排空端口及 Native 子进程正常退出后应答，再关闭团队服务。Native 渲染令牌只在后台首次生成，通过私有认证连接交给桌面重连，不放入状态广播或命令参数。

服务身份包括插件／Core 固定产物、安装根、Native profile、数据目录、Desktop Host 模块原字节摘要及可执行／Runtime 路径。启动前探测旧团队写者，启动后再核对实际 Native 子进程持有团队锁；缺失匹配补丁时拒绝。可选备份继续使用第 28 节接口；重连不会重复复制。旧服务身份不匹配时拒绝连接，升级协调和回退 UI 仍需后续接线。

### 检查与实际边界

新增三项 DSH 回归检查，覆盖代码／路径身份、单一附着、旧权限租约、输入校验、真实认证 IPC、长文件读取期间权限回复与取消、断开重连及通过原端口关闭。旧 Core 首次运行表现为 2 passed、1 failed（缺少 host-channel），更新固定产物后 3 passed。发布产物检查核对 ./service 的新公开函数。

Native 检查使用实际 DSH NEXT SDK 和匹配源码编译出的 Desktop Host，不是 HTTP 仿真：桌面客户端断开后原 Job 生产者仍活着，重连使用同一 Native PID 和私有令牌，Web boot injections 可再读取。交接等待超过普通十秒期限，另一个连接可取消，原生产者不被终止；新排空拒绝旧编号，最终等待 Job 完成、Native Host 正常退出及监督进程退出。另经实际 HostPermissions 请求链收到确定性的 microphone denied 快照，并通过原生文件授权读取隔离工作区文件，大小和 SHA-256 均正确。这是实际权限桥和文件读取，不是麦克风硬件授权或鼠标拖拽验收。

第一次 Native 检查失败：新增操作诊断观察器返回 false，遮蔽了桌面原有默认校验，使正常 starting 事件被当作坏 IPC。已通过随补丁导出的原校验器识别并转发，未放宽 Native 事件校验。失败进程已退出，保留 desktop-channel-native-service.log；通过结果为 desktop-channel-native-service-fixed.log，补充权限／文件后的最终结果为 desktop-channel-native-permission-file.log。两项检查均清理自身 Host 和监督进程。

源码 DSH 集成初次为 148 passed、1 failed，而独立目录为 149 passed。未将它视为通过：单独复现仍失败，并补充即时诊断，发现并行成员启动了两个 worker 候选；一方因租约竞争退出，调用者误报失败，而另一方已经启动 CLI。新增 Core 真实双进程并发启动回归先复现 1 connected／1 failed，再修复共享 startService：候选自身失败后，只在另一个本机活跃进程持有原服务租约时，继续在原启动期限内等待并认证胜出服务。不同身份仍拒绝；无效、死去、其他机器或仍指向失败候选的标记保留原启动错误，不夺锁或终止其他持有者。锁路径通过既有四类角色的共享映射读取，原存储文件名与租约协议未改。

修复后的最终 Core 源码及独立目录 build／完整 test／pack 通过，各 46 passed、0 skipped，明确指定的 Electron 与 Chromium 均实际运行。另执行 Windows Native 终端／控制进程重连两项，2 passed、0 skipped；未重新编译 Native 代码。Core 0.1.22 两份 tgz 逐字节一致，2336260 字节、439 文件，SHA-256 a3484ee54d2f80e160faf49d5592a09f656ab20320cc4127c8db478b8bfd3e6c。早期 15434a89 的候选摘要失效，不能用它对应的通过日志代替最终包。最终 Core 证据为 desktop-channel-final-core-*／desktop-channel-final-independent-core-*。

本批没有新增应用持久化字段或依赖；没有完整匹配 Desktop typecheck／Vitest／发布构建，桌面模式入口和完整切换事务尚未完成。监督进程自身退出后的 Native 恢复、完整账号／资源撤销、P5 远程、P6 完整矩阵及 P7 平台与回退仍待验收。真实模型、实际语音、手机、其他平台、整机重启未测；没有迁移真实资料或发布远程产物。

最终源码 build、worker 六项聚焦回归、完整继承套件及 149 项集成均通过；继承为 1902 total、1898 passed、4 既有 skipped，18 项历史排除未变。独立目录 build／149 项集成／pack 也通过。两份 DSH 0.1.34 tgz 逐字节一致，8799961 字节、791 文件，SHA-256 7ead496523ad04f55b98f1903aabd5158c3be25205601f5d6ad25682fea98b22。早期 3cf5f0b5 候选使用修复前的 Core，已经失效，没有安装该候选。最终日志 desktop-channel-final-dsh-*／desktop-channel-final-independent-dsh-*；最终 Native 能力检查 desktop-channel-final-native.log 通过。

原隔离 GUI 27576 的原生插件管理器安装不可变 desktop-channel-reviewed-dsh-chatchat-0.1.34.tgz；791 文件逐一匹配，Core pin 为上述最终 a3484ee5。完整团队 revision 116 及 16 份 Native 会话原文保持相同，见 desktop-channel-hot-install-evidence.json。旧群的两名成员结果和管理员汇总仍可见。

随后从该实际安装目录公开 service 导出重新运行完整匹配源码 Native 检查，通过权限查询、实际隔离文件授权、后台 Job、断开／同进程重连、长交接取消和正常退出；自身 Native Host 及监督进程均退出。日志 desktop-channel-installed-native.log。受测 Desktop Host 仍在临时目录编译，未替换实际 GUI 的 Desktop 可执行文件，也不等同于 GUI 服务模式已上线。

经原生“退出并重启”正常停止 GUI 27576／Host 15008；新 GUI 53624／Host 58732／窗口 46664742 启动。冷启动及再次选择原群后，完整团队 revision 116 和全部 16 份 Native 会话仍保持原文，见 desktop-channel-cold-start-evidence.json。实际截图核对了两名成员结果、管理员汇总、原生输入／添加文件／听写及 ChatChat 终端页签。另一个 DSH 实例未操作。

已审阅最终差异、状态及 git diff --check，保留既有修改；未提交、推送或发布。匹配 Desktop 的完整门禁、桌面模式设置与切换／恢复事务是下一步，不能把本批开发 API 和临时编译 Host 检查称为 GUI 服务模式已交付。


## 31. 桌面运行方式设置与双向切换（DSH 0.1.35）

本批保持 Core 0.1.22，继续使用第 30 节 SHA-256 为 a3484ee54d2f80e160faf49d5592a09f656ab20320cc4127c8db478b8bfd3e6c 的产物，没有新依赖。DSH 适配器为 0.1.35；配套 Desktop 补丁仍固定 1224167a8b480cbdd143197051a60bcb9039d7d8／2.0.24-next／SDK 0.2.2-rc.5，11 个文件的补丁 SHA-256 为 f8dd15def93447b7f62f89ccf2b14f2da65faaed3a16cd5984c4a75ef79fcaa0。

### 实现与兼容

复用桌面通用设置增加“随桌面运行／后台服务”。切换等待现有 Agent、Job、终端及写盘交接，等待期间可取消，也覆盖 Native 尚未返回 drainId 的取消。完成交接后，先在团队及 Native 源目录之外校验离线备份，再原子保存每 Profile 的 desktop-team-mode.json，最后启动目标 Host。旧 Profile 没有模式文件时保持嵌入且不写默认值；未知字段保留，损坏与未来版本文件拒绝覆盖。没有改变原桌面通用偏好格式。

真实联调前，增强备份边界的回归先复现了原先错误地把备份放进 home/recovery 的两项失败；现已改为源目录外的位置，自定义团队目录包含该父目录时继续向上选择。无法选到外部位置的盘根目录团队，在排空前拒绝切换。失败不会被标记为切换成功，也没有自动恢复或静默迁移。

普通退出只 detach 服务；配置重启、修复及安全策略回滚失败的清理会显式停止服务，并先断开自己的连接，避免正常停止被误报成崩溃。客户端支持 Native 尚未 ready 时的插件查询，连接断开会取消自己的无限 readiness 等待；重复停止已退出的服务可完成。权限、文件取消、登录、通知、诊断与原生输入仍走已有端口，没有增加另一套 Bot 或文件 UI。

### 执行过的检查

证据根目录：%TEMP%/chatchat-runtime-check-4o351mnv。

- passed：匹配源码 Yarn 4.18.0 immutable 安装；工作区完整 build、typecheck、11 项模式文件与运行时回归。旧 GPU 测试明确设定其“其他平台”分支的平台，避免 Windows 执行时误入应当测试后才触发的分支。
- passed：完整桌面单测 1365 项；failed：6 项；skipped：34 项。6 项分别是 diagnostics、installed-app-icon、mac-runtime、package-targets、sharp-wasm、sign-runtime 中的平台路径、符号链接权限及图片运行库预期。未修改的原始源码独立复跑同 6 文件，得到同样 6 项失败，另 45 项通过、7 项跳过。日志 desktop-mode-unit-reviewed.log 和 desktop-mode-original-failures-final.log；没有把全量门禁宣称为绿色。
- passed：verify:frontend、verify:desktop-runtime、Node verify:host，以及真实 Electron 44.7.0／Node 24.21.0 的 Host smoke 和 6 项安全目录清理。日志 desktop-mode-frontend.log、desktop-mode-runtime-check.log、desktop-mode-host-check.log、desktop-mode-electron-host.log、desktop-mode-safe-cleanup.log。
- passed：适配器源目录与独立目录各 build、152 项集成检查，均 0 skip；最终源码包与独立包逐字节一致。2 项发布包检查验证无安装编译脚本及通过原生 bundle selection 加载。最后重打包只同步文档；不把前一候选包的摘要冒充最终摘要。原有 legacy 测试沿用第 30 节未改代码的结果，未重新宣称本批全量执行。
- passed：真实 Native 交接及 Desktop 服务协议检查，包括超过 10 秒的等待、并发取消、旧 drainId 拒绝、断开／同 Native 进程重连、权限回复和文件授权；安装包重复检查结果见下方安装记录。

### 最终包与 Windows 安装验证

最终 dsh-chatchat-0.1.35.tgz 为 8,814,824 字节、791 文件，SHA-256 为 39a7a9cee5b08913bc27da6dd60eb10396e9d2e647a6e143757edfd3becdbb7f。源码 dist/ 与 terminal-bridge-adapter/dist/ 产物逐字节一致，固定副本为证据根的 desktop-mode-reviewed-dsh-chatchat-0.1.35.tgz。安装到 desktop-mode-gui/data/profiles/desktop/node_modules/dsh-chatchat 后，791 文件逐个核验，见 desktop-mode-gui-install-reviewed.json。

测试使用匹配源码编译的开发应用目录和现有同版本 Electron 的隔离副本；未替换正式 DSH 安装器、原有可执行文件或用户真实数据。完整团队与 16 份会话来自旧隔离夹具的副本；复制的旧 runtime lease 只在新副本中清掉，旧夹具未动。桌面普通退出所需的 closeToTray=false 也只保存在该测试副本。

实际通过原生桌面设置，从嵌入 Host 70752 切为服务 Native Host 18552／监督进程 68996。正常关闭 GUI 46596 后，这两个服务进程仍在；再启动 GUI 33632，连接到相同 18552／68996。随后通过相同设置反向切回嵌入，原服务与监督进程均退出，新嵌入 Host 为 15096。各阶段完整团队 revision 116 和 16 份会话文件逐字节未变；原群的两名成员结果与管理员汇总实际在界面显示，输入、添加文件、听写和 ChatChat 终端页签仍在。

两次真实切换各生成一份备份，每份 48 文件、1,118,132 字节，均由 verifyTeamBackup 校验通过。证据 desktop-mode-service-switch.json、desktop-mode-service-reconnect.json、desktop-mode-return-embedded.json、desktop-mode-verified-backups.json。最终包再次安装并冷启动后，GUI 46472／Native Host 72656 已启动，保持嵌入模式，完整团队和 16 份会话在再次选择原群后仍逐字节一致；记录 desktop-mode-cold-start-reviewed.json，实际界面截图 desktop-mode-cold-start-reviewed.png。安装包的真实 Native 协议复查也全部通过，日志 desktop-mode-installed-native-reviewed.log 的 12 个检查标记均为 true。原先隔离 GUI 53624／Host 58732 与另一 DSH 实例均未被本批替换或停止。

### 本批未覆盖

发布版桌面安装器、自动备份恢复界面、跨平台与重启恢复、完整工具／账号撤销矩阵和远程仍未完成。未消耗真实模型额度；未验收真实麦克风、屏幕、Office 或其他硬件。未发送草稿的 GUI 输入回放没有成功建立（UIA ValuePattern 写入没有进入原生富文本编辑器），因此不据此宣称该交互已验收。Core／DSH 的原有会话与输入控件未被替换。完整 P0–P7 目标仍在推进，本批结果不代表整体完成。


## 32. Worker 异步回复期间的身份撤销（Core 0.1.23／DSH 0.1.36）

本批只修复已复现的异步边界，不增加 UI、协议、依赖或持久化字段。Core 的 src/runtime/adapter.js 与 test/worker-adapter.test.mjs 是行为改动及同区域回归；Core 包清单、锁与修改记录同步版本。DSH 只更新固定核心、包版本与证据文档，原 Native 输入、群聊及桌面补丁保持不变。

### 缺口与最小修复

原来 acknowledge、inspectRequest、undeliveredForSession 和 closeSession 在 RPC 读取返回后没有重新检查捕获的账号身份或 Host 是否已经 dispose。等待期间账号切换或 Host 卸载，旧回调仍可能返回旧状态，甚至继续发送交付 ACK 或取消。新增真实认证 loopback IPC 夹具，通过门闩精确控制异步间隙：4 个入口各覆盖身份变更、dispose 和正常对照；修复前 8 个失效场景报 Missing expected rejection，4 个正常场景通过。

修复复用 runtimeScope 提供的 check，集中增加 adapter lifetime 检查，在连接建立、读取／分页／取消回复后及流式准入边界重新核验。连接建立后已失效会关闭刚建立的连接。旧回调不再继续 ACK 或取消；有效身份保持正常行为。已有四种 CLI 独立 worker 流程及 detach 语义继续通过。此检查无法撤销已经被对端接收的副作用请求，也不等于完整账号撤销与待审批矩阵已经完成。

### 检查与产物

证据根仍为 %TEMP%/chatchat-runtime-check-4o351mnv，日志前缀 worker-scope-。

- passed：Core 源目录 build；默认测试首次 57 passed／1 skipped（遗漏显式浏览器变量），随后单独运行 browser 测试 1 passed／0 skipped。独立目录 build、58 passed／0 skipped。源目录和独立目录真实 Windows Native 进程检查各 2 passed／0 skipped。
- passed：Core 两处打包逐字节一致，0.1.23 为 2,336,576 字节、439 文件，SHA-256 1f1577c36c5b755bcd0246e226d863d395c2e4ce1707c353bb15e6619dd152b6。75 个入口仅保留 Node 内置外部依赖，所有第三方来源与许可保留。
- failed then corrected：DSH 首次把 DSH_HARNESS 填成 package.json，造成重复拼接；第二次误用发布安装的 SDK 作为开发测试根，缺少 typescript 且独立夹具运行失败。均为本批测试启动配置错误，未修改产品代码绕过检查；该两次 Electron 测试运行已按精确 PID 与命令确认后停止自有进程树。
- passed：改回各自独立安装的开发依赖后，DSH 源目录与独立目录 build／152 项集成检查均通过，0 skipped，日志 dsh-integration-reviewed 和 independent-dsh-integration-reviewed。覆盖原生 Worker、群并行重启、认证、文件、终端及桌面服务边界。
- passed：2 项预编译包检查，验证无安装脚本与原生 bundle selection；安装包再次进行真实 Native Desktop 服务联调，12 项标记全 true，日志 installed-native。沿用匹配源码与明确安装 SDK；没有模型调用。

最终 dsh-chatchat-0.1.36.tgz 为 8,815,259 字节、791 文件，SHA-256 beb382af318f7be243192f285e61cfb061176de13616d22130a44cd82bb12d89。源目录与独立目录逐字节一致，固定副本 worker-scope-final-dsh-chatchat-0.1.36.tgz。审阅时发现本批 Python 默认编码误改了中文 description，已恢复 UTF-8 原文并重打包；metadata-only-repack.json 证明两候选包仅 package.json 的 description 不同，全部执行文件和 Core 逐字节相同。上述包加载及 Native 联调结果按这一明确边界复用，未将旧候选摘要当成最终摘要。

### 最终安装与数据检查

只更新 desktop-mode-gui/data/profiles/desktop/node_modules/dsh-chatchat 及该隔离 Profile 的 file 依赖，791 文件逐一校验。正常关闭旧隔离 GUI 后安装，完成校验才再次冷启动最终包；GUI 13644／Native Host 39088，嵌入模式。worker-scope-gui-install-final.json 和 worker-scope-cold-start-final.json 记录安装摘要、版本、进程及检查结果。

冷启动后再次选择原群。两名成员的历史结果、管理员汇总、原生输入／添加／听写和 ChatChat 终端页签仍在；截图 worker-scope-cold-start-final.png。团队完整原文仍为 revision 116，全部 16 份 Native 会话逐字节未变。截图中的中断提示为夹具原有历史记录。本批未发送模型消息，未替换正式安装器、真实用户数据或另两个 DSH 实例。

### 未执行与仍需完成

未重跑未变化的 Desktop 完整门禁（第 31 节仍有 6 项已在原源码复现的平台失败），未把旧 legacy 测试记录当作本批新执行。未进行真实模型／硬件、跨平台／整机重启、完整待审批撤销和远程／手机验收；开发应用启动日志仍报告隔离开发目录没有 Office runtime 与 AA bridge，不据此声称 Office 或 AA 已交付。P0–P7 目标继续推进，不能因本批通过而标记整体完成。未提交、推送或发布。


## 33. 待审批的账号与生命周期绑定（Core 0.1.24／DSH 0.1.37）

### 改动边界

Core 仅修改 src/approvals.js、src/identity-boundary.js，并增加同区域 test/approvals.test.mjs；包脚本纳入该测试，版本、README 与修改记录同步。DSH 的 src/host/approvals.js 绑定现有身份服务和 ctx.effect，src/host/runtime-scope.js 捕获身份字段值；新增 tests/approval-identity.test.mjs，补充 tests/terminal-host.test.mjs。Core pin、包版本和计划／基线同步。没有新依赖、数据库字段、协议标识或桌面补丁，保留原生输入、头像、群聊、文件和语音入口。

旧待审批记录未绑定创建时的身份，新账号可回答旧卡片，Native 卡片迟到的 allowed-once 也会被采纳。最初 17 项回归在修复前得到 1 passed、14 failed、2 cancelled（未决审批超时）；证据 approval-scope-before.log。现在 installIdentityBoundary.capture() 复用既有身份校验并捕获 accountId／epoch 值，校验不随发起 RPC 返回而失效；正常 RPC 对已接纳后台任务的既有生命周期保持不变。

审批创建时捕获 guard，原生和团队卡片的回复都在采用前重新校验。失效回复转为 cancelled；列表读取会撤回旧私有卡片，旧 ID 返回 bot/stale。插件卸载通过现有 effect 取消未决审批。独立模式保持无需统一登录；显式集成模式缺少身份端口拒绝请求。两端仍是单个竞答，不增加审批界面或另一套工具执行器。同步 Native answerer 抛错也会清理卡片和 linked signal。

检查还发现宿主可能原地修改 getSession() 返回对象。Core 身份校验和 DSH Runtime scope 现在保存字段值，避免捕获的对象一同变化导致撤销失效。回归覆盖退出、换账号、同账号重新登录、身份服务替换及原地修改账号／epoch。

### 实际执行的检查

证据根为 %TEMP%/chatchat-runtime-check-4o351mnv，本批日志前缀 approval-scope-。

- passed：Core 源目录和独立目录各 npm run build、npm test（82 项，0 skipped）、npm run test:runtime（真实 Windows 进程各 2 项，0 skipped）及 npm run pack:release。源码闭包仍为 75 个入口、仅 Node 内置外部依赖。
- passed：24 项审批边界回归，包括失效回复、Host detach、列表撤回、单次结算、独立模式与同步 answerer 错误。早期修复尝试异步调用 next 导致 linked signal 提前恢复，6 项回归立即失败；最终保留同步 next，只捕获其同步异常，全部 24 项通过。没有保留该失败实现。
- passed：DSH 源目录与独立目录各 core:install、build、27 项聚焦检查和完整 156 项集成检查，均 0 skipped。之后仅新增一条 Native 审批审计测试；两处单独重跑最终 approval-identity.test.mjs 的全部 4 项并通过，其余已通过代码未再改动。完整集成日志为 dsh-integration／independent-dsh-integration，补充日志为 dsh-native-approval-reviewed／independent-dsh-native-approval-reviewed，不把分次检查冒称单次 157 项全跑。
- passed：source test/run.mjs 本批实际运行 1902 项，1898 passed、4 原有 skipped、0 failed，保留原有 18 个历史 Profile suite 排除，日志 dsh-legacy。原生卡片、群审批、IM／浏览器等旧行为继续经过现有用例；不据此声称真实硬件或服务验收。
- passed：新增 Native 检查使用真实 DSH ApprovalService、SessionStore 和投影注册，发起真实原生审批瀑布，切账号后让 Native 侧迟到返回允许。断言原生 approval/asked 与 approval/decided 是同一 ID、各一次，最终 outcome 为 cancelled，之后正常结束 turn。没有真实模型或外部工具副作用。

### 包与安装验收

Core 0.1.24 源目录与独立目录 tgz 逐字节一致，为 2,338,329 字节、439 文件，SHA-256 49fab233c7ad56cbec3907200295032e919216a76f545712dfa4abcb3bde6e86。首次独立包未同步最后的 README，已同步文档后单独重打包并比对一致；未重复运行未变化代码的测试。

DSH 0.1.37 两处产物逐字节一致，为 8,816,715 字节、791 文件，SHA-256 6da7f74e61befc583268b26db2db06f7573d5602dd931ba25309bd7350633e5c。固定副本 approval-scope-final-dsh-chatchat-0.1.37.tgz。停止自有隔离 GUI 13644／Native Host 39088 后，仅更新 desktop-mode-gui/data 中的插件和 Profile file 依赖；791 文件全部核验，完成后才冷启动，见 approval-scope-gui-install-final.json。

安装包重新运行 scripts/test-desktop-handover.mjs，12 项标记全 true；scripts/test-team-service.mjs 也通过真实 Native＋Chromium 联调：GUI 离线后同 generation 接回，成员结果／管理员汇总各一次；原生输入保留，非本机 Native URL 拒绝；排空时拒绝新 prompt，取消后重启排空；调度跨交接仅一次；原生 Job、完成通知、终端阻塞释放及排空期间原生审批保持可用；继任 Host 与离线备份保留确切团队和 Native 历史。日志 installed-handover、installed-team；夹具使用明确安装 SDK、假模型与独立数据，并正常停止其自有 Host。

最终 GUI 16508／Native Host 23012 保持嵌入模式。再次选择原群后，原生群聊显示两名成员结果、管理员汇总、输入／添加／听写及 ChatChat 终端页签。完整团队仍为 revision 116，全部 16 份 Native 会话逐字节未变；截图 approval-scope-cold-start-final.png 已实际查看，记录 approval-scope-cold-start-final.json 在原生渲染后再次核验。截图中中断提示为夹具原有记录。本批没有替换正式安装器、真实用户数据或另两个 DSH 实例。

### 仍未覆盖

没有新增宿主登录通知协议或轮询。没有通知时，旧待审批在下一次读取或回复时撤回；本检查不能撤销已被放行的外部操作。远程设备撤销、多客户端远程控制、AA／手机、跨平台和整机重启仍待完成。未使用真实模型额度或验收麦克风、屏幕、Office；隔离开发应用仍缺少 Office runtime／AA bridge。未重跑未改的 Desktop 全量门禁，第 31 节原有 6 项平台失败仍不能称为全绿。P0–P7 目标继续，未提交、推送或发布。


## 34. 显式远程 v2 端口接入现有 Bot（Core 0.1.25／DSH 0.1.38）

### 复用范围与实际边界

本批进入 P5 的底层链路，没有新增另一套 Bot、群聊、审批、存储或调度器。Core 新增 src/remote.js，公开 chatchat/remote；DSH 新增 src/core/remote.js、src/host/remote.js，在现有 channel 安装后提供 startBotRemote／stopBotRemote，调用原 botEndpoint。只有 Host 显式传入密钥、设备授权端口并调用启动才监听；产品设置和手机入口尚未开放。原桌面模式补丁、Native 会话与输入保留。

固定 Orca 提交仍为 aaec2627345edf09d6b53cc429183264a43d78b9。本批提取原始 v2 Desktop／Client Session 及 Node 原语闭包，新增 10 份原始文件，来源清单共 102 份，逐个校验 Git blob 与 SHA-256。新增 ws 8.18.3 与 tweetnacl 1.0.3 为精确构建依赖，打入可选 Node SDK，保留 MIT／Unlicense、NOTICE 和原始源码。普通 Core／浏览器入口不加载远程包，无运行时 node_modules 依赖。构建新增单独 CJS 入口并规范裸 Node builtin 导入，避免初次 ESM 打包的 zlib 加载失败；76 个入口只外置 Node 内置模块。

客户端固定 Host 公钥，必须完成 v2 加密及协议 1 的应用认证；不回退 legacy。令牌只进入加密帧，不放 URL／日志。当前实际协商的是 xsalsa20-poly1305；没有宣称 AES 或完整 Orca 远程服务通过。JSON／帧分别限制 512／768 KiB，每连接最多 32 个在途请求、4096 个已见请求 ID，最多 32 连接，并限制发送缓冲。重复密文不会重复执行业务；断线／超时不自动重发变更。重连后调用方须查询原生业务状态，尚未提供完整快照／事件游标或跨连接幂等 SDK。

Host 授权返回 deviceId、expiresAt 和 check；认证、每次业务准入及返回重新检查。过期连接会关闭；disconnectDevice 仅断开该设备全部连接，Host 必须先撤销其授权，不能把断开连接当成持久撤销。关闭／卸载会中止在途请求，已接纳后台任务仍按原 Host 生命周期运行。长期终端订阅在断线后的清理、完整业务资源归属与每种变更的撤销边界仍须继续审查。

### 先复现再修复的两处缺口

1. 外层远程设备门禁原来在独立模式下被嵌套原 channel 绕开。新增持久化检查先得到 Missing expected rejection。Core identity-boundary.run 现在组合外部 guard、活动父 scope 与既有账号快照，原子替换前会执行设备检查，保持普通独立模式和已接纳 Native 后台任务语义。
2. 真实 fs.writeFile 门闩复现：设备在临时写入期间撤销，磁盘拒绝替换，但 theme=dark 仍留在内存，另一设备后续保存可能带入它。Core store.save 复用现有串行 writer，增加失败回调，在下一写入开始前回滚；DSH set-prefs 先完整校验草稿、串行发布，并只回滚自己仍拥有的草稿。偏好被外部替换时返回 bot/stale，不覆盖新对象。无新增持久化字段或格式。

另补回归：无效多字段偏好补丁不产生半写入；模型解析等待期间替换的偏好不被覆盖；两个设备竞争原审批仅生效一次；普通远程 send 进入原 SessionController.prompt 端口。最后一项使用假 Controller，不能称为真实模型聊天。

### 实际运行的检查

证据根为 %TEMP%/chatchat-runtime-check-4o351mnv，日志前缀 remote-v2-。

- passed：固定提交 remote-v2-client／remote-v2-server 的独立闭包构建，分别 3／9 份源文件，仍须由业务适配完成授权。
- passed：Core 源目录精确依赖安装、独立目录 npm ci（均 --ignore-scripts）；两处 build／test／test:runtime／pack:release，最终各 93 项默认测试、2 项真实 Windows Native 进程测试，均 0 skipped。可选 SDK 从独立包在没有 node_modules 的目录中完成实际加密 RPC。
- passed：实际 Electron 44.7 的 Node v24.21.0 从最终 Core 包完成加密 RPC，日志 remote-v2-electron-artifact.log。未据此声称所有 Node 22／24 平台行为通过。
- failed then corrected：DSH 首轮聚焦 17 passed／1 failed，明确发现上述内存 dark 残留；修复后源目录与独立目录各聚焦 18 passed，完整集成各 161 passed／0 skipped。随后仅补测试，两处单独运行 auth-boundary 12 项、remote-host 5 项均通过；其中比全量集成多 3 条，不冒称单次全量 164 项。
- passed：source test/run.mjs 本批实际执行 1902 项，1898 passed、4 原有 skipped、0 failed，保持原有 18 个历史 Profile suite 排除。
- passed：源目录与独立目录 build／pack；最终包逐字节相同。Core 候选摘要 3fd72de7 开头的包在 writer 失败回调修复前生成，已被最终 8b82aaec 包替代，不作为最终安装证据。
- passed：最终安装包 scripts/test-desktop-handover.mjs 的 12 项标记全 true；scripts/test-team-service.mjs 的 19 个输出字段符合预期（布尔全 true，成员结果／管理员汇总计数各 1）。使用真实 Native＋Chromium、明确匹配 SDK、假模型和独立数据，涵盖离线重连、并发排空取消、审批、Job、终端阻塞、原文继任与备份。日志 remote-v2-installed-handover.log、remote-v2-installed-team.log。

### 最终包、冷安装与历史复查

Core 0.1.25：2,481,351 字节、455 文件，SHA-256 8b82aaec64d5cdbe543f65a42433ca89071025cca1410942988de0cb99d84a45。DSH 0.1.38：8,964,619 字节、809 文件，SHA-256 bead5cce773bb3f78575cc4a4305fae15de5a48730a1170953c2e851dec2ff95。两处产物各自逐字节一致，DSH 固定副本 remote-v2-final-dsh-chatchat-0.1.38.tgz。

正常关闭上一自有隔离 GUI／Native 后，只更新 desktop-mode-gui/data 下的插件和 Profile file 依赖，809 文件逐个核验，记录 remote-v2-gui-install-final.json；校验后冷启动 GUI 30632／Native Host 61320，嵌入模式。实际选择原群后，两名成员结果和管理员汇总、原生输入／添加／听写及 ChatChat 终端页签均存在，截图 remote-v2-cold-start-final.png 已实际查看。原群中断提示为夹具旧历史。渲染后完整团队仍为 revision 116，原文及全部 16 份 Native 会话逐字节未变，记录 remote-v2-cold-start-final.json。Native 只监听其既有 loopback HTTP 地址 127.0.0.1:62833，新 Bot 远程监听没有自动启动。

没有修改真实用户数据或替换正式安装器；另两个 DSH 实例未停止／替换。本批只证明冷安装，未验证 0.1.38 热升级。

### 未执行与后续必需工作

P5 尚未完成：配对／设备管理 UI、持久密钥与授权发放／撤销、长期终端连接清理、偏好以外全部业务变更与资源归属审查、文件／快照／事件游标公开契约、AA／SSH、浏览器／手机客户端及跨机器网络。P4 发布版安装器与自动恢复、P6／P7 的既定边界仍保留，不能因底层 v2 链路通过而缩小完整 P0–P7 目标。

未消耗真实模型额度，未验收真实麦克风／屏幕／Office 或其他硬件；开发副本仍缺少 Office runtime／AA bridge。未重跑未改的 Desktop 全量门禁，第 31 节原有 6 项平台失败仍不能称为全绿。未提交、推送或发布。


## 35. 远程终端连接归属与断线释放（Core 0.1.26／DSH 0.1.39）

### 先补开放配对入口的必要边界

检查 P5 时发现，终端桥只校验团队／会话与 viewerId，没有区分远程连接。Core 新回归在旧实现得到 Missing expected rejection，DSH 端到端在旧 Core 0.1.25 得到 true !== false：另一连接读取旧视图未被拒绝。当前默认未开启远程监听；未修改真实用户数据。

复用原实现作最小修复：Core src/remote.js 每连接增加 connectionSignal，与单次请求 signal 分开；即使 RPC 已返回，连接关闭仍会 abort 该 signal。src/runtime/terminal-bridge.js 的 handle 增加可选可信连接 scope（id、signal、check），绑定视图归属、持续设备检查及断线清理，复用原 watch dispose／client disconnect。它释放观察和输入租约，不取消底层终端。原本机调用仍不需要连接 scope。

DSH src/host/remote.js 将服务端生成的连接 scope 传给原 botEndpoint；src/host/channel.js 只向原 terminalEndpoint 转交该额外参数。scope 不在 JSON body 中，客户端伪造 body.connection 没有效果。普通本地请求不能使用远程视图，同一设备重新建立的连接也不能沿用旧 viewerId，须重新 attach，再显式申请输入控制。其他设备、其他本地视图保持原生命周期。没有新增调度、数据库字段、依赖、终端 UI 或默认监听。

新增／扩展回归为 Core test/terminal-bridge.test.mjs、test/remote.test.mjs、test/native-runtime.test.mjs，DSH tests/remote-host.test.mjs。生产执行差异已与上一最终包 source map／源码逐行比较，存于证据根 remote-terminal-reviewed-diff.patch，范围为上述 4 个生产文件，版本与文档另计。

### 实际检查与失败记录

证据根 %TEMP%/chatchat-runtime-check-4o351mnv，本批日志前缀 remote-terminal-。

- passed：Core 源目录与独立目录各 build、默认测试 95 项（94 passed、1 skipped）。遗漏 CHATCHAT_TEST_ELECTRON 导致其中实际 Electron 用例跳过；随后两处分别明确设置安装路径，单独运行 runtime-launch 全部 2 项通过。没有将分次结果冒称一次 95 项无跳过。
- passed：新增真实加密远程＋Windows ConPTY 测试，远程创建 Node 回显程序，错误连接输入被拒绝；原连接断开后 status 确认控制权释放；另一设备 attach、claim、输入并收到回显，PID 保持不变，启动记录只有一条。正常停止自有 Runtime／Holder／Worker 后再清理隔离目录。源目录和独立目录最终 native-runtime 全部 3 项通过，日志 core-native-reviewed／independent-core-native-reviewed。
- failed then corrected：真实 ConPTY 新探针最初错误地从 terminal.info 读取 controlled，实际字段在 status，导致等待超时；修正探针后通过，没有为该测试错误修改产品实现。前述视图跨连接缺口则已先在 Core／DSH 夹具独立复现。
- passed：DSH 两处 core:install、build、完整 165 项集成检查（0 skipped）和 pack:release。包括原生会话、审批、群聊重启、偏好回滚、终端、文件及桌面交接。源码旧 test/run.mjs 实际执行 1902 项，1898 passed、4 原有 skipped、0 failed，保留原有 18 个历史 Profile suite 排除。
- passed：最终安装包 test-team-service 的 19 个输出字段符合预期，成员结果／管理员汇总各 1，其他布尔均 true；真实 Native＋Chromium 使用假模型、独立目录，未消耗额度。
- passed：安装包 Desktop 交接先运行嵌入分支，detachedDesktopService／nativePermissionBridge／nativeFileAuthorization 为 false（该分支未执行服务桥）；随后显式 CHATCHAT_TEST_DESKTOP_SERVICE=1，重新执行服务分支，12 个检查标记全 true，日志 installed-service-handover。没有把首次退出码 0 当作三个未执行边界通过。

### 包、安装和前台复查

Core 0.1.26 为 2,482,405 字节、455 文件，SHA-256 362ff42a1f242237f489fae90ba64d9a2e8591c09b7c58b77f5bf222c0501bbe。DSH 0.1.39 为 8,965,728 字节、809 文件，SHA-256 c8cc22d420fc1151ced9fce358cc460b1ea5a1a15dbaf128955827dee18a3153。源目录与各自独立目录产物逐字节一致。新增 Native 测试在打包后补充，test/ 不在 Core 包内，生产／包输入未再变化，未重复打包未变化内容。

正常关闭自有隔离 GUI 30632／Native 61320 后，仅更新 desktop-mode-gui/data 下的插件和 Profile file 依赖；归档路径校验、解包、809 文件逐一比对后冷启动，记录 remote-terminal-gui-install-final.json。固定副本 remote-terminal-final-dsh-chatchat-0.1.39.tgz；GUI 70928／Native 71420，嵌入模式，180 插件 active、0 failed。

实际打开原群，界面保留两名成员结果、管理员汇总和原生输入／文件／听写；截图 remote-terminal-cold-start-final.png。另实际打开 ChatChat 终端页签，控件与终端渲染加载，无错误提示，截图 remote-terminal-native-tab.png；返回原生对话。页签后台点击未切换，经观察确认无效后按既有前台授权执行一次点击，切换成功。GUI 未创建 shell 或发送模型消息；真实 ConPTY 在上述独立自动测试中验证。

原生渲染以及页签返回后，完整团队 revision 116 与 16 份 Native 会话逐字节不变，记录 remote-terminal-cold-start-final.json。另两个 DSH 实例、正式安装器与真实用户数据未停止或替换。当前仅验收冷安装，没有验证 0.1.39 热升级。

### 后续范围保持

配对／设备管理界面、持久密钥／授权发放与撤销、全部业务变更和资源归属审查、快照／事件游标与文件契约、手机／真实网络、AA／SSH 仍未完成。下一步优先复用 DSH 已有 credential grant 端口保存宿主密钥和设备授权；已找到安装 SDK 的 GrantRecord／record 接口，尚未实施或验收，不另建 Bot 可读的明文 secrets 服务。

未执行真实模型、麦克风／屏幕／Office、跨机器或跨平台测试；开发副本仍缺 Office runtime／AA bridge。未重跑未变化的 Desktop 全量门禁，第 31 节原有 6 项平台失败仍未消除。P0–P7 完整目标继续，未提交、推送、发布或迁移真实用户数据。


## 36. 持久设备授权与 DSH 配对设置（Core 0.1.27／DSH 0.1.40）

### 保持既有产品边界

Core 的可选 chatchat/remote 增加 createRemoteAccess({ storage, check })，复用现有 v2 传输，不新增登录、团队数据库、调度器或另一套会话。Host storage 提供 read／独占 modify 端口；DSH 通过已有 credentials.readRecord／modifyRecord 保存不透明 GrantRecord。密钥和设备摘要不进入 Bot secrets、团队 state.json、原生会话或浏览器本地存储。

新记录只在此前不存在的 dsh-chatchat/remote-<digest> 凭据 key 下建立；digest 包含团队 home 和集成账号，未知版本、损坏结构或公私钥不匹配拒绝使用且不覆盖原文。首次 keyPair 才创建密钥，纯 list 不创建记录；现有记录读取不重复写入。设备令牌为 256-bit 随机值，仅在持久创建成功后返回供当次展示，存储只保留 SHA-256，设备列表只返回 id、名称和起止时间。默认 30 天有效、最多 32 个有效授权，存储操作队列最多 32 个；异常不将底层存储错误中的私密值返回。

Core 的 authorize 每次从 Host 权威记录读取，捕获授权检查；持久撤销后旧检查拒绝，Host 再 disconnectDevice 关闭该设备连接。写入失败不会返回未提交令牌，撤销写入失败保留原授权；外部凭据变化 invalidate 旧授权。设备名／deviceId 表示授权槽，当前验证的是持有凭据的 Node 客户端，没有宣称手机硬件身份或真机已经验收。

DSH src/host/remote.js 的 remoteEndpoint 负责 Host 凭据与监听端口 glue；src/host/channel.js 只把 remote-* 管理请求接入原处理器。Core 远程连接不能调用这些管理命令，只能由已有 Host 管理通道发起。只能选择 Host 实际本机 IPv4 接口和有效端口，默认 loopback／44237，0 可申请临时端口；不自动改系统防火墙。启动后才创建连接凭据，重启监听默认关闭，授权继续保留。已准入的创建先保存监听地址快照，并发关闭不会解引用已移除 listener；关闭监听不撤销已持久授权。

独立 DSH 的 Bot 设置增加「远程连接」页，复用现有 Section／Row、输入、按钮与错误处理，可开启／关闭、创建设备凭据、复制和撤销。连接信息使用只读 JSON 字段，当页状态销毁即不再显示原令牌；不是一次使用后失效的短验证码。Seal 集成页继续由宿主管理平台远程入口，不添加重复设置。当前可用消费端为 Node SDK；手机导入、AA／SSH 与跨机器连接另验。

### 真实宿主暴露的适配问题及最小修复

首次 Native 联调在 remote-state 失败：Cordis 每次 ctx.get 都返回新的 traced proxy，直接对象比较误判凭据服务被替换。新增真实 Context／Service 回归又复现集成身份检查的 bot/identity-changed。现通过 Cordis 导出的 provider identity 符号比较底层身份，所有服务调用仍经过 traced proxy，没有直接调用底层实现绕过生命周期／注入边界。

src/host/identity-boundary.js 为 Core 提供按 provider 缓存的稳定身份端口；src/host/runtime-scope.js 对账号运行端使用相同身份比较；remote.js 的凭据门禁也复用它。账号／epoch 变更和真正服务替换仍拒绝，现有审批与原子写入回归保持通过。

排空回归另复现 remote-stop／remote-revoke-device 被当成新业务拒绝。现将二者接入既有 continuation 通道，仍拒绝 remote-start／remote-create-device。真实 Native 在排空期间撤销一个已连接设备，旧连接随后不能使用，其他群聊／Job／审批交接继续正常。

### 实际运行的检查

证据根 %TEMP%/chatchat-runtime-check-4o351mnv，日志前缀 remote-access-。

- passed：Core 源目录与独立目录各 npm ci --ignore-scripts、build、默认测试 103 项（0 skipped）、真实 Windows Native 测试 3 项（0 skipped）、pack:release。包含队列界限、密钥匹配、未来记录保留、存储错误脱敏、失败写入、重启授权及实际加密连接。Node 24 的实际 Electron 启动检查也在默认测试中执行，无跳过。
- passed：DSH 两处 core:install、build、完整集成各 171 项（0 skipped）。之后只补已准入创建与 stop 并发的地址快照修复和一条回归；两处分别重跑最终远程 Host／设置页、账号、审批和终端聚焦 32 项，全部通过。没有冒称一次最终 172 项全跑。
- failed then corrected：第一轮旧测试与源目录 core:install 重叠，4 个 suite 因临时缺少 lib/core/dist 文件失败（1857 项、1849 passed、4 failed、4 skipped）。这是本批测试调度错误，没有改产品代码掩盖；依赖稳定后完整重跑 1902 项，1898 passed、4 原有 skipped、0 failed，日志 dsh-legacy-reviewed。原有 18 个历史 Profile suite 排除保留。
- passed：设置页 Chromium 回归证明不自动启动、明确开启后才能创建、凭据字段可见、撤销后消失、卸载再挂载不重新展示旧令牌、关闭后停止。端口模拟仅覆盖 UI；Native 端到端另使用真实 credential provider 与实际 v2 socket。
- passed：最终安装包 scripts/test-desktop-handover.mjs，显式服务分支 12 个布尔全 true；scripts/test-team-service.mjs 的 24 个字段符合预期（布尔全 true，成员结果／管理员汇总各 1）。新增真实 Host 证据包括凭据服务持久配对、服务重启后同一 Host 公钥／设备凭据重连、撤销后旧令牌拒绝、远程客户端不能管理设备、排空中撤销。其余原生输入、群协作、Job、终端阻塞、备份与继任行为继续通过。使用假模型和私有数据，无真实额度。

Core 在固定包之外、无运行时 node_modules 的导出检查保持通过。早期 Core 候选 5376d9d7 开头的包在队列／错误脱敏／密钥匹配修订前生成，已由下方最终 c3a36b03 包替代。DSH 69afd8f6 包在并发地址快照修复前生成，也不作为最终安装包。

### 最终包与实际安装

Core 0.1.27 为 2,487,344 字节、455 文件，SHA-256 c3a36b0300886317e79b939411b6e09006855ccc17bfa5f6c0f074eee4be4f4e。DSH 0.1.40 为 8,984,158 字节、810 文件，SHA-256 b75248b756fb5063979f075164a979accc15b88dc820c0b71d4121227073eb9e。源目录和各自独立目录产物逐字节一致；固定副本 remote-access-final-dsh-chatchat-0.1.40.tgz。

正常关闭自有隔离 GUI 70928／Native 71420 后，仅安装 desktop-mode-gui/data 内的插件和 Profile file 依赖。归档路径、810 文件逐个校验通过才冷启动，见 remote-access-gui-install-final.json。最终 GUI 58904／Native 71904，嵌入模式，180 插件 active、0 failed。

真实 GUI 从账户→设置→远程连接打开页面，确认默认关闭。使用 127.0.0.1、临时端口 49381 开启，创建名为「隔离配对测试」的授权，出现撤销按钮，随后撤销并关闭监听。没有开启 LAN、复制测试令牌到外部或保留测试设备授权。截图 remote-access-settings-verified.png 为撤销／关闭后的清晰界面，不含令牌；UIA 读取凭据阶段只查询撤销按钮，没有把令牌输出到记录。默认进入截图有过渡模糊，不作为视觉验收依据。

关闭设置后再次选择原群，原两名成员结果、管理员汇总和原生输入／添加／听写、ChatChat 终端页签均在，截图 remote-access-cold-start-final.png 已实际查看。配对操作和原生渲染后完整团队仍为 revision 116，原文及 16 份 Native 会话逐字节未变，记录 remote-access-cold-start-final.json。71904 最后仅监听原有 loopback HTTP 57599，测试端口 49381 已关闭。另两个 DSH 实例、正式安装器和真实用户数据未替换；本批是冷安装，未验证 0.1.40 热升级。

### 后续完整目标仍需完成

P5 尚需完整业务资源与变更撤销矩阵、运行端／设备审计、稳定快照／事件游标／文件 DTO 与客户端契约、手机协议样例和统一界面适配、AA／SSH、跨机器网络。新建设备不是已经交付手机客户端。P4 发布安装器／自动恢复、P6／P7 的既定完整性和升级验收仍保留。

未使用真实模型、麦克风／屏幕／Office 或其他硬件。开发副本仍缺 Office runtime／AA bridge；未重跑未改的 Desktop 全量门禁，第 31 节原有 6 项平台失败仍未解决。P0–P7 完整目标继续，未提交、推送、发布或迁移真实用户数据。


## 37. 原生状态分页与断线事件同步（Core 0.1.28／DSH 0.1.41）

### 本批范围与边界

Core 可选 /sync 增加 createSyncHost，浏览器安全 /client 增加 createSyncClient；默认 Core 入口仍不启动同步或监听。DSH 的 src/core/sync.js 只重导出固定包，src/host/remote.js 连接 Host 身份和原生 feed，src/host/channel.js 复用既有 state 投影与准备流程，并保留普通 state 回答字段及原生信封。没有新增团队数据库、业务 reducer、依赖、持久格式或独立聊天界面。

sync-info/open/page/events/close 使用协议 v1。快照与游标在异步准备完成后的同一 JS turn 捕获；分页读完后才应用状态，再按游标读取后续事件。ticket 绑定可信连接及捕获的身份检查，60 秒失效、断线释放；快照最多 4 MiB、每页 128 KiB，全局缓存 32 个／16 MiB。事件使用原有 revision／live／message／stream 格式，保存不可变 JSON，最多 512 条／1 MiB，每条 128 KiB、每批 256 KiB。旧代次、溢出和票据失效显式 reset，客户端重读权威快照，过期页面只额外重读一次；没有业务请求重放或客户端本机执行降级。

运行位置以 Host kind/name 返回，不暴露用户目录或凭据。DSH onFeed 观察原事件源，保留原 SSE 字段和隐藏 exchange turn 规则。streaming.coverage=since-subscribe，每流最多 64 KiB、总文字最多 2 MiB；丢失前缀时 partial=true，不能假装完整。UTF-16 半字符跨 chunk 或裁剪边界仍能正确合并。订阅前已经发出的在途前缀不补造，结束后的完整记录继续使用原生 chat／earlier。

这是一段同步协议及适配验证，不等于手机消费界面、完整文件协议或 P5 全部完成。原生 UI 继续使用既有会话和流；同步客户端未替换它。

### 实际运行的检查

证据根 %TEMP%/chatchat-runtime-check-4o351mnv，日志前缀 remote-sync-。

- passed：Core 源目录、独立目录各 npm ci --ignore-scripts、build、默认测试 110 项（0 skipped）、Native 3 项（0 skipped）及 pack:release。包括 7 条同步回归、大 Unicode 分页、不可变事件、缓存／队列界限、过期快照单次重读、撤销和连接归属、实际 E2EE 断线重连。导出在 checkout 外且没有运行依赖时可用，客户端 bundle 无 Node／DSH 引用；实际 Electron 的 Node 24 检查也执行。
- passed：DSH 源目录、独立目录各 core:install、build、完整集成 176 项（0 skipped）、pack:release。新增 4 条真实原运行时＋E2EE 回归：超出单帧的完整状态、Unicode／隐藏 exchange、游标溢出恢复、ticket 归属／撤销与有限流尾部。已有 feed 9 条与最初新增 3 条先聚焦通过，最终新增边界包含在两处 176 项中。
- passed：源目录完整旧功能 1902 项，1898 passed、4 原有 skipped、0 failed；保留 18 个原有历史 Profile suite 排除。此次 Core 安装结束后才启动该检查，没有重复上一节边安装边测试的问题。
- passed：实际 Native scripts/test-team-service.mjs，源插件和最终安装插件各运行一次。27 个证据字段符合预期：离线群聊继续、原成员／管理员结果各 1、原生输入、排空／审批／Job／终端／备份／授权恢复保留；新增真实原生事件离线恢复、群快照与 Host 重启后重取状态均通过。脚本使用真实 DSH Host 和假模型，不消耗真实额度。
- passed：最终安装插件 scripts/test-desktop-handover.mjs，显式服务分支 12 个布尔全 true。未重新运行未修改的 Desktop 全量门禁，第 31 节原有 6 个平台失败仍不能称为已解决。

初次聚焦检查本身通过 12 项，外围 Python 打印 Unicode 时曾因 GBK 报错；没有把该外围输出失败算成产品测试失败或重新运行模型。最终以上完整检查日志为准。

### 最终产物与隔离 DSH 安装

Core 0.1.28：2,497,919 字节／461 文件，SHA-256 30e3cb9c063491cb3132d98a2f0ddc730ba449b0499c20e4cd30c3238c61165c。DSH 0.1.41：8,995,572 字节／817 文件，SHA-256 ec82a9e6707b9db7c0491a0499369f8511376b027ec46ca2011101b9c40311f2。源目录与独立目录分别逐字节一致。固定包 remote-sync-final-dsh-chatchat-0.1.41.tgz；没有发布到 registry 或替换正式安装器。

正常关闭自有 GUI 58904／Native 71904 后，校验归档路径、版本及 817 文件，冷安装到同一 desktop-mode-gui/data 内的插件并更新该隔离 Profile 的 file 依赖。remote-sync-gui-install.json 记录校验结果。其他 DSH 实例、真实用户配置和数据均未替换。

首次冷启动 GUI 17704／Native 65068 在 60 秒内未就绪，startup-entries 查询也超时，随后进入原生恢复助手。通过原“退出并重启”再次启动 GUI 48884，48,057 ms 成功。随后正常关闭并第三次冷启动，GUI 5380／Native 70212 在 6,406 ms 成功，180 active、0 failed。没有延长超时、修复／重置 Profile 或修改产品代码掩盖首个失败；原因尚未定位，不能声称启动稳定性问题已解决。失败记录保留在 logs/dsh-desktop-next-failure-2026-12-05T02-52-33-002Z-host-boot.log。

最后真实 GUI 重新选择原“second parallel recovery”群，两个原成员结果、管理员汇总、原生输入／添加／听写与 ChatChat 终端页签均存在；remote-sync-cold-start.png 已实际查看。团队 state.json 原文保持 revision 116，不增删 Bot／群。16 份 Native 历史全部保留：15 份字节一致，1 份原压缩字节完整作为前缀保留，仅追加原生 session/end-seed 一条。不能误报 16 份完全字节一致。曾用 Node Zstd 单帧解码只读到首帧，随后按 engine.bytesWritten 逐帧消费全部压缩流重核，原 27 帧／70 条完整保留，新 28 帧／71 条。证据 remote-sync-history-review.json 与 remote-sync-cold-start.json。

最终 70212 只监听原有 loopback HTTP 57258，没有开启 Bot 远程监听或 LAN。GUI 保持打开，Cua 会话 remote-sync-install 已结束。此处验证冷安装和原生渲染，未验证热升级、真实麦克风／屏幕／Office／手机／跨机器网络。

### 继续完整目标

P5 仍需完整业务资源与变更撤销审查、设备／运行端审计、文件 DTO／消息及在途历史契约、手机协议样例与统一客户端界面、AA／SSH 和真实网络验收。有限流尾部不等于完整 Native 在途回复恢复。P4 发布安装器／自动恢复、P6／P7 原计划继续；首次完整桌面超时保留为未定位风险。没有提交、推送、发布、真实用户迁移或真实模型额度使用。


## 38. 原生附件远程流与完整附件备份（Core 0.1.29／DSH 0.1.42）

### 实现与原有行为

Core 新增可选 src/file-transfer.js 与浏览器安全 src/client/file-transfer.js。Host 提供 upload、read、capabilities，负责存储和校验；传输只管理瞬态连接句柄，不建附件库或回执库。文件协议 v1 每块 64 KiB、最多 8 个句柄、60 秒无活动失效，精确声明长度、逐块背压、序号校验、Native EOF 错误不吞掉；上传不能跨连接自动续传，下载应在完整迭代成功后才提交本地临时文件。资源在 Native 存储实际结算前继续可见，断线、撤销及 dispose 均中止源流。Native 已开始的不可变提交可能留下无回执对象，不能承诺撤回已经完成的外部存储。

DSH src/host/remote.js 直接使用 Native FileUploads.uploadStream／uploadImageStream 与 attachments.readFileStream／readImage；fileEndpoint 绑定连接、账号、服务实例与写入者检查。channel.js 将逻辑 Bot／群／历史分段映射到原 Native 当前 Session，上传与发送复用同一映射。send 仍支持原 text，新增 content 只接受 text 和 Native receiptId，不接受伪造 attachment 引用；原生 admission 继续决定文件／图片回执归属。没有流式上传服务的旧 Host 会报告能力不可用，不取代其旧桌面文件实现。

handover.js 将未完成上传纳入既有资源列表。排空拒绝新上传，允许已准入的 chunk／finish／close 完成或撤销；不会只看上传 RPC 返回便释放 Host。原 Native 输入、SSE、文件选取界面与会话存储格式保持原实现。

流式文件检查暴露原离线备份只复制 team 和 sessions，附件不在快照内。src/service/backup.js 新建 manifest v2，增加原生 dshHome/attachments，继续使用单写入者锁、私有目录、前后及复制后清单校验、原子发布。v1 仍按原路径范围只读校验并保留未知字段，既有快照不原地修改；未来版本拒绝。旧校验器不能读 v2，不能删附件改回 v1 冒充兼容。完整恢复 UI 尚未交付。

另修复大文件／持续同步碰到旧连接累计 4096 RPC 限额的问题。双方在加密 authentication／authenticated 中明确协商 orderedRequestIds 后使用严格递增安全整数，重复、跳号或混用旧 ID 关闭连接，保留回放状态为常量大小。未协商的旧客户端仍接受原任意合法 ID（包括 r9）；新 SDK 连接旧 Host 时使用旧 UUID。E2EE v2 和授权持久格式不变，不重试业务命令。

### 已观察的验证

证据根沿用 %TEMP%/chatchat-runtime-check-4o351mnv，日志前缀 remote-files-。

- passed：Core 源目录／独立目录各 npm ci --ignore-scripts、build、npm test 123 项（0 skipped）、test:runtime 3 项（0 skipped）和 pack:release。新文件流测试 7 项；有序请求超过 4100 次仍工作、发送前超限负载不产生序号空洞、旧 ID／新 ID 重放及跳号拒绝、新 SDK 对旧 Host 的兼容均实际测试。已有 v2 密文重放和授权检查保留。公开导出在 checkout 外无运行依赖时运行，浏览器 bundle 无 Node／DSH 引用。
- passed：DSH 源目录／独立目录各 core:install、build、test:integration 181 项（0 skipped）、pack:release。新增远程文件回归 4 项，覆盖大 Unicode 文件、原 Session／回执、原 text、其他 Session／伪造回执拒绝、撤销、账号／provider 变化、排空等待及 continuation；新增备份回归覆盖 v2 真实字节和 v1 未知字段原文不改。此前聚焦 remote／handover／sync 及备份检查亦通过。
- passed：依赖安装稳定后，源目录 npm test 完整旧功能 1902 项，1898 passed、4 原有 skipped、0 failed，原 18 个历史 Profile suite 排除保留。
- passed：源插件和最终安装插件各运行 scripts/test-team-service.mjs。35 个证据字段符合预期：实际 Native 文件流往返、Native 图片验证／尺寸及字节读回、文件名去除客户端路径、原 Session 事件落盘、外会话回执拒绝、Host 路径穿越拒绝、排空时撤销上传、新备份确实包含文件和图片内容哈希、交接后原文件仍可读；原群聊／Job／审批／终端／定时任务及授权恢复继续通过。使用实际 Native Host 与假模型，不用真实额度。
- passed：最终安装插件 scripts/test-desktop-handover.mjs，显式服务分支 12 个布尔全 true。
- not run：本批未重跑未改的 Desktop 全量门禁，第 31 节 6 个平台失败未解决；未做真实模型、麦克风／屏幕／Office、跨机器网络或手机硬件检查。SDK rc.3 的缺失服务只走能力报告，不伪装 rc.5 原生流式服务已存在。

### 最终安装与数据核对

Core 0.1.29 为 2,510,883 字节／467 文件，SHA-256 70cce30419858949b00301c40417fb1cbedf32d8a801c2792dd8b483fee5fda2。DSH 0.1.42 为 9,005,930 字节／824 文件，SHA-256 50061568d5f77afc33b521e191d1cfa5b51641f3fa9559b551396f27a29e93b7。源目录与各自独立目录产物分别逐字节一致，固定副本 remote-files-final-dsh-chatchat-0.1.42.tgz。

正常关闭自有 GUI 5380／Native 70212 后，另存完整团队及 16 份 Native 文件到 remote-files-gui-baseline，校验归档与 824 文件后只替换隔离插件及 Profile file 依赖，记录 remote-files-gui-install.json。安装后的实际 Native 服务先单独检查，结束后才冷启动 GUI。

最终 GUI 63920／Native 13956／window 20518940，5,720 ms 启动，180 active、0 failed。重新选择原恢复群，两个成员结果、管理员汇总、原生输入／添加／听写和 ChatChat 终端页签都在，remote-files-cold-start.png 已实际查看。渲染后 state.json 仍为 revision 116，原文及全部 16 份 Native 文件逐字节一致，见 remote-files-cold-start.json。本批只有一次冷启动检查；第 37 节首次超时仍未定位，不能靠这次成功宣称它已修复。

13956 最终仅监听原有 loopback HTTP 53260，Bot 远程监听默认关闭。真实用户数据、其他 DSH 实例及正式安装器未改；没有提交、推送、发布或真实模型调用。GUI 保持打开，Cua remote-files-final 已结束。

### 未完成范围

P5 后续仍需完整业务资源／变更撤销矩阵、运行端／设备审计、完整会话与消息契约及手机客户端样例、AA／SSH 适配和真实网络；本批是原生附件传输，不是另一套工作区文件管理。P4 发布安装器与自动恢复、P6 完整公共能力矩阵、P7 备份恢复／回退 UI 和跨平台产物验收继续按原计划推进，完整 P0–P7 目标保持未完成。

## 39. Seal Mobile Dart 协议客户端（Host 版本不变）

### 范围

在 ../seal-harness/seal-harness-desktop/mobile/overlay/packages/chatchat_client 新增纯 Dart 包，装配脚本和正常 verify 纳入它。复用原有锁定 PineNaCl 0.6.0、cryptography 2.9.0 与 crypto，不自写加密算法，不复制运行时。固定 Orca v2 的 NaCl 预计算共享密钥、完整 transcript、HKDF、AES-256-GCM 与有序帧匹配 Node 实现；只在加密通道内发送设备令牌。错误只暴露固定码，不记录配对令牌。

传输保留 orderedRequestIds 协商及旧 Host 随机 ID 回退，最多 32 在途请求／512 KiB JSON；断线、撤销及 15 秒请求超时结束连接、拒绝全部在途调用，不重放业务操作。Native hostRequest 明确解开原 ok/value 信封。只读 ChatChatSync 实现 v1 分页、4 MiB 快照上限、严格 Unicode／页／连续事件游标检查和过期单次重读，Native 状态及事件字段保持原值。

### 实际验证

- passed：Linux 缓存 Dart 3.13.5，dart analyze 无问题；dart test test tool/interop_test.dart 共 17 项，0 skipped。9 个离线检查包括固定 Node/Orca 双向密文向量、篡改／重放／错序、降级／换 key／context 拒绝、Unicode 分页、清理及游标边界。8 个实际 Core 0.1.29 loopback 检查包括 4,101 次连续 RPC、超限或本地序列化失败无序号空洞、Host 错误脱敏、错误密钥／令牌、撤销、并发界限、真实密文重放拒绝、Native 信封／快照／事件与 reset、真实请求超时后不重放。Host 业务是内存夹具，不是真实模型或 Native DSH 群聊。
- passed：校验第 37 节 Core 0.1.28 归档 SHA 后解压到隔离 mobile-legacy-core28，运行三项实际互通（本地拒绝／错误令牌和 key／分页同步），覆盖没有 ordered-ID 协商的旧 Host。没有把旧 Host 扩大成支持超过 4096 请求。
- passed：Seal mobile prepare；Flutter pub get --offline 只新增两个本地包条目，原锁定依赖版本保持。手机桥接／装配 Node 最终 72/72；现有 junction 安全回归最初在 Python 3.11 失败，修复源码快照 lstat 重解析点检测后通过，不再依赖只在新 Python 存在的 os.path.isjunction。新增 lib 的 .gitignore 精确例外已核验，防止干净 checkout 缺失实现。
- not passed / interrupted：全 Flutter analyze 在 Windows bind mount 无结果时被停止，源 ZIP 准备亦停止；不将停止进程的退出码算作分析成功。mobile-builder 镜像本机缺失，重建下载停止；上述 Dart 检查使用既有 Linux superagent 镜像与工具卷，没有改镜像配方或下载新的 Flutter。完整 mobile check／APK 未运行。

### 未完成与安装边界

目前没有新增 ChatChat 手机页面。旧 DsBotController 需要 hello、room-chat 等当前 ChatChat 不提供的接口，不能只转发 RPC 或伪造版本完成界面；后续需明确兼容层并复用现有原生组件。本机、AA、SSH 入口和界面均未替换。此处只完成协议与同步样例；手机文件 UI、完整消息／审批／终端与断线界面、AA／SSH 逐项验收、真机／跨机器网络继续保留。

Core 0.1.29／DSH 0.1.42 源码和产物未改，故本批没有重新安装 DSH，安装依据仍为第 38 节隔离冷安装与实际 GUI／Native 回归。没有触碰真实用户资料、原 DSH GUI、模型额度或发布渠道。Trellis 记录保持本地；没有提交、推送、发布或调用自动提交的归档脚本。P0–P7 整体仍未完成。

## 40. 手机连接入口与 Native 团队只读列表（Host 版本不变）

### 实现边界

Seal Mobile overlay 新增 seal/chatchat/controller.dart、connection_page.dart，远程设置和主机切换面板增加“电脑 · ChatChat”，沿用已有页面主题与头像缩写组件。没有修改全局 HostKind、本机／AA／SSH 选择或既有完整工作台。配对信息当前仅在内存使用，成功／取消／页面销毁清除输入；输入隐藏、关闭建议及个性化学习，错误只展示固定提示。未新增持久格式或转移文件／模型配置。

实际 Native captureBotSnapshot 是平铺 bots／rooms／revision 加 streaming，而不是独立 Core 的 agents／groups。旧 DsBotTeam／Item 解析器会丢弃 hidden、群 sessionId／ownParts、头像及新消息／卡片字段，故没有伪造 hello／room-chat 或直接使用有损 parser。控制器验证 Native 根与列表身份，完整保留未知字段；隐藏非主隐藏 Bot 与隐藏群，不把 privateArchives 或 room.parts 成员执行会话当作用户会话。这里没有改建群候选名单或删除状态。

每次连接均隔离代次；取消／切换／销毁后迟到的 socket、快照和事件不能发布到新电脑。事件游标失效重新取权威快照；revision／live／未知非消息事件重新读取 Native 团队。断线和轮询失败结束旧连接并清空投影，不自动重放操作；不兼容数据提示检查电脑插件版本，不能变成假的空团队。此页目前只读，完整聊天、卡片、审批、文件、终端、完整头像与持久配对均未完成。

### 观察到的检查

- passed：正常 mobile prepare，真实原 Flutter app 的完整分析通过（59 秒）；最后新增错误提示／文字变更后，相关 source／test 目录再次 analyze 通过。最初 3 个 lint 信息已修复，不是跳过检查。
- passed：资源检查 3 项；最终 flutter test --no-pub --concurrency=2 test/seal 共 29 项（12 个本批新增，17 个原有），0 skipped。覆盖隐藏／已删／归档实体、未知 Native 字段、取消／销毁／切换后的迟到结果、游标 reset、撤销、格式不兼容与凭据不进入可见错误。原 AA 登录、设备／运行时隔离、工作台、Office、文件检查继续通过。
- passed：最终 Node 手机桥接／装配 72 项。纯 Dart 协议实现未改，复用第 39 节真实 Core 17 项与旧版 3 项证据，本批没有冒充再次运行。
- passed：两个私有 390×844 Flutter engine 渲染画面已实际查看，路径 %TEMP%/chatchat-runtime-check-4o351mnv/mobile-ui-preview/{form,roster}.png；渲染使用模拟连接和真实缓存字体，只证明当前页面布局，不证明 Android 或真实 Native 团队交互。

Flutter 检查将完整 app／packages 复制到独立 Linux 工具卷，保留真实资源与依赖锁，没有以最小假 app 替代原 app。该测试副本最初漏复制 Android res，导致资源 2 项失败；补入真实生成 res 后 3 项通过。源码准备 ZIP 和 Android res ZIP 均为私有测试输入，不是 APK 或完整运行时载荷，不发布、不提交。工具脚本位于上述证据根；原有 font 断言仍要求真实 Noto／app 字体。

### 实际 Native 互通与后续

独立 HTTP 探针已验证：Windows 只绑定 127.0.0.1 的临时服务，可被当前 Docker Linux 容器通过 host.docker.internal 访问，结束即关闭，未开 LAN。这尚未证明真实 DSH→Dart controller。已定位既有 test/fixtures/native-team-service.mjs 第 192–194 行：真实 Native 群聊完成并检查 preview 后，重启的远程监听和实际设备 offer 仍存活，可增加一个有界外部手机检查点；其 wrapper 需显式转发测试设置，继续保留私有 Home、fake LlmAdapter、PID／Host 清理。没有重写 Native DTO 或新增该 hook。

mobile-builder 镜像恢复仍在实际下载（统一 exec session 12004），不能当作构建成功。完整 mobile check、原 dsh_client／dsh_remote 全套、APK、Android 真机、真实跨机器网络本批未跑。Core／DSH adapter 源码和产物版本未改，没有重新安装 DSH，沿用第 38 节已安装验证。P4、P5 完整手机／资源审计、P6、P7 的原完整目标仍保留；没有提交、推送、发布、真实用户迁移或模型额度使用。

## 41. 手机真实 Native 读取与文字会话（运行时版本不变）

### 实现边界

DSH 只增加测试工具：scripts/test-team-service.mjs 显式转发可选手机 runner 与本地 Docker 测试配置；test/fixtures/native-team-service.mjs 在原生群完成后，把真实设备 offer、Native Bot／群信息和实际 chat 历史交给外部手机检查，默认不调用 Docker。沿用独立 Home、假 LlmAdapter、安装锚点、清理和原有 Native 断言。没有修改 Core／DSH 业务、持久格式或产物版本。

Seal Mobile 增加 connection-bound ChatChatConversation／页面：使用固定 Bot／room 逻辑 ID，chat 原样传回分页 cursor，send 由 Host promptSession 在准入时解析当前分段，不向缓存 part 或群成员私有会话发送。保留完整原生 item；同 seq 的多个文本块不去重。分段链变化、断线、重连、删除、只读和 dispose 都有隔离。活跃的隐藏会话继续可用，没有修改 112 的原隐藏语义。Native 事件触发原生历史刷新，不另建业务 reducer；加载过的窗口刷新会从头重读相同页数，大历史的性能尚未专项量测。

发送单飞、明确回执后才清除仍未变化的草稿，未知回执保留草稿并提示核对，不自动重放或假造 Bot 回复。输入与用户气泡复用已有组件。独立审阅发现旧 MarkdownImage 即使无 scope 仍访问活动本机／SSH 文件 provider；实际 ProviderScope spy 先以 1 次读取失败复现，再改为已有 GptMarkdown 解析器、显式图片提示、不装配文件／原生 dsh-ui builder，HTTPS 链接复用原确认入口。默认本机／AA／SSH renderer 完全保留。另一个 disposed 入口缺口已加 guard 和回归。实际暗色渲染暴露标题对比度不足，已修正主题并重新查看。

### 实际检查

- passed：最终真实安装包 Native＋Dart 联调 53.485 秒、原 35 项 Native 检查全部通过，nativeMobileController／nativeMobileHistory／nativeTeamUnchanged 均 true。真实 DSH 0.1.42／Core 0.1.29，Electron Node 24.21.0；Linux 缓存工具镜像 Node 24.22.2、Flutter 3.47.7／Dart 3.13.5。读取团队、Bot／群会话标识、ownParts、成员、预览及整个原生群聊页，读取阶段团队文件逐字节不变。此只读调用不发送业务操作。随后在专用 Mobile 测试 Bot 上加入第二次显式调用，Dart 控制器单次发送 NATIVE_MOBILE_TEXT_SEND，核对原生历史只有一条对应用户消息且其后有 Hello from Mobile；原群持久状态不变。扩展后的正式安装包 Native 整轮全部通过，58.578 秒，nativeMobileSend／nativeGroupUnchangedDuringMobileSend 为 true。不用真实模型。
- passed：最终 Seal Flutter 43／43（新会话 9＋页面 5，保留前 29），目标静态分析含 Native 工具通过；私有真实 Flutter mock 渲染 2／2，390×844 bot／room 图已实际查看。
- passed：Node 手机桥／装配 75／75，0 skipped；新增 runner 负向检查覆盖无私有 Home、公网／带凭据 listener 和远端 Docker npipe／unix authority。后者先失败再收紧为本机规范端点；工具使用私有 Docker config、--pull=never、--no-pub、只读 offer、cidfile／finally 自有容器清理，输出只含脱敏结论。
- passed：原 dsh_client 分析及 835 passed／31 原有 skipped；原 dsh_remote 分析及 499 passed／4 原有 skipped。完整固定源码、依赖锁和私有 Linux Home，loopback／假凭据，未调用真实账号或外部模型。
- passed：正常 prepare-source 完成，10 个 ChatChat 源码／测试文件与装配结果逐字节一致（最终主题及 Native 工具变更后再装配并复核，记录 mobile-conversation-source-check.json）。无新依赖、未改锁定版本。

证据根仍为 %TEMP%/chatchat-runtime-check-4o351mnv，日志 mobile-native-text-send-final.log、mobile-native-conversation-final.log、mobile-conversation-reviewed.log、mobile-existing-sdk-check.log；图 mobile-conversation-preview/{bot,room}.png。测试副本保留完整 app／packages／资源／锁，不是替代 APK 的最小假 app；图片使用假连接，不是 Android／Native 真实画面。

### 保留失败与未完成项

首次 Native 手机工具因错误 Dart HttpOverrides 参数编译失败，修正后控制器整轮通过（49.047 秒）。最终-v2 的手机读取成功，但后面的 Native Host 重启在原 30 秒 readiness 期限失败，整体仍记 failed；子 PID 已退出，私有日志仅有 loopback URLs，未确定卡在 runProfile 还是 runtime-status。只在私有安装包副本加入启动分段日志后整轮通过，不改原安装包；该诊断成功以及最终正式包成功均不能证明原失败已修复。保留 mobile-native-controller-final-v2.log 和失败 Home，不延长超时、重置 Profile 或反复跑到绿就抹除失败。

Flutter 初轮测试因新 fixture 缺产品主题、沿用旧无导航断言、按钮定位与测试自有 timer 清理失败；修正后全通过。误用缓存镜像默认应用入口／默认 pub 源的两个临时容器已停止，未执行的检查不记通过。生产 Markdown 隔离回归则先实际复现再修复，不与 fixture 失败混为一谈。

原 mobile-builder session 12004 在完成官方 Node base layers 后，因 Debian HTTP 软件源连接失败退出 100。同一官方 HTTPS index 实测 200，Dockerfile 只切换源协议，不动依赖／版本／证书验证；重建 session 23707 进行中，不能记构建成功。

手机文字发送已有 Dart 控制器→实际 Native 假模型证据，但不是 Android 真机发送；完整实时流式正文、交互卡片、审批、文件、终端、头像、持久配对、APK、真机和跨网仍未验收。没有改 runtime 载荷或重装 DSH，沿用第 38 节安装；P4/P5/P6/P7 原完整目标继续推进。没有 Git 提交／推送／发布、真实用户迁移或模型额度使用。

## 42. 手机原生提问、视图与审批（DSH 0.1.43／Core 0.1.29）

### 行为与兼容

Seal 手机沿用已有 BotQuestionCard／BotViewCard 和 ChatCard，不新增模型、业务调度或状态存储。提问／视图只取当前 Bot 私聊的原生 session，群审批按 roomId、私聊审批按 botId 与当前 session 归属，绝不从 room.parts 获取成员私有卡片。按连接／会话 epoch、每张卡片代次及 ID 拒绝旧回调；单飞、已确认回执与未知结果均不重放。提问草稿在读取旧历史时保留，不跨电脑或卡片身份转移。仅提供原生审批允许一次／拒绝，完整显示 reason/detail；遵循 Host 已有只读团队审批延续规则。

Host feed 原来没有订阅 approval-only 变化；真实 Core 端口测试先复现无 status/save 的 open／settled 遗漏，再接入原有 onApproval 与节流 live 通知及释放。Native dismiss-question／dismiss-view 现在可选比较原卡片 ID，同步比较／关闭后再保存；原调用不带 ID 的兼容行为保留。只有安装了该守卫的 channel 才给 sync-info 增加 conditional-card-dismiss，手机旧版电脑不显示关闭按钮，新版发送捕获的确切 session／卡片 ID。不改 sync-info 的同步返回方式、持久格式或 Core 包。

装配脚本只适配生成 Bot kit：两个 close callback 可空，未约束的行动按钮加 Flexible，所有固定锚点先验证后一次写入；参考 checkout 不变。390px 真正渲染发现 Row 溢出、历史滚动丢提问草稿，以及审批等宽中文路径方框，分别复现并修复，字体复用 AppType.mono。全局 pending 代次曾让无关审批刷新清空提问草稿，已改为逐卡片代次且有失败回归。未支持的复杂视图提示电脑端处理，不放置无效 Web 按钮。

### 已观察到的证据

- passed：DSH npm run build；原 source test/run.mjs 共 1902 项，1898 passed／4 原有 skipped；tests 下 53 个产品文件 187／187，0 skipped，包括新 feed、条件关闭、认证、安装包及真实 Native 假引擎边界。focused feed／身份 16 项、关闭／认证／远程 31 项通过，不叠加计算总数。
- passed：真实新安装包与 genuine Dart 控制器完整联调 61.954 秒，原 35 项 Native 检查全过，另有 nativeMobileController／History／Send／Cards。专用 Mobile 假 LlmAdapter 通过 Native ask_user／show_view 实际工具调用创建卡片；手机选择＋自定义答复、视图确认、错误 ID 拒绝与正确关闭，并接收没有附带 status/save 的独立审批事件后允许一次，历史含原生 answer／closed 及最终回复。原团队只读阶段逐字节相同，原群在这些操作期间持久状态相同。没有伪造 Native DTO／模型回复，没有真实模型额度。
- passed：最终 Seal Flutter 61／61，0 skipped；含新增 12 个 pending model 与 6 个 widget cases。最终 font 修正后完整重跑 Seal 61 项及三个目标目录／Native 工具分析均通过。此前完整 app 分析通过，原 Bot UI 486 passed／14 原有 skipped。无必要重复旧 SDK 检查，沿用第 41 节记录。
- passed：Node 手机装配／桥接 76／76；正常 prepare-source 后 13 个 ChatChat 源码／测试／工具逐字节核对，生成 kit 守卫与 Flexible 也验证。3 张 390×844 实际 Flutter mock 渲染 question／view／approval 已查看；修正字体后重新查看审批中文路径和含正文视图。不是 Android 或真实 Native 截图。
- passed：本地打包 0.1.43，824 文件／9,006,652 字节，SHA256 `0a1e117856cdfc8b5e19b36b09224a1d5daae3aa9507f396ac70344bb4f47854`；独立提取全部文件逐一校验，嵌入 Core 仍为 0.1.29。真实 Native 检查加载的是这份私有安装，不是工作区源码。Core 0.1.29 产物摘要沿用第 38 节。

私有证据根仍为 `%TEMP%/chatchat-runtime-check-4o351mnv`：mobile-native-cards-first.log、pending-{source,product}-tests.log、mobile-pending-font-{red,final}.log、mobile-pending-full-analysis-bots.log、mobile-native-cards-tool-analysis-final.log、mobile-pending-source-check.json、pending-cards-install.json；渲染 mobile-pending-preview/{question,view,approval}.png。独立安装根由 pending-cards-install-location.txt 记录；其同级 node_modules 只为 Native SDK peer 解析而 junction 到隔离测试 Profile，不能递归清理这个链接或目标。

### 阻塞与仍需验证

旧隔离 GUI 仍运行 0.1.42（PID 63920／Native 13956）。升级前备份了团队 revision 116 及 16 份 Native history；Python 首次备份碰到 Windows 长路径失败，改用明确扩展路径后完整备份。普通关闭、退出快捷键未使进程退出；CUA 对强制终止返回 foreign_process_termination_denied，限制只能终止当前运行时启动的进程。没有用 shell 绕过，已请用户手动“应用→退出”这个隔离窗口。现有 GUI 未替换文件，不能把 0.1.43 Native 隔离安装联调当作这个窗口冷升级成功。后台/前台退出输入没有可确认效果也不记成功。

此前第 41 节 Host readiness 整轮失败继续保留，新的正式包通过不能证明其根因已修复。初轮 UI overflow、draft 丢失及字体失败均有复现；测试编写期间的错误 fixture／lint 已修正，不冒充生产问题。新预览首次因缓存 Linux 副本权限失败，切换为同一私有工具卷所有者运行后 3 项通过。

builder 23707 仍在官方 HTTPS 字体下载，尚无成功镜像或本轮 APK；旧 HTTP 失败不抹除。文件、终端、完整流式正文、头像、持久配对、Android 真机和跨机器网络及 P4/P6/P7 剩余工作继续保留。没有 Git 提交／推送／发布、真实用户迁移或真实提供商调用。

## 43. 手机私聊实时文字（产物版本不变）

stream-only 事件原先只刷新历史，不更新 Native streaming 快照；新回归先观察到旧 first 文字而非 first, then more。现将流事件接入原快照／cursor 同步路径，复用 Host 已有的有界流式文本，不在手机另建 delta reducer。快照验证 attempt／Bot／session／text／partial 及重复 ID；仅显示当前私聊 own session。旧分段、其他 Bot、群成员执行均不展示；完成移除暂态文字，仍以 Native 历史为准。缺失前文的尾部明确标记当前片段，复用既有隔离 Markdown 和主题，不读取活动本机／SSH 图片或文件。

passed：最终 Flutter65／65、0 skipped，目标分析含 Native 工具通过；Node76／76；正常 prepare 后14个文件字节相同，4张实际 Flutter mock 预览通过，stream.png已查看。新增4项测试覆盖流事件更新、身份／分段隔离、非法／重复快照拒绝、结束显示和文件入口。前批486 passed／14 skipped旧BotUI和原SDK结果保留，不声称本批重跑。

passed：实际隔离安装0.1.43/Core0.1.29，完整 Native＋Dart 检查74.578秒。fixture 通过真实LlmAdapter文本帧先Hello、等待800ms、后文、再等800ms才结束；Dart必须先观察两段实时文本，再观察流退休与原生完成历史。原35项Native检查、mobileCards、mobileStreams均通过，原团队读取及专用Mobile写入期间原群不变。Node外部runner单独要求STREAMS成功标记；没有提高原Dart20秒、外部30秒或Native整轮90秒期限。本批仅DSH fixture及手机源码／工具改动，Host/Core及0.1.43归档未再变化。

证据同一私有根：mobile-native-stream-first.log、mobile-pending-font-stream-{red,final}.log、mobile-pending-source-check.json（现为最新14文件核验）、mobile-pending-preview/stream.png。快照沿既有每秒一轮轮询，大团队流式带宽未量测；不宣称逐token传输或群成员隐私流。旧GUI0.1.42仍等待用户退出，不能记冷升级成功；builder23707仍下载官方字体，APK／真机／跨网、文件／终端／头像／持久配对以及P4/P6/P7缺口继续保留。

## 44. 手机原生文件／图片收发（DSH 0.1.44／Core 0.1.30）

手机复用设备选择器、附件托盘、原有大小限制及 Android 保存端口，通过 Core 的原生分块文件协议上传；发送仍由 Native receipt 准入当前逻辑会话。仅收到明确发送回执才清草稿；取消、重连、切换分段和未知回执均不自动重放。独立审阅先复现“未知发送结果后手动重发复用已退休 receipt”，再改为每次 prompt 尝试后淘汰该缓存，保留本地字节供用户明确重发并重新上传。OS 保存开始前必须完整校验下载，进入不可撤销的系统保存后显示保存中并禁用取消。

Core 只在既有共享历史投影增加可选 attachments，保留 Native 完整引用与未知字段；文本、images 计数、分页和持久格式不变，不从 Markdown／工作区路径猜引用。私聊、群自己的会话、实时及归档历史沿同一投影；不暴露群成员私有执行。下载分块写独立临时文件、核验完成后才交系统保存并清理自有文件。图片可能被 Native 规范化，按返回元数据与解码尺寸核验，不要求与原图字节相同。

passed：Core 离线安装／build／126 项测试／pack，以及独立提取实际 dist 后 3 项历史投影检查。0.1.30 共 467 文件／2,511,387 字节，SHA256 `5487f666cc5c7ec2646cebf8f54f7d89e58e1c5f41e668c24e99c5b45a150341`。DSH Core 安装／build／原 source 1898 passed、4 原有 skipped／产品 187 项／pack 通过。0.1.44 共 824 文件／9,007,218 字节，SHA256 `dcfa964f3a8a9c2ec36c3de2a8f61e739b3c94813b7ac2251706a06bba7172e5`；私有目录独立安装后逐文件校验。没有修改真实用户 Profile。

passed：纯 Dart SDK 16 项与分析、实际 Core 0.1.30 加密互通 9 项与分析；含 130111 字节传输、取消后释放句柄、有序请求与认证／重放边界。旧 Core 0.1.28 最初超过 4096 请求的检查失败，其原实现确有该硬上限；新增显式旧版预期后选定 3 项通过，验证第 4097 请求拒绝且不重放，不修改旧产物或降低新版检查。最终 Flutter 77／77、0 skipped；最后两个测试 lint 修正后目标分析再次通过（36.8 秒）。Node 76／76。5 张真实 Flutter mock 渲染通过，files.png 已查看；不是 Android 截图。

passed：实际私有安装 0.1.44／Core 0.1.30 的 Native＋Dart 整轮 63.032 秒，原 35 项与 mobileCards／Streams／Files 全通过。专用手机 Bot 和专用群各自上传普通文件＋PNG，经真实 Native 准入、历史引用、下载及图片解码核验；原团队只读字节和原群状态检查保留。Android 保存接口使用 mock，不是实际系统权限验收。该整轮在最后 receipt 淘汰／保存中 UI 修正之前；后两项由先红后绿的最终 Flutter 回归证明，未冒充再次 Native 验证。

保留失败：首次 Native 图片联调被测试模型声明 text-only 拒绝，只给显式手机 fixture 增加 image 能力后通过；生产模型能力不放宽。初轮 widget fixture 的真实 IO／timer 清理及 lint 失败已修正。builder 23707 已退出 0，镜像 `seal-harness/mobile-builder:local` 成功（SHA256 31a4a05be2bff4b7de5c8259fab39bb29a5b90f3f6285a4a7d9faf2732899e9b）。随后正常 mobile check 在 216.14 秒退出 1：桌面 build／prepare 完成，但 experts 的新 manifest 未获旧手机运行时兼容准入，尚未进入 Flutter／Linux Profile。正在核对真实 API，不删除插件或盲目放宽门禁。

私有证据同根：attachments-core-result.json、attachments-install.json、mobile-files-{sdk,sdk-interop,sdk-legacy-v2,app-final-retry-fixed,analyze-final}.log、mobile-native-files-{first,v2}.log、mobile-standard-check.{json,log}。旧隔离 GUI 0.1.42 的退出／升级仍待处理；新 APK、真机保存权限、跨网、终端、完整头像、持久配对及 P4/P6/P7 剩余项尚未验收。没有提交、推送、发布或使用真实模型额度。

## 45. 手机照片头像、旧运行时实装检查与新 GUI 冷启动

### 照片头像

复用 Native 快照原有 avatar.image，不新增 RPC／文件路由或依赖。仅解码有界、规范 base64 的 PNG／JPEG／WebP／GIF，使用原 imageForDisplay 限制显示解码尺寸；损坏／非规范／超长／错误 MIME 回退原缩写。列表、会话标题和按 raw room.members 组合的群头像不调用活动本机／AA／SSH 的 BotAvatar、RoomAvatar 或 artifact provider。SVG 与 shape 尚为缩写，不宣称完整形象；断开／替换／移除不会保留旧照片。

passed：照片缺失先在原列表复现为 0 张 Image；新增 5 项 widget 回归通过，四种格式实际解码、ProviderScope spy 为 0、非法／损坏降级、替换及群／标题覆盖。既有两组页面 11 项通过，主集成 Seal 全量 82／82 与目标分析 40.2 秒通过；其后仅 Native 工具增加头像断言，分析再过（38.6 秒）。真实正式安装包 Native＋Dart 64.735 秒通过原 35 项、cards／stream／files，另由 create-bot 写入真实 PNG 并核对 Native snapshot 到手机实体的完整头像。普通文件／图片与原团队／群状态检查继续保留。没有增加测试期限或改产物版本／摘要。

### 手机装配的两处实际缺口

experts 清单仅新增 client-ui-chat 注入；真实 rc.1 的 turnTail slot、标准 sessionId、binding.eventSource 与 turn 数据契约均存在。只重登记当前语义 hash `e40b8fd0be524e71987fff04ee3c74c05e8367a9a4c9914d45858b869a5a2f31`；未放宽版本范围，额外未审阅注入仍被拒绝。确定性回归先红后绿。真实 rc.1 Web 平台、renderer、ClientSessions／RemoteStream／SessionEventSource、conversation assembler／ChatView／ChatFlow／TurnTailNodeView 加当前专家客户端的浏览器装配 1／1 通过（2.556 秒，0 skipped）：A／B／无专家、冷回放新事件源、旧署名保留、释放清理；错误及外部请求均 0。外围服务为双件、wire 输入为合成原生格式，不冒充真实 Host／模型／Android。

正常 mobile check v2 在 711 秒退出 1。其 Node 77、AA 30、ChatChat SDK 16、资源 3、完整 app 分析和 Seal 77、原 dsh_client 835／31 原跳过、dsh_remote 499／4 原跳过均通过；Linux x86_64 运行时构建完成（836 ELF、错误架构／警告 0），但真实产品 Profile 因 integration/index.js 引用的 bot-templates.js 没装入载荷而失败。沿已有显式 copyPortableTree 补齐一个文件；新增装配后真实导入 helper 的 fixture 先因 ERR_MODULE_NOT_FOUND 失败，修复后产品装配 12／12，通过，保留许可和未知文件拒绝。没有删插件或修改其业务实现。正常 v3 已启动，含最新照片源码与显式真实 rc.1 浏览器检查；其结果尚待记录。

### 新 GUI 安装失败，原数据不动

为避免旧窗口占用，另建 files-gui-bmtb6egz：3937 个静态输入逐文件复制校验，正式 0.1.44 的 824 文件与 peers 物理安装；只读 SDK 依赖链接不指向旧 Profile。测试 bootstrap 在导入未改 SDK 前重定向 Home／appData／userData／各 CLI 配置，清除账号环境；不复制旧 credentials、storage、团队、会话、工作区、jobs 或生成 runtime patch。CUA 直接启动新 Electron，bootstrap 记录 SDK 2.0.24-next／插件 0.1.44 和新目录；实际看到 Loading plugins 后，Host 在默认 60 秒未就绪、startup-entries IPC 也超时，转入恢复页。此项 failed，不计安装界面成功。已截图、保留失败记录并从恢复页正常退出，PID 消失、CUA session 结束；旧 GUI 0.1.42 没有操作。未使用延长时限、删插件、重置或重试掩盖失败，正在独立诊断 runProfile 卡点。

私有证据仍在同根：mobile-files-{app-final-avatar,analyze-avatar}.log、mobile-native-avatar-final.log、mobile-standard-check-v2.{json,log}、seal-experts-rc1-ui-2qWOHo/{evidence.json,native-expert-tails.png}、files-gui-bmtb6egz/{input-inventory.json,bootstrap-ready.json,gui-evidence.json,cold-window.png,failed-window.png}。正常 v3、照片渲染及 GUI 根因后续记录；新 APK、真机、跨网、终端、完整形象、持久配对与 P4/P6/P7 总体目标继续推进。没有提交、推送、发布或真实模型额度使用。

## 46. 手机终端、安全配对与正式包前台验收

### CLI 探测的实际进程泄漏

独立 Windows Node 25 与 Electron Node 24.21 探测证明：原 timeout 返回后，cmd 的 Node 子孙仍存活。沿已有进程所有权机制为 probeSignIn 增加 owned 可选项，DSH 的版本及登录探测明确传 true；不更改原 3／10 秒时限。真实进程树回归验证自有子孙退出且独立 sibling 保留。此修复不解释模型 spinner 或首次 GUI 60 秒启动失败，不能混称根因。

passed：Core 离线 ci／build／127 测试／pack／提取实际导出回归。0.1.31 归档 467 文件、2,512,372 字节，SHA256 `3ca971252c1bbd89e4a2b9dfba6da0927cd45e5b2f5c879b4ea6e30aa49bd1dd`。DSH install／build／source 1898 passed、4 原有 skipped／pack；0.1.45 归档 824 文件、9,008,372 字节，SHA256 `836c0a7d26b72d8f0585ad872f9ba612ccae4b68211e0a5549c2f734db2b0640`。最后终端清理测试加入后重新执行完整 integration：195／195、0 skipped，66.281 秒。隔离安装核对全部文件。

### 手机终端及真实 Native 路径

SDK 只封装原 terminal RPC，固定原会话；完整保留未知字段，有界输入／响应、连续 sequence 与快照游标。手机复用已安装 xterm 4，初始 observer，明确 claim 后才能输入／resize；离开、后台或断线关闭 viewer 而保留 shell，明确 cancel 才停止。连接／分段代次隔离，未知操作不重放。真实 headless 快照及 Flutter 渲染先复现备用屏幕重复 1049h 清屏、modifyOtherKeys 关闭序列被误判，再修正并保留回归。kitty／图形／部分扩展调色板观察但不控制，不宣称与浏览器 xterm 6 等价。390px 渲染实际查看；Linux ZWJ emoji 有缺字方框，真机字体仍待验收。

passed：集成 SDK 27／27、实际提取 Core 0.1.31 加密互通 9／9、Seal Flutter 103／103 及对应分析；这一全量在配对增量之前。配对后 focused 28／28 和 4 文件分析通过，最终 normal check v4 另行记录。

passed：正式隔离 DSH 0.1.45／Core 0.1.31 的 Native＋Dart 63.407 秒，原 35 项、cards／streams／files 与新 nativeMobileTerminal 全通过。真实手机 TerminalController 经 E2EE 到原 holder／PTY，执行不在输入原文出现的整行 marker；关闭 viewer 保留同一 PID，重新 attach／claim／cancel／close。原团队读取字节与原群不变，原 20／30／40／90 秒限制不变。

父级清理现在覆盖测试 child 超时退出：只在自有 fixture root、精确显式 marker 和认证 runtime status 下，停止已有 Core runtime／holder／worker 及原 team service；不按名字／端口扫描。7 个 cleanup 和 4 个 runner 回归覆盖边界，完整 integration 含前者。15 秒只约束 PID 退出轮询，不是整个 cleanup 的硬上限，status／stop 仍沿原 RPC 时限。

### 显式保存配对

复用 SecretStore／FlutterSecureStorage，独立 `seal.chatchat.pairings` v1 与 Android namespace `seal_chatchat_pairings`，只保存公开 offer 四字段，不保存会话私钥。成功且仍为同一代连接后明确记住；列表点击重新握手，没有自动连接／重放。删除仅手机记录。未知版本、损坏 JSON、缺公钥和读错都保留原数据；缺公钥条目不能联网。未定义不存在的历史无版本迁移。未知字段保留；保存按 endpoint／key／device 去重，已记住状态另核对 token，迟到旧 token 不会标记新连接已保存。保存失败不影响当前连接。

真实 MethodChannel 参数测试核对 resetOnError／migrateOnAlgorithmChange／migrateWithBackup 均 false；不改原 AA 存储。Android 现有 allowBackup=false 通过装配前 XML 断言固定，缺失或 true 的拒绝回归先红后绿。已经提交系统的安全写入不可撤销，完成只存原 offer；不把这一事实冒充绝对可取消。

### GUI 与正常装配的实际结果

首次空目录 GUI 冷启动 60 秒失败保留。独立 headless 启动 14／22 秒发现同步模块／文件读取令 heartbeat 暂停，但未复现该 60 秒失败，不能宣称修复。后续隔离 warm GUI 可打开完整 Bot 界面；正式 0.1.45 文件升级前核对旧 824 文件并备份，无重解析点。

用户允许前台后，CUA 在私有 Home、受限 PATH 和三个已有 fake CLI 上创建 GUI Codex／Claude／Pi，分别核对独立头像、设置中的引擎和真实 fake 协议回复。Pi 未明确权限时先 LOCAL_AGENT_PERMISSION，明确 full 后手动 retry 成功；不自动放开或回退。Codex 右键操作菜单存在；实际键入 slash 显示原指令／技能建议，尚未证明 Bot 候选列表。DOM“应用→退出”后 HWND／PID 消失，结束 CUA session。没有真实账号或模型配额。primary-runtime 缺失是该 SDK 静态 fixture 的 Office 限制，不算 Office GUI 成功。原 0.1.42 GUI 数据升级仍未执行。

正常 mobile check v3 在 669.406 秒失败，前置 Node 79、AA30、SDK16、资源3、Seal82、原 SDK835／31skip＋499／4skip、完整分析与 x64 runtime836ELF 通过；真实 Profile 的旧本地 admin 测试不适用当前仅 OIDC 的身份服务。只改测试：复用现有 loopback RS256／PKCE／nonce issuer，精确 origin 网络许可，坏签名／nonce／旧密码均拒绝后有效登录；实际 Linux Profile 10.015 秒通过，干净退出，无产品认证降级。第四次 normal 全量在最新终端／配对上运行，尚不先记绿。

资源审计另登记可选 models-integration 三维资产库缺口：不是 LLM 模型配置，也未在桌面默认组合启用。绝对 loopback viewer URL 的 AA 手机兼容未验证，不据此新增任意 URL 代理或第二套资源系统。Seal 产品依赖仍固定发布版 ChatChat 0.1.18；本节真实 Native 和 GUI 使用独立 0.1.45，不冒充 Seal 默认包已升级。

证据根：`%TEMP%/chatchat-runtime-check-4o351mnv`。关键记录：probe-core-result.json、owned-probes-dsh-result.json、dsh-final-integration46.{json,log}、mobile-terminal-integrated-suite.json、mobile-native-terminal-first.log、pairings-p5-focused-final.log、cli-gui-checkpoint46.json、profile-identity-focused-cwtbzy8e、mobile-standard-check-v3.{json,log}。前三次正常检查、首次 GUI 及独立探测失败记录全部保留；没有提交、推送、发布、真实用户迁移或模型额度使用。新 APK、Android 真机／跨网、完整形象、资源／跨平台与 P4/P6/P7 剩余项继续开放。

### checkpoint46 最终正常手机门禁

passed：`node seal-harness-desktop/mobile/scripts/mobile.mjs check` 第四次完整运行退出0，683.297秒。Node86／0skip（包括真实rc.1专家UI）；AA30、ChatChat SDK27、资源3、全Seal Flutter115／0skip及完整app分析（59.6秒）全部通过。原 dsh_client835 passed／31既有skip、dsh_remote499 passed／4既有skip，分析通过。实际Linux x64运行时836ELF、错误架构／警告0；19个实际启用产品插件、统一OIDC登录正负边界、原生MCP、专家头像、Bot／群、知识库、库／工作区Word／Excel／PPT CRUD与移动文件动作均通过，干净退出，无模型／公共网络调用。不是Android或完整生产网络验收。

固定Linux源码hash `3fd330cb56b4a313993cba190263be0a371241ee5b4886a2598977daf09933c4`，正常prepare后的35个ChatChat Dart生产／测试／工具文件与overlay逐字节一致。证据 `mobile-standard-check-v4.{json,log}`、`mobile-normal-gate46.json`、`mobile-final-source46.json`。前三次失败记录保留，未被这次绿测覆盖删除。随后开始ARM64测试APK构建，APK尚未先记完成。

配对UI另在独立Linux副本、无网络、内存存储及模拟连接下完成390×844真实Flutter绘制：明确记住、断开后保存列表和重新打开均通过，无Flutter异常；connected.png与saved.png已查看。这是模拟连接／存储的Linux绘制，不是Android截图。证据pairings-preview46/{connected.png,saved.png,evidence.json}及pairings-preview46{,-v2}.log。

### checkpoint46 ARM64成品结果

最终ARM64测试APK为0.1.0（12051704）、235,065,894字节，SHA256 `5fca79802bc37400452a95570ca4253aabc94d9beeb065be35e8f4368d3245be`。本地测试v2签名、实际应用ID／名称／ABI、allowBackup=false和完整20包运行时内容校验通过；不是正式发布或真机验收。最终Node87／0skip。

原APK构建总命令在1024.578秒退出1，Gradle实际506秒编译成功，外部验收表仍把已固定的预编译ChatChat0.1.18记成0.1.4。固定发布归档SHA `5a5a568113954ff31e979c162024d07f374af71621cee6740314c98b6c000a86`、275文件与安装manifest一致；精确语义hash为 `ea0f61e9cd7418798a3074738ec06483202880a2ed6f4cd1679305e8171758ce`。只更新验收记录，新pin同步回归先0.1.4≠0.1.18红再绿，20包版本／peer映射前后完全一致。未改编译字节或取消守卫，原完整成品校验15.875秒通过后才复制APK。失败日志、上游KGP／Java警告和私有签名夹具的AAPT格式修正保留，不伪称初次整条命令成功。

证据apk46-proof.json、mobile-apk-final-validation46.{json,log}、mobile-apk-checkpoint46.{json,log}及mobile-node-final46.{json,log}；当前安装包与全部边界另见Seal mobile/docs/verification.md顶部。没有提交／推送／发布，P4/P6/P7及硬件／跨网／完整形象／旧数据GUI升级仍开放。

## 47. 斜杠 Bot 菜单、正式包升级与离线恢复

### 原生输入的最小修复

0.1.46 沿现有 atSources 增加一个 `/` 别名，共享 Bot 候选、头像、选择和插入逻辑；`@`、侧聊和宿主命令来源保留。私聊列出其他 Bot，群聊仍按既有成员／Everyone 规则，隐藏不等于删除，没有重新引入曾被撤回的隐藏候选过滤。新增回归先因缺少斜杠来源失败，再通过；at-menu、菜单样式及实际 side／side-chat-view 合计30 passed。曾误写不存在的 tests/side-chat.test.mjs 的初轮8项不作为侧聊证据，随后使用真实文件重新运行。

passed：build 0.813秒；原source 1898 passed、4原有skipped；产品integration 196 passed、0skip；pack 19.594秒。正式归档9,009,276字节／824文件，SHA256 `33eb9444dbc5a315ed2293358fe506137da8e33b0c4019ebef54ea7c6f7ce6f2`。独立提取后的824文件逐一核验，在私有SDK2.0.24-next实例以正常插件包替换0.1.45；替换前确认没有该实例进程，保留原插件目录和经服务API校验的离线备份。

前台CUA实际键入 `/`，看到GUI Codex／GUI Claude／GUI Pi带头像的Bot候选，宿主原命令保留；点击GUI Claude实际插入 `@GUI Claude `，`/Claude`仅保留对应候选。清草稿后打开旧Codex历史，头像、原回复与工具记录仍可见。没有发送消息或调用真实模型，fake-protocol计数增量0。正常Application→Quit后PID65712消失，CUA会话结束。

升级前后共17个数据文件，目录集合相同；15文件字节不变，另2个zstd原生日志各追加一条 `session/end-seed`，旧行逐字节前缀相同。实际SDK的dsh-session/src/index.ts:730–731在恢复seed时追加该事件。最初“全部文件字节相同”的严格断言因此失败，保留失败；逐帧解压全部zstd连接帧后才完成上述判定，不能用只读首帧的初轮诊断冒充完整历史校验。该项是0.1.45→0.1.46升级，不代表旧0.1.42或全新Home首次启动通过。

### 离线恢复API（尚未进入上述0.1.46归档）

复用既有version1／2备份清单与校验器，恢复到全新目录，保留原始布局、未知字段及原生字节。拒绝已有目标、源目标相交、链接、缺少team/state.json、夹带Runtime或锁身份，以及复制期间变化；临时副本验证后才发布。不调用Host、Profile切换或工作继续，不删除inflight。副本可能包含团队秘密数据；不包含完整宿主Profile／外部CLI环境／实际工作区文件，新路径需重新配对，手动启动可能继续原未完成工作。

Focused backup＋service共21 passed、0skip；含真实红绿的“先拒绝链接源、再读manifest”边界检查。最初文件symlink测试在本机EPERM，改用支持的目录junction后先复现原读取顺序缺陷，再修复；没有跳过该检查。恢复UI及其最终构建／正式包验收继续进行；本节全量0.1.46结果早于恢复源码，不能用来宣称恢复改动已通过全量验证。

私有证据根仍为%TEMP%/chatchat-runtime-check-4o351mnv：slash-dsh46-result.json、slash-dsh46-install.json、gui46-evidence.json、gui46-history-frame-diff.json、gui46-slash-bots.png、gui46-upgraded-history.png。没有提交、推送、发布或真实额度使用；原P7首次冷启动、旧夹具升级与其余已注明平台边界继续开放。

### 最终0.1.47归档与匹配桌面补丁

passed：最终build 0.797秒；原source1898 passed／4原有skipped（144.641秒）；integration204 passed／0skip（67.890秒）；pack 19.281秒。Core仍0.1.31。正式tgz为9,015,465字节／824文件，SHA256 `a716ed63142db90c5803dcc0b50c295597ba00f29b5886e390194fe708be0d99`；独立安全提取并逐文件校验通过，未运行安装脚本。恢复API已进入该归档，正式默认Seal包钉仍为0.1.18。

恢复UI只扩已有匹配Desktop补丁：数据设置按钮、原生备份／目标父目录选择、默认取消确认、全新副本位置显示；不采用目标，不写Profile，不stop／restart／start Host。API为可选，真实旧包缺少恢复能力仍可加载原服务模式。退出期间的迟到成功框先红后绿，最终在restore返回后检查quitting。最终补丁SHA `1447f8847b610d560f311e5500a1322126e39d22e49d50b464f4132176ad0203`；原11文件fresh apply逐字节一致，4个target文件114 passed／2既有skipped，完整Next typecheck与8入口build退出0。准备副本误漏utils.ts／预览资源导致的初轮失败保留，补齐原始文件后通过；已有chunk-size／plugin-timing提示未隐藏。

服务API又对实际0.1.45冻结GUI快照做离线恢复，17文件／253729字节、v2清单与源副本双重验证通过，未启动Host；证据restore47-actual-snapshot.json。较旧完整v1服务备份48文件／1118132字节，state SHA与已知0.1.42基线相同、inflight队列与turns为空，16份Native历史中15份相同、1份是已知基线前缀，基线仅多一条session/end-seed。备份本身未记创建插件版本，不能把它直接称作0.1.42生成的完整备份；严格hash比较的首次失败与逐帧解释均保留，证据p7-old-backup-check.json。

实际恢复UI、全新Home首次GUI与旧记录升级继续验收；上述确定性结果没有冒充图形交互。Seal本地包入口首次离线安装因ENOTCACHED失败，尚未改变已生成适配器或正式版本钉，保留seal-local47-result.json/log。

## 48. 最终设置承载修复与本轮验收收束

### 最小生产修复

实际前台验证发现：独立Bot模式替换了整个Native sidebar，SDK设置trigger和SettingsRoot随之卸载，桌面菜单的设置请求只能等返回原生界面后处理。这不是Portal的z-index问题。0.1.48生产仅改standalone-shell.jsx的7行：保留原生sidebar挂载，用公开[data-slot="sidebar"]锚点隐藏原导航；SettingsRoot的body Portal保留，退出Bot后样式自然卸载。没有复制设置、增加两个监听桥或修改Seal嵌入模式。

使用实际匹配rc.5设置组件／共享store的回归先复现trigger缺失，再证明菜单trigger、direct-store、关闭与退出恢复。最终显式SDK focused26 passed／0skip（1.906秒）；默认开发依赖缺该可选Native bundle的一项明确skip，显式错误SDK则fail，不冒充真实组件通过。最终build 0.829秒；原source1898 passed／4原有skipped（136.218秒）；integration204 passed／1上述环境skip（69.141秒）；pack19.766秒。0.1.48为824文件／9,016,122字节，SHA256 `0a92630708e342c8ed8fb2f79e192eb53fec52605ae401505a7e7ea14079decb`。独立提取逐文件验证后才替换隔离GUI中的047，保留旧载荷。Core仍0.1.31；651个Host/service/Core文件与047字节相同。

### 实际前台、旧记录与恢复副本

047全新Home未复制用户态，首次真实出现引导页，经界面跳过后约32秒Host ready，180／180条启用插件激活；正常60秒预算未提高。此前044首次冷启动失败日志保留，不宣称已定位或修复其根因。原生文件夹选择首次因私有测试Home缺Desktop目录弹出提示，只补建该隔离目录后继续；没有触碰真实用户Desktop。

047在原生设置中实际选择v1完整备份与目标父目录，看到默认取消的确认、明确继续后看到成功位置。48文件／1118132字节、源和新副本的清单及内容均校验通过；当时当前team/state和Profile原文未变，五个子PID相同、Host ready只有一次，没有采用或启动副本。原v2实际17文件快照和v1／v2确定性恢复检查另见47节。

随后明确在已退出的私有实例中采用该副本，原fresh数据移入同实例backups保留。新Host显示5个Bot／3个群，旧Core020回复、原群历史与原来的模型缺失失败记录均可见；没有发送。48个快照文件中47个不变，1个Native日志只追加一条空session/end-seed，旧335行逐字节前缀保留；team/state原文及revision116完全相同，fake-protocol调用增量0。该完整v1备份未记录创建插件版本；state和16份历史已经与已知0142基线核对（其中一份只差该基线晚追加的resume marker），不能改称它由0142创建。

最终048实际前台：Bot界面内菜单“应用→设置”立即显示原生设置；关闭后Ctrl+,也能打开同一设置；“桌面设置→Profile与数据”的恢复按钮可达。关闭弹窗仍在Bot模式，返回DSH原生界面后完整原侧栏可见。截图均已查看。正常退出后主PID23640及五个子进程全部消失，CUA会话结束；原旧GUI／真实用户Profile未操作。证据gui47-restore-evidence.json、old47-upgrade-evidence.json、final48-gui-evidence.json，截图同私有证据根。

### 最终包的Seal本地装配

复用原prepareLocalChatChatPackage／buildProductPlugins入口，不改正式018版本钉。首次离线安装ENOTCACHED保留；固定包正常安装补齐66运行依赖后，047实际适配器编译和3项边界检查通过。第一次完整Native profile 180秒超时且原包装器在抛错前未转印child stdout，该失败保留；流式的默认018基线68.156秒通过，相同环境047再次35.188秒通过，原180秒上限未改，超时未复现，不虚构Host根因。

047真实Native检查通过7个模型MCP工具／asset skill、标准Electron会话／24个浏览器MCP工具、Creator／插件管理器／两代Profile HMR。048的651个Host文件与其相同，因此复用这份证据；048另经正式本地入口离线安装66依赖、编译真实预编译client，3／3边界检查通过。实际receipt与client SHA一致；测试后两处适配器lib均逐文件恢复018，正式pin不变。048私有计数解析器首次只识别TAP、误报Node25的ℹ输出，保留原成功测试进程／失败计数记录后据原日志核正，未重跑或伪造绿灯。证据seal-interop47-f4Gsx5与seal-boundary48-G78No5。

### 范围与未验收项

本轮P0–P7实现及本机可执行验收已收束：两个独立工程与固定Core包、多引擎／混合群、Runtime／终端、客户端同步／配对／文件／原生卡片、功能保留和离线备份恢复均沿既有边界完成。AA、SSH及原DSH Remote各自保留现有承载；能力与限制见Seal mobile/docs/capabilities.md的通道表，没有再建一套远程协议。旧完整Web保留复杂视图及完整形象，不将Native照片之外的形象降级另扩为本轮产品。

未验收：真实模型额度、真实账号／跨机器网络、Android真机与Keystore／系统保存／软键盘、麦克风／屏幕／完整Office硬件路径，以及macOS／Linux整机桌面和全部更新卸载场景。旧Desktop6项平台基线失败未被本轮消除。手机本地完整CLI执行属于计划P5.10后续平台验证；可选三维资产库不是本轮必交付。ARM64测试APK及其签名／内容、Linux真实19插件Profile与手机门禁保持46节冻结结果，本次DSH客户端变更没有重建或修改APK。未提交、推送、发布、创建远程仓库或迁移真实用户数据。


## 49. 2026-12-06：核心更名与 DSH 重新接入

独立核心工程及包名从旧名称更名为 `chatchat`，本轮固定版本为 `chatchat@0.1.32`；DSH 适配器继续为 `dsh-chatchat@0.1.49`。当前锁定文件为 `chatchat.lock.json`，构建、服务 descriptor、发布清单与工作流统一读取它。`lib/core` 是适配器内部装配路径，兼容导出继续复用核心产物。历史数据目录、Bot/群聊记录、原生会话映射、存储格式、协议及第三方 provenance 保持原契约。

本轮核心归档 SHA-256：`63288b6b9207713ca58e54521d500096f64fb0abaf653ed76fa7f03c2ffc044f`。适配器预编译归档 SHA-256：`80c837e6e6c2cdd19fc4cf8278eaf7eca6ab8dd8fe0e2fde0ca554d037be108f`，9,015,256 字节、824 文件。新产物包含新锁定清单与 `lib/core/package.json` 中的新包名，不含旧锁定文件。独立目录回归证明无需旧包名也可解析新 Runtime 导出及已校验的原生 PTY 路径；先红确认旧名称，再接入新归档后转绿。

| 本轮检查 | 结果 |
| --- | --- |
| 固定 Core 导入、DSH 构建与预编译打包 | passed |
| 新包名/归档独立解析与服务边界 | 5 passed |
| `npm test`（150 项继承套件） | 1921 passed、4 既有平台/权限 skipped；18 历史 Profile 套件排除保持不变 |
| `npm run test:package` | 6 passed |
| `npm run test:integration` | 205 passed、1 可选 Native settings skipped |
| 显式匹配安装 SDK 的 Native settings 补测 | 4 passed，覆盖上述唯一可选集成 skip |
| 原生 AgentLoop 与重载补测 | 12 passed |
| 全新独立目录安装新 0.1.49 预编译插件 | passed；忽略安装脚本，不安装开发依赖 |
| 已安装新包、实际 DSH NEXT 2.0.24-next 的 native-team-service | passed；46.0 秒总时长 |
| 固定原始桌面源码加匹配补丁的嵌入/独立服务交接 | passed；17.5 秒 / 23.4 秒 |
| 旧 0.1.48 固定包的同环境嵌入对照 | passed；18.8 秒 |

Native 全流程覆盖无 UI 时继续群聊、重新连接同一 Host/代次、原生消息输入、排空/取消、审批、后台 Job、终端生命周期、备份、继任 Host 的群聊及历史保留、加密远程重连/撤销、文件传输及附件边界。独立桌面服务检查还覆盖原生权限回包与文件授权。所有 HOME、DSH、CLI 配置、应用配置均为隔离临时目录，使用假模型与假 CLI，无真实 Provider 配置或模型额度。

新 Home 的 Native Web 客户端会显示 SDK 自己的信息性“预览版说明”。初轮 0.1.48 对照和 0.1.49 都被其遮罩拦住群聊点击，fixture 随后通过 SDK 的公开 Continue 按钮确认该说明，不绕过权限或登录。首次选择了已打补丁的旧临时桌面源码，固定摘要检查明确拒绝；改用七项 LF 摘要全部匹配的原始副本后执行正式交接测试。初轮新 Home ready 以及一次 ready 后的 IPC status 曾耗尽既有预算；保留失败证据，未提高 30 秒/10 秒预算或修改协议，后续原脚本串行复核通过。尚未确定上述时间波动的唯一根因，不据此声称跨平台或所有冷启动场景已完成验收。

完整本机日志为临时目录 `seal-chatchat-rename-nkq7958q/dsh-tests` 下的各阶段日志与 `final-report.json`。本次没有提交、推送、发布或使用真实用户数据；Seal 的原数据升级/GUI 验收由宿主侧另外记录。
