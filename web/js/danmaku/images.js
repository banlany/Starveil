// 表情图缓存：主线程只加载一次，位图交给渲染线程。
/// 上限之外的旧图只淘汰加载完成的：删掉仍在加载的项会让 onload 静默丢弃位图，
/// 渲染线程那边的占位永远不就绪，弹幕卡在 pending 直到超时。
const MAX_IMAGES = 300;

/// host：{ post(message, transfer), setImage(url, bitmap), failImage(url), wake() }
/// 四个回调读的都是调用时刻的渲染路径，切线程后无需重建。
export function createImageStore(host) {
  const images = new Map();

  function ensure(url) {
    if (images.get(url)) return;
    images.set(url, { ready: false });
    if (images.size > MAX_IMAGES) {
      for (const [oldUrl, entry] of images) {
        if (images.size <= MAX_IMAGES) break;
        if (oldUrl === url || !entry.ready) continue;
        images.delete(oldUrl);
      }
    }
    const image = new Image();
    // 必须走 CORS：未获 CORS 批准的 ImageBitmap 是「被跨域污染」的，postMessage 转移时
    // 直接抛 DataCloneError，渲染线程永远收不到图，表情弹幕只剩一段空白。
    // 表情图都在自家 CDN 上，允许跨域；个别不支持时会走 onerror，按无表情处理。
    image.crossOrigin = 'anonymous';
    image.decoding = 'async';
    image.onload = () => {
      createImageBitmap(image)
        .then((bitmap) => {
          const entry = images.get(url);
          if (!entry) {
            bitmap.close();
            return;
          }
          host.setImage(url, bitmap);
          entry.ready = true;
          host.wake();
        })
        .catch(() => {
          host.failImage(url);
          host.wake();
        });
    };
    image.onerror = () => {
      host.failImage(url);
      host.wake();
    };
    image.src = url;
  }

  return { ensure, clear: () => images.clear() };
}
