import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { COLORS } from '../constants/theme';
import { getCategoryDisplayPath } from '../engine/ledgerEngine';
import { ParsedReceiptDraft, parseReceiptOcrToDraft } from '../ocr/receiptParser';
import { ledgerActions } from '../store/ledgerStore';
import { LedgerSnapshot } from '../types/ledger';
import { formatDateTimePill } from '../utils/date';
import { centsToPlainInput, formatCents, yuanToCents } from '../utils/money';
import { ToastBanner } from './ConfirmDialog';
import { DateTimePickerModal } from './DateTimePickerModal';

export interface BatchOcrReviewModalProps {
  visible: boolean;
  snapshot: LedgerSnapshot;
  initialDrafts: ParsedReceiptDraft[];
  showSetupGuide?: boolean;
  onClose: () => void;
  onJumpToOcrSettings: () => void;
  onSingleDraftReady: (draft: ParsedReceiptDraft) => void;
  onBatchCommitted: (message: string) => void;
}

const PLATFORM_LABELS: Record<ParsedReceiptDraft['platform'], string> = {
  wechat: '微信支付',
  alipay: '支付宝',
  bank: '银行 / 云闪付',
  unknown: '支付截图',
};

const SAMPLE_RECEIPT_TEXT = `瑞幸咖啡
-28.50
当前状态 支付成功
商品 生椰拿铁大杯
支付时间 2026年12月25日 14:20:00
支付方式 招商银行信用卡(8888)`;

export function BatchOcrReviewModal({
  visible,
  snapshot,
  initialDrafts,
  showSetupGuide = false,
  onClose,
  onJumpToOcrSettings,
  onSingleDraftReady,
  onBatchCommitted,
}: BatchOcrReviewModalProps) {
  const [drafts, setDrafts] = useState<ParsedReceiptDraft[]>([]);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [expandedEditId, setExpandedEditId] = useState<string | null>(null);
  const [editingTimeDraftId, setEditingTimeDraftId] = useState<string | null>(null);
  const [accountPickerState, setAccountPickerState] = useState<{
    draftId: string;
    field: 'accountId' | 'toAccountId';
  } | null>(null);

  // 引导模式下的文本粘贴快速解析体验
  const [pasteText, setPasteText] = useState('');
  const [toast, setToast] = useState<{ text: string; type: 'info' | 'error' | 'success' } | null>(
    null
  );
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = (text: string, type: 'info' | 'error' | 'success' = 'info') => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToast({ text, type });
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 2500);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // 打开弹窗 / 草稿变化时在渲染期重置为初始草稿（不经过 effect，首帧即为重置后的状态）
  const [appliedInput, setAppliedInput] = useState<{
    visible: boolean;
    initialDrafts: ParsedReceiptDraft[];
  } | null>(null);
  if (
    !appliedInput ||
    appliedInput.visible !== visible ||
    appliedInput.initialDrafts !== initialDrafts
  ) {
    setAppliedInput({ visible, initialDrafts });
    if (visible) {
      setDrafts(initialDrafts);
      setCheckedIds(initialDrafts.filter((d) => d.amount > 0).map((d) => d.id));
      setExpandedEditId(initialDrafts.find((d) => d.amount <= 0)?.id ?? null);
      setEditingTimeDraftId(null);
      setAccountPickerState(null);
      setPasteText('');
      setToast(null);
    }
  }

  const activeAccounts = useMemo(
    () => snapshot.accounts.filter((a) => !a.isArchived),
    [snapshot.accounts]
  );

  const accountById = useMemo(() => {
    const map = new Map(snapshot.accounts.map((a) => [a.id, a]));
    return map;
  }, [snapshot.accounts]);

  const categoryIndex = useMemo(() => {
    // 先取出分类数组：依赖只跟随 snapshot.categories 的引用变化
    const categories = snapshot.categories;
    const byId = new Map(categories.map((c) => [c.id, c]));
    const primaryExpense = categories
      .filter((c) => !c.isArchived && c.type === 'expense' && c.parentId === null && !c.systemKey)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const primaryIncome = categories
      .filter((c) => !c.isArchived && c.type === 'income' && c.parentId === null && !c.systemKey)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    const childrenByParent = new Map<string, typeof categories>();
    for (const c of categories) {
      if (c.isArchived || !c.parentId || c.systemKey) continue;
      const list = childrenByParent.get(c.parentId);
      if (list) list.push(c);
      else childrenByParent.set(c.parentId, [c]);
    }
    for (const list of childrenByParent.values()) {
      list.sort((a, b) => a.sortOrder - b.sortOrder);
    }
    return {
      byId,
      primaryByType: {
        expense: primaryExpense,
        income: primaryIncome,
      },
      childrenByParent,
    };
  }, [snapshot.categories]);

  const toggleCheck = (id: string) => {
    setCheckedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const updateDraftField = (id: string, patch: Partial<ParsedReceiptDraft>) => {
    setDrafts((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch } : d)));
  };

  const selectedDrafts = useMemo(() => {
    const idSet = new Set(checkedIds);
    return drafts.filter((d) => idSet.has(d.id));
  }, [drafts, checkedIds]);

  const handleBatchSave = () => {
    if (selectedDrafts.length === 0) {
      showToast('请至少勾选一笔要入账的识别记录', 'error');
      return;
    }
    const invalid = selectedDrafts.find((d) => d.amount <= 0);
    if (invalid) {
      setExpandedEditId(invalid.id);
      showToast('存在金额为 0 的账单，请点开补充金额或取消勾选', 'error');
      return;
    }
    try {
      ledgerActions.commitBatchReceiptDrafts(selectedDrafts);
      onBatchCommitted(`已批量识别并入账 ${selectedDrafts.length} 笔账单`);
      onClose();
    } catch (err: any) {
      showToast(err?.message || '批量入账失败', 'error');
    }
  };

  const handleParsePastedText = () => {
    const trimmed = pasteText.trim();
    if (!trimmed) {
      showToast('请先粘贴或填入示例账单文字', 'error');
      return;
    }
    const parsed = parseReceiptOcrToDraft(
      { fullText: trimmed, engine: 'text_rule' },
      snapshot
    );
    onClose();
    onSingleDraftReady(parsed);
  };

  const activeTimeDraft = drafts.find((d) => d.id === editingTimeDraftId) ?? null;
  const activeAccountDraft = accountPickerState
    ? drafts.find((d) => d.id === accountPickerState.draftId) ?? null
    : null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={styles.backdropTouch} onPress={onClose} />
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.title}>
              {showSetupGuide
                ? '📷 截图识别记账'
                : `批量识图确认（共 ${drafts.length} 笔）`}
            </Text>
            <Pressable onPress={onClose}>
              <Text style={styles.closeText}>关闭</Text>
            </Pressable>
          </View>

          <ToastBanner message={toast?.text ?? null} type={toast?.type} />

          {showSetupGuide ? (
            <ScrollView
              contentContainerStyle={styles.scrollContent}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <View style={styles.guideCard}>
                <Text style={styles.guideTitle}>已集成「端侧双擎离线 OCR + 可选云端视觉」</Text>
                <Text style={styles.guideDesc}>
                  • <Text style={{ fontWeight: '700' }}>端侧离线双擎</Text>（iOS Apple Vision 0MB + Android ML Kit 中文离线包）：打包原生开发版后自动激活，断网零流量 0.1 秒极速识图。{'\n'}
                  • <Text style={{ fontWeight: '700' }}>当前运行在 Expo Go / 浏览器免编译预览</Text>：你可点击下方配置多模态 API Key 立即在当前环境选截图识别，或在下方粘贴账单文字直接体验本地智能解析引擎。
                </Text>

                <Pressable
                  style={styles.goConfigBtn}
                  onPress={() => {
                    onClose();
                    onJumpToOcrSettings();
                  }}
                >
                  <Text style={styles.goConfigBtnText}>⚙️ 前往「管理 ➔ 识图设置」配置 API Key</Text>
                </Pressable>
              </View>

              <View style={styles.guideCard}>
                <View style={styles.pasteHeaderRow}>
                  <Text style={styles.guideTitle}>⚡ 粘贴账单文字 · 离线规则解析</Text>
                  <Pressable onPress={() => setPasteText(SAMPLE_RECEIPT_TEXT)}>
                    <Text style={styles.fillSampleLink}>填入微信支付示例</Text>
                  </Pressable>
                </View>
                <Text style={styles.guideDesc}>
                  在 iPhone / Android 相册长按截图全选复制文字（或点右上角填入示例），本地规则引擎将自动提取金额、支付时间、账户及一二级分类：
                </Text>
                <TextInput
                  style={styles.pasteInput}
                  value={pasteText}
                  onChangeText={setPasteText}
                  multiline
                  placeholder="粘贴微信支付、支付宝或银行动账截图中的文字..."
                  placeholderTextColor={COLORS.textMuted}
                />
                <Pressable style={styles.parseTextBtn} onPress={handleParsePastedText}>
                  <Text style={styles.parseTextBtnText}>立即解析并填入记账页</Text>
                </Pressable>
              </View>
            </ScrollView>
          ) : (
            <>
              <ScrollView
                contentContainerStyle={styles.scrollContent}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                {drafts.map((item) => {
                  const checked = checkedIds.includes(item.id);
                  const expanded = expandedEditId === item.id;
                  const catInfo = getCategoryDisplayPath(snapshot.categories, item.categoryId);
                  const acc = accountById.get(item.accountId);
                  const toAcc = item.toAccountId ? accountById.get(item.toAccountId) ?? null : null;

                  const accent =
                    item.type === 'income'
                      ? COLORS.income
                      : item.type === 'expense'
                        ? COLORS.expense
                        : COLORS.transfer;

                  return (
                    <View
                      key={item.id}
                      style={[
                        styles.draftCard,
                        item.amount <= 0 && { borderColor: COLORS.danger, borderWidth: 1 },
                      ]}
                    >
                      <View style={styles.draftTopRow}>
                        <Pressable
                          style={[styles.checkbox, checked && styles.checkboxChecked]}
                          onPress={() => toggleCheck(item.id)}
                        >
                          {checked && <Text style={styles.checkmark}>✓</Text>}
                        </Pressable>

                        {item.imageUri && (
                          <Image source={{ uri: item.imageUri }} style={styles.thumb} />
                        )}

                        <Pressable
                          style={styles.draftMainInfo}
                          onPress={() => setExpandedEditId(expanded ? null : item.id)}
                        >
                          <View style={styles.draftBadgeRow}>
                            <View style={styles.platformBadge}>
                              <Text style={styles.platformBadgeText}>
                                {PLATFORM_LABELS[item.platform]}
                              </Text>
                            </View>
                            <Text style={styles.draftCatTitle} numberOfLines={1}>
                              {item.type === 'transfer'
                                ? `${acc?.name ?? '转出'} ➔ ${toAcc?.name ?? '转入'}`
                                : `${catInfo.icon} ${catInfo.label}`}
                            </Text>
                          </View>

                          <Text style={styles.draftSubText} numberOfLines={1}>
                            {formatDateTimePill(item.occurredAt)} · {acc?.name ?? '账户'}
                            {item.note ? ` · ${item.note}` : ''}
                          </Text>
                        </Pressable>

                        <Pressable
                          style={styles.draftRightCol}
                          onPress={() => setExpandedEditId(expanded ? null : item.id)}
                        >
                          <Text style={[styles.draftAmount, { color: accent }]}>
                            {item.type === 'income' ? '+' : item.type === 'expense' ? '-' : ''}¥
                            {formatCents(item.amount)}
                          </Text>
                          <Text style={styles.editToggleLink}>{expanded ? '收起 ▲' : '微调 ▼'}</Text>
                        </Pressable>
                      </View>

                      {expanded && (
                        <View style={styles.inlineEditor}>
                          {/* 类型切换 */}
                          <View style={styles.inlineRow}>
                            <Text style={styles.inlineLabel}>类型</Text>
                            <View style={styles.miniTabs}>
                              {(
                                [
                                  { k: 'expense', l: '支出' },
                                  { k: 'income', l: '收入' },
                                  { k: 'transfer', l: '转账' },
                                ] as const
                              ).map((t) => (
                                <Pressable
                                  key={t.k}
                                  style={[
                                    styles.miniTabBtn,
                                    item.type === t.k && styles.miniTabBtnActive,
                                  ]}
                                  onPress={() => {
                                    const nextCat =
                                      t.k === 'transfer'
                                        ? null
                                        : snapshot.categories.find(
                                            (c) =>
                                              !c.isArchived &&
                                              c.type === t.k &&
                                              c.parentId === null
                                          )?.id ?? null;
                                    updateDraftField(item.id, {
                                      type: t.k,
                                      categoryId: nextCat,
                                      toAccountId:
                                        t.k === 'transfer'
                                          ? activeAccounts.find((a) => a.id !== item.accountId)
                                              ?.id ?? null
                                          : null,
                                    });
                                  }}
                                >
                                  <Text
                                    style={[
                                      styles.miniTabText,
                                      item.type === t.k && styles.miniTabTextActive,
                                    ]}
                                  >
                                    {t.l}
                                  </Text>
                                </Pressable>
                              ))}
                            </View>
                          </View>

                          {/* 金额微调 */}
                          <View style={styles.inlineRow}>
                            <Text style={styles.inlineLabel}>金额(元)</Text>
                            <TextInput
                              style={styles.inlineInput}
                              defaultValue={item.amount > 0 ? centsToPlainInput(item.amount) : ''}
                              keyboardType="decimal-pad"
                              placeholder="0.00"
                              onChangeText={(val) => {
                                const c = yuanToCents(val || '0');
                                if (!Number.isNaN(c) && c >= 0) {
                                  updateDraftField(item.id, { amount: c });
                                  if (c > 0 && !checkedIds.includes(item.id)) {
                                    setCheckedIds((prev) => [...prev, item.id]);
                                  }
                                }
                              }}
                            />
                          </View>

                          {/* 时间微调 */}
                          <View style={styles.inlineRow}>
                            <Text style={styles.inlineLabel}>时间</Text>
                            <Pressable
                              style={styles.inlinePillBtn}
                              onPress={() => setEditingTimeDraftId(item.id)}
                            >
                              <Text style={styles.inlinePillText}>
                                🕒 {formatDateTimePill(item.occurredAt)} ▾
                              </Text>
                            </Pressable>
                          </View>

                          {/* 账户微调（点击弹出选择列表，避免账户多时平铺拥挤） */}
                          <View style={styles.inlineRow}>
                            <Text style={styles.inlineLabel}>
                              {item.type === 'transfer' ? '转出账户' : '账户'}
                            </Text>
                            <Pressable
                              style={styles.inlinePillBtn}
                              onPress={() =>
                                setAccountPickerState({ draftId: item.id, field: 'accountId' })
                              }
                            >
                              <Text style={styles.inlinePillText} numberOfLines={1}>
                                {acc ? `${acc.icon} ${acc.name}` : '选择账户'} ▾
                              </Text>
                            </Pressable>
                          </View>

                          {item.type === 'transfer' ? (
                            <View style={styles.inlineRow}>
                              <Text style={styles.inlineLabel}>转入账户</Text>
                              <Pressable
                                style={styles.inlinePillBtn}
                                onPress={() =>
                                  setAccountPickerState({ draftId: item.id, field: 'toAccountId' })
                                }
                              >
                                <Text style={styles.inlinePillText} numberOfLines={1}>
                                  {toAcc ? `${toAcc.icon} ${toAcc.name}` : '选择转入账户'} ▾
                                </Text>
                              </Pressable>
                            </View>
                          ) : (() => {
                            const primaryCats =
                              categoryIndex.primaryByType[item.type] ?? [];
                            const selectedCat = item.categoryId
                              ? categoryIndex.byId.get(item.categoryId)
                              : undefined;
                            const activePrimaryId = selectedCat
                              ? selectedCat.parentId ?? selectedCat.id
                              : null;
                            const secondaryCats = activePrimaryId
                              ? categoryIndex.childrenByParent.get(activePrimaryId) ?? []
                              : [];

                            return (
                              <>
                                <Text style={styles.inlineLabel}>一级分类</Text>
                                <View style={styles.chipsWrap}>
                                  {primaryCats.map((c) => {
                                    const active = activePrimaryId === c.id;
                                    return (
                                      <Pressable
                                        key={c.id}
                                        style={[styles.miniChip, active && styles.miniChipActive]}
                                        onPress={() =>
                                          updateDraftField(item.id, { categoryId: c.id })
                                        }
                                      >
                                        <Text
                                          style={[
                                            styles.miniChipText,
                                            active && styles.miniChipTextActive,
                                          ]}
                                        >
                                          {c.icon} {c.name}
                                        </Text>
                                      </Pressable>
                                    );
                                  })}
                                </View>

                                {secondaryCats.length > 0 && (
                                  <>
                                    <Text style={styles.inlineLabel}>二级分类</Text>
                                    <View style={styles.chipsWrap}>
                                      {secondaryCats.map((sub) => {
                                        const active = item.categoryId === sub.id;
                                        return (
                                          <Pressable
                                            key={sub.id}
                                            style={[
                                              styles.miniChip,
                                              styles.subMiniChip,
                                              active && styles.miniChipActive,
                                            ]}
                                            onPress={() =>
                                              updateDraftField(item.id, {
                                                categoryId: active ? activePrimaryId : sub.id,
                                              })
                                            }
                                          >
                                            <Text
                                              style={[
                                                styles.miniChipText,
                                                active && styles.miniChipTextActive,
                                              ]}
                                            >
                                              {sub.name}
                                            </Text>
                                          </Pressable>
                                        );
                                      })}
                                    </View>
                                  </>
                                )}
                              </>
                            );
                          })()}

                          {/* 备注微调 */}
                          <View style={styles.inlineRow}>
                            <Text style={styles.inlineLabel}>备注</Text>
                            <TextInput
                              style={styles.inlineInput}
                              value={item.note}
                              onChangeText={(val) => updateDraftField(item.id, { note: val })}
                              placeholder="商户 / 商品说明"
                            />
                          </View>
                        </View>
                      )}
                    </View>
                  );
                })}
              </ScrollView>

              <View style={styles.footerBar}>
                <Text style={styles.footerSummary}>
                  已选 {selectedDrafts.length} / {drafts.length} 笔
                </Text>
                <Pressable style={styles.commitAllBtn} onPress={handleBatchSave}>
                  <Text style={styles.commitAllText}>
                    一键全部入账 ({selectedDrafts.length} 笔)
                  </Text>
                </Pressable>
              </View>
            </>
          )}

          {activeTimeDraft && (
            <DateTimePickerModal
              visible={true}
              value={activeTimeDraft.occurredAt}
              onConfirm={(ts) => {
                updateDraftField(activeTimeDraft.id, { occurredAt: ts });
                setEditingTimeDraftId(null);
              }}
              onClose={() => setEditingTimeDraftId(null)}
            />
          )}

          {accountPickerState && activeAccountDraft && (
            <Modal
              visible={true}
              transparent
              animationType="fade"
              onRequestClose={() => setAccountPickerState(null)}
            >
              <View style={styles.pickerBackdrop}>
                <Pressable
                  style={styles.backdropTouch}
                  onPress={() => setAccountPickerState(null)}
                />
                <View style={styles.pickerSheet}>
                  <View style={styles.pickerHeader}>
                    <Text style={styles.pickerTitle}>
                      {accountPickerState.field === 'toAccountId'
                        ? '选择转入账户'
                        : activeAccountDraft.type === 'transfer'
                          ? '选择转出账户'
                          : '选择账户'}
                    </Text>
                    <Pressable onPress={() => setAccountPickerState(null)}>
                      <Text style={styles.closeText}>关闭</Text>
                    </Pressable>
                  </View>
                  <ScrollView
                    style={styles.pickerList}
                    showsVerticalScrollIndicator={false}
                  >
                    {activeAccounts
                      .filter(
                        (a) =>
                          accountPickerState.field !== 'toAccountId' ||
                          a.id !== activeAccountDraft.accountId
                      )
                      .map((a) => {
                        const selected =
                          accountPickerState.field === 'toAccountId'
                            ? activeAccountDraft.toAccountId === a.id
                            : activeAccountDraft.accountId === a.id;
                        return (
                          <Pressable
                            key={a.id}
                            style={[styles.pickerRow, selected && styles.pickerRowActive]}
                            onPress={() => {
                              if (accountPickerState.field === 'toAccountId') {
                                updateDraftField(activeAccountDraft.id, { toAccountId: a.id });
                              } else {
                                const patch: Partial<ParsedReceiptDraft> = { accountId: a.id };
                                if (
                                  activeAccountDraft.type === 'transfer' &&
                                  activeAccountDraft.toAccountId === a.id
                                ) {
                                  patch.toAccountId =
                                    activeAccounts.find((x) => x.id !== a.id)?.id ?? null;
                                }
                                updateDraftField(activeAccountDraft.id, patch);
                              }
                              setAccountPickerState(null);
                            }}
                          >
                            <Text
                              style={[
                                styles.pickerRowText,
                                selected && styles.pickerRowTextActive,
                              ]}
                              numberOfLines={1}
                            >
                              {a.icon} {a.name}
                            </Text>
                            {selected && <Text style={styles.pickerCheck}>✓</Text>}
                          </Pressable>
                        );
                      })}
                  </ScrollView>
                </View>
              </View>
            </Modal>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'flex-end',
  },
  backdropTouch: {
    flex: 1,
  },
  sheet: {
    backgroundColor: COLORS.bgCanvas,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '92%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  closeText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  scrollContent: {
    padding: 14,
    paddingBottom: 28,
    gap: 12,
  },
  guideCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 18,
    padding: 16,
    gap: 10,
  },
  pasteHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  guideTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  fillSampleLink: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.accent,
  },
  guideDesc: {
    fontSize: 13,
    lineHeight: 19,
    color: COLORS.textSecondary,
  },
  goConfigBtn: {
    backgroundColor: COLORS.primary,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
    marginTop: 2,
  },
  goConfigBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  pasteInput: {
    height: 130,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    padding: 12,
    fontSize: 13,
    color: COLORS.textPrimary,
    textAlignVertical: 'top',
  },
  parseTextBtn: {
    backgroundColor: COLORS.expense,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
  },
  parseTextBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  draftCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 16,
    padding: 12,
  },
  draftTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 7,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxChecked: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  checkmark: {
    fontSize: 13,
    fontWeight: '800',
    color: COLORS.textInverse,
  },
  thumb: {
    width: 38,
    height: 52,
    borderRadius: 8,
    backgroundColor: COLORS.bgMuted,
  },
  draftMainInfo: {
    flex: 1,
  },
  draftBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  platformBadge: {
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 5,
  },
  platformBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  draftCatTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
    flexShrink: 1,
  },
  draftSubText: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 3,
  },
  draftRightCol: {
    alignItems: 'flex-end',
  },
  draftAmount: {
    fontSize: 16,
    fontWeight: '800',
  },
  editToggleLink: {
    fontSize: 11,
    color: COLORS.accent,
    fontWeight: '600',
    marginTop: 3,
  },
  inlineEditor: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
    gap: 9,
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  inlineLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  inlineInput: {
    flex: 1,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 13,
    color: COLORS.textPrimary,
  },
  inlinePillBtn: {
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
  },
  inlinePillText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  miniTabs: {
    flexDirection: 'row',
    backgroundColor: COLORS.primarySoft,
    borderRadius: 9,
    padding: 2,
    gap: 2,
  },
  miniTabBtn: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 7,
  },
  miniTabBtnActive: {
    backgroundColor: COLORS.bgCard,
  },
  miniTabText: {
    fontSize: 12,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  miniTabTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
  chipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  miniChip: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  subMiniChip: {
    backgroundColor: COLORS.primarySoft,
    borderColor: COLORS.divider,
  },
  miniChipActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  miniChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  miniChipTextActive: {
    color: COLORS.textInverse,
  },
  footerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 16,
    paddingVertical: 13,
    paddingBottom: 22,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
    gap: 12,
  },
  footerSummary: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  commitAllBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  commitAllText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  pickerBackdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'flex-end',
  },
  pickerSheet: {
    backgroundColor: COLORS.bgCard,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '60%',
    paddingBottom: 22,
  },
  pickerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  pickerTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  pickerList: {
    paddingHorizontal: 14,
    paddingTop: 8,
  },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
    marginBottom: 4,
  },
  pickerRowActive: {
    backgroundColor: COLORS.primarySoft,
  },
  pickerRowText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
    flex: 1,
  },
  pickerRowTextActive: {
    color: COLORS.primary,
    fontWeight: '700',
  },
  pickerCheck: {
    fontSize: 15,
    fontWeight: '800',
    color: COLORS.primary,
    marginLeft: 8,
  },
});
