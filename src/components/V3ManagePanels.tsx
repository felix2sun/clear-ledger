import React, { useMemo, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { COLORS } from '../constants/theme';
import {
  CsvParsePreviewResult,
  parseCsvBillsForImport,
} from '../csv/csvService';
import {
  getCategoryDisplayPath,
  resolveWritableLedgerId,
} from '../engine/ledgerEngine';
import { ledgerActions } from '../store/ledgerStore';
import {
  ALL_LEDGERS_VIEW_ID,
  LedgerSnapshot,
  RecurringFrequency,
  RecurringRule,
} from '../types/ledger';
import { formatDateInput, formatDateTimePill } from '../utils/date';
import { centsToPlainInput, formatCents, yuanToCents } from '../utils/money';
import { AutoFocusTextInput, useModalKeyboardPadding } from './AutoFocusTextInput';
import { ConfirmDialog } from './ConfirmDialog';
import { DateTimePickerModal } from './DateTimePickerModal';

const FREQ_LABELS: Record<RecurringFrequency, string> = {
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
  yearly: '每年',
};

const SAMPLE_WECHAT_CSV = `微信支付账单明细
----------------------微信支付账单明细列表--------------------
交易时间,交易类型,交易对方,商品,收/支,金额(元),支付方式,当前状态,交易单号,商户单号,备注
2026-12-24 08:50:00,商户消费,瑞幸咖啡,生椰拿铁,支出,¥26.50,招商银行信用卡(8888),支付成功,420000202612248801,M8801,/
2026-12-24 12:20:00,商户消费,美团外卖,工作餐外卖,支出,¥32.00,零钱,支付成功,420000202612248802,M8802,/
2026-12-25 19:10:00,商户消费,滴滴出行,快车费用,支出,¥28.00,零钱,支付成功,420000202612258803,M8803,/`;

// ==================== 1. 周期自动记账管理面板 ====================

export function RecurringManagePanel({
  snapshot,
  onNotify,
}: {
  snapshot: LedgerSnapshot;
  onNotify: (text: string, type?: 'info' | 'error' | 'success') => void;
}) {
  const rules = snapshot.recurringRules ?? [];
  const activeAccounts = useMemo(
    () => snapshot.accounts.filter((a) => !a.isArchived),
    [snapshot.accounts]
  );
  const activeLedgers = useMemo(
    () => (snapshot.ledgers ?? []).filter((l) => !l.isArchived),
    [snapshot.ledgers]
  );

  const [showModal, setShowModal] = useState(false);
  const kb = useModalKeyboardPadding(showModal);
  const [editingRule, setEditingRule] = useState<RecurringRule | null>(null);

  const [name, setName] = useState('');
  const [type, setType] = useState<'expense' | 'income' | 'transfer'>('expense');
  const [frequency, setFrequency] = useState<RecurringFrequency>('monthly');
  const [amountInput, setAmountInput] = useState('');
  const [ledgerId, setLedgerId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [nextRunAt, setNextRunAt] = useState<number>(() => Date.now());
  const [showTimePicker, setShowTimePicker] = useState(false);
  const [note, setNote] = useState('');

  const [confirmDeleteRule, setConfirmDeleteRule] = useState<RecurringRule | null>(null);

  const availableCategories = useMemo(() => {
    if (type === 'transfer') return [];
    return snapshot.categories.filter(
      (c) => !c.isArchived && c.type === type && !c.systemKey
    );
  }, [snapshot.categories, type]);

  const openCreate = () => {
    const defAcc =
      snapshot.lastUsedAccountId &&
      activeAccounts.some((a) => a.id === snapshot.lastUsedAccountId)
        ? snapshot.lastUsedAccountId
        : activeAccounts[0]?.id ?? '';
    const secAcc = activeAccounts.find((a) => a.id !== defAcc)?.id ?? defAcc;
    const firstExpCat =
      snapshot.categories.find(
        (c) => !c.isArchived && c.type === 'expense' && c.id === 'cat_house_rent'
      )?.id ??
      snapshot.categories.find((c) => !c.isArchived && c.type === 'expense' && !c.systemKey)
        ?.id ??
      null;

    setEditingRule(null);
    setName('');
    setType('expense');
    setFrequency('monthly');
    setAmountInput('');
    setLedgerId(resolveWritableLedgerId(snapshot));
    setAccountId(defAcc);
    setToAccountId(secAcc);
    setCategoryId(firstExpCat);
    // 默认设定为明天上午 09:00（用户也可改选今天立即触发首期）
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(9, 0, 0, 0);
    setNextRunAt(tomorrow.getTime());
    setNote('');
    setShowModal(true);
  };

  const openEdit = (r: RecurringRule) => {
    setEditingRule(r);
    setName(r.name);
    setType(r.type);
    setFrequency(r.frequency);
    setAmountInput(centsToPlainInput(r.amount));
    setLedgerId(r.ledgerId);
    setAccountId(r.accountId);
    setToAccountId(
      r.toAccountId ?? activeAccounts.find((a) => a.id !== r.accountId)?.id ?? r.accountId
    );
    setCategoryId(r.categoryId);
    setNextRunAt(r.nextRunAt);
    setNote(r.note);
    setShowModal(true);
  };

  const handleSave = () => {
    const cents = yuanToCents(amountInput);
    if (Number.isNaN(cents) || cents <= 0) {
      onNotify('请输入大于 0 的金额', 'error');
      return;
    }
    try {
      const generated = ledgerActions.saveRecurringRule({
        id: editingRule?.id,
        name,
        ledgerId,
        type,
        amount: cents,
        accountId,
        toAccountId: type === 'transfer' ? toAccountId : null,
        categoryId: type === 'transfer' ? null : categoryId,
        frequency,
        nextRunAt,
        note,
      });
      setShowModal(false);
      if (generated > 0) {
        onNotify(`规则已保存，并自动生成了 ${generated} 笔已到期流水`, 'success');
      } else {
        onNotify('周期自动记账规则已保存', 'success');
      }
    } catch (err: any) {
      onNotify(err?.message || '保存失败', 'error');
    }
  };

  return (
    <>
      <View style={styles.card}>
        <View style={styles.headerRow}>
          <View style={{ flex: 1, marginRight: 10 }}>
            <Text style={styles.cardTitle}>周期自动记账</Text>
            <Text style={styles.cardDesc}>
              房租、房贷、视频会员订阅、固定薪资等设定周期后，每次打开 App 自动检查并补齐到期账单，绝不重复入账。
            </Text>
          </View>
          <Pressable style={styles.primarySmallBtn} onPress={openCreate}>
            <Text style={styles.primarySmallBtnText}>+ 新增周期</Text>
          </Pressable>
        </View>

        {rules.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={{ fontSize: 28, marginBottom: 6 }}>⏰</Text>
            <Text style={styles.emptyTitle}>暂未配置周期记账规则</Text>
            <Text style={styles.emptySub}>点击右上角「+ 新增周期」，让固定收支自动按期入账</Text>
          </View>
        ) : (
          rules.map((r) => {
            const cat = getCategoryDisplayPath(snapshot.categories, r.categoryId);
            const acc = snapshot.accounts.find((a) => a.id === r.accountId);
            const toAcc = r.toAccountId
              ? snapshot.accounts.find((a) => a.id === r.toAccountId)
              : null;
            const book = (snapshot.ledgers ?? []).find((l) => l.id === r.ledgerId);
            const color =
              r.type === 'income'
                ? COLORS.income
                : r.type === 'expense'
                  ? COLORS.expense
                  : COLORS.transfer;

            return (
              <View key={r.id} style={styles.ruleItem}>
                <View style={styles.ruleTop}>
                  <View style={{ flex: 1, marginRight: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text style={styles.ruleName}>{r.name}</Text>
                      <View style={styles.freqBadge}>
                        <Text style={styles.freqBadgeText}>{FREQ_LABELS[r.frequency]}</Text>
                      </View>
                      {book && activeLedgers.length > 1 && (
                        <View style={styles.freqBadge}>
                          <Text style={styles.freqBadgeText}>
                            {book.icon} {book.name}
                          </Text>
                        </View>
                      )}
                    </View>
                    <Text style={styles.ruleMeta}>
                      {r.type === 'transfer'
                        ? `${acc?.name ?? '转出'} ➔ ${toAcc?.name ?? '转入'}`
                        : `${cat.icon} ${cat.label} · ${acc?.name ?? '账户'}`}
                    </Text>
                    <Text style={styles.ruleNextDate}>
                      {r.enabled
                        ? `下次入账：${formatDateInput(r.nextRunAt)}`
                        : '已暂停自动入账'}
                    </Text>
                  </View>

                  <View style={{ alignItems: 'flex-end', gap: 6 }}>
                    <Text style={[styles.ruleAmount, { color }]}>
                      {r.type === 'income' ? '+' : r.type === 'expense' ? '-' : ''}¥
                      {formatCents(r.amount)}
                    </Text>
                    <Switch
                      value={r.enabled}
                      onValueChange={(val) => {
                        ledgerActions.toggleRecurringRule(r.id, val);
                        onNotify(val ? `已启用「${r.name}」` : `已暂停「${r.name}」`, 'info');
                      }}
                    />
                  </View>
                </View>

                <View style={styles.ruleActionsRow}>
                  <Pressable
                    style={styles.ruleActionPill}
                    onPress={() => {
                      ledgerActions.runRecurringRuleNow(r.id);
                      onNotify(`已立即记入一期「${r.name}」，下次计划已顺延`, 'success');
                    }}
                  >
                    <Text style={[styles.ruleActionText, { color: COLORS.accent }]}>
                      ⚡ 立即记入一期
                    </Text>
                  </Pressable>
                  <Pressable style={styles.ruleActionPill} onPress={() => openEdit(r)}>
                    <Text style={styles.ruleActionText}>编辑</Text>
                  </Pressable>
                  <Pressable
                    style={styles.ruleActionPill}
                    onPress={() => setConfirmDeleteRule(r)}
                  >
                    <Text style={[styles.ruleActionText, { color: COLORS.danger }]}>删除</Text>
                  </Pressable>
                </View>
              </View>
            );
          })
        )}
      </View>

      {/* 新建/编辑周期规则弹窗 */}
      <Modal
        visible={showModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowModal(false)}
      >
        <View
          onLayout={kb.onLayout}
          style={[styles.backdrop, kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom }]}
        >
          <Pressable style={styles.backdropTouch} onPress={() => setShowModal(false)} />
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>
                {editingRule ? '编辑周期记账' : '新增周期自动记账'}
              </Text>
              <Pressable onPress={() => setShowModal(false)}>
                <Text style={styles.closeText}>关闭</Text>
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.modalScroll}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <Text style={styles.fieldLabel}>规则名称</Text>
              <AutoFocusTextInput
                focusWhen={showModal}
                style={styles.input}
                value={name}
                onChangeText={setName}
                placeholder="例如：每月房租、iCloud 订阅、基本工资"
                placeholderTextColor={COLORS.textMuted}
              />

              <View style={styles.twoColRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>账单类型</Text>
                  <View style={styles.segmentRow}>
                    {(
                      [
                        { k: 'expense', l: '支出' },
                        { k: 'income', l: '收入' },
                        { k: 'transfer', l: '转账' },
                      ] as const
                    ).map((t) => (
                      <Pressable
                        key={t.k}
                        style={[styles.segBtn, type === t.k && styles.segBtnActive]}
                        onPress={() => {
                          setType(t.k);
                          if (t.k !== 'transfer') {
                            const c = snapshot.categories.find(
                              (cat) => !cat.isArchived && cat.type === t.k && !cat.systemKey
                            );
                            setCategoryId(c?.id ?? null);
                          }
                        }}
                      >
                        <Text
                          style={[styles.segBtnText, type === t.k && styles.segBtnTextActive]}
                        >
                          {t.l}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>

                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>重复周期</Text>
                  <View style={styles.segmentRow}>
                    {(['monthly', 'weekly', 'yearly', 'daily'] as const).map((fq) => (
                      <Pressable
                        key={fq}
                        style={[styles.segBtn, frequency === fq && styles.segBtnActive]}
                        onPress={() => setFrequency(fq)}
                      >
                        <Text
                          style={[
                            styles.segBtnText,
                            frequency === fq && styles.segBtnTextActive,
                          ]}
                        >
                          {FREQ_LABELS[fq]}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              </View>

              <Text style={styles.fieldLabel}>每期金额 (元)</Text>
              <TextInput
                style={styles.input}
                value={amountInput}
                onChangeText={setAmountInput}
                keyboardType="decimal-pad"
                placeholder="0.00"
                placeholderTextColor={COLORS.textMuted}
              />

              <Text style={styles.fieldLabel}>首次 / 下次自动入账时间</Text>
              <Pressable
                style={styles.datePickerTrigger}
                onPress={() => setShowTimePicker(true)}
              >
                <Text style={styles.datePickerText}>
                  🕒 {formatDateInput(nextRunAt)} ({formatDateTimePill(nextRunAt)}) ▾
                </Text>
              </Pressable>

              {activeLedgers.length > 1 && (
                <>
                  <Text style={styles.fieldLabel}>记入账本</Text>
                  <View style={styles.chipsWrap}>
                    {activeLedgers.map((l) => (
                      <Pressable
                        key={l.id}
                        style={[styles.chip, ledgerId === l.id && styles.chipActive]}
                        onPress={() => setLedgerId(l.id)}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            ledgerId === l.id && styles.chipTextActive,
                          ]}
                        >
                          {l.icon} {l.name}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </>
              )}

              <Text style={styles.fieldLabel}>
                {type === 'transfer' ? '转出账户' : '关联账户'}
              </Text>
              <View style={styles.chipsWrap}>
                {activeAccounts.map((a) => (
                  <Pressable
                    key={a.id}
                    style={[styles.chip, accountId === a.id && styles.chipActive]}
                    onPress={() => setAccountId(a.id)}
                  >
                    <Text
                      style={[styles.chipText, accountId === a.id && styles.chipTextActive]}
                    >
                      {a.icon} {a.name}
                    </Text>
                  </Pressable>
                ))}
              </View>

              {type === 'transfer' ? (
                <>
                  <Text style={styles.fieldLabel}>转入账户</Text>
                  <View style={styles.chipsWrap}>
                    {activeAccounts
                      .filter((a) => a.id !== accountId)
                      .map((a) => (
                        <Pressable
                          key={a.id}
                          style={[styles.chip, toAccountId === a.id && styles.chipActive]}
                          onPress={() => setToAccountId(a.id)}
                        >
                          <Text
                            style={[
                              styles.chipText,
                              toAccountId === a.id && styles.chipTextActive,
                            ]}
                          >
                            {a.icon} {a.name}
                          </Text>
                        </Pressable>
                      ))}
                  </View>
                </>
              ) : (
                <>
                  <Text style={styles.fieldLabel}>分类</Text>
                  <View style={styles.chipsWrap}>
                    {availableCategories.map((c) => {
                      const pathLabel = getCategoryDisplayPath(snapshot.categories, c.id).label;
                      const active = categoryId === c.id;
                      return (
                        <Pressable
                          key={c.id}
                          style={[styles.chip, active && styles.chipActive]}
                          onPress={() => setCategoryId(c.id)}
                        >
                          <Text style={[styles.chipText, active && styles.chipTextActive]}>
                            {c.icon} {pathLabel}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </>
              )}

              <Text style={styles.fieldLabel}>附加备注（可选）</Text>
              <TextInput
                style={styles.input}
                value={note}
                onChangeText={setNote}
                placeholder="例如：押一付一房租"
                placeholderTextColor={COLORS.textMuted}
              />

              <Pressable style={styles.saveFullBtn} onPress={handleSave}>
                <Text style={styles.saveFullBtnText}>保存周期记账规则</Text>
              </Pressable>
            </ScrollView>

            <DateTimePickerModal
              visible={showTimePicker}
              value={nextRunAt}
              onConfirm={(ts) => {
                setNextRunAt(ts);
                setShowTimePicker(false);
              }}
              onClose={() => setShowTimePicker(false)}
            />
          </View>
        </View>
      </Modal>

      <ConfirmDialog
        visible={confirmDeleteRule !== null}
        title="删除周期记账规则"
        message={
          confirmDeleteRule
            ? `确认删除周期规则「${confirmDeleteRule.name}」吗？（已生成的历史账单将保留不受影响）`
            : ''
        }
        confirmLabel="确认删除"
        destructive
        onCancel={() => setConfirmDeleteRule(null)}
        onConfirm={() => {
          if (!confirmDeleteRule) return;
          ledgerActions.deleteRecurringRule(confirmDeleteRule.id);
          setConfirmDeleteRule(null);
          onNotify('周期规则已删除', 'success');
        }}
      />
    </>
  );
}

// ==================== 2. Excel CSV 导出与微信/支付宝账单 CSV 导入面板 ====================

export function CsvImportExportCard({
  snapshot,
  onNotify,
}: {
  snapshot: LedgerSnapshot;
  onNotify: (text: string, type?: 'info' | 'error' | 'success') => void;
}) {
  const activeLedgers = useMemo(
    () => (snapshot.ledgers ?? []).filter((l) => !l.isArchived),
    [snapshot.ledgers]
  );

  const [showImportModal, setShowImportModal] = useState(false);
  const [targetLedgerId, setTargetLedgerId] = useState<string>(
    resolveWritableLedgerId(snapshot)
  );
  const [csvRawInput, setCsvRawInput] = useState('');
  const [preview, setPreview] = useState<CsvParsePreviewResult | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);

  const handleExportCsv = async (scopeLedgerId: string) => {
    const csv = ledgerActions.exportCsv(scopeLedgerId);
    const dateStr = new Date().toISOString().slice(0, 10);

    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      try {
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `jianzhang-bills-${dateStr}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        onNotify('已下载 CSV 表格文件（带 BOM 头，Excel 直接双击不乱码）', 'success');
        return;
      } catch {
        // fallback
      }
    }

    try {
      await Share.share({
        title: `简账流水导出_${dateStr}.csv`,
        message: csv,
      });
    } catch (err: any) {
      onNotify(err?.message || '导出分享取消', 'info');
    }
  };

  const runPreviewParse = (raw: string) => {
    setCsvRawInput(raw);
    if (!raw.trim()) {
      setPreview(null);
      setParseError(null);
      return;
    }
    try {
      const res = parseCsvBillsForImport(raw, snapshot);
      setPreview(res);
      setParseError(null);
    } catch (err: any) {
      setPreview(null);
      setParseError(err?.message || 'CSV 解析失败');
    }
  };

  // Web 端原生文件选择，自动兼容微信 UTF-8 与支付宝 GBK / GB18030 编码
  const handlePickLocalCsvFileOnWeb = () => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv,text/plain';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const buffer = await file.arrayBuffer();
        let text = new TextDecoder('utf-8').decode(buffer);
        // 若出现大量 UTF-8 解码替换符 ，说明是支付宝常见的 GBK/GB18030 编码 CSV，自动切换解码器
        if (text.includes('\uFFFD') && typeof TextDecoder !== 'undefined') {
          try {
            text = new TextDecoder('gb18030').decode(buffer);
          } catch {
            // keep utf-8
          }
        }
        runPreviewParse(text);
      } catch (err: any) {
        setParseError(err?.message || '读取本地 CSV 文件失败');
      }
    };
    input.click();
  };

  const handleConfirmImport = () => {
    if (!preview || preview.candidates.length === 0) {
      onNotify('没有可导入的新账单记录', 'error');
      return;
    }
    const count = ledgerActions.commitCsvImport(preview.candidates, targetLedgerId);
    setShowImportModal(false);
    setCsvRawInput('');
    setPreview(null);
    onNotify(`成功导入 ${count} 笔账单，账户余额与分类已同步更新！`, 'success');
  };

  return (
    <>
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Excel / CSV 导出与微信支付宝账单导入</Text>
        <Text style={styles.cardDesc}>
          • 导出标准 UTF-8 BOM 头 `.csv` 表格，Excel / WPS 直接打开不乱码。{'\n'}
          • 支持直接导入**微信支付账单 CSV**、**支付宝个人账单 CSV** 及标准 CSV，自动跳过说明头、识别收支与提现转账、匹配账户分类，并根据交易单号防重复导入。
        </Text>

        <View style={styles.btnGroup}>
          <Pressable
            style={styles.primaryFullBtn}
            onPress={() => handleExportCsv(ALL_LEDGERS_VIEW_ID)}
          >
            <Text style={styles.primaryFullBtnText}>📊 导出全部账单 CSV (Excel 表格)</Text>
          </Pressable>

          {snapshot.activeLedgerId &&
            snapshot.activeLedgerId !== ALL_LEDGERS_VIEW_ID &&
            activeLedgers.length > 1 && (
              <Pressable
                style={styles.secondaryFullBtn}
                onPress={() => handleExportCsv(snapshot.activeLedgerId!)}
              >
                <Text style={styles.secondaryFullBtnText}>
                  📄 仅导出当前账本 CSV
                </Text>
              </Pressable>
            )}

          <Pressable
            style={styles.secondaryFullBtn}
            onPress={() => {
              setTargetLedgerId(resolveWritableLedgerId(snapshot));
              setCsvRawInput('');
              setPreview(null);
              setParseError(null);
              setShowImportModal(true);
            }}
          >
            <Text style={styles.secondaryFullBtnText}>
              📥 批量导入 微信 / 支付宝 / 标准 CSV 账单
            </Text>
          </Pressable>
        </View>
      </View>

      <Modal
        visible={showImportModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowImportModal(false)}
      >
        <View style={styles.backdrop}>
          <Pressable style={styles.backdropTouch} onPress={() => setShowImportModal(false)} />
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>批量导入 CSV 账单</Text>
              <Pressable onPress={() => setShowImportModal(false)}>
                <Text style={styles.closeText}>关闭</Text>
              </Pressable>
            </View>

            <ScrollView
              contentContainerStyle={styles.modalScroll}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {activeLedgers.length > 1 && (
                <>
                  <Text style={styles.fieldLabel}>导入到目标账本</Text>
                  <View style={styles.chipsWrap}>
                    {activeLedgers.map((l) => (
                      <Pressable
                        key={l.id}
                        style={[styles.chip, targetLedgerId === l.id && styles.chipActive]}
                        onPress={() => setTargetLedgerId(l.id)}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            targetLedgerId === l.id && styles.chipTextActive,
                          ]}
                        >
                          {l.icon} {l.name}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </>
              )}

              <View style={styles.importTopActions}>
                {Platform.OS === 'web' && (
                  <Pressable
                    style={styles.pickCsvFileBtn}
                    onPress={handlePickLocalCsvFileOnWeb}
                  >
                    <Text style={styles.pickCsvFileText}>
                      📂 选择本地 .csv 文件（自动兼容 UTF-8 / GBK）
                    </Text>
                  </Pressable>
                )}

                <Pressable
                  style={styles.sampleLinkBtn}
                  onPress={() => runPreviewParse(SAMPLE_WECHAT_CSV)}
                >
                  <Text style={styles.sampleLinkText}>填入微信账单 CSV 示例测试</Text>
                </Pressable>
              </View>

              <Text style={styles.fieldLabel}>或直接粘贴 CSV 文本内容</Text>
              <TextInput
                style={styles.csvTextArea}
                value={csvRawInput}
                onChangeText={runPreviewParse}
                multiline
                placeholder="粘贴从微信支付、支付宝或 Excel 导出的 CSV 文本..."
                placeholderTextColor={COLORS.textMuted}
              />

              {parseError && (
                <View style={styles.errBox}>
                  <Text style={styles.errText}>⚠️ {parseError}</Text>
                </View>
              )}

              {preview && (
                <View style={styles.previewBox}>
                  <Text style={styles.previewTitle}>
                    ✅ 已识别为「
                    {preview.source === 'wechat'
                      ? '微信支付账单'
                      : preview.source === 'alipay'
                        ? '支付宝账单'
                        : '标准 CSV 账单'}
                    」
                  </Text>
                  <Text style={styles.previewStats}>
                    可导入新账单 <Text style={{ fontWeight: '800' }}>{preview.candidates.length}</Text>{' '}
                    笔 · 自动防重跳过 {preview.duplicateSkipped} 笔 · 过滤关闭/中性单{' '}
                    {preview.ignoredStatusSkipped} 笔
                  </Text>

                  {preview.candidates.slice(0, 5).map((item) => {
                    const cat = getCategoryDisplayPath(snapshot.categories, item.categoryId);
                    return (
                      <View key={item.id} style={styles.previewRow}>
                        <Text style={styles.previewRowLeft} numberOfLines={1}>
                          {item.type === 'transfer' ? '⇄ 转账' : `${cat.icon} ${cat.label}`} ·{' '}
                          {item.note || item.merchant || '账单'}
                        </Text>
                        <Text
                          style={[
                            styles.previewRowAmt,
                            {
                              color:
                                item.type === 'income'
                                  ? COLORS.income
                                  : item.type === 'expense'
                                    ? COLORS.expense
                                    : COLORS.transfer,
                            },
                          ]}
                        >
                          {item.type === 'income' ? '+' : item.type === 'expense' ? '-' : ''}¥
                          {formatCents(item.amount)}
                        </Text>
                      </View>
                    );
                  })}
                  {preview.candidates.length > 5 && (
                    <Text style={styles.moreRowsHint}>
                      ... 其余 {preview.candidates.length - 5} 笔同样已就绪
                    </Text>
                  )}
                </View>
              )}

              <Pressable
                style={[
                  styles.saveFullBtn,
                  (!preview || preview.candidates.length === 0) && { opacity: 0.45 },
                ]}
                disabled={!preview || preview.candidates.length === 0}
                onPress={handleConfirmImport}
              >
                <Text style={styles.saveFullBtnText}>
                  确认导入 {preview ? preview.candidates.length : 0} 笔账单
                </Text>
              </Pressable>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 18,
    padding: 16,
    gap: 12,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  cardDesc: {
    fontSize: 12,
    lineHeight: 18,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  primarySmallBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 10,
  },
  primarySmallBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  emptyBox: {
    alignItems: 'center',
    paddingVertical: 20,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  emptySub: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 4,
    textAlign: 'center',
  },
  ruleItem: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  ruleTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  ruleName: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  freqBadge: {
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  freqBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  ruleMeta: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginTop: 4,
  },
  ruleNextDate: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  ruleAmount: {
    fontSize: 16,
    fontWeight: '800',
  },
  ruleActionsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  ruleActionPill: {
    backgroundColor: COLORS.bgCard,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  ruleActionText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  btnGroup: {
    gap: 10,
    marginTop: 2,
  },
  primaryFullBtn: {
    backgroundColor: COLORS.primary,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
  },
  primaryFullBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  secondaryFullBtn: {
    backgroundColor: COLORS.primarySoft,
    paddingVertical: 12,
    borderRadius: 12,
    alignItems: 'center',
  },
  secondaryFullBtnText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  backdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'flex-end',
  },
  backdropTouch: {
    flex: 1,
  },
  modalSheet: {
    backgroundColor: COLORS.bgCard,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    maxHeight: '90%',
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  closeText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  modalScroll: {
    padding: 16,
    paddingBottom: 30,
    gap: 10,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginTop: 4,
  },
  input: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontSize: 14,
    color: COLORS.textPrimary,
  },
  twoColRow: {
    gap: 10,
  },
  segmentRow: {
    flexDirection: 'row',
    backgroundColor: COLORS.primarySoft,
    borderRadius: 10,
    padding: 3,
    marginTop: 4,
  },
  segBtn: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
  },
  segBtnActive: {
    backgroundColor: COLORS.bgCard,
  },
  segBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  segBtnTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
  datePickerTrigger: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 13,
    paddingVertical: 11,
  },
  datePickerText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  chipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 9,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  chipActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  chipTextActive: {
    color: COLORS.textInverse,
  },
  saveFullBtn: {
    marginTop: 10,
    backgroundColor: COLORS.primary,
    paddingVertical: 13,
    borderRadius: 13,
    alignItems: 'center',
  },
  saveFullBtnText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  importTopActions: {
    gap: 8,
  },
  pickCsvFileBtn: {
    backgroundColor: COLORS.accentSoft,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 12,
    alignItems: 'center',
  },
  pickCsvFileText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.accent,
  },
  sampleLinkBtn: {
    alignSelf: 'flex-end',
  },
  sampleLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.accent,
  },
  csvTextArea: {
    height: 125,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    padding: 10,
    fontSize: 12,
    color: COLORS.textPrimary,
    textAlignVertical: 'top',
  },
  errBox: {
    backgroundColor: '#FEE2E2',
    padding: 10,
    borderRadius: 10,
  },
  errText: {
    fontSize: 12,
    color: '#B91C1C',
    fontWeight: '600',
  },
  previewBox: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 14,
    padding: 12,
    gap: 6,
  },
  previewTitle: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.expense,
  },
  previewStats: {
    fontSize: 12,
    color: COLORS.textSecondary,
    marginBottom: 4,
  },
  previewRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 4,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
    gap: 8,
  },
  previewRowLeft: {
    fontSize: 12,
    color: COLORS.textPrimary,
    flex: 1,
  },
  previewRowAmt: {
    fontSize: 12,
    fontWeight: '700',
  },
  moreRowsHint: {
    fontSize: 11,
    color: COLORS.textMuted,
    textAlign: 'center',
    marginTop: 2,
  },
});
