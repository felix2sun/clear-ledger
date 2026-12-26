import { requireOptionalNativeModule } from 'expo-modules-core';

export interface OcrTextLine {
  text: string;
  confidence: number;
  /** 距离图片顶部归一化坐标 (0~1) */
  top: number;
  /** 距离图片左侧归一化坐标 (0~1) */
  left: number;
  width: number;
  height: number;
}

export interface NativeOcrResult {
  engine: 'apple_vision' | 'google_mlkit_zh';
  fullText: string;
  lines: OcrTextLine[];
}

interface NativeOcrModuleType {
  recognizeText(imageUri: string): Promise<NativeOcrResult>;
}

const NativeOcr = requireOptionalNativeModule<NativeOcrModuleType>('NativeOcr');

/**
 * 检测当前运行环境是否已链接原生双擎离线 OCR（Development Build / 正式版安装包为 true；Expo Go / Web 为 false）
 */
export function isNativeOcrAvailable(): boolean {
  return NativeOcr !== null && typeof NativeOcr.recognizeText === 'function';
}

export async function recognizeImageWithNativeOcr(imageUri: string): Promise<NativeOcrResult> {
  if (!NativeOcr) {
    throw new Error('当前运行在 Expo Go 或浏览器环境，尚未加载原生离线 OCR 模块');
  }
  return NativeOcr.recognizeText(imageUri);
}
