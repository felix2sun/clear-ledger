import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Keyboard,
  LayoutChangeEvent,
  Platform,
  TextInput,
  TextInputProps,
} from 'react-native';

/**
 * 自适应 Modal 键盘避让 Hook：
 * - 在 Expo Go / 某些安卓机型上，系统会自动压缩 Modal 窗口高度（adjustResize），此时测得容器已缩小，
 *   计算出的额外 paddingBottom 为 0，避免双重顶起；
 * - 在独立打包的 Android 15+ APK（edge-to-edge）或 iOS 上，Modal 窗口不会自动缩小，
 *   此时自动补齐 keyboardHeight 的 paddingBottom，把底部弹框精准顶到键盘上方。
 */
export function useModalKeyboardPadding(active: boolean = true): {
  paddingBottom: number;
  onLayout: (e: LayoutChangeEvent) => void;
} {
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);
  const [maxHeight, setMaxHeight] = useState(0);
  // active 切换时监听器已卸载，可能错过 keyboardDidHide；在渲染期对比上一次的 active 复位，
  // 避免下次打开弹窗时被残留的键盘高度顶起
  const [prevActive, setPrevActive] = useState(active);
  if (prevActive !== active) {
    setPrevActive(active);
    setKeyboardHeight(0);
  }

  useEffect(() => {
    if (!active || Platform.OS === 'web') return;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    const showSub = Keyboard.addListener(showEvent, (e) => {
      setKeyboardHeight(e.endCoordinates?.height ?? 0);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
    });

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [active]);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    if (h <= 0) return;
    setContainerHeight(h);
    setMaxHeight((prev) => Math.max(prev, h));
  }, []);

  let paddingBottom = 0;
  if (keyboardHeight > 0) {
    if (Platform.OS === 'ios') {
      paddingBottom = keyboardHeight;
    } else if (maxHeight > 0 && containerHeight > 0) {
      const shrunk = Math.max(0, maxHeight - containerHeight);
      paddingBottom = Math.max(0, keyboardHeight - shrunk);
    } else {
      paddingBottom = keyboardHeight;
    }
  }

  return { paddingBottom, onLayout };
}

export interface AutoFocusTextInputProps extends TextInputProps {
  /** 仅在为 true 时自动聚焦并弹出键盘（适用于 Modal 场景） */
  focusWhen?: boolean;
}

/**
 * 弹窗专用自动聚焦输入框：
 * 原生端不直接用 autoFocus（避免 Android Modal 窗口尚未拿到焦点时提前聚焦导致光标闪烁但键盘不弹），
 * 改为等 Modal 窗口就绪后再调用 focus()，确保稳定弹出软键盘。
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
