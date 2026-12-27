import React, { useMemo, useRef, useState } from 'react';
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
import { AutoFocusTextInput, useModalKeyboardPadding } from '../components/AutoFocusTextInput';
import { CloudSyncCard } from '../components/CloudSyncCard';
import { ConfirmDialog, ToastBanner } from '../components/ConfirmDialog';
import { CsvImportExportCard, RecurringManagePanel } from '../components/V3ManagePanels';
import {
  COLORS,
  PRESET_ACCOUNT_TYPE_ICONS,
  PRESET_CATEGORY_ICONS,
  PRESET_TAG_COLORS,
} from '../constants/theme';
import { getAccountTypes } from '../engine/v3Engine';
import { getActiveOcrModeLabel, testCloudOcrConnection } from '../ocr/ocrService';
import {
  getDefaultOcrPrompt,
  getEffectiveOcrPromptTemplate,
  OCR_PROMPT_PLACEHOLDERS,
  OCR_PROMPT_PROFILE_LIST,
  resolveOcrPromptProfile,
} from '../ocr/prompts';
import { ledgerActions } from '../store/ledgerStore';
import {
  AccountKind,
  AccountTypeDef,
  Category,
  CategoryType,
  LedgerSnapshot,
  Merchant,
  Tag,
} from '../types/ledger';

export type ManageSectionKey =
  | 'categories'
  | 'tags'
  | 'merchants'
  | 'recurring'
  | 'ocr'
  | 'backup';
type ManageCategoryTab = CategoryType | 'account';

export interface ManageScreenProps {
  snapshot: LedgerSnapshot;
  initialSection?: ManageSectionKey;
}

export function ManageScreen({ snapshot, initialSection }: ManageScreenProps) {
  const [section, setSection] = useState<ManageSectionKey>(initialSection ?? 'categories');
  // 从其它入口再次进入管理页时按 initialSection 定位分区：在渲染期对比上一次的值直接套用
  const [appliedSection, setAppliedSection] = useState(initialSection);
  if (appliedSection !== initialSection) {
    setAppliedSection(initialSection);
    if (initialSection) setSection(initialSection);
  }
  const [catType, setCatType] = useState<ManageCategoryTab>('expense');

  // 云端识图可选配置表单
  const [cloudEnabled, setCloudEnabled] = useState(
    Boolean(snapshot.cloudOcrConfig?.enabled)
  );
  const [cloudBaseUrl, setCloudBaseUrl] = useState(
    snapshot.cloudOcrConfig?.baseUrl || 'https://open.bigmodel.cn/api/paas/v4'
  );
  const [cloudApiKey, setCloudApiKey] = useState(snapshot.cloudOcrConfig?.apiKey || '');
  const [cloudModel, setCloudModel] = useState(
    snapshot.cloudOcrConfig?.model || 'glm-4v-flash'
  );
  const [cloudCustomPromptsMap, setCloudCustomPromptsMap] = useState<Record<string, string>>(
    snapshot.cloudOcrConfig?.customPromptsByModel ?? {}
  );
  const [cloudPromptInput, setCloudPromptInput] = useState(() =>
    getEffectiveOcrPromptTemplate(
      snapshot.cloudOcrConfig ?? {
        baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
        model: 'glm-4v-flash',
      }
    ).template
  );
  const [testingCloudOcr, setTestingCloudOcr] = useState(false);

  // 已保存的云端识图配置变化时（保存 / 云同步合并）在渲染期回填表单，覆盖未保存的编辑
  const [appliedCloudOcrConfig, setAppliedCloudOcrConfig] = useState(snapshot.cloudOcrConfig);
  if (appliedCloudOcrConfig !== snapshot.cloudOcrConfig) {
    setAppliedCloudOcrConfig(snapshot.cloudOcrConfig);
    if (snapshot.cloudOcrConfig) {
      setCloudEnabled(snapshot.cloudOcrConfig.enabled);
      setCloudBaseUrl(snapshot.cloudOcrConfig.baseUrl);
      setCloudApiKey(snapshot.cloudOcrConfig.apiKey);
      setCloudModel(snapshot.cloudOcrConfig.model);
      setCloudCustomPromptsMap(snapshot.cloudOcrConfig.customPromptsByModel ?? {});
      setCloudPromptInput(getEffectiveOcrPromptTemplate(snapshot.cloudOcrConfig).template);
    }
  }

  const applyCloudPreset = (nextBaseUrl: string, nextModel: string) => {
    const nextProfile = resolveOcrPromptProfile(nextModel, nextBaseUrl);
    setCloudBaseUrl(nextBaseUrl);
    setCloudModel(nextModel);
    const savedForNext = cloudCustomPromptsMap[nextProfile.id]?.trim();
    setCloudPromptInput(savedForNext || nextProfile.template);
  };

  // 分类编辑弹窗
  const [showCatModal, setShowCatModal] = useState(false);
  const [editingCat, setEditingCat] = useState<Category | null>(null);
  const [parentCatForNew, setParentCatForNew] = useState<Category | null>(null);
  const [catNameInput, setCatNameInput] = useState('');
  const [catIconInput, setCatIconInput] = useState('🍜');

  // 账户分类（账户类型）编辑弹窗
  const [showAccTypeModal, setShowAccTypeModal] = useState(false);
  const [editingAccType, setEditingAccType] = useState<AccountTypeDef | null>(null);
  const [accTypeNameInput, setAccTypeNameInput] = useState('');
  const [accTypeIconInput, setAccTypeIconInput] = useState('💳');
  const [accTypeKindInput, setAccTypeKindInput] = useState<AccountKind>('asset');
  const [confirmDeleteAccType, setConfirmDeleteAccType] = useState<AccountTypeDef | null>(null);

  // 标签编辑弹窗
  const [showTagModal, setShowTagModal] = useState(false);
  const [editingTag, setEditingTag] = useState<Tag | null>(null);
  const [tagNameInput, setTagNameInput] = useState('');
  const [tagColorInput, setTagColorInput] = useState(PRESET_TAG_COLORS[0]!);

  // 商户编辑弹窗
  const [showMerchantModal, setShowMerchantModal] = useState(false);
  const [editingMerchant, setEditingMerchant] = useState<Merchant | null>(null);
  const [merchantNameInput, setMerchantNameInput] = useState('');
  const [confirmDeleteMerchant, setConfirmDeleteMerchant] = useState<Merchant | null>(null);

  // 备份导入导出弹窗
  const [showBackupModal, setShowBackupModal] = useState<'export' | 'import' | null>(null);
  const [backupJsonText, setBackupJsonText] = useState('');

  const anyModalOpen =
    showCatModal ||
    showAccTypeModal ||
    showTagModal ||
    showMerchantModal ||
    showBackupModal !== null;
  const kb = useModalKeyboardPadding(anyModalOpen);

  // 删除确认
  const [confirmDeleteCat, setConfirmDeleteCat] = useState<Category | null>(null);
  const [confirmDeleteTag, setConfirmDeleteTag] = useState<Tag | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const [toast, setToast] = useState<{ text: string; type: 'info' | 'error' | 'success' } | null>(
    null
  );

  // 一级分类折叠/展开状态与已展开缓存（默认全部折叠，展开一次后缓存在页面内）
  const [expandedCatIds, setExpandedCatIds] = useState<Record<string, boolean>>({});
  const [loadedCatIds, setLoadedCatIds] = useState<Record<string, boolean>>({});
  const [expandedAccGroups, setExpandedAccGroups] = useState<Record<AccountKind, boolean>>({
    asset: false,
    liability: false,
  });
  const [loadedAccGroups, setLoadedAccGroups] = useState<Record<AccountKind, boolean>>({
    asset: false,
    liability: false,
  });

  const togglePrimaryExpand = (parentId: string) => {
    setLoadedCatIds((prev) => (prev[parentId] ? prev : { ...prev, [parentId]: true }));
    setExpandedCatIds((prev) => ({ ...prev, [parentId]: !prev[parentId] }));
  };

  const toggleAccGroupExpand = (kind: AccountKind) => {
    setLoadedAccGroups((prev) => (prev[kind] ? prev : { ...prev, [kind]: true }));
    setExpandedAccGroups((prev) => ({ ...prev, [kind]: !prev[kind] }));
  };

  // 长按拖动排序状态（支持一级大类纵向拖动 & 二级子类网格拖动）
  type DragState =
    | { kind: 'primary'; draggingId: string; order: string[]; initialOrder: string[] }
    | {
        kind: 'secondary';
        parentId: string;
        draggingId: string;
        order: string[];
        initialOrder: string[];
      };
  const [dragState, setDragState] = useState<DragState | null>(null);
  const lastTouchRef = useRef({ pageX: 0, pageY: 0 });
  const dragOriginRef = useRef<{
    startPageX: number;
    startPageY: number;
    centerX: number;
    centerY: number;
    slots: ({ x: number; y: number; width: number; height: number } | null)[];
  }>({ startPageX: 0, startPageY: 0, centerX: 0, centerY: 0, slots: [] });
  const primaryLayoutsRef = useRef<Record<string, { y: number; height: number }>>({});
  const subLayoutsRef = useRef<
    Record<string, Record<string, { x: number; y: number; width: number; height: number }>>
  >({});

  const showToast = (text: string, type: 'info' | 'error' | 'success' = 'info') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 2600);
  };

  const primaryCategories = useMemo(() => {
    if (catType === 'account') return [];
    return snapshot.categories
      .filter((c) => !c.isArchived && c.type === catType && c.parentId === null)
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }, [snapshot.categories, catType]);

  // 仅对已展开过的一级分类按 parentId 懒建二级分类索引（未展开前完全不遍历二级分类）
  const childrenByParentId = useMemo(() => {
    const map = new Map<string, Category[]>();
    if (Object.keys(loadedCatIds).length === 0) return map;
    for (const c of snapshot.categories) {
      if (c.isArchived || !c.parentId || !loadedCatIds[c.parentId]) continue;
      let list = map.get(c.parentId);
      if (!list) {
        list = [];
        map.set(c.parentId, list);
      }
      list.push(c);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.sortOrder - b.sortOrder);
    }
    return map;
  }, [snapshot.categories, loadedCatIds]);

  const startPrimaryDrag = (catId: string) => {
    const order = primaryCategories.map((c) => c.id);
    const lay = primaryLayoutsRef.current[catId];
    // 拖动开始时按槽位索引冻结几何坐标，避免重排触发 onLayout 后引起槽位震荡闪烁
    const slots = order.map((id) => {
      const l = primaryLayoutsRef.current[id];
      return l ? { x: 0, y: l.y, width: 0, height: l.height } : null;
    });
    dragOriginRef.current = {
      startPageX: lastTouchRef.current.pageX,
      startPageY: lastTouchRef.current.pageY,
      centerX: 0,
      centerY: lay ? lay.y + lay.height / 2 : 0,
      slots,
    };
    setDragState({ kind: 'primary', draggingId: catId, order, initialOrder: order });
  };

  const startSecondaryDrag = (parentId: string, subId: string, siblingIds: string[]) => {
    const parentLayouts = subLayoutsRef.current[parentId] ?? {};
    const lay = parentLayouts[subId];
    // 拖动开始时按槽位索引冻结所有子分类位置，避免不同宽度胶囊重排后反复互换闪烁
    const slots = siblingIds.map((id) => {
      const l = parentLayouts[id];
      return l ? { x: l.x, y: l.y, width: l.width, height: l.height } : null;
    });
    dragOriginRef.current = {
      startPageX: lastTouchRef.current.pageX,
      startPageY: lastTouchRef.current.pageY,
      centerX: lay ? lay.x + lay.width / 2 : 0,
      centerY: lay ? lay.y + lay.height / 2 : 0,
      slots,
    };
    setDragState({
      kind: 'secondary',
      parentId,
      draggingId: subId,
      order: siblingIds,
      initialOrder: siblingIds,
    });
  };

  const handleDragTouchMove = (pageX: number, pageY: number) => {
    if (!dragState) return;
    const dx = pageX - dragOriginRef.current.startPageX;
    const dy = pageY - dragOriginRef.current.startPageY;
    const slots = dragOriginRef.current.slots;
    const curIdx = dragState.order.indexOf(dragState.draggingId);
    if (curIdx === -1) return;

    if (dragState.kind === 'primary') {
      const curY = dragOriginRef.current.centerY + dy;
      const curSlot = slots[curIdx];
      const curDist = curSlot ? Math.abs(curY - (curSlot.y + curSlot.height / 2)) : Infinity;
      let bestIdx = curIdx;
      let bestDist = curDist;
      slots.forEach((slot, idx) => {
        if (!slot) return;
        const dist = Math.abs(curY - (slot.y + slot.height / 2));
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      });
      // 加入 6px 迟滞阈值，防止手指停在两项边界时来回跳动
      if (bestIdx !== curIdx && bestDist + 6 < curDist) {
        const nextOrder = [...dragState.order];
        nextOrder.splice(curIdx, 1);
        nextOrder.splice(bestIdx, 0, dragState.draggingId);
        setDragState({ ...dragState, order: nextOrder });
      }
      return;
    }

    const curX = dragOriginRef.current.centerX + dx;
    const curY = dragOriginRef.current.centerY + dy;
    const curSlot = slots[curIdx];
    const curDist = curSlot
      ? Math.hypot(curX - (curSlot.x + curSlot.width / 2), curY - (curSlot.y + curSlot.height / 2))
      : Infinity;
    let bestIdx = curIdx;
    let bestDist = curDist;
    slots.forEach((slot, idx) => {
      if (!slot) return;
      const cx = slot.x + slot.width / 2;
      const cy = slot.y + slot.height / 2;
      const dist = Math.hypot(curX - cx, curY - cy);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    });
    if (bestIdx !== curIdx && bestDist + 6 < curDist) {
      const nextOrder = [...dragState.order];
      nextOrder.splice(curIdx, 1);
      nextOrder.splice(bestIdx, 0, dragState.draggingId);
      setDragState({ ...dragState, order: nextOrder });
    }
  };

  const finishDrag = () => {
    if (!dragState) return;
    const changed = dragState.order.some((id, idx) => id !== dragState.initialOrder[idx]);
    if (changed) {
      ledgerActions.reorderCategories(dragState.order);
      showToast('分类顺序已保存', 'success');
    }
    setDragState(null);
  };

  const displayedPrimaryCategories = useMemo(() => {
    if (dragState?.kind !== 'primary') return primaryCategories;
    const map = new Map(primaryCategories.map((c) => [c.id, c]));
    return dragState.order.map((id) => map.get(id)).filter((c): c is Category => Boolean(c));
  }, [primaryCategories, dragState]);

  const accountTypes = useMemo(() => getAccountTypes(snapshot), [snapshot]);
  const assetAccountTypes = useMemo(
    () => accountTypes.filter((t) => t.kind === 'asset'),
    [accountTypes]
  );
  const liabilityAccountTypes = useMemo(
    () => accountTypes.filter((t) => t.kind === 'liability'),
    [accountTypes]
  );

  const activeTags = useMemo(
    () => snapshot.tags.filter((t) => !t.isArchived),
    [snapshot.tags]
  );

  const activeMerchants = useMemo(
    () => (snapshot.merchants ?? []).filter((m) => !m.isArchived),
    [snapshot.merchants]
  );

  const openCreatePrimaryCat = () => {
    setEditingCat(null);
    setParentCatForNew(null);
    setCatNameInput('');
    setCatIconInput(catType === 'transfer' ? '🔁' : catType === 'income' ? '💰' : '🍜');
    setShowCatModal(true);
  };

  const openCreateAccType = (defaultKind: AccountKind = 'asset') => {
    setEditingAccType(null);
    setAccTypeNameInput('');
    setAccTypeKindInput(defaultKind);
    setAccTypeIconInput(defaultKind === 'liability' ? '💳' : '🏦');
    setShowAccTypeModal(true);
  };

  const openEditAccType = (t: AccountTypeDef) => {
    setEditingAccType(t);
    setAccTypeNameInput(t.name);
    setAccTypeKindInput(t.kind);
    setAccTypeIconInput(t.icon);
    setShowAccTypeModal(true);
  };

  const handleSaveAccType = () => {
    try {
      ledgerActions.saveAccountType({
        id: editingAccType?.id,
        name: accTypeNameInput,
        icon: accTypeIconInput,
        kind: accTypeKindInput,
      });
      setShowAccTypeModal(false);
      showToast('账户类型已保存', 'success');
    } catch (err: any) {
      showToast(err?.message || '保存账户类型失败', 'error');
    }
  };

  const openCreateSubCat = (parent: Category) => {
    setEditingCat(null);
    setParentCatForNew(parent);
    setCatNameInput('');
    setCatIconInput(parent.icon);
    setShowCatModal(true);
  };

  const openEditCat = (cat: Category) => {
    setEditingCat(cat);
    setParentCatForNew(null);
    setCatNameInput(cat.name);
    setCatIconInput(cat.icon);
    setShowCatModal(true);
  };

  const handleSaveCategory = () => {
    try {
      const targetType: CategoryType = editingCat
        ? editingCat.type
        : catType === 'account'
          ? 'expense'
          : catType;
      ledgerActions.saveCategory({
        id: editingCat?.id,
        parentId: editingCat ? editingCat.parentId : parentCatForNew?.id ?? null,
        type: targetType,
        name: catNameInput,
        icon: catIconInput,
        color:
          editingCat?.color ??
          parentCatForNew?.color ??
          (targetType === 'income'
            ? COLORS.income
            : targetType === 'transfer'
              ? COLORS.transfer
              : COLORS.expense),
      });
      if (!editingCat && parentCatForNew) {
        const pid = parentCatForNew.id;
        setLoadedCatIds((prev) => (prev[pid] ? prev : { ...prev, [pid]: true }));
        setExpandedCatIds((prev) => (prev[pid] ? prev : { ...prev, [pid]: true }));
      }
      setShowCatModal(false);
      showToast('分类已保存', 'success');
    } catch (err: any) {
      showToast(err?.message || '保存分类失败', 'error');
    }
  };

  const handleSaveTag = () => {
    try {
      ledgerActions.saveTag({
        id: editingTag?.id,
        name: tagNameInput,
        color: tagColorInput,
      });
      setShowTagModal(false);
      showToast('标签已保存', 'success');
    } catch (err: any) {
      showToast(err?.message || '保存标签失败', 'error');
    }
  };

  const handleSaveMerchant = () => {
    try {
      ledgerActions.saveMerchant({
        id: editingMerchant?.id,
        name: merchantNameInput,
      });
      setShowMerchantModal(false);
      showToast('商户已保存', 'success');
    } catch (err: any) {
      showToast(err?.message || '保存商户失败', 'error');
    }
  };

  const handleExportBackup = async () => {
    const json = ledgerActions.exportBackupJson();
    setBackupJsonText(json);

    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      try {
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        const dateStr = new Date().toISOString().slice(0, 10);
        link.href = url;
        link.download = `jianzhang-backup-${dateStr}.json`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        showToast('已下载备份 JSON 文件，同时可在弹窗复制文本', 'success');
      } catch {
        // 降级展示文本弹窗
      }
      setShowBackupModal('export');
      return;
    }

    try {
      await Share.share({
        title: '简账数据备份',
        message: json,
      });
    } catch {
      setShowBackupModal('export');
    }
  };

  const handleImportBackup = () => {
    try {
      ledgerActions.importBackupJson(backupJsonText);
      setShowBackupModal(null);
      setBackupJsonText('');
      showToast('账本备份已成功恢复！', 'success');
    } catch (err: any) {
      showToast(err?.message || '导入失败，请检查 JSON 内容', 'error');
    }
  };

  return (
    <View
      style={styles.screen}
      onTouchMove={(e) => handleDragTouchMove(e.nativeEvent.pageX, e.nativeEvent.pageY)}
      onTouchEnd={finishDrag}
      onTouchCancel={finishDrag}
    >
      <ToastBanner message={toast?.text ?? null} type={toast?.type} />

      {/* 顶部五模块切换 */}
      <View style={styles.topSwitchWrap}>
        <View style={styles.topSwitch}>
          {(
            [
              { key: 'categories', label: '分类' },
              { key: 'tags', label: '标签' },
              { key: 'merchants', label: '商户' },
              { key: 'recurring', label: '周期' },
              { key: 'ocr', label: '识图' },
              { key: 'backup', label: '备份' },
            ] as const
          ).map((tab) => (
            <Pressable
              key={tab.key}
              style={[styles.topSwitchBtn, section === tab.key && styles.topSwitchBtnActive]}
              onPress={() => setSection(tab.key)}
            >
              <Text
                style={[
                  styles.topSwitchText,
                  section === tab.key && styles.topSwitchTextActive,
                ]}
              >
                {tab.label}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>

      {/* 分类页固定子栏：4 个分类小 tab + 新增按钮 */}
      {section === 'categories' && (
        <View style={styles.catFixedHeader}>
          <View style={styles.catTypeSwitch}>
            {(
              [
                { key: 'expense', label: '支出分类', color: COLORS.expense },
                { key: 'income', label: '收入分类', color: COLORS.income },
                { key: 'transfer', label: '转账分类', color: COLORS.transfer },
                { key: 'account', label: '账户分类', color: COLORS.primary },
              ] as const
            ).map((item) => {
              const active = catType === item.key;
              return (
                <Pressable
                  key={item.key}
                  style={[
                    styles.catTypeBtn,
                    active && { backgroundColor: item.color },
                  ]}
                  onPress={() => setCatType(item.key)}
                >
                  <Text
                    style={[
                      styles.catTypeText,
                      active && { color: COLORS.textInverse },
                    ]}
                    numberOfLines={1}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.catTypeRow}>
            <Text style={[styles.catSubHint, dragState && { color: COLORS.accent, fontWeight: '700' }]}>
              {dragState
                ? '↕ 正在拖动排序，松手自动保存'
                : catType === 'account'
                  ? '点击分组展开账户类型 · 可新增或编辑'
                  : '点击一级分类展开子分类 · 长按可拖动排序'}
            </Text>
            <Pressable
              style={styles.addPrimaryBtn}
              onPress={() =>
                catType === 'account' ? openCreateAccType('asset') : openCreatePrimaryCat()
              }
            >
              <Text style={styles.addPrimaryBtnText}>
                {catType === 'account' ? '+ 新增账户类型' : '+ 新增一级分类'}
              </Text>
            </Pressable>
          </View>
        </View>
      )}

      <ScrollView
        scrollEnabled={!dragState}
        contentContainerStyle={[
          styles.scrollContent,
          section === 'categories' && styles.scrollContentAfterFixed,
        ]}
        showsVerticalScrollIndicator={false}
      >
        {section === 'categories' && (
          <>

            {catType === 'account' ? (
              <>
                {(
                  [
                    { kind: 'asset' as const, title: '资产账户类型', items: assetAccountTypes },
                    {
                      kind: 'liability' as const,
                      title: '信用 / 负债账户类型',
                      items: liabilityAccountTypes,
                    },
                  ] as const
                ).map((group) => {
                  const isExpanded = Boolean(expandedAccGroups[group.kind]);
                  const isLoaded = Boolean(loadedAccGroups[group.kind]);
                  return (
                    <View key={group.kind} style={styles.catCard}>
                      <View
                        style={[
                          styles.catCardHeader,
                          !isExpanded && styles.catCardHeaderCollapsed,
                        ]}
                      >
                        <Pressable
                          style={({ pressed }) => [
                            styles.catTitleWrap,
                            { flex: 1 },
                            pressed && { opacity: 0.7 },
                          ]}
                          onPress={() => toggleAccGroupExpand(group.kind)}
                        >
                          <Text style={styles.expandChevron}>{isExpanded ? '▾' : '▸'}</Text>
                          <Text style={styles.catParentName}>{group.title}</Text>
                        </Pressable>
                        <Pressable hitSlop={6} onPress={() => openCreateAccType(group.kind)}>
                          <Text style={styles.linkAction}>+ 新增</Text>
                        </Pressable>
                      </View>
                      {isLoaded && (
                        <View style={!isExpanded ? styles.collapsedBodyHidden : undefined}>
                          {group.items.length === 0 ? (
                            <Text style={styles.noSubHint}>暂无类型</Text>
                          ) : (
                            group.items.map((t) => {
                              const usedCount = snapshot.accounts.filter(
                                (a) => !a.isArchived && a.subType === t.id
                              ).length;
                              return (
                                <View key={t.id} style={styles.tagManageRow}>
                                  <View style={styles.tagLeft}>
                                    <Text style={styles.catParentIcon}>{t.icon}</Text>
                                    <Text style={styles.tagManageName}>{t.name}</Text>
                                    {t.isSystem && (
                                      <View style={styles.sysBadge}>
                                        <Text style={styles.sysBadgeText}>内置</Text>
                                      </View>
                                    )}
                                    {usedCount > 0 && (
                                      <Text style={styles.accTypeUsageText}>{usedCount} 个账户</Text>
                                    )}
                                  </View>
                                  <View style={styles.catHeaderActions}>
                                    <Pressable onPress={() => openEditAccType(t)}>
                                      <Text style={styles.linkActionMuted}>编辑</Text>
                                    </Pressable>
                                    {!t.isSystem && (
                                      <Pressable onPress={() => setConfirmDeleteAccType(t)}>
                                        <Text
                                          style={[styles.linkActionMuted, { color: COLORS.danger }]}
                                        >
                                          删除
                                        </Text>
                                      </Pressable>
                                    )}
                                  </View>
                                </View>
                              );
                            })
                          )}
                        </View>
                      )}
                    </View>
                  );
                })}
              </>
            ) : (
              displayedPrimaryCategories.map((parent) => {
                const rawChildren = childrenByParentId.get(parent.id) ?? [];
                const isExpanded = Boolean(expandedCatIds[parent.id]);
                const isLoaded = Boolean(loadedCatIds[parent.id]);
                const children =
                  dragState?.kind === 'secondary' && dragState.parentId === parent.id
                    ? dragState.order
                        .map((id) => rawChildren.find((c) => c.id === id))
                        .filter((c): c is Category => Boolean(c))
                    : rawChildren;
                const isDraggingParent =
                  dragState?.kind === 'primary' && dragState.draggingId === parent.id;

                return (
                  <View
                    key={parent.id}
                    style={[styles.catCard, isDraggingParent && styles.catCardDragging]}
                    onLayout={(e) => {
                      const { y, height } = e.nativeEvent.layout;
                      primaryLayoutsRef.current[parent.id] = { y, height };
                    }}
                  >
                    <View
                      style={[
                        styles.catCardHeader,
                        !isExpanded && styles.catCardHeaderCollapsed,
                      ]}
                    >
                      <Pressable
                        style={({ pressed }) => [
                          styles.catTitleWrap,
                          { flex: 1 },
                          pressed && !dragState && { opacity: 0.7 },
                        ]}
                        delayLongPress={240}
                        onPressIn={(e) => {
                          lastTouchRef.current = {
                            pageX: e.nativeEvent.pageX,
                            pageY: e.nativeEvent.pageY,
                          };
                        }}
                        onPress={() => togglePrimaryExpand(parent.id)}
                        onLongPress={() => startPrimaryDrag(parent.id)}
                      >
                        <Text style={styles.expandChevron}>{isExpanded ? '▾' : '▸'}</Text>
                        <Text style={styles.catParentIcon}>{parent.icon}</Text>
                        <Text style={styles.catParentName}>{parent.name}</Text>
                        {parent.isSystem && (
                          <View style={styles.sysBadge}>
                            <Text style={styles.sysBadgeText}>系统</Text>
                          </View>
                        )}
                      </Pressable>

                      <View style={styles.catHeaderActions}>
                        <Pressable hitSlop={6} onPress={() => openEditCat(parent)}>
                          <Text style={styles.linkActionMuted}>编辑</Text>
                        </Pressable>
                        <Pressable hitSlop={6} onPress={() => openCreateSubCat(parent)}>
                          <Text style={styles.linkAction}>+ 子分类</Text>
                        </Pressable>
                      </View>
                    </View>

                    {isLoaded && (
                      <View
                        style={[
                          styles.subCatsWrap,
                          !isExpanded && styles.collapsedBodyHidden,
                        ]}
                      >
                        {children.length === 0 ? (
                          <Text style={styles.noSubHint}>暂无二级分类，点击右上角“+ 子分类”添加</Text>
                        ) : (
                          children.map((sub) => {
                            const isDraggingSub =
                              dragState?.kind === 'secondary' && dragState.draggingId === sub.id;
                            return (
                              <Pressable
                                key={sub.id}
                                style={[styles.subCatPill, isDraggingSub && styles.subCatPillDragging]}
                                delayLongPress={240}
                                onLayout={(e) => {
                                  const { x, y, width, height } = e.nativeEvent.layout;
                                  if (!subLayoutsRef.current[parent.id]) {
                                    subLayoutsRef.current[parent.id] = {};
                                  }
                                  subLayoutsRef.current[parent.id]![sub.id] = { x, y, width, height };
                                }}
                                onPressIn={(e) => {
                                  lastTouchRef.current = {
                                    pageX: e.nativeEvent.pageX,
                                    pageY: e.nativeEvent.pageY,
                                  };
                                }}
                                onPress={() => openEditCat(sub)}
                                onLongPress={() =>
                                  startSecondaryDrag(
                                    parent.id,
                                    sub.id,
                                    rawChildren.map((c) => c.id)
                                  )
                                }
                              >
                                <Text
                                  style={[
                                    styles.subCatPillText,
                                    isDraggingSub && { color: COLORS.accent, fontWeight: '700' },
                                  ]}
                                >
                                  {sub.name}
                                </Text>
                              </Pressable>
                            );
                          })
                        )}
                      </View>
                    )}
                  </View>
                );
              })
            )}
          </>
        )}

        {section === 'tags' && (
          <View style={styles.sectionCard}>
            <View style={styles.cardHeaderRow}>
              <View>
                <Text style={styles.cardTitle}>自定义标签</Text>
                <Text style={styles.cardDesc}>用于跨分类聚合同一件事（如 #旅行 #装修）的花销</Text>
              </View>
              <Pressable
                style={styles.addPrimaryBtn}
                onPress={() => {
                  setEditingTag(null);
                  setTagNameInput('');
                  setTagColorInput(PRESET_TAG_COLORS[0]!);
                  setShowTagModal(true);
                }}
              >
                <Text style={styles.addPrimaryBtnText}>+ 新增标签</Text>
              </Pressable>
            </View>

            {activeTags.length === 0 ? (
              <Text style={styles.noSubHint}>暂无标签</Text>
            ) : (
              activeTags.map((tg) => (
                <View key={tg.id} style={styles.tagManageRow}>
                  <View style={styles.tagLeft}>
                    <View style={[styles.tagColorDot, { backgroundColor: tg.color }]} />
                    <Text style={styles.tagManageName}>#{tg.name}</Text>
                  </View>
                  <View style={styles.catHeaderActions}>
                    <Pressable
                      onPress={() => {
                        setEditingTag(tg);
                        setTagNameInput(tg.name);
                        setTagColorInput(tg.color);
                        setShowTagModal(true);
                      }}
                    >
                      <Text style={styles.linkActionMuted}>重命名</Text>
                    </Pressable>
                    <Pressable onPress={() => setConfirmDeleteTag(tg)}>
                      <Text style={[styles.linkActionMuted, { color: COLORS.danger }]}>删除</Text>
                    </Pressable>
                  </View>
                </View>
              ))
            )}
          </View>
        )}

        {section === 'merchants' && (
          <View style={styles.sectionCard}>
            <View style={styles.cardHeaderRow}>
              <View style={{ flex: 1, marginRight: 8 }}>
                <Text style={styles.cardTitle}>常用商户管理</Text>
                <Text style={styles.cardDesc}>
                  记账时可快速点选，重命名会自动同步到历史账单与商户统计
                </Text>
              </View>
              <Pressable
                style={styles.addPrimaryBtn}
                onPress={() => {
                  setEditingMerchant(null);
                  setMerchantNameInput('');
                  setShowMerchantModal(true);
                }}
              >
                <Text style={styles.addPrimaryBtnText}>+ 新增商户</Text>
              </Pressable>
            </View>

            {activeMerchants.length === 0 ? (
              <Text style={styles.noSubHint}>
                暂无商户，可点击右上角新增，或在记账时输入商户名自动收录
              </Text>
            ) : (
              activeMerchants.map((m) => {
                const txCount = snapshot.transactions.filter(
                  (tx) => tx.merchant === m.name
                ).length;
                return (
                  <View key={m.id} style={styles.tagManageRow}>
                    <View style={styles.tagLeft}>
                      <Text style={{ fontSize: 15 }}>🏪</Text>
                      <Text style={styles.tagManageName}>{m.name}</Text>
                      {txCount > 0 && (
                        <Text style={styles.accTypeUsageText}>{txCount} 笔</Text>
                      )}
                    </View>
                    <View style={styles.catHeaderActions}>
                      <Pressable
                        onPress={() => {
                          setEditingMerchant(m);
                          setMerchantNameInput(m.name);
                          setShowMerchantModal(true);
                        }}
                      >
                        <Text style={styles.linkActionMuted}>重命名</Text>
                      </Pressable>
                      <Pressable onPress={() => setConfirmDeleteMerchant(m)}>
                        <Text style={[styles.linkActionMuted, { color: COLORS.danger }]}>
                          删除
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })
            )}
          </View>
        )}

        {section === 'recurring' && (
          <RecurringManagePanel
            snapshot={snapshot}
            onNotify={(text, type = 'info') => showToast(text, type)}
          />
        )}

        {section === 'ocr' && (() => {
          const modeStatus = getActiveOcrModeLabel(snapshot.cloudOcrConfig);
          const learnedCount = Object.keys(snapshot.merchantCategoryMap ?? {}).length;
          return (
            <>
              <View style={styles.sectionCard}>
                <Text style={styles.cardTitle}>端侧双擎离线识图状态</Text>
                <View
                  style={[
                    styles.ocrStatusBanner,
                    {
                      backgroundColor: modeStatus.nativeAvailable
                        ? COLORS.expenseSoft
                        : COLORS.accentSoft,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.ocrStatusText,
                      {
                        color: modeStatus.nativeAvailable ? COLORS.expense : COLORS.accent,
                      },
                    ]}
                  >
                    {modeStatus.nativeAvailable ? '✅ ' : 'ℹ️ '}
                    {modeStatus.summary}
                  </Text>
                </View>
                <Text style={styles.cardDesc}>
                  • iOS 原生使用系统内置 Apple Vision（0MB 体积、NPU 加速）；Android 原生内置 Google ML Kit 中文离线模型（~5MB，无需谷歌服务断网直跑）。{'\n'}
                  • 本地商户分类自学习记忆：当前已记住 <Text style={{ fontWeight: '700' }}>{learnedCount}</Text> 个常用商户习惯。
                </Text>
              </View>

              <View style={styles.sectionCard}>
                <View style={styles.ocrSwitchHeader}>
                  <View style={{ flex: 1, marginRight: 10 }}>
                    <Text style={styles.cardTitle}>可选云端多模态视觉兜底</Text>
                    <Text style={styles.cardDesc}>
                      在当前 Expo Go / 浏览器免编译环境下开启后可直接选截图识图；在原生离线版中也可作为复杂长截图兜底。API Key 仅保存在本机。
                    </Text>
                  </View>
                  <Switch value={cloudEnabled} onValueChange={setCloudEnabled} />
                </View>

                <Text style={styles.fieldLabel}>快捷预设服务商（OpenAI 兼容格式）</Text>
                <View style={styles.subCatsWrap}>
                  <Pressable
                    style={styles.subCatPill}
                    onPress={() =>
                      applyCloudPreset('https://open.bigmodel.cn/api/paas/v4', 'glm-4v-flash')
                    }
                  >
                    <Text style={styles.subCatPillText}>智谱 AI (免费 glm-4v-flash)</Text>
                  </Pressable>
                  <Pressable
                    style={styles.subCatPill}
                    onPress={() =>
                      applyCloudPreset(
                        'https://api-inference.modelscope.cn/v1',
                        'Qwen/Qwen2.5-VL-72B-Instruct'
                      )
                    }
                  >
                    <Text style={styles.subCatPillText}>魔搭社区 (免费额度 Qwen-VL)</Text>
                  </Pressable>
                  <Pressable
                    style={styles.subCatPill}
                    onPress={() =>
                      applyCloudPreset(
                        'https://dashscope.aliyuncs.com/compatible-mode/v1',
                        'qwen-vl-max'
                      )
                    }
                  >
                    <Text style={styles.subCatPillText}>阿里云百炼 (Qwen-VL)</Text>
                  </Pressable>
                  <Pressable
                    style={styles.subCatPill}
                    onPress={() =>
                      applyCloudPreset(
                        'https://generativelanguage.googleapis.com/v1beta/openai',
                        'gemini-2.5-flash'
                      )
                    }
                  >
                    <Text style={styles.subCatPillText}>Google Gemini (AI Studio)</Text>
                  </Pressable>
                  <Pressable
                    style={styles.subCatPill}
                    onPress={() =>
                      applyCloudPreset('https://api.openai.com/v1', 'gpt-4o-mini')
                    }
                  >
                    <Text style={styles.subCatPillText}>OpenAI 兼容</Text>
                  </Pressable>
                </View>

                <Text style={styles.fieldLabel}>API Base URL</Text>
                <TextInput
                  style={styles.input}
                  value={cloudBaseUrl}
                  onChangeText={setCloudBaseUrl}
                  autoCapitalize="none"
                  placeholder="https://open.bigmodel.cn/api/paas/v4"
                  placeholderTextColor={COLORS.textMuted}
                />

                <Text style={styles.fieldLabel}>视觉模型名称 (Model)</Text>
                <TextInput
                  style={styles.input}
                  value={cloudModel}
                  onChangeText={setCloudModel}
                  autoCapitalize="none"
                  placeholder="glm-4v-flash"
                  placeholderTextColor={COLORS.textMuted}
                />

                <Text style={styles.fieldLabel}>API Key</Text>
                <TextInput
                  style={styles.input}
                  value={cloudApiKey}
                  onChangeText={(val) => {
                    const wasEmpty = cloudApiKey.trim().length === 0;
                    setCloudApiKey(val);
                    // 首次填入 Key 时自动打开开关；用户手动关闭开关后再保存则保持关闭
                    if (wasEmpty && val.trim().length > 0 && !snapshot.cloudOcrConfig?.apiKey) {
                      setCloudEnabled(true);
                    }
                  }}
                  autoCapitalize="none"
                  secureTextEntry
                  placeholder="填写服务商 API Key"
                  placeholderTextColor={COLORS.textMuted}
                />

                {(() => {
                  const matchedProfile = resolveOcrPromptProfile(cloudModel, cloudBaseUrl);
                  const isPromptCustomized =
                    cloudPromptInput.trim().length > 0 &&
                    cloudPromptInput.trim() !== matchedProfile.template.trim();

                  return (
                    <View style={{ marginTop: 6, gap: 6 }}>
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <Text style={[styles.fieldLabel, { marginTop: 0 }]}>
                          识图提示词（当前匹配：{matchedProfile.name}
                          {isPromptCustomized ? ' · 已自定义' : ' · 默认'}）
                        </Text>
                        <Pressable
                          onPress={() => {
                            const defPrompt = getDefaultOcrPrompt(cloudModel, cloudBaseUrl);
                            setCloudPromptInput(defPrompt);
                            setCloudCustomPromptsMap((prev) => {
                              const next = { ...prev };
                              delete next[matchedProfile.id];
                              return next;
                            });
                            showToast(
                              `已还原「${matchedProfile.name}」默认提示词（点击保存生效）`,
                              'info'
                            );
                          }}
                        >
                          <Text style={styles.linkAction}>↺ 一键还原默认</Text>
                        </Pressable>
                      </View>

                      <View style={styles.subCatsWrap}>
                        {OCR_PROMPT_PROFILE_LIST.map((p) => (
                          <Pressable
                            key={p.id}
                            style={[
                              styles.subCatPill,
                              matchedProfile.id === p.id && {
                                borderColor: COLORS.accent,
                                backgroundColor: COLORS.accentSoft,
                              },
                            ]}
                            onPress={() => {
                              setCloudPromptInput(p.template);
                              showToast(`已载入「${p.name}」默认模板`, 'info');
                            }}
                          >
                            <Text
                              style={[
                                styles.subCatPillText,
                                matchedProfile.id === p.id && { color: COLORS.accent },
                              ]}
                            >
                              {p.name}
                            </Text>
                          </Pressable>
                        ))}
                      </View>

                      <TextInput
                        style={[
                          styles.input,
                          {
                            height: 180,
                            textAlignVertical: 'top',
                            fontSize: 12,
                            lineHeight: 18,
                          },
                        ]}
                        value={cloudPromptInput}
                        onChangeText={setCloudPromptInput}
                        multiline
                        placeholder="可自由修改提示词；留空保存将自动使用当前模型内置默认提示词"
                        placeholderTextColor={COLORS.textMuted}
                      />

                      <Text style={{ fontSize: 11, color: COLORS.textMuted, lineHeight: 16 }}>
                        支持动态变量：
                        {OCR_PROMPT_PLACEHOLDERS.map((v) => v.key).join('、')}
                        （运行时自动替换为当前时间与你的账户/分类列表）。
                      </Text>
                    </View>
                  );
                })()}

                <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
                  <Pressable
                    style={[
                      styles.backupPrimaryBtn,
                      { flex: 1, backgroundColor: COLORS.primarySoft },
                      testingCloudOcr && { opacity: 0.6 },
                    ]}
                    disabled={testingCloudOcr}
                    onPress={async () => {
                      setTestingCloudOcr(true);
                      try {
                        const res = await testCloudOcrConnection({
                          enabled: true,
                          baseUrl: cloudBaseUrl.trim(),
                          apiKey: cloudApiKey.trim(),
                          model: cloudModel.trim() || 'glm-4v-flash',
                        });
                        showToast(res.message, res.ok ? 'success' : 'error');
                      } finally {
                        setTestingCloudOcr(false);
                      }
                    }}
                  >
                    <Text style={[styles.backupPrimaryText, { color: COLORS.textPrimary }]}>
                      {testingCloudOcr ? '测试中...' : '测试连接'}
                    </Text>
                  </Pressable>

                  <Pressable
                    style={[styles.backupPrimaryBtn, { flex: 1 }]}
                    onPress={() => {
                      const hasKey = cloudApiKey.trim().length > 0;
                      const nextEnabled = hasKey ? cloudEnabled : false;
                      const trimmedBaseUrl = cloudBaseUrl.trim();
                      const trimmedModel = cloudModel.trim() || 'glm-4v-flash';
                      const matchedProfile = resolveOcrPromptProfile(
                        trimmedModel,
                        trimmedBaseUrl
                      );
                      const trimmedPrompt = cloudPromptInput.trim();
                      const isCustom =
                        trimmedPrompt.length > 0 &&
                        trimmedPrompt !== matchedProfile.template.trim();

                      const nextCustomMap: Record<string, string> = {
                        ...cloudCustomPromptsMap,
                      };
                      if (isCustom) {
                        nextCustomMap[matchedProfile.id] = trimmedPrompt;
                      } else {
                        delete nextCustomMap[matchedProfile.id];
                      }

                      setCloudEnabled(nextEnabled);
                      setCloudCustomPromptsMap(nextCustomMap);
                      if (!trimmedPrompt) {
                        setCloudPromptInput(matchedProfile.template);
                      }

                      ledgerActions.saveCloudOcrConfig({
                        enabled: nextEnabled,
                        baseUrl: trimmedBaseUrl,
                        apiKey: cloudApiKey.trim(),
                        model: trimmedModel,
                        customPrompt: isCustom ? trimmedPrompt : undefined,
                        customPromptsByModel:
                          Object.keys(nextCustomMap).length > 0 ? nextCustomMap : undefined,
                      });
                      showToast(
                        nextEnabled
                          ? `识图配置与提示词已保存${isCustom ? '（自定义提示词生效）' : '（使用内置默认提示词）'}`
                          : hasKey
                            ? '识图配置已保存（云端兜底开关当前为关闭）'
                            : '识图配置已保存（未填写 Key 已保持关闭）',
                        'success'
                      );
                    }}
                  >
                    <Text style={styles.backupPrimaryText}>保存识图配置</Text>
                  </Pressable>
                </View>
              </View>

              <View style={styles.sectionCard}>
                <Text style={styles.cardTitle}>如何激活手机纯离线原生 OCR？</Text>
                <Text style={styles.cardDesc}>
                  本项目已内置完整的 `modules/native-ocr` 原生模块。当你准备生成独立安装包脱离 Expo Go 时，执行云端构建：{'\n'}
                  `npx eas-cli@latest build --profile development`{'\n'}
                  安装到手机后无需任何 API Key，即可直接调用手机 NPU 硬件加速离线识图。
                </Text>
              </View>
            </>
          );
        })()}

        {section === 'backup' && (
          <>
            <CloudSyncCard
              onNotify={(text, type = 'info') => showToast(text, type)}
            />

            <CsvImportExportCard
              snapshot={snapshot}
              onNotify={(text, type = 'info') => showToast(text, type)}
            />

            <View style={styles.sectionCard}>
              <Text style={styles.cardTitle}>离线本地账本统计</Text>
              <Text style={styles.cardDesc}>
                当前所有数据均安全存储在设备本地（手机端使用 SQLite，浏览器端使用本地持久化存储），无需联网即可秒开记账。
              </Text>
              <View style={styles.statsGrid}>
                <View style={styles.statBox}>
                  <Text style={styles.statNum}>{snapshot.accounts.length}</Text>
                  <Text style={styles.statLabel}>账户数</Text>
                </View>
                <View style={styles.statBox}>
                  <Text style={styles.statNum}>{snapshot.categories.length}</Text>
                  <Text style={styles.statLabel}>一二级分类</Text>
                </View>
                <View style={styles.statBox}>
                  <Text style={styles.statNum}>{snapshot.transactions.length}</Text>
                  <Text style={styles.statLabel}>累计流水笔数</Text>
                </View>
              </View>
            </View>

            <View style={styles.sectionCard}>
              <Text style={styles.cardTitle}>JSON 备份导出与恢复</Text>
              <Text style={styles.cardDesc}>
                定期导出 JSON 备份文件可防止换机或清理缓存丢失账目；表结构已完整包含 UUID 与时间戳，未来也可平滑导入云端。
              </Text>

              <View style={styles.backupBtnsCol}>
                <Pressable style={styles.backupPrimaryBtn} onPress={handleExportBackup}>
                  <Text style={styles.backupPrimaryText}>📤 导出 / 分享全量 JSON 备份</Text>
                </Pressable>

                <Pressable
                  style={styles.backupSecondaryBtn}
                  onPress={() => {
                    setBackupJsonText(ledgerActions.exportBackupJson());
                    setShowBackupModal('export');
                  }}
                >
                  <Text style={styles.backupSecondaryText}>📋 查看或复制备份 JSON 文本</Text>
                </Pressable>

                <Pressable
                  style={styles.backupSecondaryBtn}
                  onPress={() => {
                    setBackupJsonText('');
                    setShowBackupModal('import');
                  }}
                >
                  <Text style={styles.backupSecondaryText}>📥 粘贴 JSON 恢复账本数据</Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.sectionCard}>
              <Text style={[styles.cardTitle, { color: COLORS.danger }]}>危险区域</Text>
              <Text style={styles.cardDesc}>
                清空所有已记录的流水并恢复到初始默认账户与分类状态（操作前建议先导出备份）。
              </Text>
              <Pressable
                style={styles.dangerOutlineBtn}
                onPress={() => setConfirmReset(true)}
              >
                <Text style={styles.dangerOutlineText}>重置并清空本地账本</Text>
              </Pressable>
            </View>
          </>
        )}
      </ScrollView>

      {/* 新增/编辑分类弹窗 */}
      <Modal
        visible={showCatModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowCatModal(false)}
      >
        <Pressable
          onLayout={kb.onLayout}
          style={[styles.backdrop, kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom }]}
          onPress={() => setShowCatModal(false)}
        >
          <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>
              {editingCat
                ? `编辑分类「${editingCat.name}」`
                : parentCatForNew
                  ? `在「${parentCatForNew.name}」下新增二级分类`
                  : `新增一级${
                      catType === 'income'
                        ? '收入'
                        : catType === 'transfer'
                          ? '转账'
                          : '支出'
                    }分类`}
            </Text>

            <Text style={styles.fieldLabel}>分类名称</Text>
            <AutoFocusTextInput
              focusWhen={showCatModal}
              style={styles.input}
              value={catNameInput}
              onChangeText={setCatNameInput}
              placeholder="例如：下午茶、宠物开销"
              placeholderTextColor={COLORS.textMuted}
            />

            {!parentCatForNew && !editingCat?.parentId && (
              <>
                <Text style={styles.fieldLabel}>选择图标</Text>
                <View style={styles.iconGrid}>
                  {PRESET_CATEGORY_ICONS.map((ic) => (
                    <Pressable
                      key={ic}
                      style={[styles.iconBox, catIconInput === ic && styles.iconBoxActive]}
                      onPress={() => setCatIconInput(ic)}
                    >
                      <Text style={{ fontSize: 18 }}>{ic}</Text>
                    </Pressable>
                  ))}
                </View>
              </>
            )}

            <View style={styles.modalBtns}>
              {editingCat && !editingCat.isSystem && (
                <Pressable
                  style={[styles.modalBtn, { backgroundColor: '#FEE2E2' }]}
                  onPress={() => {
                    const target = editingCat;
                    setShowCatModal(false);
                    setConfirmDeleteCat(target);
                  }}
                >
                  <Text style={[styles.cancelBtnText, { color: COLORS.danger }]}>删除</Text>
                </Pressable>
              )}
              <Pressable
                style={[styles.modalBtn, { backgroundColor: COLORS.primarySoft }]}
                onPress={() => setShowCatModal(false)}
              >
                <Text style={styles.cancelBtnText}>取消</Text>
              </Pressable>
              <Pressable
                style={[styles.modalBtn, { backgroundColor: COLORS.primary }]}
                onPress={handleSaveCategory}
              >
                <Text style={styles.saveBtnText}>保存</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* 新增/编辑账户分类（账户类型）弹窗 */}
      <Modal
        visible={showAccTypeModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowAccTypeModal(false)}
      >
        <Pressable
          onLayout={kb.onLayout}
          style={[styles.backdrop, kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom }]}
          onPress={() => setShowAccTypeModal(false)}
        >
          <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>
              {editingAccType ? `编辑账户类型「${editingAccType.name}」` : '新增账户类型'}
            </Text>

            <Text style={styles.fieldLabel}>所属大类</Text>
            <View style={styles.accKindSegment}>
              <Pressable
                style={[
                  styles.accKindBtn,
                  accTypeKindInput === 'asset' && styles.accKindBtnActive,
                ]}
                onPress={() => setAccTypeKindInput('asset')}
              >
                <Text
                  style={[
                    styles.accKindBtnText,
                    accTypeKindInput === 'asset' && styles.accKindBtnTextActive,
                  ]}
                >
                  资产账户
                </Text>
              </Pressable>
              <Pressable
                style={[
                  styles.accKindBtn,
                  accTypeKindInput === 'liability' && styles.accKindBtnActive,
                ]}
                onPress={() => setAccTypeKindInput('liability')}
              >
                <Text
                  style={[
                    styles.accKindBtnText,
                    accTypeKindInput === 'liability' && styles.accKindBtnTextActive,
                  ]}
                >
                  信用 / 负债账户
                </Text>
              </Pressable>
            </View>

            <Text style={styles.fieldLabel}>类型名称</Text>
            <AutoFocusTextInput
              focusWhen={showAccTypeModal}
              style={styles.input}
              value={accTypeNameInput}
              onChangeText={setAccTypeNameInput}
              placeholder="例如：基金理财、公积金、数字钱包"
              placeholderTextColor={COLORS.textMuted}
            />

            <Text style={styles.fieldLabel}>选择图标</Text>
            <View style={styles.iconGrid}>
              {PRESET_ACCOUNT_TYPE_ICONS.map((ic) => (
                <Pressable
                  key={ic}
                  style={[styles.iconBox, accTypeIconInput === ic && styles.iconBoxActive]}
                  onPress={() => setAccTypeIconInput(ic)}
                >
                  <Text style={{ fontSize: 18 }}>{ic}</Text>
                </Pressable>
              ))}
            </View>

            <View style={styles.modalBtns}>
              <Pressable
                style={[styles.modalBtn, { backgroundColor: COLORS.primarySoft }]}
                onPress={() => setShowAccTypeModal(false)}
              >
                <Text style={styles.cancelBtnText}>取消</Text>
              </Pressable>
              <Pressable
                style={[styles.modalBtn, { backgroundColor: COLORS.primary }]}
                onPress={handleSaveAccType}
              >
                <Text style={styles.saveBtnText}>保存</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* 新增/编辑标签弹窗 */}
      <Modal
        visible={showTagModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowTagModal(false)}
      >
        <Pressable
          onLayout={kb.onLayout}
          style={[styles.backdrop, kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom }]}
          onPress={() => setShowTagModal(false)}
        >
          <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>{editingTag ? '编辑标签' : '新增标签'}</Text>

            <Text style={styles.fieldLabel}>标签名称（无需输入 #）</Text>
            <AutoFocusTextInput
              focusWhen={showTagModal}
              style={styles.input}
              value={tagNameInput}
              onChangeText={setTagNameInput}
              placeholder="例如：三亚旅行、装修"
              placeholderTextColor={COLORS.textMuted}
            />

            <Text style={styles.fieldLabel}>标签颜色</Text>
            <View style={styles.colorRow}>
              {PRESET_TAG_COLORS.map((c) => (
                <Pressable
                  key={c}
                  style={[
                    styles.colorCircle,
                    { backgroundColor: c },
                    tagColorInput === c && styles.colorCircleActive,
                  ]}
                  onPress={() => setTagColorInput(c)}
                />
              ))}
            </View>

            <View style={styles.modalBtns}>
              <Pressable
                style={[styles.modalBtn, { backgroundColor: COLORS.primarySoft }]}
                onPress={() => setShowTagModal(false)}
              >
                <Text style={styles.cancelBtnText}>取消</Text>
              </Pressable>
              <Pressable
                style={[styles.modalBtn, { backgroundColor: COLORS.primary }]}
                onPress={handleSaveTag}
              >
                <Text style={styles.saveBtnText}>保存</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* 新增/编辑商户弹窗 */}
      <Modal
        visible={showMerchantModal}
        transparent
        animationType="fade"
        onRequestClose={() => setShowMerchantModal(false)}
      >
        <Pressable
          onLayout={kb.onLayout}
          style={[styles.backdrop, kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom }]}
          onPress={() => setShowMerchantModal(false)}
        >
          <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>{editingMerchant ? '重命名商户' : '新增商户'}</Text>

            <Text style={styles.fieldLabel}>商户名称</Text>
            <AutoFocusTextInput
              focusWhen={showMerchantModal}
              style={styles.input}
              value={merchantNameInput}
              onChangeText={setMerchantNameInput}
              placeholder="例如：瑞幸咖啡、盒马鲜生、山姆"
              placeholderTextColor={COLORS.textMuted}
            />

            <View style={styles.modalBtns}>
              <Pressable
                style={[styles.modalBtn, { backgroundColor: COLORS.primarySoft }]}
                onPress={() => setShowMerchantModal(false)}
              >
                <Text style={styles.cancelBtnText}>取消</Text>
              </Pressable>
              <Pressable
                style={[styles.modalBtn, { backgroundColor: COLORS.primary }]}
                onPress={handleSaveMerchant}
              >
                <Text style={styles.saveBtnText}>保存</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* JSON 备份查看 / 导入弹窗 */}
      <Modal
        visible={showBackupModal !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setShowBackupModal(null)}
      >
        <Pressable
          onLayout={kb.onLayout}
          style={[styles.backdrop, kb.paddingBottom > 0 && { paddingBottom: kb.paddingBottom }]}
          onPress={() => setShowBackupModal(null)}
        >
          <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>
              {showBackupModal === 'export' ? '备份 JSON 数据' : '从备份 JSON 恢复账本'}
            </Text>
            <Text style={styles.cardDesc}>
              {showBackupModal === 'export'
                ? '可全选复制下方 JSON 文本妥善保存：'
                : '将之前导出的备份 JSON 粘贴至下方，确认后将覆盖恢复当前账本并自动校准所有账户余额：'}
            </Text>

            <TextInput
              style={styles.jsonTextArea}
              value={backupJsonText}
              onChangeText={setBackupJsonText}
              multiline
              editable={showBackupModal === 'import'}
              selectTextOnFocus={showBackupModal === 'export'}
              placeholder='{"version": 1, "accounts": [...], ...}'
              placeholderTextColor={COLORS.textMuted}
            />

            <View style={styles.modalBtns}>
              <Pressable
                style={[styles.modalBtn, { backgroundColor: COLORS.primarySoft }]}
                onPress={() => setShowBackupModal(null)}
              >
                <Text style={styles.cancelBtnText}>关闭</Text>
              </Pressable>
              {showBackupModal === 'import' && (
                <Pressable
                  style={[styles.modalBtn, { backgroundColor: COLORS.primary }]}
                  onPress={handleImportBackup}
                >
                  <Text style={styles.saveBtnText}>确认恢复数据</Text>
                </Pressable>
              )}
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      <ConfirmDialog
        visible={confirmDeleteAccType !== null}
        title="删除账户类型"
        message={
          confirmDeleteAccType
            ? `确认删除账户类型「${confirmDeleteAccType.name}」吗？`
            : ''
        }
        confirmLabel="确认删除"
        destructive
        onCancel={() => setConfirmDeleteAccType(null)}
        onConfirm={() => {
          if (!confirmDeleteAccType) return;
          try {
            ledgerActions.deleteAccountType(confirmDeleteAccType.id);
            showToast('账户类型已删除', 'success');
          } catch (err: any) {
            showToast(err?.message || '删除失败', 'error');
          }
          setConfirmDeleteAccType(null);
        }}
      />

      <ConfirmDialog
        visible={confirmDeleteCat !== null}
        title="删除分类"
        message={
          confirmDeleteCat
            ? `确认移除分类「${confirmDeleteCat.name}」吗？若该分类已被历史账单使用，系统将自动归档隐藏以保留历史统计完整。`
            : ''
        }
        confirmLabel="确认移除"
        destructive
        onCancel={() => setConfirmDeleteCat(null)}
        onConfirm={() => {
          if (!confirmDeleteCat) return;
          try {
            ledgerActions.archiveOrDeleteCategory(confirmDeleteCat.id);
            showToast('分类已移除', 'success');
          } catch (err: any) {
            showToast(err?.message || '操作失败', 'error');
          }
          setConfirmDeleteCat(null);
        }}
      />

      <ConfirmDialog
        visible={confirmDeleteMerchant !== null}
        title="删除商户"
        message={
          confirmDeleteMerchant
            ? `确认从常用商户列表移除「${confirmDeleteMerchant.name}」吗？（已记录的历史账单商户文字不会丢失）`
            : ''
        }
        confirmLabel="确认删除"
        destructive
        onCancel={() => setConfirmDeleteMerchant(null)}
        onConfirm={() => {
          if (!confirmDeleteMerchant) return;
          ledgerActions.deleteMerchant(confirmDeleteMerchant.id);
          setConfirmDeleteMerchant(null);
          showToast('商户已删除', 'success');
        }}
      />

      <ConfirmDialog
        visible={confirmDeleteTag !== null}
        title="删除标签"
        message={confirmDeleteTag ? `确认删除标签 #${confirmDeleteTag.name} 吗？` : ''}
        confirmLabel="确认删除"
        destructive
        onCancel={() => setConfirmDeleteTag(null)}
        onConfirm={() => {
          if (!confirmDeleteTag) return;
          ledgerActions.deleteTag(confirmDeleteTag.id);
          setConfirmDeleteTag(null);
          showToast('标签已删除', 'success');
        }}
      />

      <ConfirmDialog
        visible={confirmReset}
        title="重置本地账本"
        message="确认清空所有已记录的账单并恢复为初始默认账户与分类吗？此操作不可撤销。若已登录云同步，被清空的数据会在下次同步时从云端及其他设备一并删除。"
        confirmLabel="确认重置"
        destructive
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => {
          ledgerActions.resetAllData();
          setConfirmReset(false);
          showToast('账本已重置为初始状态', 'success');
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.bgCanvas,
  },
  topSwitchWrap: {
    paddingHorizontal: 10,
    paddingTop: 8,
  },
  topSwitch: {
    flexDirection: 'row',
    backgroundColor: '#E5E7EB',
    borderRadius: 12,
    padding: 3,
  },
  topSwitchBtn: {
    flex: 1,
    paddingVertical: 5,
    borderRadius: 10,
    alignItems: 'center',
  },
  topSwitchBtnActive: {
    backgroundColor: COLORS.bgCard,
  },
  topSwitchText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  topSwitchTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },
  scrollContent: {
    padding: 10,
    paddingBottom: 68,
    gap: 8,
  },
  catFixedHeader: {
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 6,
    gap: 6,
    backgroundColor: COLORS.bgCanvas,
  },
  scrollContentAfterFixed: {
    paddingTop: 2,
  },
  catTypeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  catSubHint: {
    fontSize: 12,
    color: COLORS.textMuted,
    flex: 1,
  },
  catTypeSwitch: {
    flexDirection: 'row',
    backgroundColor: COLORS.bgCard,
    borderRadius: 11,
    padding: 3,
    gap: 3,
  },
  catTypeBtn: {
    flex: 1,
    paddingHorizontal: 4,
    paddingVertical: 6,
    borderRadius: 9,
    alignItems: 'center',
  },
  catTypeText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  accTypeUsageText: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginLeft: 4,
  },
  accKindSegment: {
    flexDirection: 'row',
    backgroundColor: COLORS.bgMuted,
    borderRadius: 10,
    padding: 3,
    gap: 4,
  },
  accKindBtn: {
    flex: 1,
    paddingVertical: 7,
    borderRadius: 8,
    alignItems: 'center',
  },
  accKindBtnActive: {
    backgroundColor: COLORS.primary,
  },
  accKindBtnText: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  accKindBtnTextActive: {
    color: COLORS.textInverse,
  },
  addPrimaryBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 10,
  },
  addPrimaryBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  catCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 9,
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  catCardDragging: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
  },
  subCatPillDragging: {
    borderColor: COLORS.accent,
    backgroundColor: COLORS.accentSoft,
    borderWidth: 1.5,
  },
  catCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 6,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  catCardHeaderCollapsed: {
    paddingBottom: 0,
    borderBottomWidth: 0,
  },
  collapsedBodyHidden: {
    display: 'none',
  },
  expandChevron: {
    fontSize: 13,
    color: COLORS.textMuted,
    width: 14,
    textAlign: 'center',
  },
  catTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  catParentIcon: {
    fontSize: 20,
  },
  catParentName: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  sysBadge: {
    backgroundColor: COLORS.primarySoft,
    paddingHorizontal: 4,
    paddingVertical: 2,
    borderRadius: 5,
  },
  sysBadgeText: {
    fontSize: 10,
    color: COLORS.textMuted,
    fontWeight: '600',
  },
  catHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  linkAction: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.accent,
  },
  linkActionMuted: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  subCatsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    paddingTop: 6,
  },
  noSubHint: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  subCatPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 9,
  },
  subCatPillText: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  subDeleteMark: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  sectionCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    padding: 10,
    gap: 8,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 6,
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
  tagManageRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 7,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  tagLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  tagColorDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  tagManageName: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  statsGrid: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 3,
  },
  statBox: {
    flex: 1,
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    padding: 8,
    alignItems: 'center',
  },
  statNum: {
    fontSize: 20,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  statLabel: {
    fontSize: 11,
    color: COLORS.textMuted,
    marginTop: 3,
  },
  backupBtnsCol: {
    gap: 6,
    marginTop: 3,
  },
  backupPrimaryBtn: {
    backgroundColor: COLORS.primary,
    paddingVertical: 8,
    borderRadius: 12,
    alignItems: 'center',
  },
  backupPrimaryText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  backupSecondaryBtn: {
    backgroundColor: COLORS.primarySoft,
    paddingVertical: 8,
    borderRadius: 12,
    alignItems: 'center',
  },
  backupSecondaryText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  dangerOutlineBtn: {
    borderWidth: 1,
    borderColor: '#FCA5A5',
    backgroundColor: '#FEF2F2',
    paddingVertical: 7,
    borderRadius: 12,
    alignItems: 'center',
  },
  dangerOutlineText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.danger,
  },
  ocrStatusBanner: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 11,
  },
  ocrStatusText: {
    fontSize: 13,
    fontWeight: '700',
  },
  ocrSwitchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  backdrop: {
    flex: 1,
    backgroundColor: COLORS.bgOverlay,
    justifyContent: 'flex-end',
  },
  modalCard: {
    backgroundColor: COLORS.bgCard,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 13,
    paddingBottom: 21,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginBottom: 5,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginTop: 6,
    marginBottom: 4,
  },
  input: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 9,
    paddingVertical: 6,
    fontSize: 15,
    color: COLORS.textPrimary,
  },
  iconGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
  },
  iconBox: {
    width: 38,
    height: 38,
    borderRadius: 10,
    backgroundColor: COLORS.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBoxActive: {
    borderWidth: 2,
    borderColor: COLORS.primary,
    backgroundColor: COLORS.bgCard,
  },
  colorRow: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 3,
  },
  colorCircle: {
    width: 32,
    height: 32,
    borderRadius: 12,
  },
  colorCircleActive: {
    borderWidth: 3,
    borderColor: COLORS.textPrimary,
  },
  jsonTextArea: {
    marginTop: 6,
    height: 190,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    padding: 8,
    fontSize: 12,
    color: COLORS.textPrimary,
    textAlignVertical: 'top',
  },
  modalBtns: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 12,
  },
  modalBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 12,
    alignItems: 'center',
  },
  cancelBtnText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textSecondary,
  },
  saveBtnText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textInverse,
  },
});
