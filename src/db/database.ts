import Dexie, { type Table } from 'dexie';
import type {
  AnalysisRecord,
  DocumentRecord,
  FolderRecord,
  MessageRecord,
  PdfBlobRecord,
  PageTextRecord,
  SnapshotRecord,
  ThumbnailRecord,
} from '../types/database';

/**
 * SlideMind 主数据库(Dexie.js 封装 IndexedDB)。
 *
 * schema 索引语法速记(中文注释,便于交接):
 *  - ++id  : 自增主键
 *  - id    : 非自增主键(值即主键)
 *  - [a+b] : 复合主键 / 复合索引
 *  - 其他字段名 : 普通二级索引
 * 未列入 schema 的属性仍会随对象完整存取,只是无法按其建索引查询。
 */
export class SlideMindDB extends Dexie {
  /** 文档元数据(文档库列表只读本表,不触碰大对象) */
  documents!: Table<DocumentRecord, string>;
  /** 文档分类夹 */
  folders!: Table<FolderRecord, string>;
  /** PDF 原始二进制(与 documents 一对一) */
  blobs!: Table<PdfBlobRecord, string>;
  /** 封面缩略图 */
  thumbnails!: Table<ThumbnailRecord, string>;
  /** 退出阅读器时的当前页快照 */
  snapshots!: Table<SnapshotRecord, string>;
  /** 逐页提取文本(阶段 3 生成) */
  pageTexts!: Table<PageTextRecord, [string, number]>;
  /** 全本 AI 分析结果 */
  analyses!: Table<AnalysisRecord, string>;
  /** 问答记录(圈选问答 / 全本分析会话) */
  messages!: Table<MessageRecord, number>;

  constructor() {
    super('SlideMindDB');
    this.version(1).stores({
      // name/addedAt/analysisStatus:文档库按名称/导入时间排序、按分析状态筛选
      documents: 'id, name, addedAt, analysisStatus',
      // 以文档 id 为主键,一对一存放 PDF 二进制
      blobs: 'docId',
      thumbnails: 'docId',
      // 复合主键 [docId+page] 保证"一文档一页"唯一;
      // docId 二级索引用于按文档批量读取与级联删除
      pageTexts: '[docId+page], docId',
      // 一文档一份最新分析(重新分析直接覆盖)
      analyses: 'docId',
      // docId 拉取文档全部历史;[docId+sessionId] 精确还原单个会话;createdAt 按时间排序
      messages: '++id, docId, [docId+sessionId], createdAt',
    });
    this.version(2).stores({
      documents: 'id, name, addedAt, analysisStatus, folderId',
      folders: 'id, name, createdAt',
      blobs: 'docId',
      thumbnails: 'docId',
      pageTexts: '[docId+page], docId',
      analyses: 'docId',
      messages: '++id, docId, [docId+sessionId], createdAt',
    });
    this.version(3).stores({
      documents: 'id, name, addedAt, analysisStatus, folderId',
      folders: 'id, name, createdAt',
      blobs: 'docId',
      thumbnails: 'docId',
      snapshots: 'docId',
      pageTexts: '[docId+page], docId',
      analyses: 'docId',
      messages: '++id, docId, [docId+sessionId], createdAt',
    });
  }
}

/** 全局唯一数据库实例(整个应用共享) */
export const db = new SlideMindDB();
