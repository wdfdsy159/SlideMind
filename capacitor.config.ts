import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Capacitor 配置(阶段 5)。
 *
 * ⚠️ 严禁开启 plugins.CapacitorHttp.enabled(全局 fetch 劫持):
 *  - 会把 WebView 里的真 SSE 流式请求也拦截到安卓 Java 层,整包返回变成"假流式";
 *  - pdfjs 加载本地 pdfjs/cmaps/*.bcmap 二进制走 fetch,全局拦截在部分安卓
 *    版本上会破坏本地静态资源读取。
 * CORS 由 src/lib/api/client.ts 显式调用 CapacitorHttp.get/post 解决(双通道)。
 * 详见 docs/ARCHITECTURE.md §5.3。
 */
const config: CapacitorConfig = {
  appId: 'com.slidemind.app',
  appName: 'SlideMind',
  webDir: 'dist',
  android: {
    // 允许混合内容:便于加载 http 局域网自建网关的图片等资源
    allowMixedContent: true,
  },
};

export default config;
