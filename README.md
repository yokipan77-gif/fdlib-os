# FDLIB · 复旦图书馆预约系统

在终端里查余量、等放位，按你指定的座号顺序预约。一次只选一个区域，成功一座即停。

![FDLIB 四校区菜单，按 F3 和像素猫小阅互动](docs/terminal-preview.gif)

## 快速开始

Windows 10 / 11 · Node.js 20+ · Edge 或 Chrome

```cmd
git clone https://github.com/yokipan77-gif/fdlib-os.git
cd fdlib-os
npm ci
npm start
```

输入 `5` 选择区域和座号，`9` 选日期，`6` 查余量，`8` 持续监测。用 `/times` 看放位表，按 `F3` 摸摸小阅。

**理科馆二层研习空间（203）仅支持查余量和监测。** 首次运行默认选中 203。要预约其他区域，请先输入 `5` 自行选择。理科馆 201 室仍可预约。

**在可预约区域输入 `1` 会立即或到点提交真实预约。** 先用 `/status` 核对已保存的目标。`0` 停止前台任务，`2` 退出。

想关掉终端等放位，可以用 [`/bg` 启动后台预约](docs/usage.md#本机后台预约)。输入 `y` 确认，看到“后台任务已启动”后即可退出。保持电脑唤醒、联网，重新打开菜单用 `/jobs` 查看结果，`/bgstop` 停止后台。203 在后台同样只读。

江湾、邯郸、枫林共核对了 [31 个区域](docs/area-audit.md)。张江目前提供规则和官方入口，个人座位线上预约待核实。

## 核心代码

| 入口 | 职责 |
| --- | --- |
| [cli.mjs](src/cli.mjs) · [pet.mjs](src/pet.mjs) | 命令行交互、实时状态与像素动画 |
| [catalog.mjs](src/catalog.mjs) | 校区目录、座号范围与北京时间放位规则 |
| [ordered.mjs](src/ordered.mjs) | 等待放位、按序选座、停止与回执处理 |
| [daily.mjs](src/daily.mjs) · [flow.mjs](src/flow.mjs) | 普通座位预约与理科馆 203 只读查询 |

运行 `npm test` 执行[离线测试](src/test/)。测试使用模拟回执，真实预约以官网记录为准。

[使用指南](docs/usage.md) · [项目目标](docs/project-goals.md) · [设计原则](docs/design-principles.md) · [MIT 许可](LICENSE)
