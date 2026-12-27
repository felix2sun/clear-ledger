import { Platform, Share } from 'react-native';

export type CopyTextOutcome = 'copied' | 'shared' | 'dismissed';

/**
 * 零依赖的「复制 / 分享」：
 * - Web：优先 Clipboard API，降级到隐藏 textarea + execCommand('copy')；
 * - 原生：弹出系统分享面板（iOS / Android 分享面板均自带「拷贝」），不引入 expo-clipboard。
 */
export async function copyOrShareText(text: string): Promise<CopyTextOutcome> {
  if (Platform.OS === 'web') {
    try {
      const nav = typeof navigator !== 'undefined' ? navigator : undefined;
      const clipboard = (nav as { clipboard?: { writeText?: (t: string) => Promise<void> } } | undefined)?.clipboard;
      if (clipboard?.writeText) {
        await clipboard.writeText(text);
        return 'copied';
      }
    } catch {
      // 降级到 execCommand
    }
    try {
      if (typeof document === 'undefined') return 'dismissed';
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(textarea);
      return ok ? 'copied' : 'dismissed';
    } catch {
      return 'dismissed';
    }
  }
  try {
    const result = await Share.share({ message: text });
    return result.action === Share.sharedAction ? 'shared' : 'dismissed';
  } catch {
    return 'dismissed';
  }
}
