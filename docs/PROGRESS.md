# SlideMind 开发进度与版本日志

> **维护规范**：每完成一个阶段或重要功能迭代，同步更新本文件与 [ARCHITECTURE.md](./ARCHITECTURE.md)。
> 更新日期：2026-12-14 · 当前版本：**v1.2.0（新增 PPTX 导入阅读支持并修复闪卡解析报错，已同步 Android 工程并发布固定签名 Release APK）**

---

## v1.2.0 更新记录（2026-12-14）

- ✅ **PowerPoint (`.pptx`) 导入与阅读**（`PptxViewer.tsx` / `src/lib/pptx/` / `ReaderView.tsx` / `App.tsx` / `analysisManager.ts` / `multiDoc.ts` / `vite.config.ts`）：支持 `.pptx` 课件离线导入、幻灯片预览阅读、文本提取、独立懒加载分包，并完整打通全本 AI 解读与跨文档任务；
- ✅ **修复闪卡解析报错**（`src/lib/ai/cardSetParse.ts` / `scripts/card-generator.test.ts`）：增强闪卡 JSON 解析容错与边界处理，补充回归测试。

## v1.1.2 更新记录（2026-12-08）

- ✅ **修复框选裁剪 Bug**（`src/lib/pdf/crop.ts`）：修复选区裁剪异常问题，已通过 `npm run cap:sync` 验证。

## v1.1.1 更新记录（2026-12-05）

- ✅ **文档导入去重**（`fileHash.ts` / `database.ts` / `documentRepo.ts` / `importPdf.ts` / `docx.ts` / `guideDoc.ts` / `App.tsx` / `ReaderView.tsx`）：为导入的 PDF/DOCX 计算文件内容哈希并落库索引，重复导入同一份文档时自动检测去重，避免重复占用本机存储空间。

## v1.1.0 更新记录（2026-12-04）

- ✅ **高亮显示与自由涂写批注**（`AnnotationOverlay.tsx` / `AnnotationMenu.tsx` / `AnnotationListPanel.tsx` / `annotationRepo.ts` / `coords.ts` / `annotationExport.ts`）：支持 PDF/DOCX 荧光笔高亮、自由手写涂写、批注侧栏列表定位、本地 Dexie 持久化与批注导出；
- ✅ **AI 闪卡与测验学习闭环**（`FlashcardPanel.tsx` / `cardGenerator.ts` / `cardSetParse.ts` / `cardRepo.ts` / `cardExport.ts`）：支持基于文档自动生成记忆闪卡与自测题、卡片翻转复习与闪卡导出；
- ✅ **阅读器顶栏与引导升级**（`ReaderToolbar.tsx` / `FloatingToolbar.tsx` / `WelcomeModal.tsx` / `guideDoc.ts`）：优化顶栏紧凑布局与侧栏切换动画，更新新手引导弹窗及内置 5 页使用指南。

## v1.0.3 更新记录（2026-12-02）

- ✅ **深度修复缩放与捏合跳屏问题**（`useZoomableViewport.ts` / `PdfCanvas.tsx` / `ReaderView.tsx`）：重构视口缩放焦点锚定与过渡衔接，消除放大/缩小与侧栏切换时的画面跳屏；
- ✅ **阅读器与 AI 侧栏 UI 优化**（`ReaderToolbar.tsx` / `FloatingToolbar.tsx` / `AiSidebar.tsx` / `ReaderView.tsx`）：精调阅读器工具栏、悬浮工具栏与侧栏布局与视觉细节；
- ✅ **文档同步**：更新 `README.md` 功能亮点与版本日志，已通过 `npm run cap:sync` 验证。

## v1.0.2 更新记录（2026-12-02）

- ✅ **新手引导与内置使用指南**（`WelcomeModal.tsx` / `guideDoc.ts` / `App.tsx` / `LibraryView.tsx`）：首次启动提供新手欢迎引导与可一键导入/打开的内置使用指南文档；
- ✅ **三层思考强度配置**（`thinking.ts` / `config.ts` / `client.ts` / `SettingsModal.tsx`）：支持在设置中按需调节推理模型思考强度参数并透传至主流兼容接口；
- ✅ **手机状态栏安全区避让**（`MainActivity.java` / `index.css` / `ReaderToolbar.tsx` / `Modal.tsx` 等）：适配安卓全面屏/挖孔屏状态栏与安全区插入值，防止顶栏、悬浮栏与弹窗遮挡重叠。

## v1.0.1 更新记录（2026-12-01）

- ✅ **文档进出转场优化**（`App.tsx` / `ReaderView.tsx`）：优化打开与退出文档时的过渡衔接与状态同步；
- ✅ **修复放大跳屏问题**（`useZoomableViewport.ts` / `PdfCanvas.tsx` / `DocxViewer.tsx` / `ReaderView.tsx`）：改进视口缩放锚定与手势/侧栏联动逻辑，消除放大缩放时的跳屏与位置偏移；
- ✅ **UI 细节与数据层优化**（`ReaderToolbar.tsx` / `LibraryView.tsx` / `database.ts` / `documentRepo.ts`）：优化阅读器顶栏、书库交互与本地存储结构，已通过 `npm run cap:sync` 验证。

---

## 仓库与发布概览

- **开源仓库**：`https://github.com/wdfdsy159/SlideMind`
- **构建与发布流水线**（`.github/workflows/build-android.yml`）：
  - 推送 `main` 分支自动执行 `npm run cap:sync` 并构建 Android APK Artifact；
  - 推送版本标签（如 `v1.0.0`）自动发布 **GitHub Release** 并附上签名 APK；
  - `versionCode` 自动绑定 `GITHUB_RUN_NUMBER` 单调递增，配合 GitHub Actions Secrets 注入固定签名证书（`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`），确保所有后续版本均可**无损覆盖安装、100% 保留用户本地数据**；
  - 未配置 Secrets 时（例如他人 Fork 后直接运行 CI），自动回退为临时 Debug 签名，保证构建开箱即用。

---

## v1.0.0 已完成能力清单

### 1. 隐私与安全加固
- **零敏感信息入库**：`.gitignore` 屏蔽 `*.keystore`、`*.jks`、`.env*` 与构建产物，所有签名密钥仅通过 GitHub Actions Secrets 注入；
- **严格 SVG 白名单清洗**（`src/components/ai/Markdown.tsx`）：仅放行静态矢量标签与安全属性，阻断 `<script>` / `<style>` / `<animate>` / `<set>` / `<foreignObject>` / `<image>` / `<a>` 及一切非本地 `#id` 的 `href` / `url(...)`，防止 XSS 与外链探测；
- **加密 PDF 密码按需记忆**（`PasswordDialog.tsx` / `ReaderView.tsx` / `App.tsx`）：默认仅本次会话解锁，勾选「记住密码（仅存本机）」后才写入本机 IndexedDB；
- **Android 端安全配置**（`AndroidManifest.xml`）：已设置 `android:allowBackup="false"`，禁止系统云备份与 `adb backup` 导出本地数据。

### 2. 双格式高保真阅读体验（PDF + Word `.docx`）
- **PDF 沉浸阅读**（`PdfCanvas.tsx` / `PageThumbnailSidebar.tsx`）：基于 `pdfjs-dist` legacy 构建 + 本地化 CMap 与标准字体，支持连续上下滚动、缩略图侧栏导航、焦点锚定缩放、双指捏合预览、离屏双缓冲防白闪、深色护眼反色滤镜与加密 PDF 解锁；
- **Word (`.docx`) 原生排版还原**（`DocxViewer.tsx` / `docx.ts` / `isDocx.ts`）：基于 `docx-preview` 还原原生 OOXML 排版（居中/对齐、字号、首行缩进、下划线、表格边框、内嵌图片与分页），内置多层智能标题大纲提取与实时 `scroll-spy` 页码同步；
- **全格式精确断点续读**：统一持久化 `slidemind.pos.<docId>`（页码 + `scrollRatio`），首帧绘制前静默还原，消除进入文档瞬间的第 1 页残影；
- **公共视口缩放与交互**：抽离 `useZoomableViewport` 共用双指捏合预览与焦点缩放锚定；`PdfCanvas` 引入 `renderSeqRef` 并发渲染守卫与二分查找页码定位；DOCX 缩放后框选/套索自动还原自然坐标并注入原生样式表。

### 3. 全本解读、圈选问答与跨文档 AI 任务
- **后台静默全本解读**（`analysisManager.ts` / `useFullBookAnalysis.ts` / `AnalysisTab.tsx`）：生命周期与阅读器解耦，支持纯图/扫描页降采样截图发送给多模态模型、自定义 System Prompt 与 3 套快捷模板、推理模型 `<think>` / `reasoning_content` 思考过程折叠、实时速度（`tok/s`）与 Token 统计；删除文档时自动中止后台任务并回收内存状态；
- **圈选截图多模态问答**（`SelectionLayer.tsx` / `crop.ts` / `SelectionTab.tsx`）：支持矩形框选、真实多边形蒙版套索与触控笔直选；20px 防误触阈值与防手掌误结束；多轮上下文自动剥离历史旧图防 Token 爆炸；支持免圈选直接针对当前页追问与历史消息一键跳页；
- **跨文档综合任务**（`MultiDocTaskDialog.tsx` / `multiDoc.ts`）：勾选多份文档发起对比、归纳与复习提纲生成，优先复用已缓存的全本解读报告以节省 Token；
- **双通道网络与中断保护**（`client.ts` / `stream.ts`）：流式优先走 `window.fetch` 真 SSE，原生端 CORS 失败自动降级为显式 `CapacitorHttp` + 快速增量吐出，并通过 `raceWithAbort` 立即响应「停止生成」。

### 4. 书库管理与交互细节
- **文档分类夹**（`database.ts` v2 / `FolderPickerDialog.tsx`）：支持分类筛选胶囊栏、新建/重命名/安全解散（解散不删文档）及单卡/批量归档；
- **长按多选与零重渲染 FLIP 拖拽排序**（`LibraryView.tsx` / `DocumentCard.tsx`）：长按 `340ms` 进入多选并勾选，点击空白处退出；拖拽直接更新 DOM `transform`（零 React 重渲染），邻卡通过 `WeakMap` 管理的 FLIP 动效平滑避让；
- **统一弹窗与物理返回键栈**（`Modal.tsx` / `backStack.ts`）：全部弹窗与 SVG 全屏灯箱通过 `createPortal` 视口居中并接入 LIFO 返回键拦截栈，安卓系统返回键逐层关闭弹窗/灯箱 → 退出阅读器 → 退出多选；
- **流畅动效与性能优化**：阅读器、DOCX 引擎、缩略图侧栏、多文档弹窗按需懒加载 + 空闲预热；统一 60ms 流式渲染节流（`streamThrottle.ts`）；全局隐藏原生滚动条与柔和阶调激活态。

---

## 后续规划（建议池）

- **阅读与学习闭环**：历史问答位置回溯高亮、Quiz/闪卡生成、笔记 `.md` 导出；
- **多模型与数据管理**：文本/视觉模型分离配置、多服务商预设、本地书库与笔记备份导出/导入；
- **大书库进阶优化**：缩略图改为 Blob + ObjectURL 按需加载。
