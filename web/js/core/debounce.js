// 防抖：连续触发只在最后一次停下后执行一次。
// 返回的函数带 cancel()（解绑、切页时清定时器）与 flush()（立即结算待执行的调用）。
export function debounce(fn, wait = 120) {
  let timer = 0;
  let pendingArgs = null;

  const run = () => {
    timer = 0;
    const args = pendingArgs;
    pendingArgs = null;
    if (args) fn(...args);
  };

  const wrapped = (...args) => {
    pendingArgs = args;
    clearTimeout(timer);
    timer = setTimeout(run, wait);
  };

  wrapped.cancel = () => {
    clearTimeout(timer);
    timer = 0;
    pendingArgs = null;
  };
  wrapped.flush = () => {
    if (!timer) return;
    clearTimeout(timer);
    run();
  };
  return wrapped;
}
