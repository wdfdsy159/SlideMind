import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

// 应用入口。StrictMode 仅开发环境生效,用于暴露潜在副作用问题
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// DEV 调试桥:动态导入 —— 调试桥顶层依赖 pdfjs worker(带全局副作用),
// 静态导入会阻碍生产构建的代码分割/tree-shake;DEV 判断在生产构建中被
// 替换为 false,整个动态分支连同 chunk 一起被剔除。
if (import.meta.env.DEV) {
  void import('./lib/debugBridge').then((m) => m.installDebugBridge());
}
