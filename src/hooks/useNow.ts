import { useSyncExternalStore } from 'react';

/**
 * 渲染期可用的「当前时间」（分钟精度，整分自动重渲染）。
 *
 * `react-hooks/purity` 禁止在渲染期直接调用 Date.now()（同一帧内多次读取可能不一致）。
 * 本 hook 通过 useSyncExternalStore 读取一个全局的分钟级时钟：
 * - 同一分钟内多次读取结果一致；
 * - 跨分钟后订阅方会自动重渲染；
 * - 事件处理器 / effect 里仍可直接使用 Date.now()，无需经过这里。
 */

const MINUTE_MS = 60 * 1000;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let cachedMinute = Math.floor(Date.now() / MINUTE_MS);

function readMinute(): number {
  return Math.floor(Date.now() / MINUTE_MS);
}

function scheduleTick(): void {
  // 对齐到下一个整分（多留 50ms 余量，避免卡在边界上重复触发）
  timer = setTimeout(
    () => {
      timer = null;
      cachedMinute = readMinute();
      for (const listener of listeners) listener();
      if (listeners.size > 0) scheduleTick();
    },
    MINUTE_MS - (Date.now() % MINUTE_MS) + 50
  );
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === null) scheduleTick();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
}

const subscribeNever = (): (() => void) => () => {};

function getSnapshot(): number {
  // 定时器被节流 / 后台挂起后重新渲染时，以最新的分钟为准
  const minute = readMinute();
  if (minute !== cachedMinute) cachedMinute = minute;
  return cachedMinute * MINUTE_MS;
}

/**
 * @param active 为 false 时不订阅整分刷新（常驻但隐藏的弹窗不会每分钟重渲染），下次渲染仍会取到最新值
 */
export function useNow(active: boolean = true): number {
  return useSyncExternalStore(
    active ? subscribe : subscribeNever,
    getSnapshot,
    getSnapshot
  );
}
