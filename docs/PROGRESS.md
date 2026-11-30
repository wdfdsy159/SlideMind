# SlideMind 开发进度与交接日志

> **强制规范**:每完成一个阶段或功能修改,必须立即更新本文件,供后续 AI/开发者无缝接手。
> 更新日期:2026-11-30 · 当前阶段:**阶段 1-6 + GitHub Actions 固定签名云端 APK 打包 + 多轮真机体验迭代完成；最新全部改动（含 `docx-preview` 高保真 Word 排版、精确断点续读零残影、隐藏滚动条、柔和激活态、宽屏 AI 侧栏留白浮卡与同步跟随缩放、分类夹、长按进多选与 FLIP 避让拖拽、统一设置与提示词定制）已通过 `npm run cap:sync` 并在本地提交，待下个对话确认后执行 `git push origin review_pdf_ai_app:main` 触发云端 APK 打包**

---

## [交接必读：当前仓库与待推送状态]

- **当前分支**：`review_pdf_ai_app`（本地项目工作区）
- **GitHub 远端**：`origin` = `https://github.com/wdfdsy159/SlideMind.git`（推送 `main` 或打 `v*` Tag 即可触发 `.github/workflows/build-android.yml` 自动构建签名 APK；打 `v*` Tag 时自动发布 GitHub Release）
- **签名安全**：已移除仓库内 `android/app/debug.keystore` 并加入 `.gitignore`，`android/app/build.gradle` 与 `.github/workflows/build-android.yml` 改为通过 GitHub Actions Secrets（`ANDROID_KEYSTORE_BASE64` / `ANDROID_KEYSTORE_PASSWORD` / `ANDROID_KEY_ALIAS` / `ANDROID_KEY_PASSWORD`）安全注入签名（未配置 Secrets 时自动回退为默认 Debug 签名）。
- **最新已推送到 `origin/main`（`1366f5e`）与本次本地修复（已通过浏览器实测与 `npm run cap:sync`）**：
  1. **长按进多选 + 点击空白退出 + 零跳边 FLIP 避让拖拽排序（浏览器实测通过）**(`App.tsx` / `LibraryView.tsx` / `DocumentCard.tsx` / `Icons.tsx`)：
     - 移除顶栏「多选」按钮，仅保留长按卡片 `340ms` 进入多选模式并勾选当前卡片，点击书库旁边空白处自动退出多选；
     - 顶栏「设置」与「导入文档」精简为纯图标圆形按钮（保留 API 状态点与导入计数角标）；
     - 拖拽换位时通过 `useLayoutEffect` 执行精确 FLIP：拖拽卡反补槽位位移差、像素级锁定在手指原始按压点（彻底消除左右跳边），其余被挤开卡片以 `280ms cubic-bezier(0.32, 0.72, 0, 1)` 平滑滑移避让；多选模式下保留 `⋮⋮` 专属手柄（`touch-action: none`）。
  2. **全部弹窗与多选浮栏 Portal 视口居中修复**(`App.tsx` / `FolderPickerDialog.tsx` / `SettingsModal.tsx` / `ConfirmDialog.tsx` / `PasswordDialog.tsx` / `MultiDocTaskDialog.tsx` / `LibraryView.tsx`)：
     - 移除书库常驻层静默态的 `scale-100`（`transform` 会为后代 `fixed` 元素创建 containing block 导致弹窗按整页高度居中偏下）；
     - 全部弹窗与底部多选胶囊栏统一改用 `createPortal(..., document.body)` 挂载，浏览器实测 `1280×800` 下水平/垂直居中偏差均为 `0.00px`。
  3. **宽屏 AI 侧栏留白浮卡 + 同步跟随缩放 + 移除多余关闭叉号**(`ReaderView.tsx` / `PdfCanvas.tsx` / `DocxViewer.tsx`)：
     - 分栏阈值调整为 `min-width: 768px`（覆盖横屏平板与分屏）；
     - 采用无 `min-width` 冲突的单值 `width: clamp(320px, 36vw, 460px) ↔ 0px`（`360ms cubic-bezier(0.32, 0.72, 0, 1)`）双向丝滑进出，侧栏以圆角浮卡与左侧文档留出清晰呼吸间距，宽屏隐藏侧栏内部多余 `×` 按钮；
     - 开关侧栏瞬间同步启动左侧文档纯 GPU 平滑缩放（原点 X 设为 `50%` 跟随容器实时中心、原点 Y 对齐净内容顶边，落地无缝衔接高清重绘）。
  4. **Word（`.docx`）高保真 OOXML 渲染 + 标题大纲 + 滚动页码同步**(`DocxViewer.tsx` / `docx.ts` / `index.css` / `vite.config.ts`)：
     - 视觉渲染引擎全面升级为 `docx-preview` + `jszip`（独立懒加载 `docx` 分包），完整还原 Word 居中/右对齐、大字号、段首空两格（`text-indent`）、下划线、表格边框、图片与真实分页；
     - 新增 `extractDocxHeadings` 多层智能标题提取（兼容标准 Heading、中文「标题 1~4」与大字号加粗章节编号），并接入实时 `scroll-spy` 页码同步与顶栏跳页；
     - PDF 同步启用 `useSystemFonts: true` 与 `Math.round` 画布尺寸对齐，改善未内嵌中文字体与细下划线观感。
  5. **全格式精确断点续读 + 消除进文档第 1 页残影**(`ReaderView.tsx` / `PdfCanvas.tsx` / `DocxViewer.tsx` / `documentRepo.ts`)：
     - 对 PDF 与 DOCX 统一持久化 `slidemind.pos.<docId>`（页码 + 精确 `scrollRatio`），滚动实时保存且退出前落盘，级联删除时一并清理；
     - 打开文档时在首帧绘制前（`useLayoutEffect`）先静默滚动到上次精确位置再淡现内容，彻底消除进文档瞬间闪现第 1 页的残影。
  6. **隐藏原生滚动条 + 柔和阶调激活态**(`index.css` / `ReaderToolbar.tsx` / `FloatingToolbar.tsx` / `LibraryView.tsx` / `SettingsModal.tsx`)：
     - 全局隐藏原生滚动条轨道（保留触控与滚轮丝滑滚动）；
     - 「AI 助读」、缩略图开关、护眼滤镜、底部「浏览/框选/套索」滑块、分类夹胶囊与模型标签统一去掉刺眼纯黑/纯白反色，改为浅色柔灰底、深色微透亮底的克制对比。
  7. **流体弹簧进出场动效升级**(`App.tsx` / 全弹窗 / `ReaderView.tsx`)：
     - 采用 iOS / OriginOS 主流流体减速曲线 `cubic-bezier(0.32, 0.72, 0, 1)` 升级卡片放大进出阅读器（`400ms` 进 / `290ms` 退）、所有弹窗与侧栏进出场动画。
  8. **统一「设置」弹窗 + 自定义全本解读提示词**(`SettingsModal.tsx` / `config.ts` / `prompt.ts` / `App.tsx` / `ReaderToolbar.tsx`)：
     - 将原有「模型」入口升级为统一「设置」弹窗，滑动胶囊分段切换「模型与接口」与「全本解读提示词」，支持自由编辑 System Prompt、一键恢复默认与 3 套快捷模板。
  9. **文档分类夹功能**(`database.ts` v2 / `documentRepo.ts` / `FolderPickerDialog.tsx` / `LibraryView.tsx` / `DocumentCard.tsx`)：
     - Dexie 无损升级至 `version(2)`（新增 `folders` 表与 `documents.folderId` 索引），支持分类筛选胶囊栏、新建/重命名/安全解散（不删文档）及多选/单卡移入分类夹。
  10. **加载与渲染性能专项优化**(`App.tsx` / `LibraryView.tsx` / `DocumentCard.tsx` / `ReaderView.tsx` / `PdfCanvas.tsx` / `vite.config.ts`)：
      - 阅读器/DOCX（`mammoth + docx-preview + jszip` 独立分包）/缩略图侧栏/多文档弹窗全部懒加载 + 空闲预热，主包压缩至 `110KB gzip`；
      - 书库常驻不卸载（返回 0ms 秒开），缩略图单事务批量读取（`listThumbnailsMap`），PDF 并行读库 + `scaleReady` 消除首屏二次重绘 + 首帧直绘 + 当前页优先渲染 + 高倍缩放 DPR 自适应。

---

## [已完成](已实现且验证通过)

### 上架 GitHub 前隐私安全加固、8 项 Bug 修复与性能/架构重构(2026-11-30)

- ✅ **隐私与开源上架合规**：
  - 全面清除 `docs/PROGRESS.md`、`docs/ARCHITECTURE.md`、`scripts/copy-pdfjs-assets.mjs` 中的本机绝对路径与用户名；
  - 新增开源 [README.md](../README.md)（含纯本地存储、明文凭证、HTTPS 建议及 `debug.keystore` 仅限演示警告）与 MIT [LICENSE](../LICENSE)；
  - `Markdown.tsx` 的 `sanitizeSvg` 升级为**严格白名单模式**（仅放行静态矢量标签与安全属性，拦截 `<animate>`/`<set>`/`<style>`/`<foreignObject>`/`<image>`/`<a>` 及一切非 `#id` 本地引用的 `href`/`url(...)`），杜绝 XSS 与外链探测；
  - `PasswordDialog.tsx` 新增「记住密码（仅存本机 IndexedDB）」可选项（默认不勾选），不再强制明文落库加密 PDF 密码。
- ✅ **8 项已确认 Bug 全量修复**：
  - **DOCX 缩放裁剪错位与样式丢失**(`DocxViewer.tsx` / `crop.ts` / `ReaderView.tsx`)：选区 `rect` 与 `polygon` 除以 `scale` 还原自然坐标、克隆节点清除 `transform: none` 并注入 `docx-preview` 的 `<style>` 规则，兜底文本裁剪同步按视觉比例换算；
  - **PdfPageItem 并发竞态与切书未重置**(`PdfCanvas.tsx`)：新增 `renderSeqRef` 递增序号守卫 + `isCurrentPageRef`，切 PDF 时重置 `nearPages`；
  - **原生 CapacitorHttp 通道立即响应停止**(`client.ts`)：`nativePostJson`/`nativeGetJson` 接入 `raceWithAbort(signal)`；
  - **删文档中止后台解读 + 清理 states Map + 重读同步锁**(`analysisManager.ts` / `LibraryView.tsx`)：新增 `cleanupDocAnalysis` 并在删除文档前调用，`startDocAnalysis` 同步加锁支持 `resetStatus`；
  - **书库拖拽 FLIP 定时器互相覆盖**(`LibraryView.tsx`)：改用 `WeakMap<HTMLElement, ...>` 追踪并先清理旧动画定时器与监听；
  - **ReaderView `localStorage` 异常保护**(`ReaderView.tsx`)：初始化护眼滤镜包 `try/catch`；
  - **安卓物理返回键栈式拦截**(`src/lib/backStack.ts` / `Modal.tsx` / `Markdown.tsx` / `App.tsx`)：所有弹窗（含子组件 `MultiDocTaskDialog`/`FolderPickerDialog`/`ConfirmDialog`）及 SVG 全屏灯箱统一接入 LIFO 返回拦截栈；
  - **拖拽导入并发计数修复**(`App.tsx`)：`pendingImports` 改为累加/逐份递减，不再互相覆盖或提前归零。
- ✅ **性能优化与冗余代码重构**：
  - 移除 `parseDocxBlob` 中无用的 `mammoth.convertToHtml`；
  - 抽离公共 `useZoomableViewport`（消除 `PdfCanvas`/`DocxViewer` 重复代码）、`Modal`（统一 6 处弹窗 Portal/动效/Esc/返回键）、`createStreamThrottler`（`analysisManager`/`SelectionTab`/`MultiDocTaskDialog` 统一 60ms 节流）、`isDocx.ts`（零依赖防首屏打包 mammoth）；
  - `PdfCanvas` 移除 `IntersectionObserver` 的 `scale` 依赖、`handleScroll` 布局采样迁入 rAF 并改用二分查找定位页码；`DocxViewer` 标题提取读写分离消除 Layout Thrashing；`LibraryView` 拖拽改用 ref 直改 `transform` 实现零 React 重渲染；
  - 清理死代码：删除 `ApiSettingsModal.tsx`、`index.css` 旧 `.slidemind-docx`/`.sm-modal-enter`、`importPdfFiles`、`getThumbnail`/`listSessionMessages`、`IconCheckSquare`/`IconCursorPan`、`useFullBookAnalysis` 无用 `_pdf` 参数及 `package.json` 冗余 `jszip` 依赖，并收口 `SelectionTab`/`MultiDocTaskDialog` 消息查询至 `documentRepo.ts`。

### 阶段 6:云端 APK 打包 + 多轮真机体验迭代(2026-11-30,已推送至 `origin/main` 至 `f6ee0f0`)

- ✅ **云端构建与固定签名**(`.github/workflows/build-android.yml` / `android/app/debug.keystore` / `android/app/build.gradle`)
- ✅ **安卓 WebView PDF 兼容**(`worker.ts` / `vite.config.ts` / `render.ts`):切换 `pdfjs-dist/legacy/build/pdf.mjs` + `pdf.worker.min.mjs`,修复旧版 WebView 报错被误报为“暂不支持加密”的问题。
- ✅ **连续上下滚动 + 左侧 PPT 缩略图预览 + 焦点缩放防跳屏**(`PdfCanvas.tsx` / `PageThumbnailSidebar.tsx` / `ReaderToolbar.tsx`):原生惯性滚动 + 虚拟化窗口渲染 + 离屏双缓冲防白闪 + 焦点锚定缩放 + 放大后左右边缘完整可滑。
- ✅ **Word (`.docx`) 完整兼容**(`src/lib/docx/docx.ts` / `DocxViewer.tsx` / `crop.ts`):基于 `mammoth` 离线导入与阅读、H1–H4 目录大纲、矩形框选与套索截图提问、全本解读与多文档任务。
- ✅ **平板交互与 AI 升级**:触控笔浏览免误框选、自主触发 + 全局后台静默解析(`analysisManager.ts`)、免圈选直接打字提问、实时输出速度(`tok/s`)与 Token 统计、安卓系统返回键先退文档回书库(`MainActivity.java`)、真实多边形蒙版套索(`ctx.clip()`)、KaTeX 分数线压字修复(`index.css`)、SVG 图形可视化预览(`Markdown.tsx`)。

### 核心体验与边界情况 6 项优化(2026-11-30)

- ✅ **#1 数学公式语法兼容**(`src/lib/markdown.ts` / `src/components/ai/Markdown.tsx`):新增线性扫描预处理函数 `preprocessMathDelimiters`,在传入 `react-markdown` 前将 `\( ... \)` 转为 `$ ... $`、`\[ ... \]` 转为 `$$ ... $$`,同时严格跳过围栏代码块(```` ``` ```` / `~~~`)、行内代码(`` `...` ``)与转义双反斜杠(`\\`),防止误伤代码。
- ✅ **#2 多轮对话历史图片清理**(`src/lib/ai/prompt.ts` / `src/components/ai/SelectionTab.tsx`):圈选问答发送多轮上下文时,本地数据库与 UI 继续保留全部历史缩略图供用户回看,但实际请求体中仅当前最新一条提问附带 Base64 `image_url`,更早的历史消息自动剥离图片并追加 `[用户此前发送过一张截图（第 X 页）]` 文本占位(同时剔除历史 `<think>` 块与中断错误提示),避免 Token 爆炸与接口超时。
- ✅ **#3 流式输出智能防抢滚动条**(`src/hooks/useSmartAutoScroll.ts` / `AnalysisTab.tsx` / `SelectionTab.tsx` / `MultiDocTaskDialog.tsx`):统一封装 `useSmartAutoScroll`,通过 `onScroll` 实时判定用户是否处于底部 50px 内;仅在底部附近时流式输出才跟随滚屏,用户一旦向上翻阅即刻暂停自动滚屏,直至滚回底部或发送新消息/重新生成。
- ✅ **#4 API 容错与思考过程折叠**(`src/lib/api/config.ts` / `src/lib/api/client.ts` / `src/lib/markdown.ts` / `Markdown.tsx` / `useFullBookAnalysis.ts` / `AnalysisTab.tsx` / `SelectionTab.tsx` / `MultiDocTaskDialog.tsx`):
  - **Base URL 智能拼接**:新增 `buildApiEndpointUrl`,无论填写根域名(`https://api.xxx.com`)、版本路径(`.../v1` 或 `.../v4`)还是完整端点(`.../v1/chat/completions` / `.../v1/models`)及重复 `/v1/v1`,均自动去重并正确拼出 `/chat/completions` 与 `/models`;
  - **思考模型适配**:`streamChatCompletion` 与 `nativeStreamFallback` 完整累积 `delta.reasoning_content`/`reasoning` 并与正文 `<think>...</think>` 统一兼容,`Markdown` 将其渲染为默认折叠/可展开的「思考过程」区域,复制正文时自动剔除思考标签;
  - **纯文本模型识图报错提示**:新增 `isVisionUnsupportedError`,圈选问答返回 400 且报错包含 image/vision/multimodal 等关键词时,明确提示「当前所选模型可能不支持识图，请在 API 设置中切换多模态模型」。
- ✅ **#5 圈选防误触阈值**(`src/components/reader/SelectionLayer.tsx`):框选与套索 `pointerup` 时纳入抬笔坐标并计算最小外接矩形宽高,任意一边小于 **20px** 判定为轻点误触,直接清空选区不触发截图与提问弹窗。
- ✅ **#6 中文 PDF CMaps 与异常文件兜底**(`vite.config.ts` / `src/lib/pdf/render.ts` / `src/lib/pdf/importPdf.ts` / `src/App.tsx` / `src/components/reader/ReaderView.tsx`):
  - `vite.config.ts` 新增 `ensurePdfjsAssetsPlugin` 在 dev/build 启动时自动校验并同步 `node_modules/pdfjs-dist/{cmaps,standard_fonts}` 到 `public/pdfjs/`;`openPdfFromBlob` 显式传入 `${import.meta.env.BASE_URL}pdfjs/cmaps/` 与 `cMapPacked: true`;
  - 新增 `PdfCorruptedError` 与 `classifyPdfOpenError`,捕获 `PasswordException` 与损坏/空 PDF 异常,在书库导入失败时弹出「无法导入 PDF 文件」弹窗提示「暂不支持加密或已损坏的 PDF 文件」,并通过 `try/finally` 确保导入按钮与 Loading 状态始终恢复不卡死。
- ✅ **验证**:`npm run build`(`tsc && vite build`)零报错通过;公式预处理、思考标签解析与 Base URL 智能拼接单元测试全部通过。

### 安卓平板 WebView 专项性能与稳定性审计修复(2026-11-30)

- ✅ **显存与单页缓存回收**(`PdfCanvas.tsx`):组件卸载时主动清零主 `<canvas>` 宽高(`width = 0; height = 0`)强制回收 GPU/显存;将 `page.cleanup()` 移入 `finally`,确保快速翻页取消或渲染失败时同样释放 `PDFPageProxy`;新增上一帧 `renderTask.cancel()` 后等待异步收尾的串行保护,杜绝同画布并发 `render()` 报错;页面渲染异常改为显式 UI 错误覆盖层与「重新渲染」按钮,消除静默吞错。
- ✅ **流式竞态防串台与底层断流加固**(`useFullBookAnalysis.ts` / `SelectionTab.tsx` / `MultiDocTaskDialog.tsx` / `stream.ts` / `client.ts` / `ApiSettingsModal.tsx`):
  - 三处 AI 会话均补齐 `abortRef.current === controller` 归属校验与 `controller.signal.aborted` 判定,切文档时彻底防止旧请求回写覆盖新文档流式内容或误解新请求锁;`SelectionTab` 切文档时同步复位输入与提示态;
  - `consumeSseStream` 绑定 `AbortSignal` 监听并在中止时主动 `reader.cancel()`,防止部分安卓 WebView 断流滞后;`nativeStreamFallback` 返回后先校验 `signal.aborted`;
  - Web 端 `fetchModelList` / `chatProbe` / `streamChatCompletion` 连接阶段补充超时保护(20s / 30s / 60s),`ApiSettingsModal` 关闭或重复点击时主动中止旧请求。
- ✅ **高分屏精确裁剪与手势防卡死**(`crop.ts` / `SelectionLayer.tsx` / `ReaderView.tsx`):`cropCanvasRegion` 拆分为 `ratioX`/`ratioY` 独立换算并校验 `clientHeight > 0`;`SelectionLayer` 补充卸载取消 `rAF`、工具切换复位手势与 `onLostPointerCapture` 兜底;`ReaderView` 裁剪异常改为显式顶部错误提示条(4 秒自动收起且清理定时器)。
- ✅ **存储与删除干净度加固**(`documentRepo.ts` / `App.tsx`):`deleteDocumentCascade` 同步清理 `localStorage` 中对应文档的阅读页码缓存 `slidemind.page.<docId>`;`App.tsx` 拖拽导入监听改为经 ref 读取最新回调避免陈旧闭包。
- ✅ **验证**:`npm run build`(`tsc && vite build`)零报错通过。

### 审查与调试 16 项问题全量修复(2026-11-30)

- ✅ **#1 跨视图主题同步**(`useTheme.ts`):改为 `useSyncExternalStore` 全局外部存储,阅读器与书库实时共享同一主题状态,彻底修复返回书库后主题图标滞后与首次点击无效问题。
- ✅ **#2 重读停止/报错保留旧报告**(`useFullBookAnalysis.ts` / `AnalysisTab.tsx`):手动停止或重读失败时若库中已有缓存报告则恢复状态为 `done` 并继续展示旧报告;首次解读报错后重开文档不再空白,明确提示重试。
- ✅ **#3 越界选区相交裁剪**(`crop.ts` / `SelectionLayer.tsx`):指针局部坐标钳制到画布边界内,`cropCanvasRegion` 改用 `[x1, x2] × [y1, y2]` 相交裁剪并释放临时画布显存,消除拖出边界时的截图偏移。
- ✅ **#4 圈选问答防重复提交与保护新选区**(`SelectionTab.tsx`):入口同步 `sendingRef` 加锁防连按双发;快照本次 `submittedSelection`,仅当当前选区未变更时才在 `finally` 中清除。
- ✅ **#5 全本解读防并发重入**(`useFullBookAnalysis.ts`):引入同步 `runningRef` 锁与 `abortRef.current === controller` 归属校验,支持提取阶段 `AbortSignal` 立即中断。
- ✅ **#6 触控笔防手掌误结束**(`SelectionLayer.tsx`):绑定 `activePointerIdRef` 主指针并支持笔尖优先抢占手掌平移,书写中途手掌抬起或被系统 `pointercancel` 不会提前结束框选。
- ✅ **#7 StrictMode 与快速切书零泄漏**(`ReaderView.tsx`):改用局部 `cancelled` + 递增 `openSeqRef` 隔离每次打开与密码重试请求,过期 `PDFDocumentProxy` 一律立即 `destroy()`。
- ✅ **#8~#15 内存/交互/安卓备份加固**:`openPdfFromBlob` 失败销毁 `loadingTask`、`extract/render/PdfCanvas` 补齐 `page.cleanup()`、渲染异常捕获防未处理 rejection、`MultiDoc` 聚合阶段支持 `AbortSignal` 即时停止、搜索过滤全选修正、阅读器密码框连续输错自动清空聚焦、`ApiSettingsModal` 拖选文字防误关遮罩、`AndroidManifest.xml` 设 `allowBackup="false"` 保护本机密钥与密码。
- ✅ **#16 窄屏端到端调试修复**(`AiSidebar.tsx` / `ReaderView.tsx` / `App.tsx`):窄屏抽屉模式下 AI 侧栏顶部新增显式关闭按钮并支持 `Escape` 关闭;书库顶栏操作按钮补充 `shrink-0 whitespace-nowrap` 防止窄屏文字折行;已重新执行 `npm run cap:sync` 同步至 Android 工程。

### UI 全面重构:极简主义 + 丝滑过渡动效(2026-11-30)

- ✅ **统一矢量图标体系**(`src/components/common/Icons.tsx`):全部界面操作、空状态与提示统一替换为 1.75px 线性 SVG 图标,彻底移除杂乱系统 Emoji。
- ✅ **全局动效与排版底座**(`src/index.css`):定制 `cubic-bezier` 弹簧与指数缓动曲线;弹窗缩放淡入(`sm-modal-enter`)、遮罩渐显(`sm-backdrop-enter`)、底部胶囊上浮(`sm-float-enter`)、骨架流光(`sm-shimmer`)及精致 Markdown/KaTeX 杂志风排版。
- ✅ **书库与画册卡片重构**(`App.tsx` / `LibraryView.tsx` / `DocumentCard.tsx`):
  - 毛玻璃顶栏 + 即时书库搜索过滤 + 全窗口拖拽 PDF 导入提示层;
  - 卡片改用柔和纸张画框(`object-contain` 兼容 16:9 课件与 A4 教材不裁边);主点击区与删除按钮改为平级兄弟 `<button>`,彻底解决 ARIA 按钮嵌套遗留问题。
- ✅ **沉浸式阅读器与丝滑侧边栏**(`ReaderView.tsx` / `ReaderToolbar.tsx` / `FloatingToolbar.tsx` / `PdfCanvas.tsx` / `AiSidebar.tsx` / `AnalysisTab.tsx` / `SelectionTab.tsx`):
  - **阅读器顶栏**:单行毛玻璃胶囊布局 + 底部 1.5px 实时阅读进度线 + 点击百分比一键重置适配宽度 + 阅读器内直达模型设置 + **每文档阅读页码自动记忆与恢复**;
  - **深色纸张护眼滤镜**:工具栏一键切换纸张反色护眼(`invert + hue-rotate` 仅作用于 CSS 呈现层,不影响底层 `canvas` 截图送视觉模型的白底原色);
  - **滑动胶囊控制器(Sliding Pill)**:底部浏览/框选/套索悬浮栏与右侧全本解读/圈选问答分段栏均支持实体滑块平滑位移动画;
  - **侧边栏丝滑伸缩且零卸载**:宽屏下侧边栏按 `width + opacity` 缓动展开收起(内层锁定 `min-w-[340px]` 防文字挤压重排),窄屏下抽屉按 `translate-x` 滑入滑出,全程保持单实例常挂载,AI 流永不中断;
  - **圈选问答体验升级**:待提问选区缩略图卡片下沉至底部输入框上方(不再因历史记录过长滚出视野),每条 AI 回答支持一键复制,点击历史消息「第 X 页 ↗」直接跳回对应页码。
- ✅ **构建分包优化**(`vite.config.ts`):拆分 `pdfjs` 与 `markdown` 独立 chunk,消除单包 >500KB 警告;`npm run build` 与 `npx cap copy android` 通过。

### 阶段 1-4 主体功能(git 提交链 f7e6e1e → ff64c4d,详见 ARCHITECTURE.md)

- ✅ 骨架/Dexie 六表+级联删除/API 配置中心/SSE 流式/文档库/分栏阅读器/全本提取与自动分析/圈选裁剪+多模态问答
- ✅ 4.5:加密 PDF 密码全链路、多选 PDF→AI 指令任务、明暗主题、界面简化
- ✅ 4.6/4.6.1/4.6.2:15+ 项审查修复(手势视口坐标/边缘翻页判定/捏合 CSS 预览/AI 流防 UI 中断/cmaps 本地化/pdf 实例泄漏/SSE 流内 error+空结果+reasoning 兼容/MultiDoc 停止按钮/单页兜底纯内存/repo 收口等),全部事件级回归

### 阶段 5:Capacitor 安卓集成(本次完成,APK 编译待用户侧执行)

- ✅ **依赖**:@capacitor/core、cli、android 均 **8.6.3**;`capacitor.config.ts`:`appId com.slidemind.app`、`webDir dist`、`allowMixedContent: true`;**未开启** `CapacitorHttp.enabled`(采纳用户避坑提醒:全局劫持会破坏真 SSE 与 pdfjs 本地 bcmap 加载,策略见 ARCHITECTURE §5.3)
- ✅ **client.ts 显式双通道**:
  - 原生环境(App 内):`fetchModelList`(/models)、连通性探针走 **CapacitorHttp.get/post 显式调用**(绕过 WebView CORS);流式**永远走 window.fetch 真 SSE**;
  - 原生流式 fetch 网络失败(典型 CORS)→ 自动降级:CapacitorHttp 非流式拿全量 → **打字机模拟增量**(20ms/块,可中断);
  - Web 环境(浏览器/dev)行为与之前完全一致;
  - 实测(Web 回归):模型列表 3 个 ✓、SSE 流式 ✓、连通性 ✓ —— fetch 路径零破坏。
- ✅ **Android 工程**:`npx cap add android` 成功;Manifest 适配 `usesCleartextTraffic="true"`(支持局域网 http 自建网关)+ `hardwareAccelerated`;`npm run cap:sync` 封装 build+sync,web 资源(含 pdfjs cmaps/fonts)已入 `android/app/src/main/assets/public/`
- ✅ **Web 全量回归**:构建通过;核心链路(模型/流式/连通性)实测无回归
- ⚠️ **APK 编译**:本机无 Android SDK/Studio(仅 JDK 25),编译需在 Android Studio 侧执行(步骤见 ARCHITECTURE §6;JDK 25 与 AGP 兼容性未验证,建议用 Studio 内嵌 JDK 或 JDK 17/21)

## [当前进度](正在开发的模块及文件)

- 全部 5 个阶段的**代码与配置工作完成**;剩余动作在用户侧:Android Studio 构建 APK + 真机验证(清单见下)。
- 后台服务:`npm run dev`(5173)+ `npm run mock`(8787)。

## [已知问题/待修复](Bug、边界情况、临时妥协)

1. **APK 未实际编译**(本机无 SDK):android 工程由 Capacitor 官方模板生成、已 sync,首次 Studio 构建若报 SDK/JDK 版本问题,按其提示用内嵌 JDK 或装 Platform 34+。
2. **原生端行为待真机验证**(逻辑已按 §5.3 实现):CapacitorHttp 显式调用、SSE→降级切换、cleartext 局域网网关。
3. **pdfjs 6.x 需较新 WebView**(Chrome 110+);老设备备选 legacy 构建。
6. **TS 7.0.2**:React 18 类型 `RefObject.current` 只读(用 MutableRefObject+回调挂载);兼容预案 `~5.9`。
7. **环境**:后台 node 进程孤儿占端口用 `netstat -ano`+`taskkill` 清理。
8. **捏合松手提交时单次白屏**(CSS 预览→重绘瞬间):可接受;彻底消除需离屏双缓冲,列为可选优化。

## 功能建议池(用户 2026-11-30 审查提出,待排期)

**A. 阅读体验**:① 阅读进度记忆(lastPage/lastScale 续读);② 目录 Outline + [Page N] 点击跳页;③ PDF 护眼反色滤镜(仅视觉层)
**B. AI 学习闭环**:④ 圈选问答多轮追问 + 免圈选直问;⑤ 历史问答位置回溯(rect 高亮);⑥ Quiz/闪卡 + 笔记 .md 导出
**C. 数据与配置**:⑦ 文本/视觉模型分离 + 多服务商预设;⑧ 文档搜索/标签 + 备份导出导入

## [下一步计划](下一阶段先做什么)

### 真机验证清单(用户侧,APK 构建后逐项确认)

1. **安装**:`adb install app-debug.apk` 或拷贝安装(允许未知来源)
2. **核心回归**:导入 PDF → 缩略图/翻页/缩放/捏合/横扫 → 圈选框选/套索/笔直选 → 圈选问答(真 API)
3. **加密 PDF**:导入弹密码框 → 正确密码进入 → 重开免输
4. **多选 AI**:勾选多份 → AI 处理 → 流式结果
5. **网络双通道**:直连不允许 CORS 的网关 → 连通性测试应成功(CapacitorHttp);聊天流式若 CORS 拦截应自动降级为模拟打字机(而非报错)
6. **cmaps 中文渲染**:打开未内嵌 CMap 的中文课件,确认无空白方框、提取文本正常(全本分析不乱码)
7. **明暗主题/多文档弹窗停止按钮/崩溃恢复(stale)提示**
8. **旋转与折叠**:AI 流生成中途旋转屏幕、折叠侧栏、切 Tab —— 流不应中断
9. **性能**:大 PDF(百页级)导入与全本提取耗时;低端平板渲染帧率

### 建议池排期(用户勾选后实施)

- 建议:阶段 5 收尾顺带做 **A1 阅读进度记忆** + **A3 护眼滤镜**(各约半小时,体感提升大);B4 多轮追问次之;其余按需。
