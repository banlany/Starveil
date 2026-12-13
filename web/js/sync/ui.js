// 「数据同步」页：本机设备、本机备份、同步内容、局域网、WebDAV 五节。
import { paintDevice } from './self.js';
import { paintBackup } from './backup.js';
import { paintSyncContent } from './content.js';
import { paintLan, stopLanSync } from './lan.js';
import { paintWebdav } from './webdav.js';

export { stopLanSync };

export function paintSync(content, ctx, repaint) {
  paintDevice(content);
  paintBackup(content);
  // 同步内容：决定局域网与 WebDAV 打包时带什么，开关改动后重绘。
  paintSyncContent(content, repaint);
  paintLan(content);
  paintWebdav(content);
}
