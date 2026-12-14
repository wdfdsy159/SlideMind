/**
 * SlideMind IndexedDB 数据模型定义。
 * 所有与 Dexie 表结构对应的类型集中在此维护。
 *
 * 存储纪律(强制):
 *  - PDF 二进制文件体积大,只允许存入 IndexedDB(blobs 表);
 *  - 严禁写入 localStorage(容量仅约 5MB、同步阻塞主线程、不支持 Blob);
 *  - localStorage 仅允许存小体积 JSON 配置(如 API 设置)。
 */

/** 全本 AI 分析状态机:none → running → done / error */
export type AnalysisStatus = 'none' | 'running' | 'done' | 'error';

/** documents 表:文档元数据(刻意不存大对象,保证文档库列表快速加载) */
export interface DocumentRecord {
  /** 主键:uuid 字符串(crypto.randomUUID() 生成) */
  id: string;
  /** 文件名(含扩展名),仅作展示 */
  name: string;
  /** 文件大小(字节) */
  size: number;
  /** PDF 总页数(导入时由 pdfjs 解析得出,阶段 2 写入) */
  pageCount: number;
  /** 导入时间戳(ms) */
  addedAt: number;
  /** 最后更新时间戳(ms) */
  updatedAt: number;
  /** AI 全本分析状态 */
  analysisStatus: AnalysisStatus;
  /** 文件类型:默认为 pdf,兼容 Word (.docx) 与 PowerPoint (.pptx) 文档 */
  fileType?: 'pdf' | 'docx' | 'pptx';
  /** 自定义拖拽排序权重(升序;未设置时按 addedAt 倒序排在最前) */
  sortOrder?: number;
  /** 所属分类夹 id(未设置时为未分类) */
  folderId?: string;
  /**
   * 加密 PDF 的打开密码(可选)。
   * 隐私说明:仅保存在本机 IndexedDB(明文),用于重新打开时免输;
   * 若介意可留空,每次打开时手动输入。
   */
  password?: string;
  /** SHA-256 指纹：小写十六进制；老文档缺失时打开后按需补算 */
  hash?: string;
  /** 指纹算法；v1 固定 sha256 */
  hashAlgorithm?: 'sha256';
}

/** folders 表:用户自定义文档分类夹 */
export interface FolderRecord {
  /** 主键:uuid 字符串 */
  id: string;
  /** 分类夹名称 */
  name: string;
  /** 创建时间戳(ms) */
  createdAt: number;
  /** 排序权重(可选) */
  sortOrder?: number;
}

/** blobs 表:PDF 原始二进制(与 documents 一对一) */
export interface PdfBlobRecord {
  /** 主键,关联 documents.id */
  docId: string;
  /** PDF 文件二进制 */
  blob: Blob;
}

/** thumbnails 表:封面缩略图(与 documents 一对一) */
export interface ThumbnailRecord {
  /** 主键,关联 documents.id */
  docId: string;
  /** 首页缩略图,低分辨率 JPEG Base64 dataURL(阶段 2 渲染生成) */
  dataUrl: string;
}

/** snapshots 表:退出阅读器时的当前页快照(进场 FLIP 期间先行顶上,落地后再异步打开 PDF) */
export interface SnapshotRecord {
  /** 主键,关联 documents.id */
  docId: string;
  /** 截图对应的页码(从 1 开始) */
  page: number;
  /** 480px 宽、JPEG 0.8 编码的 Base64 dataURL */
  dataUrl: string;
  /** 页面 scale=1 基准宽度(用于进场占位精确还原适配尺寸) */
  baseWidth: number;
  /** 页面 scale=1 基准高度 */
  baseHeight: number;
  /** 文档总页数(用于首帧精确对齐页面滚动偏移) */
  totalPages?: number;
  /** 更新时间戳(ms) */
  updatedAt: number;
}

/** pageTexts 表:逐页提取的纯文本(阶段 3 生成,与 documents 一对多) */
export interface PageTextRecord {
  /** 复合主键 [docId+page] 的一部分 */
  docId: string;
  /** 复合主键 [docId+page] 的一部分;页码从 1 开始 */
  page: number;
  /** 该页提取的纯文本 */
  text: string;
  /** 1 = 文本少于阈值(疑似扫描/纯图页),阶段 3 分析时需将该页降采样截图给多模态模型 */
  needsImage: 0 | 1;
}

/** 流式输出速度与 Token 用量统计(非索引可选字段,无需升级 Dexie schema) */
export interface StreamUsageStats {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /** true = 服务端返回的精确 usage; false = 本地估算 */
  exact?: boolean;
  /** 输出速度(tokens/秒) */
  tokensPerSec?: number;
  /** 输出耗时(ms) */
  elapsedMs?: number;
}

/** analyses 表:全本 AI 分析结果(与 documents 一对一,重新分析时覆盖) */
export interface AnalysisRecord {
  /** 主键,关联 documents.id */
  docId: string;
  /** 结构化分析结果(markdown:核心摘要/章节大纲/重难点提炼) */
  markdown: string;
  /** 生成时使用的模型名(便于追溯与排查) */
  model: string;
  /** 完成时间戳(ms) */
  finishedAt: number;
  /** 本次生成的速度与 token 统计(可选) */
  stats?: StreamUsageStats;
}

/**
 * messages 表的类别:
 *  - selection = 圈选问答;analysis = 全本分析会话;
 *  - multi = 多文档 AI 任务(跨文档,docId 存空字符串 '',不随单文档级联删除)。
 */
export type MessageKind = 'selection' | 'analysis' | 'multi';

/** messages 表:问答记录(与 documents 一对多;一次提问/回答为一条) */
export interface MessageRecord {
  /** 自增主键 ++id(append 时留空由 IndexedDB 分配) */
  id?: number;
  /** 所属文档 id */
  docId: string;
  /** 会话 id:一次圈选问答 / 一次全本分析各为一个会话,便于整段还原对话 */
  sessionId: string;
  kind: MessageKind;
  /** 触发消息时所在的 PDF 页码(圈选问答必填,全本分析可省略) */
  page?: number;
  role: 'user' | 'assistant';
  /** 文本内容(markdown,含公式/表格) */
  content: string;
  /** 用户消息附带的裁剪图缩略图 dataURL(圈选问答可选) */
  imageThumb?: string;
  /** 助手消息的输出速度与 token 统计(可选) */
  stats?: StreamUsageStats;
  /** 创建时间戳(ms),写入时自动补 */
  createdAt: number;
}

/** 批注矩形(基准视口坐标:pdfjs scale=1 的 CSS 坐标,左上原点) */
export interface AnnotationRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 批注墨迹采样点(基准视口坐标,左上原点) */
export interface AnnotationPoint {
  x: number;
  y: number;
}

/** 批注类型:v1 只做矩形高亮与手写墨迹 */
export type AnnotationType = 'highlight' | 'ink';

/**
 * annotations 表:批注记录(与 documents 一对多)。
 * 坐标铁律:一律存基准视口坐标(scale=1 的 CSS 坐标,左上原点);
 * 绝不存 PDF 原始用户空间坐标(左下原点,直接存会上下镜像)。
 */
export interface Annotation {
  id: string;
  docId: string;
  /** 页码,从 1 开始 */
  page: number;
  type: AnnotationType;
  /** 颜色(hex,如 #FACC15) */
  color: string;
  /** highlight:矩形列表(基准视口坐标) */
  rects?: AnnotationRect[];
  /** ink:采样点折线(基准视口坐标) */
  points?: AnnotationPoint[];
  /** ink:线宽(页面坐标单位,渲染 CSS 线宽 = strokeWidth × scale) */
  strokeWidth?: number;
  /** 用户笔记(可选) */
  note?: string;
  /** 保存时页面基准宽(用于校验与后续迁移) */
  pageWidth: number;
  /** 保存时页面基准高 */
  pageHeight: number;
  createdAt: number;
  updatedAt: number;
}

/** 卡片类型:v1 为闪卡 / 选择题 / 判断题 */
export type CardKind = 'flashcard' | 'choice' | 'judgement';

/**
 * cards 表:学习卡片记录(与 documents 一对多)。
 * 一批 = 一套题(setId 相同);只存 AI 返回的 JSON 校验后的结构化字段,
 * 不把原文大段塞进卡片。
 */
export interface StudyCard {
  id: string;
  docId: string;
  /** 同一批次生成的批次 id,一批 = 一套题 */
  setId: string;
  /** 批次名,如"全本测验 12/3" */
  setName: string;
  kind: CardKind;
  /** 闪卡正面 / 选择题干 / 判断题干 */
  front: string;
  /** 闪卡背面答案 */
  back?: string;
  /** choice:4 项选项 */
  options?: string[];
  /** choice:正确答案下标 0-3 */
  answerIndex?: number;
  /** judgement:true/false */
  answerBool?: boolean;
  /** 解析 */
  explanation?: string;
  /** 出处页码(AI 给不出就留空,不硬编) */
  sourcePage?: number;
  /** 记得次数 */
  knownCount: number;
  /** 忘了 / 答错次数 */
  wrongCount: number;
  lastReviewedAt?: number;
  createdAt: number;
}
