# Orca P0 模块提取验证

这是手动运行的提取样例，不接入生产入口或默认测试命令。固定审阅提交为 aaec2627345edf09d6b53cc429183264a43d78b9；[首轮报告](../../docs/orca-extraction-validation.md)记录结果与限制。

验证器从 GitHub 获取固定提交的树索引，沿 esbuild 的实际运行时导入下载原文件。每个文件校验 Git blob SHA-1，并记录 SHA-256。源文件不修改，Orca LICENSE 保存在下载缓存中；使用固定依赖和构建格式验证，不用假模块代替上游实现。

行为探针运行于单独子进程。HOME、USERPROFILE、APPDATA、XDG、DSH、Claude、Codex、Pi、临时目录均指向样例目录；只继承必要的系统环境，不继承 Provider 凭据。只启动自己的 Node 假进程、原生桥接和本机 loopback WebSocket。不会调用真实模型或启动 Orca 应用。

## 准备独立目录

在本仓库根目录用 PowerShell 执行。当前实测工具为 Node 25.6.0，esbuild 编译目标为 Node 22；Node 22/24 的运行验收尚未执行。

```powershell
$p0Root = Join-Path $env:TEMP ('chatchat-orca-p0-' + [guid]::NewGuid().ToString('N'))
$p0Tools = Join-Path $p0Root 'tools'
New-Item -ItemType Directory -Path $p0Tools -Force | Out-Null
npm install --prefix $p0Tools --cache (Join-Path $p0Root 'npm-cache') --save-exact --ignore-scripts --no-audit --no-fund esbuild@0.25.12 zod@4.6.7 ws@8.18.3 tweetnacl@1.0.3 proper-lockfile@4.1.2 smol-toml@1.9.1 @xterm/headless@6.1.0-beta.338 @xterm/addon-serialize@0.15.0-beta.334 @xterm/addon-unicode11@0.10.0-beta.334 node-pty@1.1.0
```

网络下载仅用于首次准备。需要代理时，为当前 shell/npm 设置可用代理，不更改全局 Git/npm 配置；Node 下载可使用其支持的 --use-env-proxy。离线重跑不需要该选项。

```powershell
node --use-env-proxy scripts/orca-p0/verify.mjs --workdir $p0Root --native --only process,pi-turns,pi-launch,jsonl-peer,remote-connection,remote-socket,remote-primitives,remote-handshake,terminal-emulator,terminal-host --probes
```

首次运行尚未编译原生桥接时，该项明确记为 not run。--native 只下载原生源码，不伪装成已经编译或通过原生测试。

## 编译与检查原生桥接

需要 Rust 工具链和当前平台链接工具。用 rustup which 得到已安装工具链的程序，避免把测试缓存写进真实用户 Cargo 目录。

```powershell
$p0Cargo = rustup which cargo
$env:RUSTC = rustup which rustc
$env:CARGO_HOME = Join-Path $p0Root 'cargo'
$env:CARGO_TARGET_DIR = Join-Path $p0Root 'native-target'
& $p0Cargo test --manifest-path (Join-Path $p0Root 'source/native/orca-terminal-host/Cargo.toml') --locked
```

如网络需要代理，同时为 Cargo 设置当前进程的 CARGO_HTTP_PROXY。命令完成后，Windows 产物为 native-target/debug/orca-terminal-host.exe；其他平台尚须实测。

```powershell
node scripts/orca-p0/verify.mjs --workdir $p0Root --offline --only process,pi-turns,pi-launch,jsonl-peer,remote-connection,remote-socket,remote-primitives,remote-handshake,terminal-emulator,terminal-host --probes
```

## 完整 Pi 适配器边界审查

```powershell
node --use-env-proxy scripts/orca-p0/verify.mjs --workdir $p0Root --only pi-adapter --max-files 1000 --allow-blocked
```

该审查限制解析规模，超出预算或缺少明确安装的依赖时记为 blocked。--allow-blocked 仅使这类探索结果不产生失败退出码，不改变报告状态；它不能证明模块不可提取，也不能证明完整适配器已经通过。

## 结果解释

- report.json 保存提交、工具版本、源文件哈希、构建结果和行为检查；artifacts 下的 meta.json 记录构建输入。
- 构建数是 esbuild 解析到的源文件数，包含最终可能被摇树删除的模块；预算触发后还可能出现已排队的额外路径，不等于最终产物依赖数量。
- 默认 CommonJS 适应所验证上游模块的打包语义；--format esm 可复现原始 ESM 加载限制。这里只做编译与行为检查，没有代替完整 TypeScript 类型检查。
- 构建阻塞默认非零退出；探索时可显式 --allow-blocked。行为探针失败始终非零退出。
- Pi 使用上游 JSONL 传输和轮次处理代码加假子进程，不代表真实 Pi 安装、模型、角色注入或原生会话恢复已经实测。
- 远程样例验证 legacy E2EE 帧、令牌认证、错误令牌拒绝和 RPC 往返。这是首轮结论；后续 v2 双端和 ChatChat 适配验证见下节。完整配对产品、SSH/AA 和真机仍未验收。
- 原生桥接的 EOF 会清理子进程；它自身不提供持久 Daemon 或 UI 重启保活。终端快照验证的是屏幕序列化，不是同一 OS 进程恢复。
- 下载、依赖、源缓存、构建产物和原始报告只放在指定临时目录，不提交到仓库。该工具不会迁移真实用户数据。


## v2 双端独立构建增量

使用相同固定提交、源文件哈希校验与工具目录；不加 --probes（旧行为探针不覆盖 v2）。首次获取运行：

```powershell
node --use-env-proxy scripts/orca-p0/verify.mjs --workdir $p0Root --only remote-v2-client,remote-v2-server --max-files 60
```

已有完整对应缓存时可去掉 --use-env-proxy 并加 --offline。客户端／服务端原始闭包实测分别 3／9 文件，构建 passed。独立构建不等于完整业务授权验证；后续 Core 0.1.25 的加密往返、设备撤销与 DSH 原接口检查详见[报告增量](../../docs/orca-extraction-validation.md#9-2026-12-05-增量v2-双端独立提取与-chatchat-端口)及[拆分基线](../../docs/chatchat-baseline.md)。实际 Electron Node 24 已补包级加密 RPC；首轮与当前测试范围分开记录。
