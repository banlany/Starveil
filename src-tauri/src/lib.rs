//! Tauri 后端：把 live_core 的取流与弹幕包装成命令，界面由 WebView2 承载。
//! 斗鱼签名在 WebView 内计算；其 CDN 校验 Referer，因此额外起一个本机流代理。
//! 桌面与移动端共用这一份后端，平台差异靠 cfg 分流。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

use live_core::{
    ExtraStream, HttpSession, LiveCore, LiveError, LiveRoomDetail, LiveRoomItem, Platform,
    PlayQuality, QualityData,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};

mod commands;
use commands::*;

mod db;
mod history;
mod report;

mod android;
use android::*;

mod flv;
mod fonts;
mod gpu;
use gpu::*;

// 局域网同步：UDP 广播发现 + 本机 HTTP 服务（同一 Wi-Fi 内直连收发同步包）。
mod lan_sync;

mod logging;

mod paths;
use paths::*;

mod proxy;
use proxy::*;

mod stats;

mod update;

mod webdav;
mod wire;
// 剪贴板与「用浏览器打开」在安卓上走 JNI（见 `MainActivity`），不需要这套 Win32 壳。
#[cfg(not(target_os = "android"))]
mod win32;

const DESKTOP_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const BILIBILI_REFERER: &str = "https://www.bilibili.com/";

struct Session {
    detail: LiveRoomDetail,
    qualities: Vec<PlayQuality>,
    /// 多路画面（抖音多机位）；下标 0 对应 `play` 的 `stream = 1`。
    streams: Vec<ExtraStream>,
    douyu_did: Option<String>,
}

/// 多路画面独立窗口的启动参数，按窗口 label 存在 `AppState::player_windows`。
#[derive(Clone, Serialize)]
pub(crate) struct PlayerWindowInfo {
    pub(crate) key: String,
    pub(crate) stream: usize,
    pub(crate) quality: usize,
    pub(crate) title: String,
}

struct DanmakuRuntime {
    stop: Arc<AtomicBool>,
    handle: JoinHandle<()>,
    key: String,
}

struct AppState {
    /// 每个平台单独一个 LiveCore，避免把 B 站 Cookie 发给斗鱼/虎牙。
    cores: Mutex<HashMap<Platform, Arc<LiveCore>>>,
    cookies: Mutex<HashMap<String, String>>,
    sessions: Arc<Mutex<HashMap<String, Session>>>,
    danmaku: Arc<Mutex<Option<DanmakuRuntime>>>,
    proxy_port: u16,
    proxy_targets: Arc<Mutex<HashMap<String, ProxyTarget>>>,
    proxy: ProxyRuntime,
    /// 局域网同步（UDP 发现 + 本机 HTTP 服务）。只有打开「数据同步」页时才真的启动。
    lan: Arc<lan_sync::LanSync>,
    /// 多路画面独立窗口：窗口 label → 启动参数。
    player_windows: Arc<Mutex<HashMap<String, PlayerWindowInfo>>>,
}

impl AppState {
    /// 平台核心按首次使用创建；构造放在独立线程，避免 blocking Client 建在异步运行时线程上。
    fn core(&self, platform: Platform) -> Arc<LiveCore> {
        {
            let cores = self.cores.lock().expect("平台核心锁失效");
            if let Some(core) = cores.get(&platform) {
                return core.clone();
            }
        }
        let built = std::thread::spawn(|| Arc::new(LiveCore::new()))
            .join()
            .expect("创建平台核心失败");
        let mut cores = self.cores.lock().expect("平台核心锁失效");
        cores.entry(platform).or_insert(built).clone()
    }

    fn cookie(&self, platform: &str) -> String {
        self.cookies
            .lock()
            .ok()
            .and_then(|cookies| cookies.get(platform).cloned())
            .unwrap_or_default()
    }

    fn store_cookie(&self, platform: Platform, cookie: String, core: Arc<LiveCore>) {
        let cookie = cookie.trim().to_string();
        if let Ok(mut cookies) = self.cookies.lock() {
            if cookie.is_empty() {
                cookies.remove(platform.id());
            } else {
                cookies.insert(platform.id().to_string(), cookie);
            }
        }
        if let Ok(mut cores) = self.cores.lock() {
            cores.insert(platform, core);
        }
    }

    /// 清除登录态、平台核心与房间会话等内存数据。
    fn clear_local_session(&self) {
        if let Ok(mut cookies) = self.cookies.lock() {
            cookies.clear();
        }
        if let Ok(mut cores) = self.cores.lock() {
            cores.clear();
        }
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.clear();
        }
    }
}

fn strip_em(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut in_tag = false;
    for ch in value.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn value_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        Some(other) => other.to_string().trim_matches('"').to_string(),
        None => String::new(),
    }
}

fn value_i64(value: Option<&Value>) -> i64 {
    match value {
        Some(Value::Number(number)) => number.as_i64().unwrap_or(0),
        Some(Value::String(text)) => text.parse().unwrap_or(0),
        Some(Value::Bool(flag)) => i64::from(*flag),
        _ => 0,
    }
}

fn value_bool(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_i64().unwrap_or(0) != 0,
        Some(Value::String(text)) => text == "1" || text == "true",
        _ => false,
    }
}

fn bili_buvid() -> Option<(String, String)> {
    let http = HttpSession::new();
    let value = http
        .get_json(
            "https://api.bilibili.com/x/frontend/finger/spi",
            &[],
            &[("user-agent", DESKTOP_UA), ("referer", BILIBILI_REFERER)],
        )
        .ok()?;
    let data = value.get("data")?;
    let b3 = data.get("b_3").and_then(Value::as_str)?.to_string();
    let b4 = data.get("b_4").and_then(Value::as_str)?.to_string();
    Some((b3, b4))
}

fn parse_platform(id: &str) -> Result<Platform, String> {
    Platform::from_id(id).ok_or_else(|| format!("未知平台：{id}"))
}

fn fail(error: LiveError) -> String {
    error.to_string()
}

async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, LiveError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| format!("任务执行失败：{error}"))?
        .map_err(fail)
}

/// 命令失败统一记一条 warn，成功不记：前端只有一句提示，原因要留在日志里。
fn traced<T>(command: &str, result: Result<T, String>) -> Result<T, String> {
    if let Err(error) = &result {
        logging::warn("cmd", format!("{command} 失败：{error}"));
    }
    result
}

/// 应用退出：关闭弹幕线程、局域网服务与流代理，清空房间资源。
fn shutdown_all(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Some(runtime) = take_danmaku(&state) {
        stop_danmaku_runtime(runtime);
    }
    state.lan.stop();
    shutdown_proxy(&state);
    if let Ok(mut map) = state.sessions.lock() {
        map.clear();
    }
}

/// 桌面与移动端共用的唯一入口。
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 日志目录在 Tauri 起来之前就定下来：首行（含 panic）才有地方落。
    logging::init(log_dir());
    logging::install_panic_hook();
    // 协议层的日志也接到同一个文件里，别让它们只留在 stderr。
    live_core::set_log_sink(|message| logging::warn("live_core", message));
    logging::info(
        "app",
        format!(
            "==== 启动 ==== 版本 {} {}",
            env!("CARGO_PKG_VERSION"),
            std::env::consts::OS
        ),
    );
    // 数据目录在日志初始化时已确定，记录一次便于排查。
    #[cfg(windows)]
    logging::info(
        "app",
        format!(
            "数据目录 {}（{}）",
            data_root().display(),
            if data_root() == system_data_dir() {
                "系统"
            } else {
                "便携"
            }
        ),
    );
    // 必须在 Tauri 建窗之前设置，WebView2 只会在没有显式 user data folder 时读它。
    prepare_webview_data();
    // GPU 沙箱探测须在建窗之前完成，否则首启黑屏一次。
    apply_gpu_sandbox_workaround();
    apply_gpu_mode();
    let (proxy_port, proxy_targets, proxy) = start_proxy();
    tauri::Builder::default()
        .manage(AppState {
            cores: Mutex::new(HashMap::new()),
            cookies: Mutex::new(HashMap::new()),
            sessions: Arc::new(Mutex::new(HashMap::new())),
            danmaku: Arc::new(Mutex::new(None)),
            proxy_port,
            proxy_targets,
            proxy,
            lan: Arc::new(lan_sync::LanSync::new(
                lan_device_name(),
                std::env::consts::OS.to_string(),
            )),
            player_windows: Arc::new(Mutex::new(HashMap::new())),
        })
        .setup(|app| {
            let handle = app.handle().clone();
            // 启动后记录一次 webview 的真实状态，便于排查窗口空白之类的问题。
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(3));
                match handle.get_webview_window("main") {
                    Some(window) => {
                        logging::info(
                            "app",
                            format!(
                                "窗口可见={:?} 地址={:?}",
                                window.is_visible(),
                                window.url()
                            ),
                        );
                    }
                    None => logging::warn("app", "找不到 main 窗口"),
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            douyin_query,
            recommend,
            search,
            search_anchors,
            categories,
            category_rooms,
            resolve_input,
            quit_app,
            app_platform,
            list_fonts,
            set_screen_orientation,
            enter_picture_in_picture,
            in_picture_in_picture,
            set_system_bar,
            set_immersive,
            gpu_mode,
            set_gpu_mode,
            exit_app,
            clear_local_data,
            open_room,
            open_player_window,
            player_window_info,
            probe_rooms,
            douyu_qualities,
            douyu_play,
            play,
            start_danmaku,
            stop_danmaku,
            leave_room,
            send_danmaku,
            copy_text,
            open_url,
            set_cookie,
            clear_cookie,
            open_login_window,
            capture_login,
            login_status,
            login_qr_generate,
            login_qr_poll,
            frontend_log,
            open_log_dir,
            read_log,
            clear_log,
            log_path,
            log_level,
            set_log_level,
            log_enabled,
            set_log_enabled,
            share_log_text,
            save_export_file,
            webdav_test,
            webdav_upload,
            webdav_download,
            stats_bump_visit,
            stats_add_watch_time,
            stats_clear,
            data_usage,
            cleanup_old_data,
            stats_load,
            stats_view,
            stats_follow_activity,
            stats_merge,
            history_load,
            history_record,
            history_clear,
            history_merge,
            check_update,
            report_periods,
            report_load,
            lan_sync_start,
            lan_sync_set_device_name,
            lan_sync_set_stats_device,
            lan_sync_stop,
            lan_sync_snapshot,
            lan_sync_publish,
            lan_sync_inbox,
            lan_sync_pull,
            lan_sync_push,
            lan_sync_stats,
            lan_sync_probe
        ])
        .build(tauri::generate_context!())
        .expect("Tauri 应用启动失败")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::ExitRequested { .. }) {
                shutdown_all(app);
            }
        });
}
