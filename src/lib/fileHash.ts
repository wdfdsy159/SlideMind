/**
 * 原始文件字节 SHA-256 指纹工具（v1 零第三方依赖）。
 * 基于原始文件字节计算，文件过大、WebCrypto 不可用或异常时返回 null，
 * 绝不阻塞正常导入与打开流程。
 */
export const HASH_ALGORITHM = 'sha256' as const;
export const MAX_HASH_BYTES = 32 * 1024 * 1024;

export async function computeFileHash(blob: Blob): Promise<string | null> {
  if (blob.size > MAX_HASH_BYTES) return null;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') return null;

  try {
    const buffer = await blob.arrayBuffer();
    const digest = await subtle.digest('SHA-256', buffer);
    const bytes = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < bytes.length; i += 1) {
      hex += bytes[i].toString(16).padStart(2, '0');
    }
    return hex;
  } catch {
    return null;
  }
}
