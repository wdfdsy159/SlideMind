# SlideMind

SlideMind 是一款面向**手机、平板与桌面端**的离线优先 AI 文档阅读与分析应用（支持 **PDF**、**Word `.docx`** 与 **PowerPoint `.pptx`**），左侧沉浸式文档阅读、右侧常驻 AI 助读侧栏，所有文档与对话记录均保存在本地浏览器 / 设备 IndexedDB 中，自带任意 OpenAI 兼容 API 即可使用。

## 核心特性

- **三格式高保真阅读与防跳屏缩放**
  - **PDF**：基于 `pdfjs-dist`（legacy 构建 + 本地化 CMap / 标准字体），支持连续上下滚动、缩略图侧栏导航、焦点锚定防跳屏缩放、双指捏合平滑预览、深色护眼滤镜、加密 PDF 解锁及零残影精确断点续读。
  - **Word (`.docx`)**：基于 `docx-preview` 原生 OOXML 排版还原（居中/对齐、字号、首行缩进、下划线、表格、内嵌图片、分页），自动提取多级标题大纲并支持滚动页码同步。
  - **PowerPoint (`.pptx`)**：支持离线导入与幻灯片渲染阅读、逐页文本提取，完整接入全本 AI 解读、圈选截图问答、闪卡测验与跨文档任务。
- **全本 AI 自动解读 & 三层思考强度配置**
  - 后台静默解析全本内容（纯图/扫描页自动降采样截图发送给多模态模型），支持自定义全本解读 System Prompt 与快捷模板、**三层思考强度调节**（兼容主流推理模型参数）、`<think>` 思考过程折叠、KaTeX 数学公式与严格白名单 SVG 矢量图内联预览及全屏灯箱缩放。
- **圈选截图多模态问答**
  - 支持矩形框选、真实多边形套索蒙版与触控笔直选；自动高分裁剪选区发送给多模态模型，支持免圈选直接追问、多轮上下文智能瘦身（历史消息自动剥离旧图防 Token 爆炸）及一键跳回来源页码。
- **高亮显示与自由涂写批注**
  - 支持 PDF 与 Word (`.docx`) 双格式荧光笔高亮与自由手写/涂写批注，提供批注列表面板一键定位、批注编辑删除及批注导出，本地 IndexedDB 持久化保存。
- **AI 闪卡与自测闭环**
  - 一键从文档生成结构化记忆闪卡与测验题，支持翻转记忆、自测打分、复习进度记录与闪卡导出，打通阅读 → 理解 → 记忆闭环。
- **新手引导、书库管理与跨文档任务**
  - 内置首次启动新手引导与 5 页交互式使用指南文档；支持书库搜索、分类夹管理、长按进入多选、零重渲染 FLIP 避让拖拽排序，以及勾选多份文档发起跨文档总结与对比问答。
- **跨端打包与移动端深度适配（Android / Web）**
  - 基于 Capacitor 8 集成 Android 工程，适配手机与平板全面屏状态栏安全区避让，支持 `window.fetch` 真 SSE 流式输出与 `CapacitorHttp` 显式降级双通道，并采用栈式拦截接管安卓物理返回键。

## 更新日志

- **v1.2.0**：新增 **PowerPoint (`.pptx`) 导入与阅读支持**（完整接入全本解读、圈选问答与多文档任务），修复 AI 闪卡解析报错问题。
- **v1.1.2**：修复框选截图裁剪错误的 Bug。
- **v1.1.1**：新增**文档导入去重**（基于文件内容哈希识别已存在文档，避免重复导入占用空间并支持直接跳转打开）。
- **v1.1.0**：重磅新增 **AI 闪卡与测验**、**荧光笔高亮显示**与**自由涂写批注**（支持批注列表定位与导出），优化阅读器顶栏紧凑布局与侧栏切换动画，并更新 5 页内置使用指南。
- **v1.0.3**：进一步优化阅读器顶栏/悬浮工具栏/AI 侧栏 UI 体验，深度修复双指捏合与缩放过程中的跳屏问题。
- **v1.0.2**：新增首次启动新手引导与内置使用指南、三层推理思考强度配置、手机全面屏状态栏安全区避让。
- **v1.0.1**：优化文档卡片进出转场效果、修复放大跳屏问题并调整阅读器与书库 UI 细节。
- **v1.0.0**：首个公开开源版本，支持 PDF/DOCX 双格式阅读、全本解读、圈选多模态问答、文档分类夹与 GitHub Actions Secrets 固定签名 Release APK 自动发布。

> 完整下载请前往 [Releases](https://github.com/wdfdsy159/SlideMind/releases) 页面获取最新固定签名 APK，新版可直接覆盖安装、完整保留本地资料。

## 快速开始

### 环境要求

- Node.js 20+
- npm 10+

### 安装与运行

```bash
# 安装依赖
npm install

# 启动开发服务器 (http://localhost:5173)
npm run dev

# 启动本地 Mock OpenAI 服务 (可选，端口 8787，API Key: test-key)
npm run mock

# 生产构建 (tsc + vite build)
npm run build
```

### Android APK 构建

```bash
# 构建 Web 产物并同步至 Android 工程
npm run cap:sync

# 在 Android Studio 中打开工程构建 APK
npx cap open android
```

或使用 GitHub Actions 工作流 `.github/workflows/build-android.yml` 在云端自动构建 Debug APK。

## 隐私与安全说明

1. **纯本地存储**：导入的 PDF / DOCX 二进制文件、缩略图、全本解读与问答历史均存储在本地 `IndexedDB`（`SlideMindDB`），不上传至任何第三方服务器；仅在你主动触发 AI 解读或提问时，才会将必要上下文发送至你自行配置的 API 端点。
2. **凭证与加密密码存储**：
   - API 配置（Base URL、API Key、模型名）保存在本地 `localStorage` 中；
   - 解锁加密 PDF 时，默认仅在当前会话生效，勾选「记住密码（仅存本机）」后才会将密码明文存入本地 `IndexedDB` 以便下次免输。
   - Android 端已在 `AndroidManifest.xml` 中配置 `android:allowBackup="false"`，禁止系统云备份与 `adb backup` 导出本地数据。
3. **网络安全建议**：Android 端启用了 `android:usesCleartextTraffic="true"` 以兼容局域网自建 `http://` 本地模型网关（如 Ollama / vLLM）；连接**公网 API 服务时请务必使用 `https://`**，切勿在明文 HTTP 下传输正式 API Key。
4. **Android 签名密钥安全与无损覆盖更新**：本仓库不包含任何 `.keystore` / `.jks` 签名文件（已加入 `.gitignore`）。
   - 未配置 Secrets 时，GitHub Actions 自动回退构建临时 Debug APK（方便 Fork 开发者直接验证）；
   - 配置以下 4 个 GitHub Actions Secrets（`Settings → Secrets and variables → Actions`）后，CI 会自动切换为**固定签名 Release APK** 且每次构建单调递增 `versionCode`，所有后续版本均可**直接覆盖安装、完整保留用户本地文档与对话记录**：
     - `ANDROID_KEYSTORE_BASE64`（自有 `.jks` / `.keystore` 文件的 Base64 编码）
     - `ANDROID_KEYSTORE_PASSWORD`（Keystore 密码）
     - `ANDROID_KEY_ALIAS`（密钥别名，例如 `slidemind`）
     - `ANDROID_KEY_PASSWORD`（密钥密码）
   - 推送版本号 Tag（如 `git tag v1.0.0 && git push origin v1.0.0`）时，工作流会自动创建 **GitHub Release** 并附上签名 APK 供用户下载。

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
