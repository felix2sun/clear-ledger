export const DEFAULT_LEDGER_ID = 'ledger_default';
/** 特殊视图标识：在明细与统计页查看所有账本汇总 */
export const ALL_LEDGERS_VIEW_ID = 'ALL_LEDGERS';
/** 未登录（离线）状态下所有实体的归属人 ID；登录认领后被替换为真实 userId */
export const LOCAL_OWNER_ID = 'local';

export type LedgerMemberRole = 'owner' | 'editor' | 'viewer';

/** 共享账本成员（按需同步，用于展示成员列表与筛选记账人） */
export interface LedgerMember {
  ledgerId: string;
  userId: string;
  role: LedgerMemberRole;
  displayName: string;
  email?: string;
  joinedAt: number;
}

export interface LedgerBook {
  id: string;
  name: string;
  icon: string;
  color: string;
  isDefault: boolean;
  isArchived: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  /** 账本拥有者 userId（离线未登录为 'local'） */
  ownerId?: string;
  /** 是否为共享账本（成员数 > 1 或明确开启共享） */
  isShared?: boolean;
  /** 当前用户在共享账本中的角色（个人账本默认为 'owner'） */
  myRole?: LedgerMemberRole;
}

export interface BudgetRule {
  id: string;
  /** 所属账本 ID */
  ledgerId: string;
  /** null 表示该账本的「月度总预算」；非 null 表示指定「一级支出分类月预算」 */
  primaryCategoryId: string | null;
  /** 月度预算上限（单位：分，> 0） */
  monthlyLimit: number;
  updatedAt: number;
  ownerId?: string;
}

export type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';

export interface RecurringRule {
  id: string;
  name: string;
  ledgerId: string;
  type: 'expense' | 'income' | 'transfer';
  amount: number;
  feeAmount: number;
  accountId: string;
  toAccountId: string | null;
  categoryId: string | null;
  tagIds: string[];
  note: string;
  frequency: RecurringFrequency;
  /** 下一次应自动生成流水的时间戳（毫秒） */
  nextRunAt: number;
  lastRunAt: number | null;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  ownerId?: string;
}

export type AccountKind = 'asset' | 'liability';

export type AccountSubType =
  | 'cash'
  | 'ewallet'
  | 'debit_card'
  | 'credit_card'
  | 'credit_pay'
  | 'other'
  | 'other_liability'
  // 用户在「管理 › 分类 › 账户分类」中自定义的账户类型 ID
  | (string & {});

/** 账户类型（账户分类），内置 + 用户自定义 */
export interface AccountTypeDef {
  /** 内置类型 ID 与 Account.subType 取值一致（cash / ewallet / ...），自定义类型为随机 ID */
  id: string;
  name: string;
  icon: string;
  color: string;
  /** 该类型账户属于资产还是负债 */
  kind: AccountKind;
  isSystem: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
}

export interface Account {
  id: string;
  name: string;
  kind: AccountKind;
  subType: AccountSubType;
  /** 初始余额（单位：分；负债账户初始欠款存为负数，如欠 500 元 = -50000） */
  initialBalance: number;
  /** 当前余额（单位：分；资产为正，负债欠款为负） */
  currentBalance: number;
  currency: string;
  icon: string;
  color: string;
  includeInNetWorth: boolean;
  isArchived: boolean;
  /** 是否在日常列表与记账选择器中隐藏 */
  isHidden?: boolean;
  /** 信用/负债账户账单日（每月 1~31 日） */
  billingDay?: number | null;
  /** 信用/负债账户还款日（每月 1~31 日） */
  repaymentDay?: number | null;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  /** 账户归属人 userId（离线为 'local'，登录后为 userId）；云端按 (ownerId, id) 隔离 */
  ownerId?: string;
}

/** expense 支出 / income 收入 / transfer 转账分类（仅用于标记转账用途，不计入收支统计） */
export type CategoryType = 'expense' | 'income' | 'transfer';

export interface Category {
  id: string;
  /** 一级分类为 null，二级子分类指向一级分类 id */
  parentId: string | null;
  type: CategoryType;
  name: string;
  icon: string;
  color: string;
  /** 系统内置分类（如转账手续费、报销差额）不可硬删除 */
  isSystem: boolean;
  /** 系统特殊用途标识 */
  systemKey?: 'transfer_fee' | 'reimburse_loss' | 'reimburse_gain' | null;
  isArchived: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  ownerId?: string;
}

export interface Tag {
  id: string;
  name: string;
  color: string;
  isArchived: boolean;
  createdAt: number;
  updatedAt: number;
  ownerId?: string;
}

export interface Merchant {
  id: string;
  name: string;
  isArchived: boolean;
  createdAt: number;
  updatedAt: number;
  ownerId?: string;
}

export type TransactionType =
  | 'expense'
  | 'income'
  | 'transfer'
  | 'refund'
  | 'reimbursement_settle'
  | 'balance_adjustment';

export type ReimbursableStatus = 'none' | 'pending' | 'settled';

export interface Transaction {
  id: string;
  /** 所属账本 ID（账户全局共享，流水归属具体账本；旧数据自动归一化为 DEFAULT_LEDGER_ID） */
  ledgerId?: string;
  type: TransactionType;
  /**
   * 金额（单位：分）。
   * - expense / income / transfer / refund / reimbursement_settle 均为正整数 (> 0)
   * - balance_adjustment 为有符号差额 (targetBalance - previousBalance，可正可负)
   */
  amount: number;
  /** 转账手续费（单位：分，默认 0，仅 type === 'transfer' 使用） */
  feeAmount: number;
  /** 主账户 ID（转账时为转出账户，退款/报销核销时为收款账户） */
  accountId: string;
  /** 转入账户 ID（仅 type === 'transfer' 使用） */
  toAccountId: string | null;
  /** 关联分类 ID（一级或二级分类） */
  categoryId: string | null;
  /** 关联父流水 ID（type === 'refund' 时指向原支出账单 ID） */
  parentTransactionId: string | null;
  /** 报销状态（仅 type === 'expense' 使用） */
  reimbursableStatus: ReimbursableStatus;
  currency: string;
  /** 业务发生时间戳（毫秒） */
  occurredAt: number;
  /** 关联商户名称（可选） */
  merchant?: string;
  note: string;
  /** 关联标签 ID 列表 */
  tagIds: string[];
  /** 外部单号或幂等防重指纹（用于微信/支付宝 CSV 导入去重及周期记账防重复生成） */
  externalRef?: string | null;
  /** 该笔流水的账户归属人（离线为 'local'，登录后为 userId）；用于余额重算隔离 */
  ownerId?: string;
  /** 记账人 userId（通常等于 ownerId） */
  createdBy?: string;
  /** 记账人昵称快照（用于共享账本快速展示，免联表） */
  createdByName?: string;
  /** 账户名称快照（如「微信零钱」，当共享账本其他成员查看且本地无该账户时用于只读展示） */
  accountLabel?: string;
  /** 转入账户名称快照（转账场景兜底展示） */
  toAccountLabel?: string;
  /** 分类显示路径快照（如「餐饮 · 午餐」，当对方使用自定义分类时兜底展示） */
  categoryLabel?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ReimbursementItem {
  settlementTransactionId: string;
  expenseTransactionId: string;
  allocatedAmount: number;
  /** 以下为 V2 关系表同步所需的归属与版本信息（旧数据缺省） */
  ledgerId?: string;
  ownerId?: string;
  updatedAt?: number;
}

export interface CloudOcrConfig {
  enabled: boolean;
  /** OpenAI 兼容接口地址，如 https://open.bigmodel.cn/api/paas/v4 或 https://dashscope.aliyuncs.com/compatible-mode/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 用户自定义的识图提示词模板（为空时按模型自动使用内置默认模板） */
  customPrompt?: string;
  /** 按模型档位保存的自定义提示词（zhipu / qwen / gemini / openai） */
  customPromptsByModel?: Record<string, string>;
}

/** 支持云同步软删除（Tombstone）的实体集合，与 LedgerSnapshot 中同名字段一一对应 */
export type TombstoneCollection =
  | 'ledgers'
  | 'budgets'
  | 'recurringRules'
  | 'accounts'
  | 'categories'
  | 'tags'
  | 'merchants'
  | 'transactions'
  /** 报销明细以 `settlementTransactionId:expenseTransactionId` 为键 */
  | 'reimbursementItems';

/** 记录「集合 ➔ 实体 ID ➔ 删除时间戳」，用于多端合并时保证离线删除不被旧数据复活 */
export type SyncTombstones = Partial<Record<TombstoneCollection, Record<string, number>>>;

export interface LedgerSnapshot {
  version: number;
  exportedAt: number;
  lastUsedAccountId: string | null;
  /** 当前正在查看/记账的账本 ID（或 ALL_LEDGERS_VIEW_ID 查看全部账本汇总） */
  activeLedgerId?: string;
  ledgers?: LedgerBook[];
  budgets?: BudgetRule[];
  recurringRules?: RecurringRule[];
  accounts: Account[];
  categories: Category[];
  tags: Tag[];
  /** 常用商户列表 */
  merchants?: Merchant[];
  transactions: Transaction[];
  reimbursementItems: ReimbursementItem[];
  /** 共享账本成员缓存（按需同步，用于展示成员列表与筛选记账人） */
  ledgerMembers?: LedgerMember[];
  /** 硬删除记录（Tombstone），仅用于多端同步合并；旧数据缺省视为空 */
  tombstones?: SyncTombstones;
  /** 本地自学习的「商户名(小写) ➔ 分类 ID」映射，让离线识别越用越准 */
  merchantCategoryMap?: Record<string, string>;
  /** 可选的云端多模态视觉 API 配置（保存在设备本地，供 Expo Go / Web 或复杂长图使用） */
  cloudOcrConfig?: CloudOcrConfig;
  /** 账户类型（账户分类）列表，缺省时由 ensureV3Collections 补齐内置类型 */
  accountTypes?: AccountTypeDef[];
  /** 是否已为该账本补充过内置转账分类（避免用户删光后又被重新补回） */
  transferCategoriesSeeded?: boolean;
  /** 是否已同步新版支出分类体系（避免存量设备未更新，且只执行一次） */
  expenseCategoriesV2Synced?: boolean;
}

export interface CreateExpenseOrIncomeInput {
  ledgerId?: string;
  type: 'expense' | 'income';
  amount: number;
  accountId: string;
  categoryId: string;
  occurredAt: number;
  merchant?: string;
  note?: string;
  tagIds?: string[];
  reimbursable?: boolean;
  externalRef?: string | null;
}

export interface CreateTransferInput {
  ledgerId?: string;
  amount: number;
  feeAmount?: number;
  fromAccountId: string;
  toAccountId: string;
  /** 可选的转账分类 ID（type === 'transfer' 的分类） */
  categoryId?: string | null;
  occurredAt: number;
  merchant?: string;
  note?: string;
  tagIds?: string[];
  externalRef?: string | null;
}

export interface CreateRefundInput {
  parentExpenseId: string;
  amount: number;
  refundAccountId: string;
  occurredAt: number;
  note?: string;
}

export interface SettleReimbursementInput {
  ledgerId?: string;
  expenseIds: string[];
  actualReceivedAmount: number;
  receiveAccountId: string;
  occurredAt: number;
  note?: string;
}

export interface AdjustBalanceInput {
  accountId: string;
  targetBalance: number;
  occurredAt?: number;
  note?: string;
}

export interface UpdateTransactionInput {
  id: string;
  ledgerId?: string;
  amount?: number;
  feeAmount?: number;
  accountId?: string;
  toAccountId?: string | null;
  categoryId?: string | null;
  occurredAt?: number;
  merchant?: string;
  note?: string;
  tagIds?: string[];
  reimbursable?: boolean;
  /** 操作人 userId（共享账本中修改他人记的流水时不允许更换账户） */
  actorUserId?: string;
}

export interface MonthlySummary {
  year: number;
  month: number;
  /** 月度实际总支出（分）：普通支出 + 转账手续费 - 回溯关联到本月原单的退款 + 报销亏损差额 */
  totalExpense: number;
  /** 月度实际总收入（分）：普通收入 + 报销盈余补贴 */
  totalIncome: number;
  /** 月度结余（分）：totalIncome - totalExpense */
  netBalance: number;
}

export interface NetWorthSummary {
  /** 资产账户总额（分） */
  totalAssets: number;
  /** 负债账户欠款总额（分，以正数表示欠款规模） */
  totalLiabilities: number;
  /** 净资产（分，计入净资产的所有账户 currentBalance 代数和） */
  netWorth: number;
  /** 待报销垫付总额（分） */
  pendingReimbursement: number;
}

export interface TransactionFilter {
  /** 指定账本 ID；若为 null / undefined / ALL_LEDGERS_VIEW_ID 则查询全部账本 */
  ledgerId?: string | null;
  year?: number;
  month?: number;
  accountId?: string | null;
  categoryId?: string | null;
  tagId?: string | null;
  type?: TransactionType | 'all';
  keyword?: string;
  /** 按记账人 userId 筛选（共享账本「仅看我 / 按成员」）；null / undefined 表示全部成员 */
  createdBy?: string | null;
}
