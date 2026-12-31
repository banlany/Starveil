// 系统侧的命令：日志、同步、窗口、安卓与新开窗口登录。
import { call, hasBackend } from './bridge.js';

export const systemApi = {
  copyText(text) {
    return call('copy_text', { text });
  },
  // WebDAV 同步：地址由前端拼好整条 URL 传下去（含目录与文件名）。
  webdavTest(url, username, password, allowInsecureTls = false) {
    return call('webdav_test', { url, username, password, allowInsecureTls });
  },
  webdavUpload(url, username, password, content, allowInsecureTls = false) {
    return call('webdav_upload', { url, username, password, content, allowInsecureTls });
  },
  webdavDownload(url, username, password, allowInsecureTls = false) {
    return call('webdav_download', { url, username, password, allowInsecureTls });
  },
  // 局域网同步：HTTP 23244 + UDP 23245 发现；Rust 负责传输与观看统计合并，配置包打包与合并由 importer 负责。
  lanSyncStart() {
    return call('lan_sync_start');
  },
  lanSyncStop() {
    return call('lan_sync_stop');
  },
  lanSyncSetName(name) {
    return call('lan_sync_set_device_name', { name });
  },
  /// 登记本机观看统计的设备 id；统计互同步时随响应告诉对端。
  lanSyncSetStatsDevice(deviceId) {
    return call('lan_sync_set_stats_device', { deviceId });
  },
  /// 同步页一次轮询：服务状态、设备清单与尚未取走的收件箱。
  lanSyncSnapshot() {
    return call('lan_sync_snapshot');
  },
  /// 取走尚未处理的对端配置包（取走即清空，避免重复弹窗）。
  lanSyncInbox() {
    return call('lan_sync_inbox');
  },
  lanSyncPush(address, port, token, content, applyMode) {
    return call('lan_sync_push', { address, port, token, content, applyMode });
  },
  /// 把本机同步包交给局域网服务缓存，供对端拉取。
  lanSyncPublish(content) {
    return call('lan_sync_publish', { content });
  },
  /// 拉取对端发布的同步包原文（v3 JSON 文本；传输压缩由后端处理）。
  lanSyncPull(address, port, token) {
    return call('lan_sync_pull', { address, port, token });
  },
  /// 与对端互相合并观看统计：本机统计推给对端，对端合并后返回结果，再由后端并回本机。
  lanSyncStats(address, port, token, localDeviceId) {
    return call('lan_sync_stats', { address, port, token, localDeviceId });
  },
  lanSyncProbe(address, port) {
    return call('lan_sync_probe', { address, port });
  },
  openUrl(url) {
    return call('open_url', { url });
  },
  /// 查询 GitHub 最新 Release；有更新时由关于页打开下载页。
  async checkUpdate() {
    const result = await call('check_update');
    if (!result || typeof result !== 'object') throw new Error('无法获取更新信息');
    return result;
  },
  // 运行日志：Windows 打开所在目录，安卓弹分享面板（私有目录用户进不去）。
  openLogDir() {
    return call('open_log_dir');
  },
  /// 前端异常转发；浏览器演示模式下没有后端，静默丢弃。
  frontendLog(level, module, message) {
    return call('frontend_log', { level, module, message }).catch(() => {});
  },
  /// 读最近若干行日志（纯文本）。
  async readLog(lines = 300) {
    const text = await call('read_log', { lines });
    return typeof text === 'string' ? text : '';
  },
  clearLog() {
    return call('clear_log');
  },
  async logPath() {
    const path = await call('log_path');
    return typeof path === 'string' ? path : '';
  },
  async logLevel() {
    const level = await call('log_level');
    return typeof level === 'string' ? level : 'info';
  },
  async setLogLevel(level) {
    const next = await call('set_log_level', { level });
    return typeof next === 'string' ? next : level;
  },
  /// 是否记录日志。浏览器演示模式没有后端，按开启显示。
  async logEnabled() {
    if (!hasBackend()) return true;
    return Boolean(await call('log_enabled'));
  },
  /// 开关日志记录；关闭后不再写入新内容，已有日志保留。
  async setLogEnabled(enabled) {
    if (!hasBackend()) return Boolean(enabled);
    return Boolean(await call('set_log_enabled', { enabled: Boolean(enabled) }));
  },
  /// 安卓分享一段文本；桌面端由调用方改成复制到剪贴板。
  shareLogText(text) {
    return call('share_log_text', { text });
  },
  /// 安卓把文本存成文件并返回位置（写到「下载/Starveil」）。桌面端不走这里。
  saveExportFile(filename, content) {
    return call('save_export_file', { filename, content });
  },
  resolveInput(current, input) {
    return call('resolve_input', { current, input });
  },
  /// 清除后端保存的本机数据：登录态、统计、日志、GPU 模式与 WebView 浏览数据。
  clearLocalData() {
    return call('clear_local_data');
  },
  quitApp() {
    return call('quit_app');
  },
  /// 结束应用：安卓走 `finishAffinity`（正常关栈），桌面等同 quitApp。
  exitApp() {
    return call('exit_app');
  },
  /// 屏幕方向：`auto` / `portrait` / `landscape` / `sensor_landscape`，后者按重力选正向或反向横屏。
  /// 桌面端是空实现，不报错。
  setScreenOrientation(mode) {
    return call('set_screen_orientation', { mode });
  },
  /// 安卓系统栏配色：`color` 为 `#RRGGBB`，`light` 表示背景浅、导航栏图标用深色，
  /// `statusLight` 单独给状态栏。桌面端空实现。
  setSystemBar(color, light, statusLight = light) {
    return call('set_system_bar', { color, light, statusLight });
  },
  /// 安卓沉浸式全屏：藏起/恢复系统栏。桌面端空实现（用浏览器 Fullscreen API）。
  setImmersive(enabled) {
    return call('set_immersive', { enabled });
  },
  /// 当前 GPU 模式：`auto` / `low` / `high` / `off`。非 Windows 恒为 `auto`。
  gpuMode() {
    return call('gpu_mode');
  },
  /// 写入 GPU 模式，重启后生效。非 Windows 空实现。
  setGpuMode(mode) {
    return call('set_gpu_mode', { mode });
  },
  /// 安卓小窗（系统级画中画）。桌面端返回 false，前端会退回 HTML5 画中画。
  enterPictureInPicture() {
    return call('enter_picture_in_picture');
  },
  /// 是否正在小窗里；退出小窗没有系统通知，前端轮询这个来判断。
  inPictureInPicture() {
    return call('in_picture_in_picture');
  },
  setCookie(platform, cookie) {
    return call('set_cookie', { platform, cookie });
  },
  clearCookie(platform) {
    return call('clear_cookie', { platform });
  },
  loginStatus(platform, cookie) {
    return call('login_status', { platform, cookie });
  },
  // 抖音多路画面：为指定的一路开独立播放窗口，返回窗口 label。
  openPlayerWindow(key, stream, quality = 0) {
    return call('open_player_window', { key, stream, quality });
  },
  // 独立播放窗口按自己的 label 取播放参数。
  playerWindowInfo(label) {
    return call('player_window_info', { label });
  },
  // 打开独立的登录窗口（与主窗口共享 Cookie），登录后由后端读出来。
  openLoginWindow(platform) {
    return call('open_login_window', { platform });
  },
  captureLogin(platform, windowOnly = false) {
    return call('capture_login', { platform, windowOnly });
  },
  loginQrGenerate(platform) {
    return call('login_qr_generate', { platform });
  },
  loginQrPoll(platform, key) {
    return call('login_qr_poll', { platform, key });
  },
};
