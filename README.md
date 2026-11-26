<p align="center">
  <img src="assets/banner.svg" alt="FDLIB OS Banner" width="100%" />
</p>

<p align="center">
  <a href="https://github.com/yokipan77-gif/fdlib-os/actions/workflows/ci.yml">
    <img src="https://img.shields.io/github/actions/workflow/status/yokipan77-gif/fdlib-os/ci.yml?branch=main&style=flat-square&label=CI&color=22c55e" alt="CI" />
  </a>
  <img src="https://img.shields.io/badge/version-3.0.0-38bdf8?style=flat-square" alt="Version 3.0.0" />
  <img src="https://img.shields.io/badge/node-%3E%3D20-818cf8?style=flat-square&logo=node.js&logoColor=white" alt="Node 20+" />
  <img src="https://img.shields.io/badge/tests-94%20passed-34d399?style=flat-square" alt="94 Tests Passed" />
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-c084fc?style=flat-square" alt="MIT License" />
  </a>
  <img src="https://img.shields.io/badge/author-yoki-0f172a?style=flat-square" alt="Author yoki" />
</p>

<p align="center">
  <strong>复旦图书馆研习空间 · 命令行预约操作系统</strong><br />
  面向正常网页 UI 的交互式 CLI 外壳与四路并发 Playwright 预约引擎，零外部 TUI 依赖，安全边界可验证。
</p>

---

## 界面预览 · Preview

<p align="center">
  <img src="assets/terminal-preview.svg" alt="FDLIB OS Terminal Preview" width="880" />
</p>

---

## 核心特性 · Highlights

- **交互式 CLI 操作系统 (`yoki@fdlib >`)**：统一入口支持编号、英文命令与中文别名，支持 ↑/↓ 命令历史、CJK 宽字符对齐、语义着色与终端标题状态同步。
- **运行中只读并发**：预约任务后台持续刷新期间，终端仍保持响应——可随时查看 `status`、`history`、`logs`、`config`，或输入 `0` / `Ctrl+C` 优雅停止并清理浏览器上下文。
- **一次性子命令**：支持 `fdlib status`、`fdlib check`、`fdlib book`、`fdlib logs 50` 等单次执行，提供标准退出码（`0` 成功 / `1` 未确认或失败 / `2` 参数错误），便于脚本与计划任务集成。
- **四路并发 Playwright 引擎**：单浏览器实例托管 4 个独立 Context，分别盯守目标座位（默认 `039 → 037 → 038 → 040`），内置 `BatchGate` 一次性写入闸门与 `RefreshPacer` 全局节流。
- **严格安全边界**：仅走正常页面交互，不绕过接口；网络层 `SubmissionGuard` 校验座位 ID 与完整周期；结果未知绝不重发；遇 429 限流或登录失效立刻全批停止；从不执行取消、签到、签退或改约。
- **94 项离线回归测试**：覆盖策略校验、本地模拟站点全流程、四路并发退避与去重、CLI 状态机及原子配置写入，零依赖学校实站即可完成回归验证。

---

## 系统架构 · Architecture

```mermaid
flowchart LR
  User["终端 / CMD / 脚本"] --> Shell["FDLIB OS Shell<br/>src/cli.mjs · ui.mjs · system.mjs"]
  Shell -->|"status / history / logs / config"| Local["本地状态与原子配置<br/>config.json · logs/ · .local/"]
  Shell -->|"1 book / 3 check / 4 dry / 5 login"| Session["会话管理<br/>prepareParallelSession"]
  Session --> Engine["四路并发引擎<br/>src/parallel.mjs · parallel-batch.mjs"]
  Engine --> Gate["BatchGate + RefreshPacer<br/>全局节流 · 退避重查 · 胜出即停"]
  Engine --> Workers["4× Isolated Browser Contexts<br/>SubmissionGuard + flow.mjs"]
```

---

## 快速开始 · Quick Start

### 环境要求

- Windows 10 / 11（已安装本机 Microsoft Edge 或 Google Chrome）
- Node.js `>= 20`（推荐 22 / 24 LTS）

### 安装与启动

```bash
git clone https://github.com/yokipan77-gif/fdlib-os.git
cd fdlib-os
npm install
```

复制示例配置（按需微调，默认已指向理科馆二层研习空间 203）：

```bash
copy config.example.json config.json
```

启动交互式终端（或直接双击 `预约系统.cmd`）：

```bash
node src/cli.mjs
# 或在 PowerShell 中：
npm.cmd start
```

---

## 命令手册 · Commands

### 交互式主菜单

菜单编号、英文命令与中文别名三者完全等价：

| 编号 | 命令 | 中文 | 说明 |
| :---: | :--- | :--- | :--- |
| `1` | `book` | `预约` | 立即启动四路并发预约，持续刷新至成功或手动停止 |
| `3` | `check` | `检查` | 只读查询一轮四路座位状态，不选座、不提交 |
| `4` | `dry` | `演练` | 选座演练，网络层拦截预约写请求 |
| `5` | `login` | `登录` | 打开认证窗口，刷新四路无头登录态 |
| `6` | `doctor` | `诊断` | 检查学校站点直连可达性（不修改系统代理） |
| `7` | `status` | `状态` | 查看登录态时效、浏览器、凭据、刷新参数与上次结果 |
| `8` | `history` | `记录` | 查看最近 10 次运行摘要（时间、模式、结果、刷新与请求数） |
| `9` | `config` | `配置` | 查看或修改座位优先级与刷新节流参数（校验后原子写入） |
| `0` | `stop` | — | 任务运行中停止并清理浏览器上下文，返回菜单 |
| `2` | `exit` | `退出` | 退出终端（运行中会先停止并清理） |

其他内置命令：`logs [行数]`、`help`、`menu`、`clear`、`version`。设置 `NO_COLOR=1` 可关闭 ANSI 彩色输出。

### 配置热更新示例

```text
yoki@fdlib > config seats 038 039 037 040
yoki@fdlib > config workers 4
yoki@fdlib > config interval 500
yoki@fdlib > config jitter 100
yoki@fdlib > config gap 250
```

### 一次性命令（脚本 / 计划任务）

```cmd
fdlib status                 :: 查看系统状态
fdlib history                :: 查看最近 10 次运行记录
fdlib check                  :: 只读检查一轮
fdlib dry                    :: 四路演练（网络层拦截提交）
fdlib book                   :: 立即四路持续预约（Ctrl+C 停止）
fdlib logs 50                :: 查看最近 50 行日志
fdlib config seats 038 039   :: 修改座位优先级
```

---

## 配置与节流参数 · Configuration

配置位于本机 `config.json`（已加入 `.gitignore`，不会提交到仓库），字段默认值定义于 [config.example.json](config.example.json)：

| 参数 | 默认值 | 允许范围 | 含义 |
| :--- | :---: | :---: | :--- |
| `seat_priority` | `["039","037","038","040"]` | 仅限 039/037/038/040 | 座位优先级与并发分配顺序 |
| `parallel_workers` | `4` | `1–5` | 并发 Context 路数（不超过候选座位数） |
| `poll_interval_ms` | `500` | `500–10000` | 单路刷新校验完成后至少等待毫秒数 |
| `poll_jitter_ms` | `100` | `0–1000` | 每次等待附加的随机抖动上限 |
| `poll_global_gap_ms` | `250` | `250–10000` | 首轮并发后，全局刷新启动的最小间隔 |
| `network_mode` | `"direct"` | `direct` / `system` | `direct` 仅对预约浏览器启用 `--no-proxy-server` |

> [!NOTE]
> `network_mode: "direct"` 能避开系统 HTTP/SOCKS 代理，但不会修改系统代理或绕过 VPN 的 TUN/全局路由。如启用了全局 VPN，请在 VPN 客户端中将 `libsrs.fudan.edu.cn` 与 `id.fudan.edu.cn` 设为直连。

---

## 安全与边界说明 · Safety Boundaries

> [!IMPORTANT]
> 本项目仅作为个人学习与正常网页 UI 辅助工具，**不绕过任何认证、验证码或校园访问控制**，亦**不保证预约成功**。

1. **单次提交闸门**：每次尝试仅允许发送 1 个预约请求，网络层严格校验 `space`、`begdate`、`enddate`。
2. **明确拒绝才退避重查**：仅在连续模式且网站返回明确失败时按 `1s → 2s → 4s → 8s → 10s` 退避重查；若网络断开或结果矛盾，标记为 `RESULT_UNKNOWN` / `needs_review` 并立刻停止，绝不盲目重发。
3. **不触碰已有预约**：绝不执行取消、签到、签退、续座等操作。
4. **隐私保护**：凭据（Windows DPAPI 加密）、浏览器会话快照与日志均保存在被 `.gitignore` 忽略的 `.local/` 与 `logs/` 目录，请勿对外分享这两个目录。

---

## 目录结构 · Project Structure

```text
fdlib-os/
├── assets/                 # README 矢量横幅与终端预览图
├── src/
│   ├── cli.mjs             # FDLIB OS 交互式终端与一次性子命令入口
│   ├── ui.mjs              # 零依赖 ANSI 主题、CJK 宽字符排版与状态渲染
│   ├── system.mjs          # 会话/历史/日志读取与原子配置更新
│   ├── parallel.mjs        # 四路并发编排与无头会话准备
│   ├── parallel-batch.mjs  # BatchGate 写入闸门与 RefreshPacer 节流器
│   ├── flow.mjs            # 正常页面 UI 流程与 SubmissionGuard 网络守卫
│   ├── browser.mjs         # Playwright 启动、单实例锁与 DPAPI 凭据读取
│   ├── policy.mjs          # 路由/房间/周期/结果分类纯策略函数
│   ├── config.mjs          # 配置加载、校验与上海时区计算
│   ├── book.mjs            # 单路与底层并发 CLI 入口
│   ├── doctor.mjs          # 网络直连诊断
│   ├── login.mjs           # 独立人工登录入口
│   └── open-study.mjs      # 只读打开研习空间页面
├── test/                   # 94 项离线自动化测试（含本地模拟站点）
├── fdlib.cmd               # Windows 一次性命令行启动器
├── 预约系统.cmd             # Windows 双击交互启动器
├── config.example.json     # 配置模板
└── LICENSE                 # MIT License
```

---

## 测试 · Testing

运行全部离线回归测试（不连接学校站点、不使用个人账号）：

```bash
npm test
```

---

## 许可协议 · License

本项目基于 [MIT License](LICENSE) 开源。开发者：**yoki**。
