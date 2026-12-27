import React, { useEffect, useState } from 'react';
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
 * 轻量弹层：
 * - 非 inline 模式直接使用原生 Modal 的 `animationType="fade"`，由系统窗口层统一做渐入渐出，
 *   与全局其他弹框完全一致，避免 Android 弹窗窗口刚挂载时自定义透明度动画产生首帧跳动。
 * - inline 模式（已在 Modal 内部的二级弹层）使用原生驱动的纯 opacity 渐入渐出。
 */
export function QuickModal({
  visible,
  onRequestClose,
  onBackdropPress,
  placement = 'sheet',
  inline = false,
  openDuration = 160,
  closeDuration = 130,
  overlay,
  contentStyle,
  children,
}: QuickModalProps) {
  const [mounted, setMounted] = useState(visible);
  const [progress] = useState(() => new Animated.Value(visible ? 1 : 0));
  const kb = useModalKeyboardPadding(visible && !inline);

  // 打开时在渲染期直接挂载（渐出结束后的卸载仍由动画回调触发），effect 只负责驱动动画
  if (visible && !mounted) {
    setMounted(true);
  }

  useEffect(() => {
    if (!inline) return;
    if (visible) {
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
  }, [visible, inline]);

  if (inline) {
    if (!mounted) return null;
    return (
      <View style={[StyleSheet.absoluteFill, styles.inlineLayer]}>
        <View
          style={[styles.root, placement === 'center' && styles.rootCenter]}
          pointerEvents={visible ? 'auto' : 'none'}
        >
          <Animated.View style={[StyleSheet.absoluteFill, styles.backdrop, { opacity: progress }]}>
            <Pressable style={StyleSheet.absoluteFill} onPress={onBackdropPress ?? onRequestClose} />
          </Animated.View>
          <Animated.View
            style={[
              placement === 'center' ? styles.centerWrap : styles.sheetWrap,
              contentStyle,
              { opacity: progress },
            ]}
          >
            {children}
          </Animated.View>
          {overlay}
        </View>
      </View>
    );
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onRequestClose}>
      <View
        onLayout={kb.onLayout}
        style={[
          styles.root,
          placement === 'center' && styles.rootCenter,
          kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom },
        ]}
      >
        <View style={[StyleSheet.absoluteFill, styles.backdrop]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onBackdropPress ?? onRequestClose} />
        </View>
        <View style={[placement === 'center' ? styles.centerWrap : styles.sheetWrap, contentStyle]}>
          {children}
        </View>
        {overlay}
      </View>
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
