import React, { useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  Platform,
  TextInput,
  TextInputProps,
} from 'react-native';

/**
 * 监听系统软键盘高度，用于在 iOS Modal 底部弹层中把内容顶到键盘上方。
 * Android 的 Modal 窗口在软键盘弹出时已由系统自动调整高度（adjustResize），
 * 若再叠加 paddingBottom 会导致弹框被顶高两倍、飘到屏幕顶部，因此 Android 返回 0。
 */
export function useKeyboardHeight(active: boolean = true): number {
  const [height, setHeight] = useState(0);

  useEffect(() => {
    if (!active || Platform.OS !== 'ios') {
      setHeight(0);
      return;
    }
    const showSub = Keyboard.addListener('keyboardWillShow', (e) => {
      setHeight(e.endCoordinates?.height ?? 0);
    });
    const hideSub = Keyboard.addListener('keyboardWillHide', () => {
      setHeight(0);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [active]);

  return height;
}

export interface AutoFocusTextInputProps extends TextInputProps {
  /** 仅在为 true 时自动聚焦并弹出键盘（适用于 Modal 场景） */
  focusWhen?: boolean;
}

/**
 * 弹窗专用自动聚焦输入框：
 * 原生端不直接用 autoFocus（避免 Android Modal 窗口尚未拿到焦点时提前聚焦导致光标闪烁但键盘不弹），
 * 改为等 Modal 交互/动画就绪后再调用 focus()，确保稳定弹出软键盘。
 */
export function AutoFocusTextInput({
  focusWhen = true,
  ...rest
}: AutoFocusTextInputProps) {
  const ref = useRef<React.ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    if (!focusWhen || Platform.OS === 'web') return;
    const timer = setTimeout(() => {
      ref.current?.focus();
    }, 300);
    return () => clearTimeout(timer);
  }, [focusWhen]);

  return (
    <TextInput
      ref={ref}
      autoFocus={Platform.OS === 'web' ? focusWhen : false}
      {...rest}
    />
  );
}
