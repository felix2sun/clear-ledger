import React, { useEffect, useMemo, useState } from 'react';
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
import { ConfirmDialog, ToastBanner } from '../components/ConfirmDialog';
import { CsvImportExportCard, RecurringManagePanel } from '../components/V3ManagePanels';
import { COLORS, PRESET_CATEGORY_ICONS, PRESET_TAG_COLORS } from '../constants/theme';
import { getActiveOcrModeLabel } from '../ocr/ocrService';
import { ledgerActions } from '../store/ledgerStore';
import { Category, CategoryType, LedgerSnapshot, Tag } from '../types/ledger';

export type ManageSectionKey = 'categories' | 'tags' | 'recurring' | 'ocr' | 'backup';

export interface ManageScreenProps {
  snapshot: LedgerSnapshot;
  initialSection?: ManageSectionKey;
}

export function ManageScreen({ snapshot, initialSection }: ManageScreenProps) {
  const [section, setSection] = useState<ManageSectionKey>(initialSection ?? 'categories');
  const [catType, setCatType] = useState<CategoryType>('expense');

  useEffect(() => {
    if (initialSection) {
      setSection(initialSection);
    }
  }, [initialSection]);

  // 云端识图可选配置表单
  const [cloudEnabled, setCloudEnabled] = useState(
    Boolean(snapshot.cloudOcrConfig?.enabled)
  );
  const [cloudBaseUrl, setCloudBaseUrl] = useState(
    snapshot.cloudOcrConfig?.baseUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  );
  const [cloudApiKey, setCloudApiKey] = useState(snapshot.cloudOcrConfig?.apiKey || '');
  const [cloudModel, setCloudModel] = useState(
    snapshot.cloudOcrConfig?.model || 'qwen-vl-max'
  );

  useEffect(() => {
    if (snapshot.cloudOcrConfig) {
      setCloudEnabled(snapshot.cloudOcrConfig.enabled);
      setCloudBaseUrl(snapshot.cloudOcrConfig.baseUrl);
      setCloudApiKey(snapshot.cloudOcrConfig.apiKey);
      setCloudModel(snapshot.cloudOcrConfig.model);
    }
  }, [snapshot.cloudOcrConfig]);

  // 分类编辑弹窗
  const [showCatModal, setShowCatModal] = useState(false);
  const [editingCat, setEditingCat] = useState<Category | null>(null);
  const [parentCatForNew, setParentCatForNew] = useState<Category | null>(null);
  const [catNameInput, setCatNameInput] = useState('');
  const [catIconInput, setCatIconInput] = useState('🍜');

  // 标签编辑弹窗
  const [showTagModal, setShowTagModal] = useState(false);
  const [editingTag, setEditingTag] = useState<Tag | null>(null);
  const [tagNameInput, setTagNameInput] = useState('');
  const [tagColorInput, setTagColorInput] = useState(PRESET_TAG_COLORS[0]!);

  // 备份导入导出弹窗
  const [showBackupModal, setShowBackupModal] = useState<'export' | 'import' | null>(null);
  const [backupJsonText, setBackupJsonText] = useState('');

  // 删除确认
  const [confirmDeleteCat, setConfirmDeleteCat] = useState<Category | null>(null);
  const [confirmDeleteTag, setConfirmDeleteTag] = useState<Tag | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const [toast, setToast] = useState<{ text: string; type: 'info' | 'error' | 'success' } | null>(
    null
  );

  const showToast = (text: string, type: 'info' | 'error' | 'success' = 'info') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 2600);
  };

  const primaryCategories = useMemo(
    () =>
      snapshot.categories.filter(
        (c) => !c.isArchived && c.type === catType && c.parentId === null
      ),
    [snapshot.categories, catType]
  );

  const activeTags = useMemo(
    () => snapshot.tags.filter((t) => !t.isArchived),
    [snapshot.tags]
  );

  const openCreatePrimaryCat = () => {
    setEditingCat(null);
    setParentCatForNew(null);
    setCatNameInput('');
    setCatIconInput('🍜');
    setShowCatModal(true);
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
      ledgerActions.saveCategory({
        id: editingCat?.id,
        parentId: editingCat ? editingCat.parentId : parentCatForNew?.id ?? null,
        type: editingCat ? editingCat.type : catType,
        name: catNameInput,
        icon: catIconInput,
        color:
          editingCat?.color ??
          parentCatForNew?.color ??
          (catType === 'income' ? COLORS.income : COLORS.expense),
      });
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
    <View style={styles.screen}>
      <ToastBanner message={toast?.text ?? null} type={toast?.type} />

      {/* 顶部五模块切换 */}
      <View style={styles.topSwitchWrap}>
        <View style={styles.topSwitch}>
          {(
            [
              { key: 'categories', label: '分类' },
              { key: 'tags', label: '#标签' },
              { key: 'recurring', label: '周期' },
              { key: 'ocr', label: '识图' },
              { key: 'backup', label: '导入备份' },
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

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {section === 'categories' && (
          <>
            <View style={styles.catTypeRow}>
              <View style={styles.catTypeSwitch}>
                <Pressable
                  style={[
                    styles.catTypeBtn,
                    catType === 'expense' && { backgroundColor: COLORS.expense },
                  ]}
                  onPress={() => setCatType('expense')}
                >
                  <Text
                    style={[
                      styles.catTypeText,
                      catType === 'expense' && { color: COLORS.textInverse },
                    ]}
                  >
                    支出分类
                  </Text>
                </Pressable>
                <Pressable
                  style={[
                    styles.catTypeBtn,
                    catType === 'income' && { backgroundColor: COLORS.income },
                  ]}
                  onPress={() => setCatType('income')}
                >
                  <Text
                    style={[
                      styles.catTypeText,
                      catType === 'income' && { color: COLORS.textInverse },
                    ]}
                  >
                    收入分类
                  </Text>
                </Pressable>
              </View>

              <Pressable style={styles.addPrimaryBtn} onPress={openCreatePrimaryCat}>
                <Text style={styles.addPrimaryBtnText}>+ 新增一级分类</Text>
              </Pressable>
            </View>

            {primaryCategories.map((parent) => {
              const children = snapshot.categories.filter(
                (c) => !c.isArchived && c.parentId === parent.id
              );
              return (
                <View key={parent.id} style={styles.catCard}>
                  <View style={styles.catCardHeader}>
                    <View style={styles.catTitleWrap}>
                      <Text style={styles.catParentIcon}>{parent.icon}</Text>
                      <Text style={styles.catParentName}>{parent.name}</Text>
                      {parent.isSystem && (
                        <View style={styles.sysBadge}>
                          <Text style={styles.sysBadgeText}>系统</Text>
                        </View>
                      )}
                    </View>

                    <View style={styles.catHeaderActions}>
                      <Pressable onPress={() => openCreateSubCat(parent)}>
                        <Text style={styles.linkAction}>+ 子分类</Text>
                      </Pressable>
                      <Pressable onPress={() => openEditCat(parent)}>
                        <Text style={styles.linkActionMuted}>编辑</Text>
                      </Pressable>
                      {!parent.isSystem && (
                        <Pressable onPress={() => setConfirmDeleteCat(parent)}>
                          <Text style={[styles.linkActionMuted, { color: COLORS.danger }]}>
                            删除
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  </View>

                  <View style={styles.subCatsWrap}>
                    {children.length === 0 ? (
                      <Text style={styles.noSubHint}>暂无二级分类，点击右上角“+ 子分类”添加</Text>
                    ) : (
                      children.map((sub) => (
                        <Pressable
                          key={sub.id}
                          style={styles.subCatPill}
                          onPress={() => openEditCat(sub)}
                          onLongPress={() => {
                            if (!sub.isSystem) setConfirmDeleteCat(sub);
                          }}
                        >
                          <Text style={styles.subCatPillText}>
                            {sub.icon} {sub.name}
                          </Text>
                          {!sub.isSystem && (
                            <Pressable
                              hitSlop={6}
                              onPress={() => setConfirmDeleteCat(sub)}
                            >
                              <Text style={styles.subDeleteMark}>✕</Text>
                            </Pressable>
                          )}
                        </Pressable>
                      ))
                    )}
                  </View>
                </View>
              );
            })}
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
                    onPress={() => {
                      setCloudBaseUrl('https://dashscope.aliyuncs.com/compatible-mode/v1');
                      setCloudModel('qwen-vl-max');
                    }}
                  >
                    <Text style={styles.subCatPillText}>阿里云百炼 (Qwen-VL)</Text>
                  </Pressable>
                  <Pressable
                    style={styles.subCatPill}
                    onPress={() => {
                      setCloudBaseUrl('https://api.siliconflow.cn/v1');
                      setCloudModel('Qwen/Qwen2.5-VL-72B-Instruct');
                    }}
                  >
                    <Text style={styles.subCatPillText}>硅基流动 (SiliconFlow)</Text>
                  </Pressable>
                  <Pressable
                    style={styles.subCatPill}
                    onPress={() => {
                      setCloudBaseUrl('https://api.openai.com/v1');
                      setCloudModel('gpt-4o-mini');
                    }}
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
                  placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1"
                  placeholderTextColor={COLORS.textMuted}
                />

                <Text style={styles.fieldLabel}>视觉模型名称 (Model)</Text>
                <TextInput
                  style={styles.input}
                  value={cloudModel}
                  onChangeText={setCloudModel}
                  autoCapitalize="none"
                  placeholder="qwen-vl-max"
                  placeholderTextColor={COLORS.textMuted}
                />

                <Text style={styles.fieldLabel}>API Key</Text>
                <TextInput
                  style={styles.input}
                  value={cloudApiKey}
                  onChangeText={setCloudApiKey}
                  autoCapitalize="none"
                  secureTextEntry
                  placeholder="sk-..."
                  placeholderTextColor={COLORS.textMuted}
                />

                <Pressable
                  style={[styles.backupPrimaryBtn, { marginTop: 6 }]}
                  onPress={() => {
                    const hasKey = cloudApiKey.trim().length > 0;
                    const nextEnabled = hasKey ? cloudEnabled || true : false;
                    setCloudEnabled(nextEnabled);
                    ledgerActions.saveCloudOcrConfig({
                      enabled: nextEnabled,
                      baseUrl: cloudBaseUrl.trim(),
                      apiKey: cloudApiKey.trim(),
                      model: cloudModel.trim() || 'qwen-vl-max',
                    });
                    showToast(
                      nextEnabled
                        ? '识图 API 配置已保存到本机并启用'
                        : '识图配置已保存（未填写 Key 已保持关闭）',
                      'success'
                    );
                  }}
                >
                  <Text style={styles.backupPrimaryText}>保存识图配置</Text>
                </Pressable>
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
        animationType="slide"
        onRequestClose={() => setShowCatModal(false)}
      >
        <Pressable style={styles.backdrop} onPress={() => setShowCatModal(false)}>
          <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>
              {editingCat
                ? `编辑分类「${editingCat.name}」`
                : parentCatForNew
                  ? `在「${parentCatForNew.name}」下新增二级分类`
                  : `新增一级${catType === 'income' ? '收入' : '支出'}分类`}
            </Text>

            <Text style={styles.fieldLabel}>分类名称</Text>
            <TextInput
              style={styles.input}
              value={catNameInput}
              onChangeText={setCatNameInput}
              placeholder="例如：下午茶、宠物开销"
              placeholderTextColor={COLORS.textMuted}
            />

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

            <View style={styles.modalBtns}>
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

      {/* 新增/编辑标签弹窗 */}
      <Modal
        visible={showTagModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowTagModal(false)}
      >
        <Pressable style={styles.backdrop} onPress={() => setShowTagModal(false)}>
          <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>{editingTag ? '编辑标签' : '新增标签'}</Text>

            <Text style={styles.fieldLabel}>标签名称（无需输入 #）</Text>
            <TextInput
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

      {/* JSON 备份查看 / 导入弹窗 */}
      <Modal
        visible={showBackupModal !== null}
        transparent
        animationType="slide"
        onRequestClose={() => setShowBackupModal(null)}
      >
        <Pressable style={styles.backdrop} onPress={() => setShowBackupModal(null)}>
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
        message="确认清空所有已记录的账单并恢复为初始默认账户与分类吗？此操作不可撤销。"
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
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  topSwitch: {
    flexDirection: 'row',
    backgroundColor: '#E5E7EB',
    borderRadius: 12,
    padding: 3,
  },
  topSwitchBtn: {
    flex: 1,
    paddingVertical: 8,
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
    padding: 16,
    paddingBottom: 105,
    gap: 12,
  },
  catTypeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  catTypeSwitch: {
    flexDirection: 'row',
    backgroundColor: COLORS.bgCard,
    borderRadius: 11,
    padding: 3,
    gap: 4,
  },
  catTypeBtn: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 9,
  },
  catTypeText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  addPrimaryBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: 13,
    paddingVertical: 8,
    borderRadius: 10,
  },
  addPrimaryBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textInverse,
  },
  catCard: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 16,
    padding: 14,
  },
  catCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  catTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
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
    paddingHorizontal: 6,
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
    gap: 12,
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
    gap: 8,
    paddingTop: 10,
  },
  noSubHint: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
  subCatPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 10,
    paddingVertical: 6,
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
    borderRadius: 18,
    padding: 16,
    gap: 12,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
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
    paddingVertical: 11,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  tagLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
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
    gap: 10,
    marginTop: 4,
  },
  statBox: {
    flex: 1,
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    padding: 12,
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
    marginTop: 4,
  },
  backupBtnsCol: {
    gap: 10,
    marginTop: 4,
  },
  backupPrimaryBtn: {
    backgroundColor: COLORS.primary,
    paddingVertical: 13,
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
    paddingVertical: 12,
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
    paddingVertical: 11,
    borderRadius: 12,
    alignItems: 'center',
  },
  dangerOutlineText: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.danger,
  },
  ocrStatusBanner: {
    paddingHorizontal: 12,
    paddingVertical: 10,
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
    padding: 20,
    paddingBottom: 32,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginBottom: 8,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: COLORS.textSecondary,
    marginTop: 10,
    marginBottom: 6,
  },
  input: {
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
    color: COLORS.textPrimary,
  },
  iconGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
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
    gap: 12,
    marginTop: 4,
  },
  colorCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
  },
  colorCircleActive: {
    borderWidth: 3,
    borderColor: COLORS.textPrimary,
  },
  jsonTextArea: {
    marginTop: 10,
    height: 190,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    padding: 12,
    fontSize: 12,
    color: COLORS.textPrimary,
    textAlignVertical: 'top',
  },
  modalBtns: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 18,
  },
  modalBtn: {
    flex: 1,
    paddingVertical: 12,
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
