# SlideMind 架构文档

> 本文件由开发过程维护(强制规范),每完成一个阶段必须同步更新。
> 状态标注:✅ 已实现并验证 / 🚧 部分实现 / 📋 规划中(尚未实现)。
> 配套交接日志见 [PROGRESS.md](./PROGRESS.md)。

## 1. 项目概览

**SlideMind** 是一款专为**安卓平板**优化的 AI PDF 阅读与分析应用:左侧 PDF 阅读,右侧 AI 侧边栏;支持全本自动分析、圈选截图多模态问答,所有数据本地持久化(IndexedDB),用户自带 OpenAI 兼容 API。

### 技术栈与版本(以 package.json 实际安装为准)

| 类别 | 选型 | 版本 | 状态 |
|---|---|---|---|
| 前端框架 | React | 18.3.1(强制钉 18,不用 19) | ✅ |
| 语言 | TypeScript | 7.0.2(npm latest 原生编译器版) | ✅ |
| 构建 | Vite | 7.3.8 | ✅ |
| 样式 | Tailwind CSS | 4.3.5(`@tailwindcss/vite` 插件,CSS-first 无 config 文件) | ✅ |
| 本地存储 | Dexie.js | 4.4.7(+ dexie-react-hooks 4.4.0,schema v2 含分类夹) | ✅ |
| PDF 渲染/解析 | pdfjs-dist | **6.5.438**(legacy 构建兼容安卓 WebView) | ✅ |
| Word 文档解析 | docx-preview + jszip + mammoth | 原生 OOXML 高保真渲染(居中/字号/首行缩进/下划线/分页)+ 纯文本提取(独立懒加载分包) | ✅ |
| Markdown 渲染 | react-markdown + remark-gfm + remark-math + rehype-katex(+ @tailwindcss/typography 排版) | 已装并实测(表格/列表/粗体/KaTeX 公式) | ✅ |
| 跨端打包 | Capacitor(@capacitor/core / cli / android) | 8.6.3(显式 CapacitorHttp 双通道,见 §5.3) | ✅ |

### 开发命令

```bash
npm run dev       # 开发服务器(http://localhost:5173)
npm run build     # tsc 类型检查 + vite 生产构建 → dist/
npm run preview   # 预览生产构建
```

## 2. 目录结构

```
<project-root>                 ← 项目根目录
├── docs/
│   ├── ARCHITECTURE.md       本文件:架构与设计
│   └── PROGRESS.md           交接日志:进度/问题/下一步(每阶段必须更新)
├── scripts/
│   ├── mock-openai-server.mjs ✅ 开发用 OpenAI 兼容 mock(CORS+SSE,npm run mock)
│   └── make-sample-pdf.mjs    ✅ 生成 2 页示例 PDF(npm run fixtures)
├── public/
│   └── fixtures/sample.pdf    ✅ 示例 PDF(联调/自动化验证用)
├── src/
│   ├── main.tsx               ✅ 入口 + 挂载 DEV 调试桥
│   ├── App.tsx                ✅ 顶部操作栏(导入 PDF / API 设置 + 状态点)+ Toast
│   ├── index.css              ✅ Tailwind v4 入口 + 全局触控优化样式
│   ├── vite-env.d.ts
│   ├── types/
│   │   └── database.ts        ✅ Dexie 6 张表 TS 类型(唯一数据模型定义处)
│   ├── db/
│   │   ├── database.ts        ✅ Dexie 实例 + version(1) schema(中文注释)
│   │   └── documentRepo.ts    ✅ 仓库层:CRUD + 级联删除 + needsImage 判定
│   ├── lib/
│   │   ├── api/
│   │   │   ├── config.ts      ✅ API 配置存取(localStorage)+ baseUrl 归一化
│   │   │   ├── stream.ts      ✅ SSE 流式解析(缓冲切行/多字节安全/[DONE])
│   │   │   └── client.ts      ✅ streamChatCompletion / fetchModelList /
│   │   │                        testConnectivity(降级探针)/ ApiError / classifyApiError
│   │   ├── pdf/
│   │   │   ├── worker.ts      ✅ pdfjs Worker 本地化(Vite ?url 导入,严禁 CDN)
│   │   │   ├── render.ts      ✅ 打开文档 / 缩略图与截图渲染(DPR 适配)
│   │   │   ├── importPdf.ts   ✅ 导入管线:页数+缩略图+三表事务落库(含批量串行)
│   │   │   ├── extract.ts     ✅ 全本逐页文本提取(hasEOL 还原换行)+ [Page N] 上下文拼接(6 万字截断)
│   │   │   └── crop.ts        ✅ Canvas 高分裁剪:CSS 坐标 × DPR 比例 → 物理像素 → JPEG(长边 ≤2000)
│   │   ├── docx/
│   │   │   ├── isDocx.ts      ✅ 零依赖 .docx 文件判定(防首屏入口静态打包 mammoth)
│   │   │   └── docx.ts        ✅ Word (.docx) 纯文本提取、封面缩略图生成与导入管线
│   │   ├── ai/
│   │   │   ├── analysisManager.ts ✅ 全局后台全本分析任务单例(解耦视图生命周期 + 删文档自动中止清理)
│   │   │   ├── prompt.ts      ✅ 全本分析 + 圈选问答 system 提示词 + 多模态消息组装(历史图清理)
│   │   │   └── multiDoc.ts    ✅ 多文档任务:上下文聚合(分析报告优先→原文兜底→加密占位)+ 指令消息组装
│   │   ├── backStack.ts       ✅ 安卓物理返回键 LIFO 拦截栈(统一覆盖所有 Modal 与 SVG 灯箱)
│   │   ├── streamThrottle.ts  ✅ 流式 AI 输出 60ms UI 渲染节流工具
│   │   ├── markdown.ts        ✅ 数学公式定界符预处理 + 推理模型 <think> 块拆分与剥离
│   │   ├── format.ts          ✅ 文件大小/时间格式化
│   │   └── debugBridge.ts     ✅ 【仅 DEV】window.__slidemind 调试桥(见 §9)
│   ├── components/
│   │   ├── common/Icons.tsx              ✅ 统一 1.75px 线性矢量 SVG 图标集(零系统 Emoji)
│   │   ├── common/Modal.tsx              ✅ 统一 Portal 视口居中弹窗底座(动效/Escape/防误关/返回键栈)
│   │   ├── common/ConfirmDialog.tsx      ✅ 通用二次确认弹窗(基于 Modal)
│   │   ├── common/PasswordDialog.tsx     ✅ PDF 密码解锁弹窗(基于 Modal,支持「记住密码」可选项)
│   │   ├── settings/SettingsModal.tsx    ✅ 统一设置弹窗(基于 Modal:模型与接口 + 自定义全本解读提示词与模板)
│   │   ├── library/LibraryView.tsx       ✅ 文档库(分类夹筛选/长按进多选+点击空白退出/零重渲染 FLIP 拖拽/Portal 多选浮栏)
│   │   ├── library/FolderPickerDialog.tsx ✅ 分类夹新建、重命名、安全解散与批量移入弹窗(基于 Modal)
│   │   ├── library/DocumentCard.tsx      ✅ 画册式卡片(memo/async 解码/拖拽手柄/回传 DOMRect 驱动卡片放大转场)
│   │   ├── library/MultiDocTaskDialog.tsx ✅ 多文档 AI 任务对话框(懒加载 + Modal + 60ms 节流 + AbortSignal)
│   │   ├── reader/PdfCanvas.tsx          ✅ 连续上下滚动虚拟化画布(首帧前静默续读/renderSeqRef 守卫/二分定位/离屏双缓冲)
│   │   ├── reader/DocxViewer.tsx         ✅ Word (.docx) docx-preview 原生 OOXML 渲染 + 读写分离标题提取 + 缩放裁剪还原
│   │   ├── reader/PageThumbnailSidebar.tsx ✅ 左侧 PPT 缩略图导航侧栏(懒加载)
│   │   ├── reader/ReaderToolbar.tsx      ✅ 毛玻璃胶囊顶栏 + 1.5px 进度线 + 柔和阶调激活态 + 统一设置入口
│   │   ├── reader/ReaderView.tsx         ✅ 分栏阅读器(>=768px 留白浮卡左右分栏 + 50%原点同步跟随缩放 + 全格式断点续读)
│   │   ├── reader/SelectionLayer.tsx     ✅ 圈选交互层(框选/真实多边形套索/20px 防误触/防手掌误结束)
│   │   ├── reader/FloatingToolbar.tsx    ✅ 底部悬浮工具栏(浏览/框选/套索,带 Sliding Pill 滑块动效)
│   │   ├── ai/AiSidebar.tsx              ✅ AI 侧边栏(顶部滑动分段器,内部双 Tab 常驻过渡不断流)
│   │   ├── ai/AnalysisTab.tsx            ✅ 全本解读 UI(自主触发 + 后台静默解析 + 速度/Token 统计 + 思考过程折叠)
│   │   ├── ai/SelectionTab.tsx           ✅ 圈选问答(多轮纯文本上下文防图片爆炸 + 免圈选直问 + 跳页徽标)
│   │   └── ai/Markdown.tsx               ✅ react-markdown + gfm + math + katex + 严格白名单 SVG 预览与全屏灯箱
│   └── hooks/
│       ├── useAnimatedPresence.ts        ✅ 通用纯 GPU 进出场挂载动画 Hook
│       ├── useZoomableViewport.ts        ✅ PDF/Word 共用双指捏合预览与焦点缩放锚定 Hook
│       ├── useSmartAutoScroll.ts         ✅ 流式输出智能防抢滚动条 Hook
│       ├── useFullBookAnalysis.ts        ✅ 绑定全局后台 analysisManager 单例的 React 订阅 Hook
│       ├── useMediaQuery.ts              ✅ 响应式媒体查询
│       └── useTheme.ts                   ✅ 全局明暗主题(useSyncExternalStore 跨视图实时同步)
├── index.html                 ✅ lang=zh-CN、平板 viewport(viewport-fit=cover、user-scalable=no)
├── vite.config.ts             ✅ react + tailwindcss 插件
├── tsconfig.json              ✅ 单文件配置(include: src + vite.config.ts)
└── package.json               ✅ scripts:dev / build / preview / mock / fixtures
```

## 3. IndexedDB 设计(Dexie,库名 `SlideMindDB`,version 2)

类型定义:`src/types/database.ts`;schema:`src/db/database.ts`;业务读写:`src/db/documentRepo.ts`(组件禁止裸操作 db)。

### 3.1 七张表

| 表 | 主键 | 二级索引 | 内容 | 与 documents 关系 |
|---|---|---|---|---|
| `documents` | `id`(uuid) | `name, addedAt, analysisStatus, folderId` | 文档元数据:文件名/类型/大小/页数/排序/所属分类夹/导入更新时间/分析状态 | — |
| `folders` | `id`(uuid) | `name, createdAt` | `{ id, name, createdAt, sortOrder? }` 用户自定义分类夹(解散时清空文档 folderId 不删文档) | 1:N |
| `blobs` | `docId` | — | `{ docId, blob: Blob }` PDF/DOCX 原始二进制 | 1:1 |
| `thumbnails` | `docId` | — | `{ docId, dataUrl }` 首页缩略图(JPEG Base64,书库单事务批量读取) | 1:1 |
| `pageTexts` | `[docId+page]` | `docId` | `{ docId, page, text, needsImage }` 逐页纯文本 | 1:N |
| `analyses` | `docId` | — | `{ docId, markdown, model, finishedAt }` 全本分析结果(重分析覆盖) | 1:1 |
| `messages` | `++id`(自增) | `docId, [docId+sessionId], createdAt` | `{ docId, sessionId, kind, page?, role, content, imageThumb?, createdAt }` | 1:N |

### 3.2 关键设计原则

- **大对象隔离**:PDF Blob 只进 `blobs` 表;`documents` 刻意不含大字段,文档库列表只查此表,秒开。
- **存储纪律(强制)**:PDF 二进制严禁入 localStorage(约 5MB 上限、同步阻塞、不支持 Blob);localStorage 仅存 API 配置等小 JSON。
- **needsImage 纯图页标记**:`documentRepo.isShortPageText()` 以 30 字为阈值(`SHORT_TEXT_THRESHOLD`),阶段 3 提取时自动打标,分析时对该页降采样截图给多模态模型。
- **事务一致性**:
  - 导入 = 单事务写 `documents + blobs + thumbnails`(卡片可见 ⇒ 三表必然齐全);
  - 分析落库 = 单事务写 `analyses` + 更新状态 `done`;
  - **级联删除 `deleteDocumentCascade(docId)`** = 单事务清空 6 张表该文档全部数据(Promise.all 并发删),要么全删要么回滚;UI 层调用前必须二次确认。
- **分析状态机**:`none → running → done / error`(存于 `documents.analysisStatus`);"重新分析" = 置回 `running` 后覆盖 `analyses`。

## 4. 核心数据流(整体设计)

```
【导入流】(阶段 2/3)
选择 PDF → File(Blob) → pdfjs 解析页数 + 渲染首页缩略图
  → addDocumentWithFile(单事务三表)
  → 后台逐页 getTextContent 提取 → putPageTexts(自动 needsImage 标记)
  → analysisStatus: none → running → 调 API 流式生成结构化分析
  → saveAnalysis(落库 done)→ 下次打开直接读 analyses,不再耗 Token

【阅读流】(✅ 阶段 3)
打开文档 → getPdfBlob → blob.arrayBuffer() → pdfjs.getDocument
  → PdfCanvas 单页渲染(物理画布 = 逻辑视口 × DPR,transform 放大坐标系)
  → 翻页(按钮/页码跳转/键盘←→/横向轻扫)/ 缩放(±20%,40%~400%)
  → 右侧 AiSidebar 折叠展开(宽屏 65/35 分栏,窄屏抽屉)

【全本分析流】(✅ 阶段 3)
首次打开(document.analysisStatus=none 且 API 已配置)→ 自动触发
  → ① 提取保障:pageTexts 为空则 extractAllPageTexts(hasEOL 还原换行,落库+needsImage 标记)
  → ② 状态置 running(文档库徽标同步"分析中")
  → ③ needsImage 页(上限 8 页)renderPageThumbnail(320px) 降采样截图
  → ④ buildAnalysisMessages:system 提示词 + user(text 全书上下文 + 截图成对追加)
  → ⑤ SSE 流式 onDelta → 侧边栏实时 markdown 渲染
  → ⑥ saveAnalysis 落库(done);模型不支持 image_url(400)自动去图重试一次
  → 重开文档:直接读 analyses 缓存,零请求;「重新分析」覆盖;「停止」回滚为 none

【圈选问答流】(✅ 阶段 4;✅ 4.6 手势与健壮性加固)
底部悬浮工具栏:浏览 / 框选 / 套索;SelectionLayer 与画布坐标重合,统一接管 Pointer Events。
手势矩阵(pointerType × 模式):
  - 浏览模式:touch = 单指平移滚动 / 快速横扫翻页 / 双指捏合缩放;pen、mouse = 落笔直接框选
  - 圈选模式(矩形/套索):任意指针类型均可绘制;套索取轨迹包围盒;选区 <12×12 视为误触丢弃
坐标纪律(4.6 修复真机抖动):
  - 平移/捏合用【视口坐标 clientX/Y】(层随内容滚动,局部坐标会自反馈震荡);
  - 仅绘制用层内局部坐标(绘制期间不滚动,即画布 CSS 坐标);
  - 横扫翻页按【手势开始时】的水平边界判定(平移本身会滚到边缘,不能用松手时状态);
  - 捏合只发 onPinchPreview(比例) → 父组件对 canvas 做 CSS transform 预览,
    松手 onPinchCommit 才 setScale 触发一次高清重绘(避免每帧重置 canvas.width 白屏);
  - pointercancel(防误触)只清状态,绝不提交翻页/选区;预览 rAF 带句柄可取消。
完成 → cropCanvasRegion:CSS 坐标 × DPR 比例从物理画布裁剪 → 高清 JPEG(长边≤2000,送模型)
     + 320px 缩略图(预览/落库)→ 自动展开侧栏并切到「圈选问答」Tab
发送 = [裁剪图 image_url + 问题 + 当前页文本上下文] → SSE 流式回答
  → 用户消息(含缩略图)发送前先落库,回答完成后写助手消息(sessionId 成组)
  → 中止/失败也落一条说明性助手消息;级联删除时随 messages 表一并清理
  → 当前页文本缺失时(全本未提取)用 pdf 兜底提取单页并回写缓存(4.6)

【全本分析上下文格式】
[Page 1]\n<文本>\n\n[Page 2]\n<文本>…;超 6 万字符头尾保留中间截断;needsImage 页附低分辨率 JPEG Base64
```

## 5. API 请求封装设计(✅ 阶段 2 已实现并实测)

### 5.1 配置存取(`lib/api/config.ts` ✅)

- localStorage key:`slidemind.apiConfig`,内容 `{ baseUrl, apiKey, model }`(小 JSON,允许 localStorage;PDF 二进制严禁)。
- **baseUrl 归一化规则**(关键,处理末尾斜杠与已填完整端点两种情况):
  1. trim 首尾空白,去掉末尾全部 `/`;
  2. 若以 `/chat/completions` 结尾 → 用户填的是完整端点:chat URL 原样使用;models URL = 把 `/chat/completions` 替换为 `/models`;
  3. 否则(常见 `https://host` 或 `https://host/v1`):chat URL = `${base}/chat/completions`;models URL = `${base}/models`。
- 设置弹窗内有**归一化实时预览**(「对话端点:…」),帮助用户自查 /v1 拼写。

### 5.2 流式请求(`lib/api/stream.ts` + `lib/api/client.ts` ✅)

- `fetch` POST + `Accept: text/event-stream`;`response.body.getReader()` + `TextDecoder('utf-8', { stream: true })` 循环解码(多字节中文跨块安全);
- 缓冲按 `\n` 切行,`data: ` 前缀取 payload,`[DONE]` 结束并主动 cancel reader;`JSON.parse` 后取 `choices[0].delta.content` 增量回调;
- **流收尾(4.6)**:正常结束仍要 `decoder.decode()` 冲刷残留多字节序列 + 处理最后一行不带换行的 data 事件;异常中断 try/finally cancel reader;
- **流内错误(4.6)**:网关在 200 的 SSE 里下发 `data:{"error":{...}}` → 解析并抛 ApiError(不检测会把空串当"成功"落库);SSE/非流式分支均做**空正文防御**(full 为空按失败抛出,绝不定账 done);
- **推理模型(4.6)**:`delta.reasoning_content` 经 `onReasoningDelta` 回调,UI 显示"思考中"(deepseek-reasoner/QwQ 思考期无正文不像卡死);
- **网关兼容**:content-type 非 `text/event-stream` 时按完整 JSON 解析(`choices[0].message.content`)并模拟单次增量;末 chunk 用 `message` 而非 `delta` 的中转站也做了兜底;
- **中断**:`AbortController` 透传;`AbortError` 原样向上抛(调用方据 `name` 识别手动停止),不误报为网络错误;
- **错误体系**:`ApiError(message, status?, phase?)`(network/http/parse)+ `classifyApiError()` 输出中文分类提示(401 鉴权 / 404 缺 /v1 / 400 模型名 / 429 限流 / 5xx / CORS 与断网);
- **连通性测试**:优先 GET `/models`;若 404/405/501(中转站未实现)自动降级发一次 `max_tokens=1` 的最小对话探针;成功返回延迟与模型列表。

### 5.3 CapacitorHttp 兼容策略(✅ 阶段 5 按此实现;来自用户避坑提醒,勿回退)

- **为什么严禁全局开启** `CapacitorHttp: { enabled: true }`:
  1. 全局开关会劫持 `window.fetch`,连"想走 WebView 原生 SSE 流式"的请求也被拦截到安卓 Java 层,整包收完才一次性吐回 —— 真·流式变成假流式;
  2. pdfjs 加载本地 `pdfjs/cmaps/*.bcmap` 二进制也走 fetch,全局拦截在部分安卓版本上会破坏本地静态资源读取。
- **正确做法(已实现)**:全局拦截保持关闭;仅在 `lib/api/client.ts` 里**显式调用** `@capacitor/core` 的 `CapacitorHttp.get/post`:
  1. `fetchModelList`(/models)与连通性探针等非流式请求 → 原生环境走 CapacitorHttp(无 CORS 顾虑),Web 环境仍走 fetch;
  2. 聊天/分析**流式永远走 window.fetch**(保留真 SSE);
  3. 原生环境若流式 fetch 报网络错误(典型 CORS 拦截)→ 自动降级:CapacitorHttp 非流式拿全量 → 前端打字机模拟增量。
- 两条通道互不干扰;原生行为需真机验证后回写本节与 PROGRESS.md。

## 6. Capacitor / Android 配置说明(✅ 阶段 5 已集成)

- **版本**:@capacitor/core、cli、android 均为 8.6.3;`capacitor.config.ts`:`appId com.slidemind.app`、`webDir dist`、`android.allowMixedContent: true`;**没有** `plugins.CapacitorHttp.enabled`(全局劫持破坏真 SSE 与 pdfjs 本地资源,见 §5.3)。
- **Manifest 适配**(`android/app/src/main/AndroidManifest.xml`):`android:usesCleartextTraffic="true"`(支持用户把 Base URL 指向局域网 http 自建网关)+ `hardwareAccelerated` + `android:allowBackup="false"`(关闭系统备份与 adb 导出,保护 WebView 内的 API Key 与 PDF 密码)。平板默认 `resizeableActivity`,横竖屏/旋转已验证可用(Web 层 CSS 布局自适应)。
- **日常开发流**:
  ```bash
  npm run build          # Web 产物 → dist/
  npx cap sync android   # 同步 dist + 插件到 android 工程(已封装:见 package.json)
  npx cap open android   # 用 Android Studio 打开并构建 APK
  ```
- **云端与本地 APK 构建**：
  1. **GitHub Actions 自动构建与发布**（`.github/workflows/build-android.yml`）：推送 `main` 自动构建 APK Artifact，推送 `v*` 标签自动发布 GitHub Release；通过 GitHub Secrets（`ANDROID_KEYSTORE_BASE64`、`ANDROID_KEYSTORE_PASSWORD`、`ANDROID_KEY_ALIAS`、`ANDROID_KEY_PASSWORD`）安全注入固定签名证书，且 `versionCode` 绑定 `GITHUB_RUN_NUMBER` 单调递增，保证每次升级无损覆盖安装（未配置 Secrets 时自动回退 Debug 签名）；
  2. **本地构建**：使用 Android Studio 打开 `android/` 或运行 `cd android && ./gradlew assembleDebug`（推荐 JDK 17/21 与 Android SDK Platform 34+）。
- **真机安装**：`adb install SlideMind-x.y.z.apk` 或直接拷贝 APK 到平板点击安装（允许未知来源）。

## 7. 关键技术决策记录

| 决策 | 原因 |
|---|---|
| React 钉 18.3(拒绝模板默认 19) | 用户明确要求;生态(pdfjs 封装等)更稳 |
| 手工搭骨架而非 `npm create vite` | 模板默认 React 19 需二次降级;手工可控且已通过构建 |
| Tailwind v4 插件式集成 | 当前主版本,CSS-first,免 config 文件 |
| TypeScript 7.0.2(未钉版本,npm latest) | 原生编译器,构建快;阶段 1 已验证 `tsc` 检查通过。若后续遇到类型兼容问题,降级方案:`npm i -D typescript@~5.9` |
| Windows 路径权限注意 | 若在 Windows 下遇到 `Permission denied` 写入失败，先检查项目目录 ACL 权限 |
| viewport `user-scalable=no` | PDF 缩放由应用内手势实现,避免浏览器双击缩放冲突 |
| `overscroll-behavior: none` | 禁浏览器橡皮筋/下拉刷新,避免与 PDF 手势冲突 |
| pdfjs-dist 钉 6.5.438(v6 API 注意点) | v6 渲染参数**必须传 `canvas`**;`destroy()` 在 `loadingTask` 上而非 `PDFDocumentProxy`(`pdf.loadingTask.destroy()`);标准构建要求较新 Chromium(WebView 需 Chrome 110+ 级别),老安卓设备备选 `pdfjs-dist/legacy` 构建 |
| 阅读器采用**单页模式**(非连续滚动) | 与产品名 SlideMind 的"翻页"心智一致;翻页/裁剪坐标换算简单可靠;阶段 4 圈选直接作用于当前页画布 |
| 全本分析**视觉降级** | 非多模态模型遇 image_url 通常报 400 → 自动去图重试一次并给出琥珀色提示;扫描页截图上限 8 页防体积爆炸 |
| 全书上下文 6 万字符上限 | 超长书籍防 token 爆炸;头 60% + 尾 40% + 中间截断标记 |
| Tailwind Typography(prose)渲染 AI markdown | `@plugin "@tailwindcss/typography"` 声明于 index.css;KaTeX 独立公式加 overflow-x 滚动防撑破窄侧栏 |
| SelectionLayer **接管全部触摸手势**(`touch-action: none` + 手动平移) | 浏览模式下手指要平移/翻页、pen 要绘制,按 pointerType 分流无法用 CSS touch-action 表达 → 统一接管后手势矩阵完全可控;代价:无原生惯性滚动(滚轮不受影响) |
| 圈选裁剪**双图输出** | 高清图(≤2000px,送视觉模型保证公式/小字清晰)+ 320px 缩略图(预览与聊天记录,省 IndexedDB/流量) |
| 问答历史**先落库再流式** | 用户消息在请求前写入(含缩略图),中途退出/崩溃不丢记录;异常也落说明性助手消息保持历史完整 |
| pdfjs **cmaps/standard_fonts 本地化**(4.6) | `scripts/copy-pdfjs-assets.mjs` 复制到 `public/pdfjs/`(中文 CID 字体教材与标准 14 字体论文渲染/提取必需);getDocument 传相对路径,APK 内同样本地可用;严禁 CDN |
| 手势**视口坐标纪律 + CSS 预览捏合**(4.6) | pan/pinch 用 clientX/Y 防"滚动→层移动→局部坐标跳变"自反馈震荡;捏合 CSS transform 预览、松手才重绘;横扫按手势起点边界判定;pointercancel 隔离;详见 §4 |
| AI 流**永不因 UI 切换中断**(4.6) | 分析编排挂 ReaderView;侧栏单实例常挂载,折叠/旋转(isWide 变化)与 Tab 切换全部用 CSS hidden,组件零卸载;竖屏也能触发自动分析 |
| pdf 实例**统一 pdfInstanceRef 追踪**(4.6) | 首开与密码重试两种路径产生的 PDFDocumentProxy 都登记到同一 ref,替换/卸载统一 `loadingTask.destroy()`,修复密码重开路径的 Worker 内存泄漏 |
| 调试桥**动态导入**(4.6) | `if (import.meta.env.DEV) import('./lib/debugBridge')` —— 调试桥顶层依赖 pdfjs worker(全局副作用),静态导入阻碍生产 tree-shake |
| 加密 PDF 密码**按需记忆(可选)** | 解锁弹窗默认仅当次会话生效，勾选「记住密码（仅存本机）」后才写入本机 IndexedDB(`documents.password`)以便下次免输。`openPdfFromBlob` 捕获 `PasswordException`(code 1=需密码,2=密码错误)抛 `PdfPasswordError` |
| 多文档上下文**分析报告优先** | 每份文档优先用缓存的分析报告(≤8000 字,信息密度高),否则提取原文(≤12000 字);总量 6 万截断;加密无密码文档占位不中断 |
| 明暗主题**class 策略 + 系统默认** | Tailwind v4 `@custom-variant dark` 绑定 `<html>.dark`;首次跟随系统,手动切换后持久化 `slidemind.theme`;index.html 内联脚本防闪烁;AI markdown 用 `dark:prose-invert` |
| 多文档任务落库 `docId=''`、`kind='multi'` | 跨文档回答不属于任何单一文档,级联删除时不误删;历史在任务对话框内还原 |
| pdfjs Worker 用 Vite `?url` 本地导入 | 严禁 CDN:离线/内网/安卓打包都会挂;构建产物已验证包含本地 worker 资源 |
| 主 bundle >500KB 警告(pdfjs 体积) | 暂不处理;阶段 3 可用动态 `import()` 把阅读器拆 chunk |
| DEV 调试桥 `window.__slidemind` | 仅 `import.meta.env.DEV` 挂载(db / importPdfFromUrl / streamChat / countsFor),供浏览器与真机 WebView 远程控制台联调,生产包裁剪 |
| API 配置存 localStorage,PDF 存 IndexedDB | 配置体量小且需同步读取;PDF 二进制只能进 IndexedDB(强制纪律) |

## 8. 模块状态一览(对照需求 A-E)

| 模块 | 计划阶段 | 状态 |
|---|---|---|
| 骨架 / Tailwind / Dexie / 交接文档 | 1 | ✅ 完成 |
| A. API 配置中心(连通性测试 + 流式封装) | 2 | ✅ 完成(mock 实测:归一化/3 类错误分类/成功延迟/模型下拉/SSE 26 增量) |
| B. 文档库(导入/缩略图/列表/彻底删除) | 2 | ✅ 完成(实测:页数解析/缩略图/实时网格/二次确认/级联 6 表清零) |
| C. 分栏阅读器 + 全本提取 + AI 分析落库 | 3 | ✅ 完成(实测:65/35 分栏/适配宽度/翻页缩放折叠/自动分析含扫描页截图(imageParts=1)/KaTeX 渲染/落库缓存重开零请求/重新分析) |
| D. 圈选裁剪 + 触控笔区分 + 多模态问答 | 4 | ✅ 完成(实测:框选/套索/pen 直选/横扫翻页/自动切 Tab/问答落库 sessionId 成组/mock imageParts=1;**未自动化**:双指捏合、平移滚动需真机触控验证) |
| 增量:加密 PDF 密码 / 多选 AI 任务 / 明暗主题 / 界面简化 | 4.5 | ✅ 完成(qpdf AES-256 fixture 实测:带密导入/自动打开/错误弹窗重试+回存;多选→AI 处理→分析报告优先聚合→落库 kind=multi;主题系统默认+手动切换持久化) |
| 增量:审查修复(手势坐标/捏合预览/AI 流防中断/cmaps/SSE 健壮性/泄漏等 15 项) | 4.6/4.6.1/4.6.2 | ✅ 完成(事件级回归:边缘翻页判定/捏合 1.0025 预览 289% 提交/折叠不断流/单页兜底不写库) |
| E. Capacitor 安卓集成 + 打包 | 5 | ✅ 集成完成(8.6.3,显式 CapacitorHttp 双通道,Web 回归全绿;APK 编译需 Android Studio 侧执行,真机清单见 PROGRESS.md) |
| 增量:极简丝滑 UI 重构 + 16 项代码审查与实测问题清零 | 5.1 | ✅ 完成(矢量图标集/Sliding Pill 滑块/侧栏缓动零卸载/深色纸张滤镜/页码记忆/useSyncExternalStore 主题同步/重读停止保旧报告/触控笔防手掌误结束/manualChunks 分包/allowBackup=false) |
| 增量:云端固定签名打包 + 连续滚动/DOCX/SVG/后台解析 | 6.0 | ✅ 完成(GitHub Actions 固定签名 APK/连续上下滚动+焦点缩放+离屏双缓冲/Word .docx 完整兼容/全局后台静默全本解析/SVG 图形预览与 Portal 全屏灯箱/安卓返回键接管) |
| 增量:统一设置与提示词定制 + 分类夹 + 流体转场 + 长按多选拖拽 + 性能专项 | 6.1 | ✅ 完成(统一 SettingsModal 含全本解读提示词与快捷模板/Dexie v2 分类夹/全弹窗 Portal 视口居中/宽屏不遮挡左右分栏+纯 GPU 侧栏滑入滑出/类 OriginOS 卡片放大转场/长按进多选+跟手拖拽排序/冷启动懒加载与首屏渲染优化;浏览器全项实测通过) |
| 增量:上架前隐私加固、8项Bug修复与性能/公共抽象重构 | 6.2 | ✅ 完成(README/LICENSE/文档脱敏/SVG严格白名单/密码可选记忆/DOCX缩放裁剪与样式还原/PdfPageItem竞态守卫/原生CapacitorHttp可中断/删文档中止后台解读/FLIP防覆盖/LIFO返回键栈/Modal+useZoomableViewport+streamThrottle公共抽象/死代码清理) |

## 9. 开发联调工具(✅ 阶段 2 起提供)

| 工具 | 启动 | 说明 |
|---|---|---|
| Mock OpenAI 服务器 | `npm run mock`(端口 8787,Key 固定 `test-key`) | 提供 `/v1/models`(3 个模型)与 `/v1/chat/completions`(SSE 流式 30ms/块 + 非流式);带 CORS 头;错误 Key 返回 401;**每条 chat 请求打印摘要日志**(model/stream/textChars/imageParts)—— 用于联调与多模态结构确认 |
| 示例 PDF | `npm run fixtures` 生成 `public/fixtures/sample.pdf` | 2 页带文本;第 2 页故意短文本,阶段 3 可验证 needsImage 30 字阈值;访问 `/fixtures/sample.pdf` |
| 加密示例 PDF | `qpdf --encrypt test123 test123 256 -- public/fixtures/sample.pdf public/fixtures/sample-encrypted.pdf` | AES-256、用户密码 `test123`,验证加密导入/打开流程(qpdf 需本机可用,已生成随库提交) |
| DEV 调试桥 | dev 模式自动挂载 `window.__slidemind` | `importPdfFromUrl(url,name)` / `importPdfBlob(name,blob)` / `streamChat(prompt)` / `countsFor(docId)` / `db` |

注意:mock 只能模拟"服务端允许 CORS"的正例;CORS 被拦截的反例需在阶段 5 真机用 CapacitorHttp 验证。
