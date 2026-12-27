import React, { useEffect, useState } from 'react';
import { Animated, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants/theme';

const USE_NATIVE_DRIVER = Platform.OS !== 'web';

export interface ConfirmDialogProps {
  visible: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel = '确认',
  cancelLabel = '取消',
  destructive = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <Pressable style={styles.backdrop} onPress={onCancel}>
        <Pressable style={styles.card} onPress={(e) => e.stopPropagation()}>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.message}>{message}</Text>
          <View style={styles.actions}>
            <Pressable style={[styles.btn, styles.cancelBtn]} onPress={onCancel}>
              <Text style={styles.cancelText}>{cancelLabel}</Text>
            </Pressable>
            <Pressable
              style={[styles.btn, destructive ? styles.dangerBtn : styles.primaryBtn]}
              onPress={onConfirm}
            >
              <Text style={styles.confirmText}>{confirmLabel}</Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

export function ToastBanner({
  message,
  type = 'info',
}: {
  message: string | null;
  type?: 'info' | 'error' | 'success';
}) {
  const [rendered, setRendered] = useState<{
    text: string;
    type: 'info' | 'error' | 'success';
  } | null>(message ? { text: message, type } : null);
  const [anim] = useState(() => new Animated.Value(message ? 1 : 0));

  // 新消息到来时在渲染期直接切换文案；渐出期间保留旧文案，卸载由动画结束回调触发
  if (message && (rendered?.text !== message || rendered?.type !== type)) {
    setRendered({ text: message, type });
  }

  useEffect(() => {
    if (message) {
      anim.stopAnimation();
      Animated.timing(anim, {
        toValue: 1,
        duration: 150,
        useNativeDriver: USE_NATIVE_DRIVER,
      }).start();
    } else if (rendered) {
      anim.stopAnimation();
      Animated.timing(anim, {
        toValue: 0,
        duration: 140,
        useNativeDriver: USE_NATIVE_DRIVER,
      }).start(({ finished }) => {
        if (finished) setRendered(null);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message, type]);

  if (!rendered) return null;

  const isError = rendered.type === 'error';
  const isSuccess = rendered.type === 'success';
  const bg = isError ? 'rgba(185, 28, 28, 0.78)' : 'rgba(24, 24, 27, 0.72)';
  const badgeColor = isError ? '#FCA5A5' : isSuccess ? '#4ADE80' : '#93C5FD';
  const icon = isError ? '!' : isSuccess ? '✓' : 'i';

  return (
    <View style={styles.toastOverlay} pointerEvents="none">
      <Animated.View
        style={[
          styles.toast,
          {
            backgroundColor: bg,
            opacity: anim,
            transform: [
              {
                translateY: anim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [8, 0],
                }),
              },
            ],
          },
        ]}
      >
        <View style={[styles.toastIconBadge, { borderColor: badgeColor }]}>
          <Text style={[styles.toastIconText, { color: badgeColor }]}>{icon}</Text>
        </View>
        <Text style={styles.toastText}>{rendered.text}</Text>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: COLORS.bgCard,
    borderRadius: 18,
    padding: 20,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginBottom: 8,
  },
  message: {
    fontSize: 14,
    lineHeight: 20,
    color: COLORS.textSecondary,
    marginBottom: 20,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
  },
  btn: {
    flex: 1,
    paddingVertical: 11,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtn: {
    backgroundColor: COLORS.primarySoft,
  },
  primaryBtn: {
    backgroundColor: COLORS.primary,
  },
  dangerBtn: {
    backgroundColor: COLORS.danger,
  },
  cancelText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  confirmText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textInverse,
  },
  toastOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingHorizontal: 28,
    paddingBottom: 92,
    zIndex: 9999,
    elevation: 9999,
  },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: '90%',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 14,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 10,
    elevation: 6,
  },
  toastIconBadge: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  toastIconText: {
    fontSize: 11,
    fontWeight: '800',
    lineHeight: 13,
  },
  toastText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    color: COLORS.textInverse,
    flexShrink: 1,
  },
});
