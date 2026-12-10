// 页面层级地址：一级页在最底，当前页在顶，形如「首页 / 分类 / 直播间」。
// 由 app.js 在路由切换时写入，缓存释放与「内存管理」里的路径显示都读这里。
// 只存文字，不持有页面节点，避免和 page-cache 互相引用。

let path = [];

/// 换掉整条地址。调用方传已经算好的标题数组，从一级页到当前页。
/// 连续同名（直播间换直播间、同一页换参数）只留一项。
export function setPagePath(titles) {
  const next = [];
  for (const title of Array.isArray(titles) ? titles : []) {
    if (!title || title === next[next.length - 1]) continue;
    next.push(title);
  }
  path = next;
}

/// 当前地址的文字形式；没有地址时返回空串。
export function pagePathLabel() {
  return path.join(' / ');
}

/// 地址的层数，即当前页在第几级。
export function pageDepth() {
  return path.length;
}
