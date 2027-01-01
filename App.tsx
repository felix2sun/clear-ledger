import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  Easing,
  Image,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ToastBanner } from './src/components/ConfirmDialog';
import { BatchOcrReviewModal } from './src/components/BatchOcrReviewModal';
import { BudgetSetupModal } from './src/components/BudgetSetupModal';
import { LedgerSwitcherModal } from './src/components/LedgerSwitcherModal';
import { RecordTransactionModal } from './src/components/RecordTransactionModal';
import { ReimbursementModal } from './src/components/ReimbursementModal';
import { COLORS } from './src/constants/theme';
import { canUserEditTransaction } from './src/engine/ledgerAccess';
import {
  pickAndRecognizeScreenshots,
  PickAndRecognizeResult,
  recognizeSharedImages,
} from './src/ocr/ocrService';
import { ParsedReceiptDraft } from './src/ocr/receiptParser';
import {
  addShareIntentListener,
  clearSharedImages,
  getInitialSharedImages,
  isShareIntentAvailable,
  SharedImage,
} from './modules/share-intent';
import { AccountTransactionsScreen } from './src/screens/AccountTransactionsScreen';
import { AssetsScreen } from './src/screens/AssetsScreen';
import { ManageScreen, ManageSectionKey } from './src/screens/ManageScreen';
import { ReportsScreen } from './src/screens/ReportsScreen';
import { TransactionsScreen } from './src/screens/TransactionsScreen';
import { ledgerActions, useLedgerStore } from './src/store/ledgerStore';
import { ALL_LEDGERS_VIEW_ID, DEFAULT_LEDGER_ID, Transaction } from './src/types/ledger';

type MainTab = 'transactions' | 'reports' | 'assets' | 'manage';

const USE_NATIVE_DRIVER = Platform.OS !== 'web';
const SPLASH_LOGO = require('./assets/splash-icon.png');

const MemoTransactionsScreen = React.memo(TransactionsScreen);
const MemoReportsScreen = React.memo(ReportsScreen);
const MemoAssetsScreen = React.memo(AssetsScreen);
const MemoManageScreen = React.memo(ManageScreen);

/**
 * 后台隐藏 Tab 冻结最新 snapshot：
 * 记账/改单时仅当前可见页重算，避免隐藏页（如统计报表）同步做全量统计；
 * 切回该 Tab 时立刻同步最新 snapshot 做增量更新。
 */
function useActiveSnapshot<T>(value: T, isActive: boolean): T {
  // 激活时直接返回最新值并把「冻结值」同步为最新（渲染期按条件调整 state，React 会在提交前立即重渲染）；
  // 隐藏时返回最后一次激活时的冻结值，避免隐藏页跟着重算。
  const [frozen, setFrozen] = useState(value);
  if (isActive && frozen !== value) {
    setFrozen(value);
  }
  return isActive ? value : frozen;
}

interface DockTabItemProps {
  icon: string;
  label: string;
  active: boolean;
  onPress: () => void;
}

const DockTabItem = React.memo(function DockTabItem({
  icon,
  label,
  active,
  onPress,
}: DockTabItemProps) {
  const [scale] = useState(() => new Animated.Value(1));

  const handlePressIn = () => {
    Animated.spring(scale, {
      toValue: 0.88,
      speed: 40,
      bounciness: 0,
      useNativeDriver: USE_NATIVE_DRIVER,
    }).start();
  };

  const handlePressOut = () => {
    Animated.spring(scale, {
      toValue: 1,
      speed: 24,
      bounciness: 8,
      useNativeDriver: USE_NATIVE_DRIVER,
    }).start();
  };

  return (
    <Pressable
      style={({ pressed }) => [styles.tabItem, pressed && styles.tabItemPressed]}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      onPress={onPress}
    >
      <Animated.View style={[styles.tabItemInner, { transform: [{ scale }] }]}>
        <Text style={styles.tabIcon}>{icon}</Text>
        <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{label}</Text>
      </Animated.View>
    </Pressable>
  );
});

function MainAppContent() {
  const insets = useSafeAreaInsets();
  const { ready, snapshot, error, autoRecurringNotice, sync } = useLedgerStore();
  const currentUserId = sync.session?.userId ?? null;
  const [activeTab, setActiveTab] = useState<MainTab>('transactions');
  const [mountedTabs, setMountedTabs] = useState<Record<MainTab, boolean>>({
    transactions: true,
    reports: false,
    assets: false,
    manage: false,
  });
  const [viewingAccountId, setViewingAccountId] = useState<string | null>(null);

  // 全局弹层控制：记一笔 / 编辑账单 / 待报销核销 / 截图识别 / 账本切换 / 预算配置
  const [showRecordModal, setShowRecordModal] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [recordDate, setRecordDate] = useState<number | null>(null);
  const [prefillDraft, setPrefillDraft] = useState<ParsedReceiptDraft | null>(null);
  const [showReimburseModal, setShowReimburseModal] = useState(false);
  const [showLedgerSwitcher, setShowLedgerSwitcher] = useState(false);
  const [showBudgetSetup, setShowBudgetSetup] = useState(false);

  const [showBatchOcrModal, setShowBatchOcrModal] = useState(false);
  const [batchDrafts, setBatchDrafts] = useState<ParsedReceiptDraft[]>([]);
  const [showOcrSetupGuide, setShowOcrSetupGuide] = useState(false);
  const [ocrRecognizingText, setOcrRecognizingText] = useState<string | null>(null);
  const ocrAbortRef = useRef<AbortController | null>(null);
  const sharedInboxUrisRef = useRef<string[]>([]);
  const [manageInitialSection, setManageInitialSection] = useState<ManageSectionKey | undefined>(
    undefined
  );

  const [jumpFilterAccountId, setJumpFilterAccountId] = useState<string | null>(null);
  const [globalToast, setGlobalToast] = useState<string | null>(null);
  const [globalToastType, setGlobalToastType] = useState<'success' | 'error' | 'info'>('success');

  const triggerGlobalToast = useCallback(
    (msg: string, type: 'success' | 'error' | 'info' = 'success') => {
      setGlobalToastType(type);
      setGlobalToast(msg);
      setTimeout(() => setGlobalToast(null), 2600);
    },
    []
  );

  // 无缝开屏过渡动画：与原生冷启动白底+居中图标一致，数据就绪后轻微缩放并平滑淡出
  const [splashDone, setSplashDone] = useState(false);
  const [splashOpacity] = useState(() => new Animated.Value(1));
  const [splashScale] = useState(() => new Animated.Value(1));

  useEffect(() => {
    if (!ready || splashDone) return;
    Animated.parallel([
      Animated.timing(splashOpacity, {
        toValue: 0,
        duration: 260,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: USE_NATIVE_DRIVER,
      }),
      Animated.timing(splashScale, {
        toValue: 1.06,
        duration: 260,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: USE_NATIVE_DRIVER,
      }),
    ]).start(({ finished }) => {
      if (finished) setSplashDone(true);
    });
  }, [ready, splashDone, splashOpacity, splashScale]);

  useEffect(() => {
    void ledgerActions.initialize();
  }, []);

  // 首屏就绪后在后台错峰预热其余 3 个 Tab，确保首次点击也能瞬切无停顿
  useEffect(() => {
    if (!ready) return;
    const t1 = setTimeout(
      () => setMountedTabs((prev) => (prev.assets ? prev : { ...prev, assets: true })),
      260
    );
    const t2 = setTimeout(
      () => setMountedTabs((prev) => (prev.reports ? prev : { ...prev, reports: true })),
      560
    );
    const t3 = setTimeout(
      () => setMountedTabs((prev) => (prev.manage ? prev : { ...prev, manage: true })),
      860
    );
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
    };
  }, [ready]);

  const switchTab = useCallback((nextTab: MainTab) => {
    setViewingAccountId(null);
    setMountedTabs((prev) => (prev[nextTab] ? prev : { ...prev, [nextTab]: true }));
    setActiveTab(nextTab);
  }, []);

  const handleClearExternalFilterAccount = useCallback(() => {
    setJumpFilterAccountId(null);
  }, []);

  const handleOpenNewRecord = useCallback((ts?: number) => {
    setRecordDate(ts ?? null);
    setEditingTx(null);
    setPrefillDraft(null);
    setShowRecordModal(true);
  }, []);

  const handleEditTransaction = useCallback(
    (tx: Transaction) => {
      // 共享账本中他人记的流水：只读成员 / 普通成员只能查看，不打开编辑弹窗
      if (!canUserEditTransaction(snapshot, tx, currentUserId)) {
        triggerGlobalToast('该账单由其他成员记录，你只能查看', 'info');
        return;
      }
      setEditingTx(tx);
      setPrefillDraft(null);
      setShowRecordModal(true);
    },
    [snapshot, currentUserId, triggerGlobalToast]
  );

  const handleOpenBudgetSetup = useCallback(() => {
    setShowBudgetSetup(true);
  }, []);

  const handleViewAccountTransactions = useCallback((accId: string) => {
    setViewingAccountId(accId);
  }, []);

  const handleOpenReimbursementModal = useCallback(() => {
    setShowReimburseModal(true);
  }, []);

  const handleSelectTransactionsTab = useCallback(() => switchTab('transactions'), [switchTab]);
  const handleSelectReportsTab = useCallback(() => switchTab('reports'), [switchTab]);
  const handleSelectAssetsTab = useCallback(() => switchTab('assets'), [switchTab]);
  const handleSelectManageTab = useCallback(() => switchTab('manage'), [switchTab]);

  const transactionsSnapshot = useActiveSnapshot(snapshot, activeTab === 'transactions');
  const reportsSnapshot = useActiveSnapshot(snapshot, activeTab === 'reports');
  const assetsSnapshot = useActiveSnapshot(snapshot, activeTab === 'assets');
  const manageSnapshot = useActiveSnapshot(snapshot, activeTab === 'manage');

  // 周期账单补齐提示：直接由 store 状态驱动 Toast 渲染，到时后清理（不在 effect 里同步 setState）
  useEffect(() => {
    if (!autoRecurringNotice) return;
    const timer = setTimeout(() => ledgerActions.clearAutoRecurringNotice(), 2600);
    return () => clearTimeout(timer);
  }, [autoRecurringNotice]);

  const handleCancelScreenshotOcr = () => {
    ocrAbortRef.current?.abort();
    ocrAbortRef.current = null;
    setOcrRecognizingText(null);
    triggerGlobalToast('已中断识图', 'info');
  };

  const cleanupSharedInbox = () => {
    if (sharedInboxUrisRef.current.length > 0) {
      const urisToClear = sharedInboxUrisRef.current;
      sharedInboxUrisRef.current = [];
      void clearSharedImages(urisToClear);
    }
  };

  const handleLaunchScreenshotOcr = async () => {
    ocrAbortRef.current?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    ocrAbortRef.current = controller;

    try {
      const res = await pickAndRecognizeScreenshots(
        snapshot,
        (done, total) => {
          if (controller?.signal.aborted) return;
          if (total > 0) {
            setOcrRecognizingText(`正在识别截图 (${Math.min(done + 1, total)}/${total})...`);
          }
        },
        controller?.signal
      );

      if (ocrAbortRef.current === controller) {
        ocrAbortRef.current = null;
        setOcrRecognizingText(null);
      }

      if (res.canceled || controller?.signal.aborted) {
        return;
      }
      applyOcrResult(res);
    } catch (err: any) {
      if (ocrAbortRef.current === controller) {
        ocrAbortRef.current = null;
        setOcrRecognizingText(null);
      }
      if (!controller?.signal.aborted) {
        triggerGlobalToast(err?.message || '截图识别出错', 'error');
      }
    }
  };

  /** 其他 App 分享截图到简账：跳过相册选图，直接走同一条识别流水线 */
  const handleSharedImages = async (images: SharedImage[]) => {
    ocrAbortRef.current?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    ocrAbortRef.current = controller;
    const uris = images.map((image) => image.uri);

    cleanupSharedInbox();

    try {
      const res = await recognizeSharedImages(
        images,
        snapshot,
        (done, total) => {
          if (controller?.signal.aborted) return;
          if (total > 0) {
            setOcrRecognizingText(`正在识别分享的截图 (${Math.min(done + 1, total)}/${total})...`);
          }
        },
        controller?.signal
      );

      if (ocrAbortRef.current === controller) {
        ocrAbortRef.current = null;
        setOcrRecognizingText(null);
      }

      if (res.canceled || controller?.signal.aborted) {
        void clearSharedImages(uris);
        return;
      }

      // 识别结果弹窗里的缩略图要引用这些文件，保留到弹窗关闭时统一清理；否则立即清理
      if (res.needsSetupGuide || res.drafts.length > 0) {
        sharedInboxUrisRef.current = uris;
      } else {
        void clearSharedImages(uris);
      }
      applyOcrResult(res);
    } catch (err: any) {
      if (ocrAbortRef.current === controller) {
        ocrAbortRef.current = null;
        setOcrRecognizingText(null);
      }
      void clearSharedImages(uris);
      if (!controller?.signal.aborted) {
        triggerGlobalToast(err?.message || '分享的截图识别出错', 'error');
      }
    }
  };

  const applyOcrResult = (res: PickAndRecognizeResult) => {
    if (res.needsSetupGuide) {
      setShowRecordModal(false);
      setBatchDrafts([]);
      setShowOcrSetupGuide(true);
      setShowBatchOcrModal(true);
      return;
    }

    if (res.drafts.length === 1) {
      setShowBatchOcrModal(false);
      setShowOcrSetupGuide(false);
      setEditingTx(null);
      setPrefillDraft(res.drafts[0]!);
      setShowRecordModal(true);
      if (res.errors.length > 0) {
        triggerGlobalToast(
          `已识别 1 张，另有 ${res.errors.length} 张失败：${res.errors[0]}`,
          'error'
        );
      }
      return;
    }

    if (res.drafts.length > 1) {
      setShowRecordModal(false);
      setShowOcrSetupGuide(false);
      setBatchDrafts(res.drafts);
      setShowBatchOcrModal(true);
      if (res.errors.length > 0) {
        triggerGlobalToast(
          `成功识别 ${res.drafts.length} 张，${res.errors.length} 张失败：${res.errors[0]}`,
          'error'
        );
      }
      return;
    }

    if (res.errors.length > 0) {
      triggerGlobalToast(res.errors[0]!, 'error');
    } else {
      triggerGlobalToast('未在截图中识别到账单金额', 'info');
    }
  };

  const sharedImagesHandlerRef = useRef(handleSharedImages);
  useEffect(() => {
    sharedImagesHandlerRef.current = handleSharedImages;
  });

  // 识图结果弹窗关闭后及时清理沙箱里的分享图片
  useEffect(() => {
    if (!showRecordModal && !showBatchOcrModal && ocrRecognizingText === null) {
      cleanupSharedInbox();
    }
  }, [showRecordModal, showBatchOcrModal, ocrRecognizingText]);

  // 系统分享：热启动/回前台走事件，冷启动与切回前台时兜底拉取一次暂存的分享图片
  useEffect(() => {
    if (!ready || !isShareIntentAvailable()) return;
    const drainPendingSharedImages = () => {
      void getInitialSharedImages().then((images) => {
        if (images.length > 0) {
          void sharedImagesHandlerRef.current(images);
        }
      });
    };

    const unsubscribe = addShareIntentListener((images) => {
      void sharedImagesHandlerRef.current(images);
    });
    drainPendingSharedImages();

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        drainPendingSharedImages();
      }
    });

    return () => {
      unsubscribe();
      appStateSub.remove();
    };
  }, [ready]);

  const splashOverlay = !splashDone ? (
    <Animated.View
      pointerEvents={ready ? 'none' : 'auto'}
      style={[styles.splashOverlay, { opacity: splashOpacity }]}
    >
      <Animated.View style={[styles.splashCenter, { transform: [{ scale: splashScale }] }]}>
        <Image source={SPLASH_LOGO} style={styles.splashLogo} resizeMode="contain" />
      </Animated.View>
    </Animated.View>
  ) : null;

  if (!ready) {
    return (
      <View style={styles.splashRoot}>
        <StatusBar style="dark" />
        {splashOverlay}
      </View>
    );
  }

  const activeLedgerId = snapshot.activeLedgerId ?? DEFAULT_LEDGER_ID;
  const currentLedgerBook =
    activeLedgerId === ALL_LEDGERS_VIEW_ID
      ? null
      : (snapshot.ledgers ?? []).find((l) => l.id === activeLedgerId) ?? null;

  const ledgerSwitcherLabel =
    activeLedgerId === ALL_LEDGERS_VIEW_ID
      ? '🌐 全部账本'
      : currentLedgerBook
        ? `${currentLedgerBook.icon} ${currentLedgerBook.name}`
        : '📒 日常账本';

  return (
    <SafeAreaView style={styles.safeRoot} edges={['top', 'left', 'right']}>
      <StatusBar style="dark" />
      <View style={styles.phoneFrame}>
        {/* 顶部标题栏：左侧为多账本快速切换胶囊，右侧为识图与记一笔 */}
        <View style={styles.header}>
          <Pressable
            style={({ pressed }) => [
              styles.ledgerSwitcherBtn,
              pressed && { opacity: 0.78 },
            ]}
            onPress={() => setShowLedgerSwitcher(true)}
          >
            <Text style={styles.ledgerSwitcherText} numberOfLines={1}>
              {ledgerSwitcherLabel}
            </Text>
            <Text style={styles.ledgerCaret}>▾</Text>
          </Pressable>
          <View style={styles.headerRightGroup}>
            <Pressable
              style={({ pressed }) => [
                styles.quickOcrHeaderBtn,
                pressed && { opacity: 0.78 },
              ]}
              onPress={handleLaunchScreenshotOcr}
            >
              <Text style={styles.quickOcrHeaderText} numberOfLines={1}>
                📷 识图
              </Text>
            </Pressable>

            <Pressable
              style={({ pressed }) => [
                styles.quickRecordHeaderBtn,
                pressed && { opacity: 0.78 },
              ]}
              onPress={() => {
                setRecordDate(null);
                setEditingTx(null);
                setPrefillDraft(null);
                setShowRecordModal(true);
              }}
            >
              <Text style={styles.quickRecordPlus}>+</Text>
              <Text style={styles.quickRecordHeaderText} numberOfLines={1}>
                记一笔
              </Text>
            </Pressable>
          </View>
        </View>

        {error && <ToastBanner message={error} type="error" />}
        {globalToast && <ToastBanner message={globalToast} type={globalToastType} />}
        {!globalToast && autoRecurringNotice && (
          <ToastBanner message={autoRecurringNotice} type="info" />
        )}

        {/* 主页面切换区：常驻保活 + 隐藏切换，避免每次切 Tab 重建整棵视图树造成停顿 */}
        <View style={styles.body}>
          {mountedTabs.transactions && (
            <View
              style={[
                styles.tabPane,
                activeTab !== 'transactions' && styles.tabPaneHidden,
              ]}
            >
              <MemoTransactionsScreen
                snapshot={transactionsSnapshot}
                externalFilterAccountId={jumpFilterAccountId}
                onClearExternalFilterAccount={handleClearExternalFilterAccount}
                onOpenNewRecord={handleOpenNewRecord}
                onEditTransaction={handleEditTransaction}
                onOpenBudgetSetup={handleOpenBudgetSetup}
              />
            </View>
          )}

          {mountedTabs.reports && (
            <View
              style={[
                styles.tabPane,
                activeTab !== 'reports' && styles.tabPaneHidden,
              ]}
            >
              <MemoReportsScreen
                snapshot={reportsSnapshot}
                onEditTransaction={handleEditTransaction}
                onOpenBudgetSetup={handleOpenBudgetSetup}
              />
            </View>
          )}

          {mountedTabs.assets && (
            <View
              style={[
                styles.tabPane,
                activeTab !== 'assets' && styles.tabPaneHidden,
              ]}
            >
              {viewingAccountId ? (
                <AccountTransactionsScreen
                  snapshot={assetsSnapshot}
                  accountId={viewingAccountId}
                  onBack={() => setViewingAccountId(null)}
                  onEditTransaction={handleEditTransaction}
                />
              ) : (
                <MemoAssetsScreen
                  snapshot={assetsSnapshot}
                  onViewAccountTransactions={handleViewAccountTransactions}
                  onOpenReimbursementModal={handleOpenReimbursementModal}
                />
              )}
            </View>
          )}

          {mountedTabs.manage && (
            <View
              style={[
                styles.tabPane,
                activeTab !== 'manage' && styles.tabPaneHidden,
              ]}
            >
              <MemoManageScreen snapshot={manageSnapshot} initialSection={manageInitialSection} />
            </View>
          )}
        </View>

        {/* 底部导航栏（含醒目中间“+ 记一笔”主按钮，动态适配系统底部安全区避免与导航条重叠） */}
        <View
          style={[
            styles.tabBar,
            {
              paddingBottom:
                Platform.OS === 'web'
                  ? 8
                  : Math.max(insets.bottom, 12) + 6,
            },
          ]}
        >
          <DockTabItem
            icon="📒"
            label="明细"
            active={activeTab === 'transactions'}
            onPress={handleSelectTransactionsTab}
          />

          <DockTabItem
            icon="📊"
            label="统计"
            active={activeTab === 'reports'}
            onPress={handleSelectReportsTab}
          />

          <Pressable
            style={({ pressed }) => [
              styles.fabButton,
              pressed && styles.fabButtonPressed,
            ]}
            onPress={() => {
              setRecordDate(null);
              setEditingTx(null);
              setPrefillDraft(null);
              setShowRecordModal(true);
            }}
          >
            <Text style={styles.fabPlus}>+</Text>
            <Text style={styles.fabLabel}>记一笔</Text>
          </Pressable>

          <DockTabItem
            icon="💼"
            label="资产"
            active={activeTab === 'assets'}
            onPress={handleSelectAssetsTab}
          />

          <DockTabItem
            icon="⚙️"
            label="管理"
            active={activeTab === 'manage'}
            onPress={handleSelectManageTab}
          />
        </View>

        {/* 记一笔 / 编辑账单全局弹窗 */}
        <RecordTransactionModal
          visible={showRecordModal}
          snapshot={snapshot}
          editingTransaction={editingTx}
          prefillDraft={prefillDraft}
          initialOccurredAt={recordDate}
          initialAccountId={activeTab === 'assets' ? viewingAccountId : null}
          onTriggerOcr={handleLaunchScreenshotOcr}
          onClose={() => {
            setShowRecordModal(false);
            setEditingTx(null);
            setPrefillDraft(null);
            setRecordDate(null);
          }}
          onSaved={(msg) => triggerGlobalToast(msg)}
        />

        {/* 多张截图批量识图确认 / 引导弹窗 */}
        <BatchOcrReviewModal
          visible={showBatchOcrModal}
          snapshot={snapshot}
          initialDrafts={batchDrafts}
          showSetupGuide={showOcrSetupGuide}
          onClose={() => setShowBatchOcrModal(false)}
          onJumpToOcrSettings={() => {
            setManageInitialSection('ocr');
            switchTab('manage');
          }}
          onSingleDraftReady={(draft) => {
            setEditingTx(null);
            setPrefillDraft(draft);
            setShowRecordModal(true);
          }}
          onBatchCommitted={(msg) => triggerGlobalToast(msg, 'success')}
        />

        {/* 待报销管理与批量核销弹窗 */}
        <ReimbursementModal
          visible={showReimburseModal}
          snapshot={snapshot}
          onClose={() => setShowReimburseModal(false)}
          onSettled={(msg) => triggerGlobalToast(msg)}
        />

        {/* 多账本切换与管理抽屉 */}
        <LedgerSwitcherModal
          visible={showLedgerSwitcher}
          snapshot={snapshot}
          onClose={() => setShowLedgerSwitcher(false)}
          onSwitched={(msg) => triggerGlobalToast(msg, 'info')}
        />

        {/* 识图进行中居中小型弹框（支持点击关闭按钮中断识图） */}
        <Modal
          visible={ocrRecognizingText !== null}
          transparent
          animationType="fade"
          onRequestClose={handleCancelScreenshotOcr}
        >
          <View style={styles.ocrProgressBackdrop}>
            <View style={styles.ocrProgressCard}>
              <Pressable
                style={({ pressed }) => [
                  styles.ocrProgressCloseBtn,
                  pressed && { opacity: 0.65 },
                ]}
                hitSlop={10}
                onPress={handleCancelScreenshotOcr}
              >
                <Text style={styles.ocrProgressCloseText}>✕</Text>
              </Pressable>

              <ActivityIndicator size="large" color={COLORS.accent} />
              <Text style={styles.ocrProgressTitle}>正在识别图片</Text>
              <Text style={styles.ocrProgressSub}>{ocrRecognizingText}</Text>

              <Pressable
                style={({ pressed }) => [
                  styles.ocrProgressCancelBtn,
                  pressed && { opacity: 0.78 },
                ]}
                onPress={handleCancelScreenshotOcr}
              >
                <Text style={styles.ocrProgressCancelText}>取消识图</Text>
              </Pressable>
            </View>
          </View>
        </Modal>

        {/* 月度总预算与分类预算配置弹窗 */}
        <BudgetSetupModal
          visible={showBudgetSetup}
          snapshot={snapshot}
          onClose={() => setShowBudgetSetup(false)}
          onSaved={(msg) => triggerGlobalToast(msg, 'success')}
        />
      </View>
      {splashOverlay}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <MainAppContent />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeRoot: {
    flex: 1,
    backgroundColor: Platform.OS === 'web' ? '#E5E7EB' : COLORS.bgCanvas,
    alignItems: 'center',
  },
  phoneFrame: {
    flex: 1,
    width: '100%',
    maxWidth: Platform.OS === 'web' ? 480 : undefined,
    backgroundColor: COLORS.bgCanvas,
    overflow: 'hidden',
  },
  splashRoot: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },
  splashOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10000,
    elevation: 10000,
  },
  splashCenter: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  splashLogo: {
    width: 144,
    height: 144,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 12,
    paddingRight: 12,
    paddingVertical: 6,
    backgroundColor: COLORS.bgCard,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
    gap: 12,
  },
  ledgerSwitcherBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 10,
    gap: 4,
  },
  ledgerSwitcherText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '800',
    color: COLORS.textPrimary,
    flexShrink: 1,
  },
  ledgerCaret: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: '700',
  },
  headerRightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: 8,
  },
  quickOcrHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    backgroundColor: COLORS.accentSoft,
    paddingLeft: 11,
    paddingRight: 13,
    paddingVertical: 4,
    minWidth: 72,
    borderRadius: 12,
  },
  quickOcrHeaderText: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '600',
    color: COLORS.accent,
    paddingRight: 2,
  },
  quickRecordHeaderBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    backgroundColor: COLORS.primarySoft,
    paddingLeft: 13,
    paddingRight: 15,
    paddingVertical: 4,
    minWidth: 86,
    borderRadius: 12,
    gap: 3,
  },
  quickRecordPlus: {
    fontSize: 15,
    lineHeight: 18,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  quickRecordHeaderText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    color: COLORS.textPrimary,
    paddingRight: 2,
  },
  body: {
    flex: 1,
  },
  tabPane: {
    flex: 1,
  },
  tabPaneHidden: {
    display: 'none',
  },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    backgroundColor: COLORS.bgCard,
    paddingTop: 6,
    paddingBottom: 12,
    paddingHorizontal: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
    borderRadius: 12,
  },
  tabItemPressed: {
    backgroundColor: COLORS.primarySoft,
  },
  tabItemInner: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabIcon: {
    fontSize: 17,
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    marginTop: 0,
  },
  tabLabelActive: {
    color: COLORS.textPrimary,
    fontWeight: '800',
  },
  fabButton: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 14,
    paddingVertical: 5,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginHorizontal: 6,
  },
  fabButtonPressed: {
    opacity: 0.82,
    transform: [{ scale: 0.95 }],
  },
  fabPlus: {
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.textInverse,
    lineHeight: 20,
  },
  fabLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
    color: COLORS.textInverse,
    paddingRight: 2,
  },
  ocrProgressBackdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  ocrProgressCard: {
    width: 264,
    backgroundColor: COLORS.bgCard,
    borderRadius: 20,
    paddingHorizontal: 22,
    paddingTop: 28,
    paddingBottom: 18,
    alignItems: 'center',
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.16,
    shadowRadius: 20,
    elevation: 10,
  },
  ocrProgressCloseBtn: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: COLORS.bgMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  ocrProgressCloseText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  ocrProgressTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginTop: 4,
  },
  ocrProgressSub: {
    fontSize: 13,
    color: COLORS.textSecondary,
    textAlign: 'center',
  },
  ocrProgressCancelBtn: {
    marginTop: 8,
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: COLORS.primarySoft,
  },
  ocrProgressCancelText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
});
