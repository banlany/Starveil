// 帧时钟：把真实墙钟换算成引擎用的连续帧时钟。
// 单帧最多推进 34ms，欠下的时间每帧补 2ms，卡顿恢复后弹幕平滑追赶而不是集体跳一大段。
// 位置只依赖传入的时钟值，掉帧不累计误差；主线程与渲染线程各持一份。

/// 单帧最大推进量（毫秒），也是「一次卡顿最多让弹幕走多远」的上限。
const MAX_STEP = 34;
/// 每帧最多追回的欠账（毫秒）。
const CATCH_UP = 2;
/// 欠账上限：超过这个量就丢弃，不让画面为了补历史而长时间超速。
const MAX_LOST = 150;

export function createFrameClock() {
  let now = 0;
  let wall = 0;
  let lost = 0;
  let peak = 0;
  let clamp = 0;

  return {
    /// 推进到 wallNow，返回本帧的时钟值与真实间隔。
    step(wallNow) {
      if (!wall) {
        wall = wallNow;
        return { now, dt: 0 };
      }
      const gap = wallNow - wall;
      wall = wallNow;
      if (gap <= 0) return { now, dt: 0 };
      const step = Math.min(gap, MAX_STEP);
      if (step < gap) {
        clamp += 1;
        lost = Math.min(lost + (gap - step), MAX_LOST);
      }
      const catchUp = Math.min(lost, CATCH_UP);
      lost -= catchUp;
      if (lost > peak) peak = lost;
      now += step + catchUp;
      return { now, dt: step };
    },
    /// 停帧后重新起步：停顿时长不计入下一帧间隔。
    reset() {
      wall = 0;
      lost = 0;
    },
    /// 每秒结算一次：钳制次数与欠账峰值。
    stats() {
      const out = { clamp, lagPeak: Math.round(peak), lagNow: Math.round(lost) };
      clamp = 0;
      peak = lost;
      return out;
    },
  };
}
