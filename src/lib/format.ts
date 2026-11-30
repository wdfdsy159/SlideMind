/** 千分位等展示用格式化工具(纯函数,无副作用) */

/** 文件大小 → 人类可读(中文单位,一位小数) */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** 时间戳 → 中文短格式(今年内省略年份,如「11-29 22:30」) */
export function formatDateTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const opts: Intl.DateTimeFormatOptions = {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  };
  const text = d.toLocaleString('zh-CN', opts);
  return sameYear ? text : `${d.getFullYear()}-${text}`;
}
