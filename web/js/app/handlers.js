// 页面注册的动作：顶栏刷新、下拉刷新、关注状态刷新、缓存页回到前台。
// 页面离开时随页面一起存进缓存，切回来再还给外壳。
let homeRefresh = null;
let pullRefresh = null;
let followRefresh = null;
let activate = null;

export function setHomeRefresh(handler) {
  homeRefresh = typeof handler === 'function' ? handler : null;
}

export function setPullRefresh(handler) {
  pullRefresh = typeof handler === 'function' ? handler : null;
}

export function setFollowRefresh(handler) {
  followRefresh = typeof handler === 'function' ? handler : null;
}

export function setActivate(handler) {
  activate = typeof handler === 'function' ? handler : null;
}

/// 取当前页面注册的顶栏刷新动作；没有页面注册时返回 null。
export function currentHomeRefresh() {
  return homeRefresh;
}

/// 取当前页面的下拉刷新动作。
export function currentPullRefresh() {
  return pullRefresh;
}

/// 取关注页的「刷新开播状态」动作。
export function currentFollowRefresh() {
  return followRefresh;
}

/// 页面离开：把当前三个动作交出去，外壳随之清空。
export function takeHandlers() {
  const saved = { homeRefresh, pullRefresh, activate };
  homeRefresh = null;
  pullRefresh = null;
  activate = null;
  return saved;
}

/// 页面回到前台：还回离开时寄存的动作。
export function putHandlers(saved) {
  homeRefresh = saved?.homeRefresh || null;
  pullRefresh = saved?.pullRefresh || null;
  activate = saved?.activate || null;
}

/// 执行页面的清理钩子。keepHandlers 为真时把当前的动作原样还回去：
/// 释放后台缓存不能把前台页面的顶栏按钮与下拉刷新一起清掉。
export function runCleanup(fn, keepHandlers = false) {
  if (!fn) return;
  const saved = keepHandlers
    ? { homeRefresh, pullRefresh, activate }
    : null;
  if (keepHandlers) {
    homeRefresh = null;
    pullRefresh = null;
    activate = null;
  }
  try {
    fn();
  } catch (error) {
    console.error('cleanup', error);
  }
  if (saved) {
    homeRefresh = saved.homeRefresh;
    pullRefresh = saved.pullRefresh;
    activate = saved.activate;
  }
}
