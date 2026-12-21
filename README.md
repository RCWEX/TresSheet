<div align="center">

# TresSheet

**轻量级、免安装的 Godot `.tres` 资源表格编辑器**  
**A lightweight, standalone spreadsheet editor for Godot `.tres` resources**

[中文](#中文说明) · [English](#english)


![主界面与多选复制](https://github.com/user-attachments/assets/5634dd08-8757-4ada-8841-87e1829b123c)

| 贴图预览与 SubResource 表格平铺 | 交叉筛选与 SubResource 抽屉编辑 |
| :---: | :---: |
| ![贴图预览](https://github.com/user-attachments/assets/33c19724-b48b-44bd-bb66-f4d8ac5f8ef8) | ![子资源编辑](https://github.com/user-attachments/assets/492e2d3b-d128-4367-84c5-34b7e3ce9695) |

</div>

---

<a id="中文说明"></a>

## 中文说明

### 为什么做这个工具？

在 Godot 编辑器里逐个点开 `.tres` 文件调整大量游戏数值（如建筑、兵种、道具配置）非常繁琐，且很难横向对比不同文件之间的差异；如果用外部 Excel 维护，又容易和引擎里的资源结构、自定义类定义不同步。

**TresSheet** 是一个仅约 10 MB 的独立绿色桌面小工具，**无需在 Godot 工程里安装任何插件，不污染 `addons/` 目录**。双击即可直接扫描你的 Godot 项目脚本与 `.tres` 文件，让你像操作 Excel 一样批量查看和编辑游戏数据。

### 定位与适用场景

TresSheet 专注于中小规模独立游戏的原生 `.tres` 可视化配置，开箱即用，无需搭建 Excel / CSV 导表管线。它尤其适合单表几十个左右、包含图标贴图、子资源（`SubResource`）或组件引用的实体配置；如果是动辄上千条纯数值的传统表驱动项目，更推荐使用 Excel / CSV 流程。

### 主要特性

- **零侵入独立运行**：基于 Tauri v2 构建的单文件便携版，无需启动 Godot 编辑器即可随时调表。
- **直接读写原生 `.tres`**：自动解析 `.gd` 资源类定义、枚举（`enum`）与 `@export_group` 分组，支持编辑内联 **`SubResource`**、基础数值、布尔值、字符串、数组、枚举以及贴图/资源引用（带 `Texture2D` 缩略图预览与快速选择）。
- **灵活的 SubResource 编辑**：内联子资源既支持**直接平铺展开到主表格**，像普通字段一样跨文件横向对比与批量复制粘贴；也支持点击打开**右侧抽屉面板**专注编辑单项，按需切换。
- **高效的配表排版**：支持「属性竖排 / 文件横排」与行列转置切换、自定义属性别名、自定义文件排序，并将脚本默认值（暗灰）与已覆盖值（高亮）做视觉层级区分，一眼看清核心配置。
- **类 Excel 表格交互**：
  - **键盘导航**：单击选中焦点格，双击或按 `F2` 进入编辑，`Enter` 确认改动并下移焦点，方向键与 `Tab` 丝滑移动焦点；布尔值支持“点击复选框直接切换、点击空白处仅选中”。
  - **丝滑视图滚动**：支持滚轮纵向滚动、`Shift + 滚轮` 横向滚动，以及取消焦点格（按 `Esc`）后通过方向键平滑浏览表格。
  - **自由多选与批量粘贴**：支持鼠标框选、`Shift` 连选、`Ctrl` 离散多选；支持 **1 对多广播粘贴** 与 **块对块粘贴**，粘贴时自动执行严格的类型校验（不兼容字段安全跳过）与引用类型深拷贝。
  - **清晰的状态反馈**：复制源区域以翡翠绿细框高亮，`Esc` 分层退出，整次批量粘贴或重置均支持单步 `Ctrl+Z` / `Ctrl+Y` 撤销与重做。
- **二维交叉筛选**：顶部拆分为独立的 **`搜索属性`**（支持点击 `#` 按钮或直接输入 `#` 前缀仅按分组名筛选）与 **`搜索文件`** 输入框，轻松对任意子集做交叉切片。
- **常用快捷操作**：右键文件可一键克隆为新 `.tres` 或复制原文；右键单元格可快速编辑、复制、粘贴或重置为默认值。

### 使用方法

1. 前往右侧 **[Releases](../../releases)** 页面下载最新的 Windows 压缩包并解压。
2. 双击运行 `TresSheet.exe`（便携软件会在同级目录自动生成 `data/` 文件夹保存你的配表映射配置）。
3. 选择你的 Godot 项目根目录，点击左侧 **`+ 新建`** 添加配表映射（指定对应的资源脚本类与 `.tres` 所在目录）即可开始编辑。

### 当前限制

- 暂不支持通用 **`Dictionary`** 字段的编辑（对于固定字段组合，推荐按 Godot 最佳实践使用强类型 `SubResource`）。
- 目前仅提供 Windows 预编译可执行文件；macOS / Linux 用户可参考下方说明从源码自行构建。

### 注意事项与免责声明（请务必阅读）

- **编辑前请务必做好备份或 Git 提交**：虽然本工具已在个人 Godot 4.x 项目中日常使用，但不同项目的自定义类写法与资源结构差异较大。首次使用前请务必先提交 Git 或在备份目录中测试，确认无损回写后再用于正式工程。
- **关于 Windows SmartScreen 安全提示**：个人开源项目未购买商业代码签名证书，首次运行 `.exe` 时可能会触发 Windows 蓝色安全警告，点击 **「更多信息」→「仍要运行」** 即可。如有顾虑，欢迎直接审查本仓库全部源码或自行编译。
- **项目说明**：本工具为个人开发游戏时的自用效率工具，借助 AI 辅助完成，现以 MIT 协议免费开源分享给有同样痛点的开发者。软件按现状提供（As-Is），随缘维护，非常欢迎提交 Issue 或 PR 共同完善！

### 从源码构建

需要本地安装 [Node.js](https://nodejs.org/) 与 [Rust](https://www.rust-lang.org/)（Tauri v2 环境）：

```bash
npm install
npm run tauri dev    # 本地开发运行
npm run tauri build  # 构建发布版本
```

---

<a id="english"></a>

## English

### Why TresSheet?

Editing dozens of `.tres` resource files one by one inside the Godot Inspector is tedious and makes side-by-side balancing difficult. Managing data in external spreadsheets like Excel often leads to sync issues with your GDScript classes.

**TresSheet** is a lightweight (~10 MB), standalone desktop spreadsheet editor for Godot `.tres` files. **No Godot plugin installation required, and zero clutter in your `addons/` folder.** Just open your Godot project directory and edit your resources like a native spreadsheet.

### Positioning & Best Fit

TresSheet focuses on visual editing of native `.tres` resources for small-to-medium indie games—ready to use out of the box without setting up an Excel/CSV export pipeline. It is especially well-suited for entity configs of a few dozen entries per table that include icons, inline `SubResource`s, or component references; for traditional table-driven projects with thousands of pure-numeric rows, an Excel/CSV workflow is still recommended.

### Features

- **Zero-Intrusion & Portable**: Standalone Tauri v2 desktop app—edit game data without even launching the Godot Editor.
- **Native `.tres` Read/Write**: Parses your `.gd` resource scripts, `enum`s, and `@export_group` sections. Supports inline **`SubResource`** editing, primitives, booleans, arrays, enums, and resource pickers with `Texture2D` thumbnail previews.
- **Flexible SubResource Editing**: Edit inline `SubResource` properties either **flattened directly into the main grid** (for side-by-side comparison and batch copy/paste) or via the **side drawer panel** for focused editing.
- **Clean Data-First Layout**: Toggle between property-row and file-row orientations, set custom property display aliases, sort files freely, and spot overrides at a glance with dimmed default-value styling.
- **Excel-Like Workflow**:
  - **Keyboard Navigation**: Click to focus, double-click or press `F2` to edit, press `Enter` to confirm and move down, and navigate smoothly with Arrow keys and `Tab`; Boolean cells feature split hit-zones (click the checkbox to toggle immediately; click blank space/text to focus).
  - **Smooth Viewport Scrolling**: Supports vertical wheel scrolling, `Shift + Wheel` horizontal scrolling, and smooth arrow-key panning when no cell is focused.
  - **Multi-Selection & Batch Paste**: Supports drag-select, `Shift+Click` range select, and `Ctrl+Click` discrete selection. Supports **1-to-N broadcast paste** and **block-to-block paste** with strict type validation (incompatible cells are safely skipped) and deep cloning for reference types.
  - **Safe & Clear Feedback**: Emerald highlight for copy source regions, layered `Esc` dismissal, and single-step `Ctrl+Z` / `Ctrl+Y` undo/redo for batch edits and resets.
- **2D Orthogonal Filtering**: Split **Property Search** (supports `#` toggle or `#` prefix to filter strictly by group name) and **File Search** inputs for instant cross-filtering.
- **Quick Context Actions**: Right-click files to clone `.tres` or copy raw text; right-click cells to edit, copy, paste, or reset to default values.

### Getting Started

1. Download the latest Windows archive from **[Releases](../../releases)** and extract it.
2. Run `TresSheet.exe` (workspace mappings are stored portably in a local `data/` folder beside the executable).
3. Select your Godot project folder and create a table mapping (linking a resource class to its `.tres` directory).

### Current Limitations

- Editing general **`Dictionary`** fields is currently not supported (strongly typed `SubResource` classes are recommended for structured data).
- The UI is currently in Chinese only (English localization is planned for a future release—PRs are welcome!).
- Pre-built binaries are currently provided for Windows only; macOS and Linux users can build from source below.

### Disclaimer

- **Always back up your project or commit to Git first**: While tested daily on a Godot 4.x project, edge cases in custom `.gd` / `.tres` syntax may exist. Please verify on a backed-up project before editing production data.
- **Windows SmartScreen Warning**: Because this free open-source binary is not code-signed, Windows may show a SmartScreen prompt on first launch (click **More info → Run anyway**). You are welcome to inspect the full source code or build it yourself.
- **As-Is Notice**: Built as a personal workflow tool with AI assistance and shared freely under the MIT License. Provided "as-is" with casual maintenance—issues and PRs are welcome!

### Build from Source

Requires [Node.js](https://nodejs.org/) and [Rust](https://www.rust-lang.org/) (Tauri v2 prerequisites):

```bash
npm install
npm run tauri dev    # Run in dev mode
npm run tauri build  # Build release binary
```

## License

[MIT](./LICENSE)
