# SlideMind

SlideMind 是一款面向**平板与桌面端**的离线优先 AI 文档阅读与分析应用（支持 **PDF** 与 **Word `.docx`**），左侧沉浸式文档阅读、右侧常驻 AI 助读侧栏，所有文档与对话记录均保存在本地浏览器 / 设备 IndexedDB 中，自带任意 OpenAI 兼容 API 即可使用。

## 核心特性

- **双格式高保真阅读**
  - **PDF**：基于 `pdfjs-dist`（legacy 构建 + 本地化 CMap / 标准字体），支持连续上下滚动、缩略图侧栏导航、焦点锚定缩放、双指捏合预览、深色护眼滤镜、加密 PDF 解锁及精确断点续读。
  - **Word (`.docx`)**：基于 `docx-preview` 原生 OOXML 排版还原（居中/对齐、字号、首行缩进、下划线、表格、内嵌图片、分页），自动提取多级标题大纲并支持滚动页码同步。
- **全本 AI 自动解读**
  - 后台静默解析全本内容（纯图/扫描页自动降采样截图发送给多模态模型），支持自定义全本解读 System Prompt 与快捷模板、推理模型 `<think>` 思考过程折叠、KaTeX 数学公式与 SVG 矢量图内联预览及全屏灯箱缩放。
- **圈选截图多模态问答**
  - 支持矩形框选、真实多边形套索蒙版与触控笔直选；自动高分裁剪选区发送给多模态模型，支持免圈选直接追问、多轮上下文智能瘦身（历史消息自动剥离旧图防 Token 爆炸）及一键跳回来源页码。
- **书库管理与跨文档任务**
  - 书库搜索、分类夹管理、长按进入多选、流畅拖拽排序（FLIP 避让动效），支持勾选多份文档发起跨文档总结与对比问答。
- **跨端打包（Android / Web）**
  - 基于 Capacitor 8 集成 Android 工程，支持 `window.fetch` 真 SSE 流式输出与 `CapacitorHttp` 显式降级双通道，并接管安卓物理返回键。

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
