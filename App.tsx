import { StatusBar } from 'expo-status-bar';
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { ToastBanner } from './src/components/ConfirmDialog';
import { BatchOcrReviewModal } from './src/components/BatchOcrReviewModal';
import { BudgetSetupModal } from './src/components/BudgetSetupModal';
import { LedgerSwitcherModal } from './src/components/LedgerSwitcherModal';
import { RecordTransactionModal } from './src/components/RecordTransactionModal';
import { ReimbursementModal } from './src/components/ReimbursementModal';
import { COLORS } from './src/constants/theme';
import { pickAndRecognizeScreenshots } from './src/ocr/ocrService';
import { ParsedReceiptDraft } from './src/ocr/receiptParser';
import { AssetsScreen } from './src/screens/AssetsScreen';
import { ManageScreen, ManageSectionKey } from './src/screens/ManageScreen';
import { ReportsScreen } from './src/screens/ReportsScreen';
import { TransactionsScreen } from './src/screens/TransactionsScreen';
import { ledgerActions, useLedgerStore } from './src/store/ledgerStore';
import { ALL_LEDGERS_VIEW_ID, DEFAULT_LEDGER_ID, Transaction } from './src/types/ledger';

type MainTab = 'transactions' | 'reports' | 'assets' | 'manage';

function MainAppContent() {
  const { ready, snapshot, error, autoRecurringNotice } = useLedgerStore();
  const [activeTab, setActiveTab] = useState<MainTab>('transactions');

  // 全局弹层控制：记一笔 / 编辑账单 / 待报销核销 / 截图识别 / 账本切换 / 预算配置
  const [showRecordModal, setShowRecordModal] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [prefillDraft, setPrefillDraft] = useState<ParsedReceiptDraft | null>(null);
  const [showReimburseModal, setShowReimburseModal] = useState(false);
  const [showLedgerSwitcher, setShowLedgerSwitcher] = useState(false);
  const [showBudgetSetup, setShowBudgetSetup] = useState(false);

  const [showBatchOcrModal, setShowBatchOcrModal] = useState(false);
  const [batchDrafts, setBatchDrafts] = useState<ParsedReceiptDraft[]>([]);
  const [showOcrSetupGuide, setShowOcrSetupGuide] = useState(false);
  const [ocrRecognizingText, setOcrRecognizingText] = useState<string | null>(null);
  const [manageInitialSection, setManageInitialSection] = useState<ManageSectionKey | undefined>(
    undefined
  );

  const [jumpFilterAccountId, setJumpFilterAccountId] = useState<string | null>(null);
  const [globalToast, setGlobalToast] = useState<string | null>(null);
  const [globalToastType, setGlobalToastType] = useState<'success' | 'error' | 'info'>('success');

  useEffect(() => {
    void ledgerActions.initialize();
  }, []);

  useEffect(() => {
    if (autoRecurringNotice) {
      triggerGlobalToast(autoRecurringNotice, 'info');
      ledgerActions.clearAutoRecurringNotice();
    }
  }, [autoRecurringNotice]);

  const triggerGlobalToast = (
    msg: string,
    type: 'success' | 'error' | 'info' = 'success'
  ) => {
    setGlobalToastType(type);
    setGlobalToast(msg);
    setTimeout(() => setGlobalToast(null), 2600);
  };

  const handleLaunchScreenshotOcr = async () => {
    try {
      const res = await pickAndRecognizeScreenshots(snapshot, (done, total) => {
        if (total > 0) {
          setOcrRecognizingText(`正在识别截图 (${Math.min(done + 1, total)}/${total})...`);
        }
      });
      setOcrRecognizingText(null);

      if (res.canceled) {
        return;
      }

      if (res.needsSetupGuide) {
        setShowRecordModal(false);
        setBatchDrafts([]);
        setShowOcrSetupGuide(true);
        setShowBatchOcrModal(true);
        return;
      }

      if (res.drafts.length === 1) {
        setEditingTx(null);
        setPrefillDraft(res.drafts[0]!);
        setShowRecordModal(true);
        return;
      }

      if (res.drafts.length > 1) {
        setShowRecordModal(false);
        setShowOcrSetupGuide(false);
        setBatchDrafts(res.drafts);
        setShowBatchOcrModal(true);
        return;
      }

      if (res.errors.length > 0) {
        triggerGlobalToast(res.errors[0]!, 'error');
      }
    } catch (err: any) {
      setOcrRecognizingText(null);
      triggerGlobalToast(err?.message || '截图识别出错', 'error');
    }
  };

  if (!ready) {
    return (
      <View style={styles.loadingWrap}>
        <ActivityIndicator size="large" color={COLORS.primary} />
        <Text style={styles.loadingText}>正在加载本地账本...</Text>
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

        {ocrRecognizingText && <ToastBanner message={ocrRecognizingText} type="info" />}
        {error && <ToastBanner message={error} type="error" />}
        {globalToast && <ToastBanner message={globalToast} type={globalToastType} />}

        {/* 主页面切换区 */}
        <View style={styles.body}>
          {activeTab === 'transactions' && (
            <TransactionsScreen
              snapshot={snapshot}
              externalFilterAccountId={jumpFilterAccountId}
              onClearExternalFilterAccount={() => setJumpFilterAccountId(null)}
              onOpenNewRecord={() => {
                setEditingTx(null);
                setPrefillDraft(null);
                setShowRecordModal(true);
              }}
              onEditTransaction={(tx) => {
                setEditingTx(tx);
                setPrefillDraft(null);
                setShowRecordModal(true);
              }}
              onOpenBudgetSetup={() => setShowBudgetSetup(true)}
            />
          )}

          {activeTab === 'reports' && (
            <ReportsScreen
              snapshot={snapshot}
              onEditTransaction={(tx) => {
                setEditingTx(tx);
                setPrefillDraft(null);
                setShowRecordModal(true);
              }}
              onOpenBudgetSetup={() => setShowBudgetSetup(true)}
            />
          )}

          {activeTab === 'assets' && (
            <AssetsScreen
              snapshot={snapshot}
              onViewAccountTransactions={(accId) => {
                setJumpFilterAccountId(accId);
                setActiveTab('transactions');
              }}
              onOpenReimbursementModal={() => setShowReimburseModal(true)}
            />
          )}

          {activeTab === 'manage' && (
            <ManageScreen snapshot={snapshot} initialSection={manageInitialSection} />
          )}
        </View>

        {/* 底部导航栏（含醒目中间“+ 记一笔”主按钮） */}
        <View style={styles.tabBar}>
          <Pressable
            style={styles.tabItem}
            onPress={() => setActiveTab('transactions')}
          >
            <Text style={styles.tabIcon}>📒</Text>
            <Text
              style={[
                styles.tabLabel,
                activeTab === 'transactions' && styles.tabLabelActive,
              ]}
            >
              明细
            </Text>
          </Pressable>

          <Pressable
            style={styles.tabItem}
            onPress={() => setActiveTab('reports')}
          >
            <Text style={styles.tabIcon}>📊</Text>
            <Text
              style={[
                styles.tabLabel,
                activeTab === 'reports' && styles.tabLabelActive,
              ]}
            >
              统计
            </Text>
          </Pressable>

          <Pressable
            style={styles.fabButton}
            onPress={() => {
              setEditingTx(null);
              setPrefillDraft(null);
              setShowRecordModal(true);
            }}
          >
            <Text style={styles.fabPlus}>+</Text>
            <Text style={styles.fabLabel}>记一笔</Text>
          </Pressable>

          <Pressable
            style={styles.tabItem}
            onPress={() => setActiveTab('assets')}
          >
            <Text style={styles.tabIcon}>💼</Text>
            <Text
              style={[styles.tabLabel, activeTab === 'assets' && styles.tabLabelActive]}
            >
              资产
            </Text>
          </Pressable>

          <Pressable
            style={styles.tabItem}
            onPress={() => setActiveTab('manage')}
          >
            <Text style={styles.tabIcon}>⚙️</Text>
            <Text
              style={[styles.tabLabel, activeTab === 'manage' && styles.tabLabelActive]}
            >
              管理
            </Text>
          </Pressable>
        </View>

        {/* 记一笔 / 编辑账单全局弹窗 */}
        <RecordTransactionModal
          visible={showRecordModal}
          snapshot={snapshot}
          editingTransaction={editingTx}
          prefillDraft={prefillDraft}
          onTriggerOcr={handleLaunchScreenshotOcr}
          onClose={() => {
            setShowRecordModal(false);
            setEditingTx(null);
            setPrefillDraft(null);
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
            setActiveTab('manage');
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

        {/* 月度总预算与分类预算配置弹窗 */}
        <BudgetSetupModal
          visible={showBudgetSetup}
          snapshot={snapshot}
          onClose={() => setShowBudgetSetup(false)}
          onSaved={(msg) => triggerGlobalToast(msg, 'success')}
        />
      </View>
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
  loadingWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.bgCanvas,
    gap: 12,
  },
  loadingText: {
    fontSize: 14,
    color: COLORS.textSecondary,
    fontWeight: '500',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 18,
    paddingRight: 18,
    paddingVertical: 12,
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
    paddingVertical: 7,
    borderRadius: 12,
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
    paddingVertical: 7,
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
    paddingVertical: 7,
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
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    backgroundColor: COLORS.bgCard,
    paddingTop: 8,
    paddingBottom: Platform.OS === 'ios' ? 22 : 12,
    paddingHorizontal: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 2,
  },
  tabIcon: {
    fontSize: 19,
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textMuted,
    marginTop: 2,
  },
  tabLabelActive: {
    color: COLORS.textPrimary,
    fontWeight: '800',
  },
  fabButton: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginHorizontal: 6,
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
});
