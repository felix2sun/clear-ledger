import { useCallback, useEffect, useRef } from 'react';

/**
 * 返回一个引用永远稳定的函数，调用时转发给「最新一次渲染传入的 fn」。
 *
 * 适用场景：PanResponder / BackHandler / 定时器等只希望绑定一次、又不能让闭包过期的场合。
 * `react-hooks/refs` 禁止在渲染期读写 ref.current，因此这里在 effect 中更新，而不是在渲染期赋值。
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}
