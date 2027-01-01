import React, { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../constants/theme';
import { getAccountTypeMeta, getAccountTypes } from '../engine/v3Engine';
import { Account, AccountKind, LedgerSnapshot } from '../types/ledger';

export interface AccountCategoryPickerProps {
  snapshot: LedgerSnapshot;
  selectedAccountId?: string | null;
  /** 需要排除的账户（如转账选择转入账户时排除当前转出账户） */
  excludeAccountId?: string | null;
  /** 是否展示标记为隐藏的账户；默认不展示，但当前选中账户除外 */
  includeHidden?: boolean;
  /** 选中态强调色，默认 COLORS.primary */
  accentColor?: string;
  onSelect: (accountId: string) => void;
  /** 任一交互（展开/收起分类、选择账户）前的回调，如收起数字键盘 */
  onBeforeInteract?: () => void;
}

interface AccountGroup {
  subType: string;
  kind: AccountKind;
  name: string;
  icon: string;
  accounts: Account[];
}

/**
 * 通用一二级账户折叠选择器：
 * - 一级为账户分类（与资产页一致，通过 getAccountTypes / getAccountTypeMeta 按 Account.subType 归组），
 *   资产类在前、负债类在后，同 kind 内按分类 sortOrder；单展开手风琴，胶囊上显示数量与展开箭头，
 *   被折叠但包含当前选中账户的分类以强调色边框 + 圆点提示；
 * - 二级为展开分类下的具体账户胶囊，选中项使用 accentColor 背景高亮。
 * 默认展开选中账户所属分类，否则展开第一个非空分组；外部 selectedAccountId 变化时同步展开并高亮。
 */
export function AccountCategoryPicker({
  snapshot,
  selectedAccountId = null,
  excludeAccountId = null,
  includeHidden = false,
  accentColor = COLORS.primary,
  onSelect,
  onBeforeInteract,
}: AccountCategoryPickerProps) {
  const groups = useMemo<AccountGroup[]>(() => {
    const accountTypes = getAccountTypes(snapshot);
    const orderIndex = new Map(accountTypes.map((t, idx) => [t.id, idx]));
    const bySubType = new Map<string, Account[]>();
    for (const acc of snapshot.accounts) {
      if (acc.isArchived || acc.id === excludeAccountId) continue;
      // 隐藏账户仅在 includeHidden 或正好是当前选中项时可见
      if (acc.isHidden && !includeHidden && acc.id !== selectedAccountId) continue;
      const list = bySubType.get(acc.subType);
      if (list) list.push(acc);
      else bySubType.set(acc.subType, [acc]);
    }
    return Array.from(bySubType.entries())
      .map(([subType, list]) => {
        const meta = getAccountTypeMeta(accountTypes, subType);
        return {
          subType,
          kind: meta.kind,
          name: meta.name,
          icon: meta.icon,
          accounts: [...list].sort((a, b) => a.sortOrder - b.sortOrder),
        };
      })
      .sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'asset' ? -1 : 1;
        return (orderIndex.get(a.subType) ?? 999) - (orderIndex.get(b.subType) ?? 999);
      });
  }, [snapshot, selectedAccountId, excludeAccountId, includeHidden]);

  const selectedGroupKey =
    groups.find((g) => g.accounts.some((a) => a.id === selectedAccountId))?.subType ?? null;

  // 默认展开选中账户所属分类，未选中或找不到时展开第一个非空分组
  const [expandedKey, setExpandedKey] = useState<string | null>(
    selectedGroupKey ?? groups[0]?.subType ?? null
  );

  // 外部 selectedAccountId 变化（如记一笔转出/转入之间切换）时，在渲染期对比上一次的输入并同步展开所属分类
  const [appliedSelectedId, setAppliedSelectedId] = useState(selectedAccountId);
  if (appliedSelectedId !== selectedAccountId) {
    setAppliedSelectedId(selectedAccountId);
    if (selectedGroupKey) setExpandedKey(selectedGroupKey);
  }

  const toggleGroup = (key: string) => {
    onBeforeInteract?.();
    // 单展开手风琴：点击未展开的分类时展开它并收起其他；再次点击已展开的分类则收起
    setExpandedKey((prev) => (prev === key ? null : key));
  };

  const handleSelect = (accountId: string) => {
    onBeforeInteract?.();
    onSelect(accountId);
  };

  if (groups.length === 0) {
    return (
      <View style={styles.emptyBox}>
        <Text style={styles.emptyText}>暂无可用账户</Text>
      </View>
    );
  }

  const expandedGroup = groups.find((g) => g.subType === expandedKey) ?? null;

  return (
    <View style={styles.picker}>
      {/* 一级：账户分类胶囊（紧凑换行） */}
      <View style={styles.groupWrap}>
        {groups.map((group) => {
          const open = group.subType === expandedKey;
          const hasSelection = group.subType === selectedGroupKey;
          return (
            <Pressable
              key={group.subType}
              style={[
                styles.groupChip,
                open && styles.groupChipOpen,
                hasSelection && { borderColor: accentColor },
              ]}
              onPress={() => toggleGroup(group.subType)}
            >
              {hasSelection && (
                <View style={[styles.groupDot, { backgroundColor: accentColor }]} />
              )}
              <Text style={styles.groupIcon}>{group.icon}</Text>
              <Text
                style={[styles.groupName, hasSelection && { color: accentColor }]}
                numberOfLines={1}
              >
                {group.name}
              </Text>
              <Text style={[styles.groupCount, hasSelection && { color: accentColor }]}>
                ({group.accounts.length})
              </Text>
              <Text style={styles.groupArrow}>{open ? '▾' : '▸'}</Text>
            </Pressable>
          );
        })}
      </View>

      {/* 二级：展开分类下的账户胶囊（浅灰圆角容器） */}
      {expandedGroup && (
        <View style={styles.accountBox}>
          <View style={styles.accountWrap}>
            {expandedGroup.accounts.map((acc) => {
              const active = acc.id === selectedAccountId;
              return (
                <Pressable
                  key={acc.id}
                  style={[
                    styles.accountChip,
                    active && { backgroundColor: accentColor, borderColor: accentColor },
                  ]}
                  onPress={() => handleSelect(acc.id)}
                >
                  <Text
                    style={[styles.accountChipText, active && styles.accountChipTextActive]}
                    numberOfLines={1}
                  >
                    {acc.icon} {acc.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  picker: {
    backgroundColor: COLORS.bgCard,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: 8,
    gap: 8,
  },
  groupWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  groupChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    maxWidth: '100%',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    backgroundColor: COLORS.bgMuted,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  groupChipOpen: {
    backgroundColor: COLORS.bgCard,
    borderColor: COLORS.border,
  },
  groupDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  groupIcon: {
    fontSize: 13,
  },
  groupName: {
    fontSize: 12,
    fontWeight: '600',
    color: COLORS.textPrimary,
    flexShrink: 1,
  },
  groupCount: {
    fontSize: 11,
    color: COLORS.textMuted,
  },
  groupArrow: {
    fontSize: 12,
    color: COLORS.textSecondary,
  },
  accountBox: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    padding: 8,
  },
  accountWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  accountChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: COLORS.bgCard,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  accountChipText: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  accountChipTextActive: {
    color: COLORS.textInverse,
  },
  emptyBox: {
    backgroundColor: COLORS.bgMuted,
    borderRadius: 12,
    paddingVertical: 12,
    alignItems: 'center',
  },
  emptyText: {
    fontSize: 12,
    color: COLORS.textMuted,
  },
});
