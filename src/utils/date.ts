const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function getYearMonth(timestamp: number): { year: number; month: number } {
  const d = new Date(timestamp);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
  };
}

export function isSameYearMonth(timestamp: number, year: number, month: number): boolean {
  const ym = getYearMonth(timestamp);
  return ym.year === year && ym.month === month;
}

export function getDateKey(timestamp: number): string {
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatDayHeader(dateKey: string, nowTimestamp: number = Date.now()): string {
  const [yStr, mStr, dStr] = dateKey.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const day = Number(dStr);
  const target = new Date(y, m - 1, day);
  const weekday = WEEKDAYS[target.getDay()];

  const todayKey = getDateKey(nowTimestamp);
  const yesterdayDate = new Date(nowTimestamp);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterdayKey = getDateKey(yesterdayDate.getTime());

  const nowYear = new Date(nowTimestamp).getFullYear();
  const dateLabel = y === nowYear ? `${m}月${day}日` : `${y}年${m}月${day}日`;

  if (dateKey === todayKey) {
    return `${dateLabel} 今天`;
  }
  if (dateKey === yesterdayKey) {
    return `${dateLabel} 昨天`;
  }
  return `${dateLabel} ${weekday}`;
}

export function formatDateTimeShort(timestamp: number): string {
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

/**
 * 记账页时间胶囊友好的紧凑显示：如 "今天 18:15"、"昨天 20:30"、"12-20 09:15"、"2025-11-08 14:00"
 */
export function formatDateTimePill(timestamp: number, nowTimestamp: number = Date.now()): string {
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');

  const dateKey = `${y}-${m}-${day}`;
  const todayKey = getDateKey(nowTimestamp);
  const yesterdayDate = new Date(nowTimestamp);
  yesterdayDate.setDate(yesterdayDate.getDate() - 1);
  const yesterdayKey = getDateKey(yesterdayDate.getTime());

  if (dateKey === todayKey) {
    return `今天 ${hh}:${mm}`;
  }
  if (dateKey === yesterdayKey) {
    return `昨天 ${hh}:${mm}`;
  }
  const nowYear = new Date(nowTimestamp).getFullYear();
  if (y === nowYear) {
    return `${m}-${day} ${hh}:${mm}`;
  }
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function formatDateInput(timestamp: number): string {
  return getDateKey(timestamp);
}

export function parseDateInputToTimestamp(dateStr: string, fallbackTs: number = Date.now()): number {
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (!match) return fallbackTs;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return fallbackTs;

  const base = new Date(fallbackTs);
  const candidate = new Date(year, month - 1, day, base.getHours(), base.getMinutes(), base.getSeconds());
  if (candidate.getFullYear() !== year || candidate.getMonth() !== month - 1 || candidate.getDate() !== day) {
    return fallbackTs;
  }
  return candidate.getTime();
}

export function shiftMonth(year: number, month: number, offset: number): { year: number; month: number } {
  const d = new Date(year, month - 1 + offset, 1);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
  };
}

export interface BillingCycleInfo {
  /** 排序键 YYYY-MM（以账单结束月为准） */
  key: string;
  /** 标题，如 "2026年12月账单" */
  title: string;
  /** 周期范围，如 "11.11 - 12.10" */
  rangeLabel: string;
}

function getDaysInMonth(year: number, month: number): number {
  return new Date(year, month, 0).getDate();
}

/**
 * 按信用账户账单日计算某笔交易所属的记账周期：
 * 一个记账周期 = 上月账单日的下一天 ~ 本月账单日（含两端）。
 * 若某月天数少于账单日（如 2 月），自动收敛至该月最后一天。
 */
export function getBillingCycleForDate(timestamp: number, billingDay: number): BillingCycleInfo {
  const clampedDay = Math.max(1, Math.min(31, Math.trunc(billingDay)));
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = d.getMonth() + 1;
  const day = d.getDate();

  const endDayThisMonth = Math.min(clampedDay, getDaysInMonth(y, m));
  const endYm = day <= endDayThisMonth ? { year: y, month: m } : shiftMonth(y, m, 1);
  const endDay = Math.min(clampedDay, getDaysInMonth(endYm.year, endYm.month));

  const prevYm = shiftMonth(endYm.year, endYm.month, -1);
  const prevEndDay = Math.min(clampedDay, getDaysInMonth(prevYm.year, prevYm.month));
  const startDate = new Date(prevYm.year, prevYm.month - 1, prevEndDay + 1);

  const sM = String(startDate.getMonth() + 1).padStart(2, '0');
  const sD = String(startDate.getDate()).padStart(2, '0');
  const eM = String(endYm.month).padStart(2, '0');
  const eD = String(endDay).padStart(2, '0');

  return {
    key: `${endYm.year}-${eM}`,
    title: `${endYm.year}年${endYm.month}月账单`,
    rangeLabel: `${sM}.${sD} - ${eM}.${eD}`,
  };
}
