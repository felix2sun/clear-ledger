import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  StyleProp,
  StyleSheet,
  View,
  ViewStyle,
} from 'react-native';
import { COLORS } from '../constants/theme';
import { useModalKeyboardPadding } from './AutoFocusTextInput';

const USE_NATIVE = Platform.OS !== 'web';

export interface QuickModalProps {
  visible: boolean;
  /** 安卓返回键 / 点击遮罩 */
  onRequestClose: () => void;
  /** 点击遮罩时的行为，默认等同 onRequestClose */
  onBackdropPress?: () => void;
  /** 'sheet' 从底部弹出；'center' 居中淡入缩放 */
  placement?: 'sheet' | 'center';
  /** true 时不创建原生 Modal，直接以绝对定位覆盖在父级上（用于已在 Modal 内部的二级弹层，打开零延迟） */
  inline?: boolean;
  openDuration?: number;
  closeDuration?: number;
  /** 与内容同层、全屏叠加的额外层（如二级弹层），不参与内容的位移动画 */
  overlay?: React.ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

/**
 * 轻量弹层：自绘遮罩淡入 + 内容短距离上滑，原生驱动，时长可控（默认 开 180ms / 关 140ms），
 * 替代 RN Modal 自带 ~300ms 的 slide/fade 动画，打开更跟手。
 */
export function QuickModal({
  visible,
  onRequestClose,
  onBackdropPress,
  placement = 'sheet',
  inline = false,
  openDuration = 180,
  closeDuration = 140,
  overlay,
  contentStyle,
  children,
}: QuickModalProps) {
  const [mounted, setMounted] = useState(visible);
  const progress = useRef(new Animated.Value(visible ? 1 : 0)).current;
  const kb = useModalKeyboardPadding(mounted && !inline);

  useEffect(() => {
    if (visible) {
      setMounted(true);
      progress.stopAnimation();
      Animated.timing(progress, {
        toValue: 1,
        duration: openDuration,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: USE_NATIVE,
      }).start();
    } else if (mounted) {
      progress.stopAnimation();
      Animated.timing(progress, {
        toValue: 0,
        duration: closeDuration,
        easing: Easing.in(Easing.quad),
        useNativeDriver: USE_NATIVE,
      }).start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  if (!mounted) return null;

  const contentAnimStyle =
    placement === 'sheet'
      ? {
          opacity: progress.interpolate({ inputRange: [0, 0.4, 1], outputRange: [0, 1, 1] }),
          transform: [
            { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [48, 0] }) },
          ],
        }
      : {
          opacity: progress,
          transform: [
            { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) },
          ],
        };

  const body = (
    <View
      onLayout={!inline ? kb.onLayout : undefined}
      style={[
        styles.root,
        placement === 'center' && styles.rootCenter,
        !inline && kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom },
      ]}
      pointerEvents={visible ? 'auto' : 'none'}
    >
      <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: progress }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onBackdropPress ?? onRequestClose} />
      </Animated.View>
      <Animated.View
        style={[placement === 'center' ? styles.centerWrap : styles.sheetWrap, contentStyle, contentAnimStyle]}
      >
        {children}
      </Animated.View>
      {overlay}
    </View>
  );

  if (inline) {
    return <View style={[StyleSheet.absoluteFill, styles.inlineLayer]}>{body}</View>;
  }

  return (
    <Modal visible transparent animationType="none" onRequestClose={onRequestClose}>
      {body}
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  rootCenter: {
    justifyContent: 'center',
  },
  backdrop: {
    backgroundColor: COLORS.bgOverlay,
  },
  sheetWrap: {
    width: '100%',
    maxHeight: '100%',
  },
  centerWrap: {
    alignSelf: 'stretch',
  },
  inlineLayer: {
    zIndex: 100,
    elevation: 100,
  },
});
