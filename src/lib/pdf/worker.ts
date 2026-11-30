/**
 * pdfjs-dist 初始化:Worker 本地化配置。
 *
 * 关键点(严禁改动为 CDN):
 *  - PDF Worker 是 pdfjs 的解析线程,默认示例代码从 unpkg/cdnjs 加载,
 *    在离线、内网、安卓打包场景都会失败 —— 这里用 Vite 的 '?url' 导入
 *    把 worker 文件作为本地静态资源打包,dev 与生产构建都从自身域名加载;
 *  - 该模块只应被 import 一次(副作用:设置 GlobalWorkerOptions)。
 */
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjsLib };
