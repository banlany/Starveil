// 帧时钟：把真实墙钟换算成引擎用的连续帧时钟。
// 单帧最多推进 34ms，超出部分直接丢弃，不做追赶——追赶会让弹幕在一段时间内超速，
// 匀速运动被打断，观感比少走一段更差。位置只依赖传入的时钟值，掉帧不累计误差。
// 主线程与渲染线程各持一份。

/// 单帧最大推进量（毫秒），也是「一次卡顿最多让弹幕走多远」的上限。
const MAX_STEP = 34;

export function createFrameClock() {
  let now = 0;
  let wall = 0;
  let dropped = 0;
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
        dropped += gap - step;
      }
      now += step;
      return { now, dt: step };
    },
    /// 停帧后重新起步：停顿时长不计入下一帧间隔。
    reset() {
      wall = 0;
    },
    /// 每秒结算一次：钳制次数与被丢弃的时长。
    stats() {
      const out = { clamp, droppedMs: Math.round(dropped) };
      clamp = 0;
      dropped = 0;
      return out;
    },
  };
}
