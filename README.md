<p align="center">
  <img src="assets/banner.svg" alt="FDLIB OS Banner" width="100%" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-3.1.0-d77757?style=flat-square" alt="Version 3.1.0" />
  <img src="https://img.shields.io/badge/node-%3E%3D20-57534e?style=flat-square&logo=node.js&logoColor=white" alt="Node 20+" />
  <img src="https://img.shields.io/badge/tests-78%20passed-4ade80?style=flat-square" alt="78 Tests Passed" />
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-a8a29e?style=flat-square" alt="MIT License" />
  </a>
  <img src="https://img.shields.io/badge/author-%E5%A4%8D%E6%97%A6yoki-1a1917?style=flat-square" alt="Author 复旦yoki" />
</p>

<p align="center">
  <strong>复旦图书馆研习空间 · 极简命令行预约工具</strong><br />
  极简斜杠命令交互外壳 + 四路并发 Playwright 预约引擎，专注核心预约体验，零多余依赖。
</p>

---

## 界面预览 · Preview

<p align="center">
  <img src="assets/terminal-preview.svg" alt="FDLIB OS Terminal Preview" width="840" />
</p>

---

## 核心特性 · Highlights

- **极简克制的交互终端**：圆角欢迎卡片、暖陶土色点缀、`>` 提示符与 `⏺` / `⎿` 树状任务日志，只保留核心预约动作，不堆砌多余功能。
- **数字与斜杠命令双支持**：`1` / `/book` 立即预约、`0` / `/stop`（或 `Ctrl+C`）停止、`2` / `/exit` 退出、`/help` 查看帮助。
- **过期登录态自动识别与续签**：实时监听无头浏览器跳转链路，检测到 `pageVerify` / `login` / `CAS` 重定向时自动弹出认证窗口，完成登录后无缝切回无头四路并发。
- **四路并发 Playwright 引擎**：单浏览器实例托管 4 个独立 Context，内置 `BatchGate` 一次性写入闸门与 `RefreshPacer` 全局刷新节流。
- **严格安全边界**：仅走正常页面 UI 交互，网络层 `SubmissionGuard` 校验座位 ID 与完整周期；结果未知绝不重发；遇 429 限流或登录失效立刻全批停止；从不执行取消、签到、签退或改约。
- **78 项离线回归测试**：覆盖策略校验、本地模拟站点全流程、四路并发退避与去重、登录态过期检测及 CLI 状态机。

---

## 系统架构 · Architecture

```mermaid
flowchart LR
  User["终端 / fdlib"] --> Shell["Minimalist CLI Shell<br/>src/cli.mjs"]
  Shell -->|"1 / /book"| Session["会话检测与自动续签<br/>prepareParallelSession · watchAuthBounce"]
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

复制配置模板并按实际需求调整 `config.json`：

```bash
copy config.example.json config.json
```

启动交互终端（或直接双击 `预约系统.cmd`）：

```bash
node src/cli.mjs
# 或在 PowerShell 中：
npm.cmd start
```

---

## 命令说明 · Commands

在 `>` 提示符后输入数字或斜杠命令并按回车：

| 数字 | 斜杠命令 | 操作 |
| :---: | :--- | :--- |
| `1` | `/book` | 立即启动四路并发预约并持续刷新，至成功或手动停止 |
| `0` | `/stop` | 仅在任务运行中使用：停止任务、清理浏览器上下文后返回（也可按 `Ctrl+C`） |
| `2` | `/exit` | 退出终端（运行中会先停止并清理） |
| `?` | `/help` | 显示命令帮助 |

> 设置环境变量 `NO_COLOR=1` 可关闭终端着色输出。

---

## 配置与节流参数 · Configuration

开箱即用，直接运行即采用 [config.example.json](config.example.json) 的默认配置；如需自定义座位或节流参数，可复制为本机 `config.json`（已加入 `.gitignore`，不会提交到仓库）：

| 参数 | 默认值 | 允许范围 | 含义 |
| :--- | :---: | :---: | :--- |
| `seat_priority` | `["042","043","044","045","046"]` | `001–046` | 座位优先级与并发分配顺序 |
| `parallel_workers` | `5` | `1–5` | 并发 Context 路数（不超过候选座位数） |
| `poll_interval_ms` | `500` | `500–10000` | 单路刷新校验完成后至少等待毫秒数 |
| `poll_jitter_ms` | `100` | `0–1000` | 每次等待附加的随机抖动上限 |
| `poll_global_gap_ms` | `250` | `250–10000` | 首轮并发后，全局刷新启动的最小间隔 |
| `network_mode` | `"direct"` | `direct` / `system` | `direct` 仅对预约浏览器启用 `--no-proxy-server` |

> [!NOTE]
> `network_mode: "direct"` 仅对预约浏览器启用 `--no-proxy-server`，不修改系统代理，也不能绕过 VPN 的 TUN/全局路由。如启用了全局 VPN，请在 VPN 客户端中将 `libsrs.fudan.edu.cn` 与 `id.fudan.edu.cn` 设为直连。

---

## 安全与边界说明 · Safety Boundaries

> [!IMPORTANT]
> 本项目仅作为个人学习与正常网页 UI 辅助工具，**不绕过任何认证、验证码或校园访问控制**，亦**不保证预约成功**。

1. **单次提交闸门**：每次尝试仅允许发送 1 个预约请求，网络层严格校验 `space`、`begdate`、`enddate`。
2. **明确拒绝才退避重查**：仅在连续模式且网站返回明确失败时按 `1s → 2s → 4s → 8s → 10s` 退避重查；若网络断开或结果矛盾，标记为 `RESULT_UNKNOWN` / `needs_review` 并立刻停止，绝不盲目重发。
3. **不触碰已有预约**：绝不执行取消、签到、签退、续座等操作。
4. **隐私保护**：凭据（Windows DPAPI 加密）、浏览器会话快照与日志均保存在被 `.gitignore` 忽略的 `.local/` 与 `logs/` 目录，请勿对外分享。

---

## 测试 · Testing

运行全部离线回归测试（不连接学校站点、不使用个人账号）：

```bash
npm test
```

---

## 许可协议 · License

本项目基于 [MIT License](LICENSE) 开源。开发者：**复旦yoki**。
