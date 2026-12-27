import { requireOptionalNativeModule } from 'expo-modules-core';

/** 其他 App 分享进来的、已落到应用沙箱里的一张图片 */
export interface SharedImage {
  /** 本地 file:// URI，可直接喂给原生 OCR / 图片组件 */
  uri: string;
  name: string;
  mimeType: string;
}

interface ShareIntentModuleType {
  /** 取回冷启动时暂存的分享图片（取过即清空），热启动通过 onShareIntentReceived 事件推送 */
  getInitialSharedImages(): Promise<SharedImage[]>;
  /** 读取图片并按需压缩转码为 data URL，供云端多模态识图使用 */
  readAsDataUrl(uri: string): Promise<string>;
  /** 识图流程结束后清理沙箱中的分享图片 */
  clearSharedImages(uris: string[]): Promise<void>;
  /** 其他 App 分享图片到简账时触发（App 已启动的情况下） */
  addListener(eventName: 'onShareIntentReceived', listener: (event: ShareIntentPayload) => void): {
    remove(): void;
  };
}

const ShareIntent = requireOptionalNativeModule<ShareIntentModuleType>('ShareIntent');

/**
 * 检测当前环境是否支持接收系统分享（Development Build / 正式版为 true；Expo Go / Web 为 false）
 */
export function isShareIntentAvailable(): boolean {
  return ShareIntent !== null && typeof ShareIntent.getInitialSharedImages === 'function';
}

export async function getInitialSharedImages(): Promise<SharedImage[]> {
  if (!ShareIntent) {
    return [];
  }
  return (await ShareIntent.getInitialSharedImages()) ?? [];
}

export async function readSharedImageDataUrl(uri: string): Promise<string> {
  if (!ShareIntent) {
    throw new Error('当前环境不支持接收系统分享');
  }
  return ShareIntent.readAsDataUrl(uri);
}

export async function clearSharedImages(uris: string[]): Promise<void> {
  if (!ShareIntent) {
    return;
  }
  try {
    await ShareIntent.clearSharedImages(uris);
  } catch {
    // 清理失败不影响主流程，下次启动时原生侧会兜底清空
  }
}

/**
 * 监听其他 App 分享图片到简账（App 已在前台/后台时触发；冷启动由 getInitialSharedImages 兜底）
 */
export function addShareIntentListener(listener: (images: SharedImage[]) => void): () => void {
  if (!ShareIntent) {
    return () => undefined;
  }
  const subscription = ShareIntent.addListener('onShareIntentReceived', (event) => {
    const images = Array.isArray(event?.images) ? event.images : [];
    if (images.length > 0) {
      listener(images);
    }
  });
  return () => subscription.remove();
}

interface ShareIntentPayload {
  images?: SharedImage[];
}
