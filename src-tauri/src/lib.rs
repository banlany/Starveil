//! Tauri 后端：把 live_core 的取流与弹幕包装成命令，界面由 WebView2 承载。
//! 斗鱼签名在 WebView 内计算；其 CDN 校验 Referer，因此额外起一个本机流代理。
//! 桌面与移动端共用这一份后端，平台差异靠 cfg 分流。

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
#[cfg(windows)]
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;

use flv::{AudioOnlyFilter, FlvSplicer};
use live_core::douyu::{device_id as douyu_device_id, play_cookie as douyu_play_cookie};
use live_core::model::RoomExtra;
use live_core::{
    DanmakuSession, HttpSession, LiveCore, LiveError, LiveRoomDetail, LiveRoomItem, Platform,
    PlayQuality, QualityData,
};
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

mod flv;
mod logging;
mod webdav;

// 系统字体清单：设置页的界面字体与弹幕字体用它，非 Windows 返回空表。
mod fonts;

// 局域网同步：UDP 广播发现 + 本机 HTTP 服务（同一 Wi-Fi 内直连收发同步包）。
mod lan_sync;
// 剪贴板与「用浏览器打开」在安卓上走 JNI（见 `MainActivity`），不需要这套 Win32 壳。
#[cfg(not(target_os = "android"))]
mod win32;

const DESKTOP_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const BILIBILI_REFERER: &str = "https://www.bilibili.com/";

struct Session {
    detail: LiveRoomDetail,
    qualities: Vec<PlayQuality>,
    douyu_did: Option<String>,
}

struct DanmakuRuntime {
    stop: Arc<AtomicBool>,
    handle: JoinHandle<()>,
    key: String,
}

/// 本机流代理的停止开关与活跃下游连接。
struct ProxyRuntime {
    stop: Arc<AtomicBool>,
    handle: Mutex<Option<JoinHandle<()>>>,
    sockets: Arc<Mutex<HashMap<usize, TcpStream>>>,
}

static PROXY_SOCKET_ID: AtomicUsize = AtomicUsize::new(0);

#[derive(Clone)]
struct ProxyTarget {
    url: String,
    referer: String,
    user_agent: String,
    /// 只往下游送音频 tag。同屏播放时 A 那一路上台的是 B 的画面，
    /// A 只贡献声音，没必要再传一遍视频（也省掉一次解码）。
    audio_only: bool,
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

    /// 只在阻塞线程里构造 LiveCore：reqwest 的 blocking Client 不能在
    /// 异步运行时线程上创建，否则会让后续命令卡住。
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
}

#[derive(Serialize)]
struct RoomPayload {
    key: String,
    detail: LiveRoomDetail,
    qualities: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    douyu_script: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    douyu_did: Option<String>,
}

#[derive(Serialize)]
struct PlayPayload {
    urls: Vec<String>,
    /// HLS（m3u8）线路，交给前端的 hls.js；为空表示没有 HLS 出口。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    hls_urls: Vec<String>,
    headers: Vec<(String, String)>,
    /// 直链剩余有效期秒数（读地址里的 `expire`），读不到为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires_in: Option<u64>,
}

#[derive(Serialize)]
struct ResolvedInput {
    platform: String,
    room_id: String,
    is_short_link: bool,
    raw: String,
}

#[derive(Serialize, Clone)]
struct AnchorItem {
    platform: String,
    room_id: String,
    user_name: String,
    avatar: String,
    live: bool,
    uid: String,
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

#[tauri::command]
async fn search_anchors(
    state: State<'_, AppState>,
    platform: String,
    keyword: String,
    page: Option<u32>,
) -> Result<Vec<AnchorItem>, String> {
    let platform = parse_platform(&platform)?;
    let page = page.unwrap_or(1);
    let keyword = keyword.trim().to_string();
    if keyword.is_empty() {
        return Err("请输入主播昵称或 ID".to_string());
    }
    let cookie = state.cookie(platform.id());
    // 抖音那个分支要用 LiveCore，而 `State` 的生命周期进不了 'static 的阻塞任务，
    // 所以先把 Arc<LiveCore> 取出来（其它分支自己建 HttpSession，用不到它）。
    let core = state.core(platform);
    tauri::async_runtime::spawn_blocking(move || match platform {
        Platform::Bilibili => {
            let http = HttpSession::new();
            let mut cookie_header = cookie.trim().to_string();
            if let Some((b3, b4)) = bili_buvid() {
                if !cookie_header.is_empty() {
                    cookie_header.push_str("; ");
                }
                cookie_header.push_str(&format!("buvid3={b3}; buvid4={b4}"));
            }
            let value = http
                .get_json(
                    "https://api.bilibili.com/x/web-interface/search/type",
                    &[
                        ("context", ""),
                        ("search_type", "live_user"),
                        ("cover_type", "user_cover"),
                        ("order", ""),
                        ("keyword", keyword.as_str()),
                        ("category_id", ""),
                        ("__refresh__", ""),
                        ("_extra", ""),
                        ("highlight", "0"),
                        ("single_column", "0"),
                        ("page", &page.to_string()),
                    ],
                    &[
                        ("user-agent", DESKTOP_UA),
                        ("referer", "https://search.bilibili.com/"),
                        ("cookie", cookie_header.as_str()),
                    ],
                )
                .map_err(fail)?;
            let mut items = Vec::new();
            for item in value
                .get("data")
                .and_then(|data| data.get("result"))
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or_default()
            {
                let room_id = value_text(item.get("roomid"));
                if room_id.is_empty() {
                    continue;
                }
                let user_name = strip_em(
                    item.get("uname")
                        .and_then(Value::as_str)
                        .unwrap_or("B 站主播"),
                );
                let avatar = item
                    .get("uface")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let avatar = if avatar.starts_with("//") {
                    format!("https:{avatar}@400w.jpg")
                } else if avatar.starts_with("http") && !avatar.contains('@') {
                    format!("{avatar}@400w.jpg")
                } else {
                    avatar
                };
                let uid = {
                    let text = value_text(item.get("uid"));
                    if text.is_empty() { room_id.clone() } else { text }
                };
                items.push(AnchorItem {
                    platform: platform.id().to_string(),
                    room_id,
                    user_name,
                    avatar,
                    live: value_bool(item.get("is_live")),
                    uid,
                });
            }
            // 主播 UID 不是 live_user 搜索的索引字段；纯数字时按 UID 反查直播间。
            if items.is_empty() && keyword.chars().all(|ch| ch.is_ascii_digit()) {
                let headers = [
                    ("user-agent", DESKTOP_UA),
                    ("referer", "https://space.bilibili.com/"),
                ];
                if let Ok(room) = http.get_json(
                    "https://api.live.bilibili.com/room/v1/Room/getRoomInfoOld",
                    &[("mid", keyword.as_str())],
                    &headers,
                ) {
                    let room_id = value_text(room.get("data").and_then(|data| data.get("roomid")));
                    if !room_id.is_empty() && room_id != "0" {
                        let card = http
                            .get_json(
                                "https://api.bilibili.com/x/web-interface/card",
                                &[("mid", keyword.as_str())],
                                &headers,
                            )
                            .ok();
                        let user_name = card
                            .as_ref()
                            .and_then(|value| value.pointer("/data/card/name"))
                            .and_then(Value::as_str)
                            .unwrap_or("B 站主播")
                            .to_string();
                        let avatar = card
                            .as_ref()
                            .and_then(|value| value.pointer("/data/card/face"))
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let avatar = if avatar.starts_with("http") && !avatar.contains('@') {
                            format!("{avatar}@400w.jpg")
                        } else {
                            avatar
                        };
                        items.push(AnchorItem {
                            platform: platform.id().to_string(),
                            room_id,
                            user_name,
                            avatar,
                            live: value_i64(
                                room.get("data").and_then(|data| data.get("liveStatus")),
                            ) == 1,
                            uid: keyword.clone(),
                        });
                    }
                }
            }
            Ok(items)
        }
        Platform::Douyu => {
            let http = HttpSession::new();
            let value = http
                .get_json(
                    "https://www.douyu.com/japi/search/api/searchUser",
                    &[
                        ("kw", keyword.as_str()),
                        ("page", &page.to_string()),
                        ("pageSize", "20"),
                        ("filterType", "1"),
                    ],
                    &[
                        ("user-agent", DESKTOP_UA),
                        ("referer", "https://www.douyu.com/search/"),
                    ],
                )
                .map_err(fail)?;
            let mut items = Vec::new();
            for item in value
                .get("data")
                .and_then(|data| data.get("relateUser"))
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or_default()
            {
                let anchor = item.get("anchorInfo").unwrap_or(&Value::Null);
                let room_id = value_text(anchor.get("rid"));
                if room_id.is_empty() {
                    continue;
                }
                let room_type = value_i64(anchor.get("roomType"));
                let live = value_i64(anchor.get("isLive")) == 1 && room_type == 0;
                items.push(AnchorItem {
                    platform: platform.id().to_string(),
                    room_id,
                    user_name: anchor
                        .get("nickName")
                        .and_then(Value::as_str)
                        .unwrap_or("斗鱼主播")
                        .to_string(),
                    avatar: anchor
                        .get("avatar")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    live,
                    uid: {
                        let uid = value_text(anchor.get("uid"));
                        if uid.is_empty() {
                            value_text(
                                anchor
                                    .get("algorithm")
                                    .and_then(|algorithm| algorithm.get("_to_uid")),
                            )
                        } else {
                            uid
                        }
                    },
                });
            }
            Ok(items)
        }
        Platform::Huya => {
            let http = HttpSession::new();
            let value = http
                .get_json(
                    "https://search.cdn.huya.com/",
                    &[
                        ("m", "Search"),
                        ("do", "getSearchContent"),
                        ("q", keyword.as_str()),
                        ("uid", "0"),
                        ("v", "1"),
                        ("typ", "-5"),
                        ("livestate", "0"),
                        ("rows", &page.saturating_mul(20).to_string()),
                        ("start", "0"),
                    ],
                    &[("user-agent", DESKTOP_UA)],
                )
                .map_err(fail)?;
            let mut items = Vec::new();
            for item in value
                .get("response")
                .and_then(|response| response.get("1"))
                .and_then(|data| data.get("docs"))
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or_default()
            {
                let room_id = value_text(item.get("room_id"));
                if room_id.is_empty() {
                    continue;
                }
                let uid = {
                    let text = value_text(item.get("uid"));
                    if text.is_empty() { room_id.clone() } else { text }
                };
                items.push(AnchorItem {
                    platform: platform.id().to_string(),
                    room_id,
                    user_name: item
                        .get("game_nick")
                        .and_then(Value::as_str)
                        .unwrap_or("虎牙主播")
                        .to_string(),
                    avatar: item
                        .get("game_avatarUrl180")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    live: value_bool(item.get("gameLiveOn")),
                    uid,
                });
            }
            Ok(items)
        }
        // 抖音没有单独的主播搜索接口，但直播搜索的结果里带主播昵称，
        // 直接复用房间搜索再投影成主播条目（dart 版也是这么做的）。
        Platform::Douyin => {
            let items = core
                .search(platform, &keyword, &live_core::QuerySign::default())
                .map_err(fail)?;
            Ok(items
                .into_iter()
                .map(|room| AnchorItem {
                    platform: platform.id().to_string(),
                    room_id: room.room_id,
                    user_name: room.user_name,
                    avatar: room.cover,
                    live: true,
                    uid: String::new(),
                })
                .collect())
        }
        // 快手没有公开的主播搜索接口。
        Platform::Kuaishou => Err(format!(
            "{}暂不支持按昵称搜索主播，请直接粘贴直播间链接",
            platform.name()
        )),
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}

#[derive(Serialize, Clone)]
struct LoginUser {
    logged_in: bool,
    name: String,
    avatar: String,
    uid: String,
    message: String,
}

#[derive(Serialize)]
struct QrPayload {
    url: String,
    key: String,
}

#[derive(Serialize)]
struct QrPollResult {
    status: String,
    message: String,
    cookie: Option<String>,
    user: Option<LoginUser>,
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

// ---------------------------------------------------------------- 斗鱼

fn douyu_referer(room_id: &str) -> String {
    format!("https://www.douyu.com/{room_id}")
}

fn douyu_script(room_id: &str, did: &str, login: &str) -> Result<String, String> {
    let http = HttpSession::new();
    let cookie = douyu_play_cookie(did, login);
    let referer = douyu_referer(room_id);
    let value = http
        .get_json(
            "https://www.douyu.com/swf_api/homeH5Enc",
            &[("rids", room_id)],
            &[
                ("user-agent", DESKTOP_UA),
                ("referer", referer.as_str()),
                ("cookie", cookie.as_str()),
            ],
        )
        .map_err(fail)?;
    let key = format!("room{room_id}");
    let script = value
        .get("data")
        .and_then(|data| data.get(key.as_str()))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if script.is_empty() {
        return Err("斗鱼没有下发取流签名脚本".to_string());
    }
    Ok(script)
}

fn douyu_post(room_id: &str, did: &str, login: &str, body: &str) -> Result<Value, String> {
    let http = HttpSession::new();
    let cookie = douyu_play_cookie(did, login);
    let referer = douyu_referer(room_id);
    http.post_form_raw(
        &format!("https://www.douyu.com/lapi/live/getH5Play/{room_id}"),
        body,
        &[
            ("user-agent", DESKTOP_UA),
            ("referer", referer.as_str()),
            ("cookie", cookie.as_str()),
        ],
    )
    .map_err(fail)
}

fn check_douyu(value: &Value) -> Result<(), String> {
    let error = value.get("error").and_then(Value::as_i64).unwrap_or(0);
    if error != 0 {
        let message = value
            .get("msg")
            .and_then(Value::as_str)
            .unwrap_or("未知错误");
        return Err(format!("斗鱼接口返回错误 {error}：{message}"));
    }
    Ok(())
}

fn unescape_html(value: &str) -> String {
    value
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

/// 把 http 直链换成 https。签名参数不区分协议，部分 CDN 只给 http。
fn force_https_url(url: String) -> String {
    match url.strip_prefix("http://") {
        Some(rest) => format!("https://{rest}"),
        None => url,
    }
}

/// 代理出错时打印的 URL 片段。完整直链带签名且很长，日志里只留主机与路径开头。
fn preview(url: &str) -> String {
    let cut = url.find(['?', '#']).unwrap_or(url.len());
    let base = &url[..cut];
    // 按字符截断：直链里出现中文时按字节切会落在多字节中间直接 panic。
    if base.chars().count() > 90 {
        format!("{}…", base.chars().take(90).collect::<String>())
    } else {
        base.to_string()
    }
}

/// 代理并发上限。每条连接一个线程，卡死的连接会一直占着线程不放，
/// 这里加个闸：超了直接 503，让播放器立刻走换线，别把进程拖垮。
const PROXY_MAX_CONNECTIONS: usize = 64;

/// 上游客户端只建一次。
///
/// 不设 `read_timeout` 或 `.timeout()`：前者这个版本的 blocking 客户端不提供，
/// 后者会把直播长连接按总时长掐断。上游挂起时靠并发上限兜底（超了立刻 503，前端换线）。
fn upstream_client() -> Option<reqwest::blocking::Client> {
    static CLIENT: OnceLock<Option<reqwest::blocking::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .build()
                .ok()
        })
        .clone()
}

/// 从直链的 `expire` 参数读有效期（秒）；`expire=0` 或缺失返回 None。
fn url_expire_secs(url: &str) -> Option<u64> {
    let query = url.split_once('?')?.1;
    let mut shortest: Option<u64> = None;
    for pair in query.split('&') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        if key != "expire" {
            continue;
        }
        let Ok(secs) = value.parse::<u64>() else { continue };
        if secs == 0 {
            continue;
        }
        shortest = Some(shortest.map_or(secs, |current| current.min(secs)));
    }
    shortest
}

fn start_proxy() -> (u16, Arc<Mutex<HashMap<String, ProxyTarget>>>, ProxyRuntime) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("启动本地流代理失败");
    let port = listener.local_addr().expect("读取代理端口失败").port();
    let _ = listener.set_nonblocking(true);
    let targets = Arc::new(Mutex::new(HashMap::new()));
    let sockets = Arc::new(Mutex::new(HashMap::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let shared = targets.clone();
    let active = Arc::new(AtomicUsize::new(0));
    let accept_sockets = sockets.clone();
    let accept_stop = stop.clone();
    let handle = std::thread::spawn(move || {
        while !accept_stop.load(Ordering::Relaxed) {
            // accept 错误写日志并退避。
            let stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                Err(error) => {
                    logging::error("proxy", format!("accept 失败：{error}"));
                    std::thread::sleep(Duration::from_millis(200));
                    continue;
                }
            };
            if active.load(Ordering::Relaxed) >= PROXY_MAX_CONNECTIONS {
                let mut socket = stream;
                let _ = write!(
                    socket,
                    "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
                );
                continue;
            }
            let targets = shared.clone();
            let active = active.clone();
            let sockets = accept_sockets.clone();
            active.fetch_add(1, Ordering::Relaxed);
            std::thread::spawn(move || {
                proxy_connection(stream, targets, sockets);
                active.fetch_sub(1, Ordering::Relaxed);
            });
        }
    });
    (
        port,
        targets,
        ProxyRuntime {
            stop,
            handle: Mutex::new(Some(handle)),
            sockets,
        },
    )
}

/// 登记下游连接，退出应用时可以主动断开，让转发线程立即结束。
fn proxy_connection(
    stream: TcpStream,
    targets: Arc<Mutex<HashMap<String, ProxyTarget>>>,
    sockets: Arc<Mutex<HashMap<usize, TcpStream>>>,
) {
    let id = PROXY_SOCKET_ID.fetch_add(1, Ordering::Relaxed);
    if let Ok(clone) = stream.try_clone()
        && let Ok(mut map) = sockets.lock()
    {
        map.insert(id, clone);
    }
    proxy_connection_inner(stream, targets);
    if let Ok(mut map) = sockets.lock() {
        map.remove(&id);
    }
}

fn proxy_connection_inner(stream: TcpStream, targets: Arc<Mutex<HashMap<String, ProxyTarget>>>) {
    let _ = stream.set_nodelay(true);
    // 半开连接（浏览器崩溃、睡眠唤醒、预连接）会让读请求头永久阻塞。
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    // 浏览器不再读数据时（切线路、关房间、MSE 卡死），写方向也要能退出来。
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let Ok(clone) = stream.try_clone() else { return };
    let mut reader = BufReader::new(clone);
    let mut line = String::new();
    if reader.read_line(&mut line).is_err() {
        return;
    }
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");
    loop {
        let mut header = String::new();
        match reader.read_line(&mut header) {
            Ok(0) => break,
            Ok(_) if header.trim().is_empty() => break,
            Ok(_) => {}
            Err(_) => break,
        }
    }

    let mut socket = stream;
    let cors = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\n";
    if method == "OPTIONS" {
        let _ = write!(
            socket,
            "HTTP/1.1 204 No Content\r\n{cors}Access-Control-Max-Age: 86400\r\nConnection: close\r\n\r\n"
        );
        return;
    }
    let token = path
        .strip_prefix("/stream/")
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("");
    let target = targets
        .lock()
        .ok()
        .and_then(|map| map.get(token).cloned());
    let Some(target) = target else {
        logging::warn("proxy", format!("未知 token：{}", preview(path)));
        let _ = write!(
            socket,
            "HTTP/1.1 404 Not Found\r\n{cors}Connection: close\r\nContent-Length: 0\r\n\r\n"
        );
        return;
    };

    logging::debug(
        "proxy",
        format!(
            "连接 token={} ← {} 纯音频={}",
            token,
            preview(&target.url),
            target.audio_only
        ),
    );

    let Some(client) = upstream_client() else {
        let _ = write!(
            socket,
            "HTTP/1.1 502 Bad Gateway\r\n{cors}Connection: close\r\nContent-Length: 0\r\n\r\n"
        );
        return;
    };
    let fetch = || {
        client
            .get(&target.url)
            .header("referer", &target.referer)
            .header("user-agent", &target.user_agent)
            .send()
    };
    // 抖音/快手 CDN 偶发 403：签名刚下发、同一路流被并发拉取时都会这样，
    // 停 300ms 再要一次多半就正常了。只重试一次，别把「真的拉不到」拖成卡顿。
    let mut response = fetch();
    if !matches!(&response, Ok(response) if response.status().is_success()) {
        std::thread::sleep(Duration::from_millis(300));
        response = fetch();
    }
    let mut response = match response {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            logging::warn(
                "proxy",
                format!(
                    "上游 HTTP {} ← {}\n目标 {}\nreferer {}",
                    response.status().as_u16(),
                    preview(&target.url),
                    target.url,
                    target.referer
                ),
            );
            let _ = write!(
                socket,
                "HTTP/1.1 502 Bad Gateway\r\n{cors}Connection: close\r\nContent-Length: 0\r\n\r\n"
            );
            return;
        }
        Err(error) => {
            logging::warn(
                "proxy",
                format!("上游请求失败 ← {}：{error}", preview(&target.url)),
            );
            let _ = write!(
                socket,
                "HTTP/1.1 502 Bad Gateway\r\n{cors}Connection: close\r\nContent-Length: 0\r\n\r\n"
            );
            return;
        }
    };

    if write!(
        socket,
        "HTTP/1.1 200 OK\r\n{cors}Content-Type: video/x-flv\r\nCache-Control: no-cache, no-store\r\nConnection: close\r\n\r\n"
    )
    .is_err()
    {
        return;
    }
    // 响应头已经发完，后面只写不读，读超时没有意义。
    let _ = socket.set_read_timeout(None);
    // 手动拷贝而非 io::copy：写失败立即退出，避免线程与上游连接堆积。
    let mut buffer = vec![0u8; 32 * 1024];
    let mut current = target.clone();
    // 连续「连上就断、一个字节都没读到」的次数。读到过数据就清零：
    // 正常续签一次能连播 5 分钟，不该被历史上限卡死。
    let mut reconnects = 0u32;
    // 换过地址之后的字节要过一遍重组：新一路是从 FLV 头开始的完整流，
    // 直接写进同一个响应体会让播放器把第二个 FLV 头当成非法 tag。
    let mut splicer = FlvSplicer::new();
    let mut spliced = false;
    // 同屏播放时 A 那一路只要声音：视频 tag 在这里就丢掉，下游是纯音频 FLV。
    let mut audio_filter = target.audio_only.then(AudioOnlyFilter::new);
    // 整条响应体收到的字节数：为 0 说明上游给了 200 却什么都没发（抖音限流就是这样）。
    let mut total = 0u64;
    'stream: loop {
        let mut received = 0u64;
        loop {
            match response.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    received += count as u64;
                    let chunk = &buffer[..count];
                    match audio_filter.as_mut() {
                        Some(filter) => {
                            // 先续接（换过地址的字节要重排），再筛掉视频。
                            let staged = if spliced {
                                splicer.translate(chunk)
                            } else {
                                splicer.observe(chunk);
                                chunk.to_vec()
                            };
                            let out = filter.translate(&staged);
                            if !out.is_empty() && socket.write_all(&out).is_err() {
                                return;
                            }
                        }
                        None => {
                            if spliced {
                                let rewritten = splicer.translate(chunk);
                                if !rewritten.is_empty() && socket.write_all(&rewritten).is_err() {
                                    return;
                                }
                            } else {
                                if socket.write_all(chunk).is_err() {
                                    return;
                                }
                                splicer.observe(chunk);
                            }
                        }
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        if received > 0 {
            reconnects = 0;
        }
        total += received;
        // 上游断开且地址已更新时原地重连，播放器侧的 HTTP 流不中断。
        if reconnects >= 3 {
            break;
        }
        let Some(next) = targets.lock().ok().and_then(|map| map.get(token).cloned()) else {
            break;
        };
        if next.url == current.url {
            break;
        }
        reconnects += 1;
        // 让新签名的 CDN 缓存稍微缓一下，紧接着连多半会 403。
        std::thread::sleep(Duration::from_millis(200));
        let Some(client) = upstream_client() else { break };
        let fetched = client
            .get(&next.url)
            .header("referer", &next.referer)
            .header("user-agent", &next.user_agent)
            .send();
        match fetched {
            Ok(next_response) if next_response.status().is_success() => {
                logging::info("proxy", format!("地址已续签，静默接上第 {reconnects} 次"));
                current = next;
                splicer.begin_segment();
                spliced = true;
                // 必须换掉外层的 response：不然下一轮读的还是那条已经 EOF 的旧连接。
                response = next_response;
                continue 'stream;
            }
            Ok(next_response) => {
                logging::warn(
                    "proxy",
                    format!("续签地址 HTTP {}", next_response.status().as_u16()),
                );
                break;
            }
            Err(error) => {
                logging::warn("proxy", format!("续签地址请求失败：{error}"));
                break;
            }
        }
    }
    if total == 0 {
        logging::warn(
            "proxy",
            format!("上游断开且一个字节都没给 ← {}", preview(&current.url)),
        );
    }
    if spliced {
        logging::info(
            "proxy",
            format!(
                "续接结束，共接上 {} 个 tag（关键帧{}）",
                splicer.emitted(),
                if splicer.has_base() { "已找到" } else { "没等到" }
            ),
        );
    }
    if let Some(filter) = audio_filter.as_ref() {
        logging::info("proxy", format!("纯音频输出 {} 个音频 tag", filter.emitted()));
    }
    let _ = socket.flush();
}

// ---------------------------------------------------------------- 基础数据

/// 抖音列表签名：查询串由 `douyin_query` 拼好交给前端签名，请求按同一串发送。
#[tauri::command]
fn douyin_query(
    kind: String,
    partition: Option<String>,
    page: Option<u32>,
    ms_token: Option<String>,
) -> Result<String, String> {
    let page = page.unwrap_or(1);
    let ms_token = ms_token.unwrap_or_default();
    match kind.as_str() {
        "recommend" => Ok(live_core::douyin::partition_query(
            "720", "1", page.saturating_sub(1) * live_core::douyin::PAGE_SIZE, &ms_token,
        )),
        "category" => {
            let raw = partition.unwrap_or_default();
            let (id, kind) = raw
                .split_once(',')
                .map(|(id, kind)| (id.trim().to_string(), kind.trim().to_string()))
                .unwrap_or((raw.trim().to_string(), "1".to_string()));
            Ok(live_core::douyin::partition_query(
                &id,
                &kind,
                page.saturating_sub(1) * live_core::douyin::PAGE_SIZE,
                &ms_token,
            ))
        }
        other => Err(format!("未知的抖音列表类型：{other}")),
    }
}

#[tauri::command]
async fn recommend(
    state: State<'_, AppState>,
    platform: String,
    page: Option<u32>,
    ms_token: Option<String>,
    a_bogus: Option<String>,
) -> Result<Vec<LiveRoomItem>, String> {
    let platform = parse_platform(&platform)?;
    let tag = format!("recommend {platform:?} 第 {} 页", page.unwrap_or(1));
    let sign = live_core::QuerySign::new(ms_token.unwrap_or_default(), a_bogus.unwrap_or_default());
    let core = state.core(platform);
    traced(
        &tag,
        blocking(move || core.recommend(platform, page.unwrap_or(1), &sign)).await,
    )
}

#[tauri::command]
async fn search(
    state: State<'_, AppState>,
    platform: String,
    keyword: String,
    ms_token: Option<String>,
    a_bogus: Option<String>,
) -> Result<Vec<LiveRoomItem>, String> {
    let platform = parse_platform(&platform)?;
    let tag = format!("search {platform:?} {keyword}");
    let sign = live_core::QuerySign::new(ms_token.unwrap_or_default(), a_bogus.unwrap_or_default());
    let core = state.core(platform);
    traced(
        &tag,
        blocking(move || core.search(platform, &keyword, &sign)).await,
    )
}

#[tauri::command]
async fn categories(
    state: State<'_, AppState>,
    platform: String,
) -> Result<Vec<live_core::LiveCategory>, String> {
    let platform = parse_platform(&platform)?;
    let tag = format!("categories {platform:?}");
    let core = state.core(platform);
    traced(&tag, blocking(move || core.categories(platform)).await)
}

#[tauri::command]
async fn category_rooms(
    state: State<'_, AppState>,
    platform: String,
    parent_id: String,
    sub_id: String,
    name: String,
    page: Option<u32>,
    ms_token: Option<String>,
    a_bogus: Option<String>,
) -> Result<Vec<LiveRoomItem>, String> {
    let platform = parse_platform(&platform)?;
    let category = live_core::LiveSubCategory {
        id: sub_id,
        name,
        parent_id,
        pic: String::new(),
    };
    let sign = live_core::QuerySign::new(ms_token.unwrap_or_default(), a_bogus.unwrap_or_default());
    let core = state.core(platform);
    blocking(move || core.category_rooms(platform, &category, page.unwrap_or(1), &sign)).await
}

#[tauri::command]
fn resolve_input(current: String, input: String) -> Result<ResolvedInput, String> {
    let current = parse_platform(&current)?;
    let value = input.trim();
    if value.is_empty() {
        return Err("请先填写房间号或直播间链接".to_string());
    }
    if let Some(parsed) = live_core::url_parser::parse(value) {
        return Ok(ResolvedInput {
            platform: parsed.platform.id().to_string(),
            room_id: parsed.room_id,
            is_short_link: parsed.is_short_link,
            raw: parsed.raw,
        });
    }
    if value
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return Ok(ResolvedInput {
            platform: current.id().to_string(),
            room_id: value.to_string(),
            is_short_link: false,
            raw: value.to_string(),
        });
    }
    Err(format!("无法识别的房间号或链接：{value}"))
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    shutdown_all(&app);
    app.exit(0);
}

// ---------------------------------------------------------------- 平台与屏幕方向

/// 前端要知道自己跑在哪：桌面用自绘标题栏与可拖拽窗口，移动端没有这些概念。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlatformInfo {
    /// `windows` / `macos` / `linux` / `android` / `ios`
    os: &'static str,
    mobile: bool,
}

#[tauri::command]
fn app_platform() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        mobile: cfg!(any(target_os = "android", target_os = "ios")),
    }
}

/// 已安装的字体家族；非 Windows 返回空表，前端据此隐藏字体选项。
#[tauri::command]
async fn list_fonts() -> Vec<fonts::FontEntry> {
    tauri::async_runtime::spawn_blocking(fonts::list)
        .await
        .unwrap_or_default()
}

/// 屏幕方向：auto / portrait / landscape / sensor_landscape，通过 `Activity.setRequestedOrientation` 设置。
#[tauri::command]
fn set_screen_orientation(app: AppHandle, mode: String) -> Result<(), String> {
    let mode = mode.trim().to_ascii_lowercase();
    if !matches!(mode.as_str(), "auto" | "portrait" | "landscape" | "sensor_landscape") {
        return Err(format!("未知的屏幕方向：{mode}"));
    }
    apply_screen_orientation(&app, &mode)
}

#[cfg(target_os = "android")]
fn apply_screen_orientation(app: &AppHandle, mode: &str) -> Result<(), String> {
    // ActivityInfo 常量：LANDSCAPE = 0、PORTRAIT = 1、SENSOR_LANDSCAPE = 6、UNSPECIFIED = -1。
    // SENSOR_LANDSCAPE 按重力选正向或反向横屏，不受系统方向锁定限制。
    let requested = match mode {
        "landscape" => 0i32,
        "portrait" => 1i32,
        "sensor_landscape" => 6i32,
        _ => -1i32,
    };
    run_on_main_activity(app, move || call_activity_static("setOrientation", &[requested]).map(|_| ()))
}

/// 安卓小窗：Activity 级 PiP。
#[tauri::command]
fn enter_picture_in_picture(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        run_on_main_activity(&app, || call_activity_static("enterPip", &[]))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(false)
    }
}

/// 查询是否正在小窗里。前端靠它判断什么时候收起「小窗专用布局」——
/// 退出小窗后端不会再给一次通知，只能问系统。
#[tauri::command]
fn in_picture_in_picture(app: AppHandle) -> bool {
    #[cfg(target_os = "android")]
    {
        run_on_main_activity(&app, || call_activity_static("isInPip", &[])).unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        false
    }
}

/// 系统栏配色与图标明暗（安卓），由前端在切主题时推送。
#[tauri::command]
fn set_system_bar(app: AppHandle, color: String, light: bool) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let argb = parse_argb(&color)?;
        let light = i32::from(light);
        run_on_main_activity(&app, move || call_activity_static("setSystemBar", &[argb, light]))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, color, light);
        Ok(false)
    }
}

/// 沉浸式全屏（安卓）：CSS 铺满画面，系统栏由这里隐藏。
#[tauri::command]
fn set_immersive(app: AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let enabled = i32::from(enabled);
        run_on_main_activity(&app, move || call_activity_static("setImmersive", &[enabled]))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, enabled);
        Ok(false)
    }
}

/// 安卓上正常结束应用（`finishAffinity`），比 `app.exit(0)` 干净：
/// 后者直接结束进程，任务栈里会留一个空任务。
#[tauri::command]
fn exit_app(app: AppHandle) -> Result<bool, String> {
    shutdown_all(&app);
    #[cfg(target_os = "android")]
    {
        run_on_main_activity(&app, || call_activity_static("finishApp", &[]))
    }
    #[cfg(not(target_os = "android"))]
    {
        app.exit(0);
        Ok(true)
    }
}

/// 在主线程执行 Android 调用并等待结果，带超时兜底。
#[cfg(target_os = "android")]
fn run_on_main_activity<T, F>(app: &AppHandle, task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let (sender, receiver) = std::sync::mpsc::channel();
    app.clone()
        .run_on_main_thread(move || {
            // JNI 出错时 jni crate 里会 panic，跨 FFI 的 panic 会直接把进程 abort，
            // 所以这里必须自己接住，转成普通错误交给前端。
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(task))
                .unwrap_or_else(|_| Err("调用 Android 接口时发生内部错误".to_string()));
            let _ = sender.send(result);
        })
        .map_err(|error| format!("投递到主线程失败：{error}"))?;
    receiver
        .recv_timeout(Duration::from_secs(4))
        .map_err(|_| "等待主线程执行超时".to_string())?
}

/// 在主线程调用 `MainActivity` 的静态桥接方法。
/// 方法名与签名须与 MainActivity.kt 一致，改一处必须改另一处。
#[cfg(target_os = "android")]
fn call_activity_static(name: &str, args: &[i32]) -> Result<bool, String> {
    with_jvm(|env| {
        let class = activity_class(env)?;
        let values: Vec<jni::objects::JValue> = args
            .iter()
            .map(|value| jni::objects::JValue::Int(*value))
            .collect();
        let signature = format!("({})Z", "I".repeat(args.len()));
        env.call_static_method(class, name, &signature, &values)
            .map_err(|error| format!("调用 MainActivity.{name} 失败：{error}"))?
            .z()
            .map_err(|error| format!("MainActivity.{name} 返回值异常：{error}"))
    })
}

/// 同上，但参数是一个 Java String（打开链接、写剪贴板这类需要文本的桥接）。
#[cfg(target_os = "android")]
fn call_activity_static_str(name: &str, value: &str) -> Result<bool, String> {
    with_jvm(|env| {
        let class = activity_class(env)?;
        let argument = env
            .new_string(value)
            .map_err(|error| format!("构造字符串参数失败：{error}"))?;
        env.call_static_method(
            class,
            name,
            "(Ljava/lang/String;)Z",
            &[jni::objects::JValue::Object(&argument)],
        )
        .map_err(|error| format!("调用 MainActivity.{name} 失败：{error}"))?
        .z()
        .map_err(|error| format!("MainActivity.{name} 返回值异常：{error}"))
    })
}

/// 调用参数与返回值都是字符串的静态桥接方法：成功返回空串，失败返回原因。
/// 分享类方法拿不到失败细节时调用方只能看到「失败」两个字，这里把原因带出来。
#[cfg(target_os = "android")]
fn call_activity_static_text(name: &str, value: &str) -> Result<String, String> {
    with_jvm(|env| {
        let class = activity_class(env)?;
        let argument = env
            .new_string(value)
            .map_err(|error| format!("构造字符串参数失败：{error}"))?;
        let result = env
            .call_static_method(
                class,
                name,
                "(Ljava/lang/String;)Ljava/lang/String;",
                &[jni::objects::JValue::Object(&argument)],
            )
            .map_err(|error| format!("调用 MainActivity.{name} 失败：{error}"))?
            .l()
            .map_err(|error| format!("MainActivity.{name} 返回值异常：{error}"))?;
        if result.is_null() {
            return Ok(String::new());
        }
        // 同 `call_activity_static_string`：JString 必须先绑成变量再借用。
        let text_ref = jni::objects::JString::from(result);
        let text = env
            .get_string(&text_ref)
            .map_err(|error| format!("读取 MainActivity.{name} 返回的字符串失败：{error}"))?;
        Ok(String::from(text))
    })
}

/// 调用返回 Java String 的静态桥接方法（目前只有取设备机型用）。
/// 拿不到就返回 `None`，调用方自己给一个兜底名字。
#[cfg(target_os = "android")]
fn call_activity_static_string(name: &str) -> Option<String> {
    with_jvm(|env| {
        let class = activity_class(env)?;
        let value = env
            .call_static_method(class, name, "()Ljava/lang/String;", &[])
            .map_err(|error| format!("调用 MainActivity.{name} 失败：{error}"))?
            .l()
            .map_err(|error| format!("MainActivity.{name} 返回值异常：{error}"))?;
        if value.is_null() {
            return Ok(String::new());
        }
        // 先绑成变量：`get_string` 借的是 JString 的局部引用，
        // 直接内联写 `&JString::from(value)` 会在语句结束就把临时值释放掉（E0716）。
        let text_ref = jni::objects::JString::from(value);
        let text = env
            .get_string(&text_ref)
            .map_err(|error| format!("读取 MainActivity.{name} 返回的字符串失败：{error}"))?;
        Ok(String::from(text))
    })
    .ok()
}

/// 附加到当前线程的 JVM 并执行一段 JNI 操作，返回后自动 detach。
#[cfg(target_os = "android")]
fn with_jvm<T>(
    task: impl FnOnce(&mut jni::JNIEnv<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let context = ndk_context::android_context();
    // SAFETY: `vm()` 由 JNI_OnLoad 阶段写入，进程存活期间一直有效。
    let vm = unsafe { jni::JavaVM::from_raw(context.vm().cast()) }
        .map_err(|error| format!("获取 JavaVM 失败：{error}"))?;
    let mut env = vm
        .attach_current_thread()
        .map_err(|error| format!("附加到 JVM 失败：{error}"))?;
    task(&mut env)
}

#[cfg(target_os = "android")]
fn activity_class<'local>(
    env: &mut jni::JNIEnv<'local>,
) -> Result<jni::objects::JClass<'local>, String> {
    let context = ndk_context::android_context();
    // SAFETY: `context()` 由 JNI_OnLoad 阶段写入，进程存活期间一直有效。
    let app = unsafe { jni::objects::JObject::from_raw(context.context().cast()) };
    let loader = env
        .call_method(&app, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])
        .map_err(|error| format!("获取 ClassLoader 失败：{error}"))?
        .l()
        .map_err(|error| format!("ClassLoader 不是对象：{error}"))?;
    let class_name = env
        .new_string("com.banlany.starveil.MainActivity")
        .map_err(|error| format!("构造类名失败：{error}"))?;
    let class = env
        .call_method(
            &loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[jni::objects::JValue::Object(&class_name)],
        )
        .map_err(|error| format!("加载 MainActivity 失败：{error}"))?
        .l()
        .map_err(|error| format!("MainActivity 不是类：{error}"))?;
    Ok(jni::objects::JClass::from(class))
}

#[cfg(not(target_os = "android"))]
fn apply_screen_orientation(_app: &AppHandle, _mode: &str) -> Result<(), String> {
    // 桌面窗口没有「竖屏/横屏」的概念（窗口尺寸由用户拖动决定），静默忽略，
    // 这样同一份前端代码在两端都能调，不必到处判断平台。
    Ok(())
}

/// `#RRGGBB` / `#AARRGGBB` → Android 的 ARGB int（按 i32 传给 JNI）。
#[cfg(target_os = "android")]
fn parse_argb(value: &str) -> Result<i32, String> {
    let hex = value.trim().trim_start_matches('#');
    let (alpha, rgb) = match hex.len() {
        6 => (0xFFu32, hex),
        8 => (
            u32::from_str_radix(&hex[..2], 16).map_err(|_| format!("颜色格式不对：{value}"))?,
            &hex[2..],
        ),
        _ => return Err(format!("颜色格式不对：{value}")),
    };
    let rgb = u32::from_str_radix(rgb, 16).map_err(|_| format!("颜色格式不对：{value}"))?;
    Ok(((alpha << 24) | rgb) as i32)
}

// ---------------------------------------------------------------- 直播间

#[tauri::command]
async fn open_room(
    state: State<'_, AppState>,
    platform: String,
    room_id: String,
) -> Result<RoomPayload, String> {
    let tag = format!("open_room {platform} {room_id}");
    let result = open_room_task(state, platform, room_id).await;
    if let Ok(payload) = &result {
        logging::info(
            "room",
            format!(
                "进入 {} {}：{}（{} 个清晰度）",
                payload.detail.platform.id(),
                payload.detail.room_id,
                payload.detail.title,
                payload.qualities.len()
            ),
        );
    }
    traced(&tag, result)
}

async fn open_room_task(
    state: State<'_, AppState>,
    platform: String,
    room_id: String,
) -> Result<RoomPayload, String> {
    let platform = parse_platform(&platform)?;
    let core = state.core(platform);
    let login_cookie = state.cookie(platform.id());
    let requested = room_id.clone();

    let (detail, qualities, script, did) = tauri::async_runtime::spawn_blocking(move || {
        let detail = core.detail(platform, &requested).map_err(fail)?;
        if platform == Platform::Douyu {
            // 设备号要跟着登录 Cookie 走，否则签名身份和 Cookie 身份对不上（见 `douyu_device_id`）。
            let did = douyu_device_id(&login_cookie);
            // 未开播时取流脚本可能也拿不到，但房间详情/关注仍应可用。
            let script = if detail.live {
                douyu_script(&detail.room_id, &did, &login_cookie).ok()
            } else {
                None
            };
            Ok::<_, String>((detail, Vec::new(), script, Some(did)))
        } else {
            let qualities = match core.qualities(&detail) {
                Ok(qualities) => qualities,
                Err(_) if !detail.live => Vec::new(),
                Err(error) => return Err(fail(error)),
            };
            Ok::<_, String>((detail, qualities, None, None))
        }
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))??;

    let key = format!("{}:{}", detail.platform.id(), detail.room_id);
    let names = qualities.iter().map(|quality| quality.name.clone()).collect();
    let payload = RoomPayload {
        key: key.clone(),
        detail: detail.clone(),
        qualities: names,
        douyu_script: script,
        douyu_did: did.clone(),
    };
    if let Ok(mut sessions) = state.sessions.lock() {
        // 斗鱼这里 qualities 还是空的，等前端算完签名再回填。同一房间重进
        // （前端每 5 分钟刷一次详情）不能把上一份清掉，否则续签会报「清晰度不存在」。
        let qualities = if qualities.is_empty() {
            sessions
                .get(&key)
                .map(|session| session.qualities.clone())
                .unwrap_or_default()
        } else {
            qualities
        };
        sessions.insert(
            key,
            Session {
                detail,
                qualities,
                douyu_did: did,
            },
        );
    }
    Ok(payload)
}

/// 关注列表的批量状态查询：前端发一次请求，后端按线程数并发拉，省掉每个主播一次 IPC。
#[derive(serde::Deserialize)]
struct ProbeTarget {
    platform: String,
    room_id: String,
}

#[tauri::command]
async fn probe_rooms(
    state: State<'_, AppState>,
    rooms: Vec<ProbeTarget>,
    threads: Option<usize>,
) -> Result<Vec<LiveRoomDetail>, String> {
    let mut jobs = Vec::with_capacity(rooms.len());
    for room in rooms {
        let Ok(platform) = parse_platform(&room.platform) else {
            continue;
        };
        jobs.push((state.core(platform), platform, room.room_id));
    }
    if jobs.is_empty() {
        return Ok(Vec::new());
    }
    let limit = threads.unwrap_or(4).clamp(1, 8);
    tauri::async_runtime::spawn_blocking(move || {
        let cursor = AtomicUsize::new(0);
        let results: Mutex<Vec<LiveRoomDetail>> = Mutex::new(Vec::new());
        std::thread::scope(|scope| {
            for _ in 0..limit.min(jobs.len()) {
                scope.spawn(|| loop {
                    let index = cursor.fetch_add(1, Ordering::Relaxed);
                    let Some((core, platform, room_id)) = jobs.get(index) else {
                        break;
                    };
                    // 单个房间失败不影响其他主播：失败的条目前端保留原状态。
                    if let Ok(detail) = core.detail(*platform, room_id.as_str()) {
                        if let Ok(mut results) = results.lock() {
                            results.push(detail);
                        }
                    }
                });
            }
        });
        results.into_inner().unwrap_or_default()
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))
}

#[tauri::command]
async fn douyu_qualities(
    state: State<'_, AppState>,
    key: String,
    signed_args: String,
) -> Result<Vec<String>, String> {
    let (room_id, did) = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "会话锁失效".to_string())?;
        let session = sessions
            .get(&key)
            .ok_or_else(|| "房间会话已失效，请重新进房".to_string())?;
        (
            session.detail.room_id.clone(),
            session
                .douyu_did
                .clone()
                .ok_or_else(|| "斗鱼会话缺少设备号".to_string())?,
        )
    };
    let login_cookie = state.cookie("douyu");

    let (names, qualities) = tauri::async_runtime::spawn_blocking(move || {
        let body = format!(
            "{signed_args}&cdn=&rate=-1&ver=Douyu_223061205&iar=1&ive=1&hevc=0&fa=0"
        );
        let value = douyu_post(&room_id, &did, &login_cookie, &body)?;
        check_douyu(&value)?;
        let data = value
            .get("data")
            .ok_or_else(|| "斗鱼返回了无效的播放质量".to_string())?;
        let mut cdns = data
            .get("cdnsWithName")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get("cdn").and_then(Value::as_str))
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        cdns.sort_by_key(|cdn| cdn.starts_with("scdn"));
        let rates = data
            .get("multirates")
            .and_then(Value::as_array)
            .ok_or_else(|| "斗鱼返回了无效的清晰度列表".to_string())?;
        if rates.is_empty() {
            return Err("斗鱼没有可用的清晰度".to_string());
        }
        let mut qualities = Vec::with_capacity(rates.len());
        for item in rates {
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("清晰度")
                .to_string();
            let rate = item.get("rate").and_then(Value::as_u64).unwrap_or(0) as u32;
            qualities.push(PlayQuality {
                name,
                data: QualityData::Douyu {
                    rate,
                    cdns: cdns.clone(),
                },
            });
        }
        let names = qualities.iter().map(|quality| quality.name.clone()).collect();
        Ok::<_, String>((names, qualities))
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))??;

    if let Ok(mut sessions) = state.sessions.lock()
        && let Some(session) = sessions.get_mut(&key)
    {
        session.qualities = qualities;
    }
    Ok(names)
}

#[tauri::command]
async fn douyu_play(
    state: State<'_, AppState>,
    key: String,
    index: usize,
    signed_args: String,
    audio_only: Option<bool>,
    force_https: Option<bool>,
) -> Result<PlayPayload, String> {
    let tag = format!("douyu_play {key} #{index}");
    traced(
        &tag,
        douyu_play_task(state, key, index, signed_args, audio_only, force_https).await,
    )
}

async fn douyu_play_task(
    state: State<'_, AppState>,
    key: String,
    index: usize,
    signed_args: String,
    audio_only: Option<bool>,
    force_https: Option<bool>,
) -> Result<PlayPayload, String> {
    let (detail, quality, did) = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "会话锁失效".to_string())?;
        let session = sessions
            .get(&key)
            .ok_or_else(|| "房间会话已失效，请重新进房".to_string())?;
        let quality = session
            .qualities
            .get(index)
            .ok_or_else(|| "清晰度不存在，请重新进房".to_string())?
            .clone();
        (
            session.detail.clone(),
            quality,
            session
                .douyu_did
                .clone()
                .ok_or_else(|| "斗鱼会话缺少设备号".to_string())?,
        )
    };
    let quality_name = quality.name.clone();
    let QualityData::Douyu { rate, cdns } = quality.data else {
        return Err("清晰度句柄与平台不匹配".to_string());
    };
    let login_cookie = state.cookie("douyu");
    let room_id = detail.room_id.clone();
    let urls = tauri::async_runtime::spawn_blocking(move || {
        let mut urls = Vec::new();
        let mut last_error = String::new();
        for cdn in cdns {
            let body = format!("{signed_args}&cdn={cdn}&rate={rate}");
            match douyu_post(&room_id, &did, &login_cookie, &body) {
                Ok(value) => {
                    if let Err(error) = check_douyu(&value) {
                        last_error = error;
                        continue;
                    }
                    let Some(data) = value.get("data") else {
                        last_error = "斗鱼返回了无效的播放地址".to_string();
                        continue;
                    };
                    let Some(rtmp_url) = data.get("rtmp_url").and_then(Value::as_str) else {
                        last_error = "斗鱼播放地址缺少 rtmp_url".to_string();
                        continue;
                    };
                    let Some(rtmp_live) = data.get("rtmp_live").and_then(Value::as_str) else {
                        last_error = "斗鱼播放地址缺少 rtmp_live".to_string();
                        continue;
                    };
                    let live_path = unescape_html(rtmp_live);
                    // 少数 CDN 直接把完整地址放进 rtmp_live，再拼一次前缀会拼出打不开的 URL。
                    let url = if live_path.starts_with("http://") || live_path.starts_with("https://") {
                        live_path.clone()
                    } else {
                        format!("{}/{}", rtmp_url.trim_end_matches('/'), live_path.trim_start_matches('/'))
                    };
                    // 档位与登录态决定 CDN 给哪一路流，降级时先看这行。
                    logging::info(
                        "douyu",
                        format!(
                            "取流 {} rate={} cdn={} 清晰度={} 登录={} 直链={}",
                            room_id,
                            rate,
                            if cdn.is_empty() { "默认" } else { cdn.as_str() },
                            quality_name,
                            if login_cookie.trim().is_empty() { "否" } else { "是" },
                            url.split('?').next().unwrap_or("").rsplit('/').next().unwrap_or(""),
                        ),
                    );
                    // 过期时间在签名内，改动查询串即失效，只能重新签一份地址。
                    urls.push(url);
                }
                Err(error) => last_error = error,
            }
        }
        if urls.is_empty() {
            return Err(if last_error.is_empty() {
                "斗鱼没有可用的播放地址".to_string()
            } else {
                last_error
            });
        }
        Ok::<_, String>(urls)
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))??;

    let referer = format!("https://www.douyu.com/{}", detail.room_id);
    let expires_in = urls.iter().filter_map(|url| url_expire_secs(url)).min();
    let urls = if force_https.unwrap_or(false) {
        urls.into_iter().map(force_https_url).collect()
    } else {
        urls
    };
    Ok(PlayPayload {
        urls: proxy_play_urls(
            &state,
            &key,
            index,
            urls,
            referer,
            audio_only.unwrap_or(false),
        ),
        hls_urls: Vec::new(),
        headers: Vec::new(),
        expires_in,
    })
}

/// 所有平台的 FLV 都走本机代理：B 站/虎牙部分 CDN 不返回 CORS 头，
/// 浏览器直连会在预检或 Referer 上失败，表现为“只有某一条线路能播”。
fn proxy_play_urls(
    state: &AppState,
    key: &str,
    index: usize,
    urls: Vec<String>,
    referer: String,
    audio_only: bool,
) -> Vec<String> {
    let mut proxied = Vec::with_capacity(urls.len());
    // 锁中毒时继续取内部值，避免静默返回空地址列表。
    let mut targets = match state.proxy_targets.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    // 同一房间换档/换线路后旧 token 不会被再访问，先清掉同前缀的条目，
    // 否则切台越多这张表越大。
    let prefix = format!("{}-", key.replace(':', "_"));
    targets.retain(|token, _| !token.starts_with(&prefix));
    {
        for (line, url) in urls.into_iter().enumerate() {
            // 纯音频是同一个清晰度的另一种取法，token 必须区分开，
            // 否则两个播放器会抢同一个条目（后写的把先写的地址换掉）。
            let token = if audio_only {
                format!("{}-{}-{line}-a", key.replace(':', "_"), index)
            } else {
                format!("{}-{}-{line}", key.replace(':', "_"), index)
            };
            targets.insert(
                token.clone(),
                ProxyTarget {
                    url,
                    referer: referer.clone(),
                    user_agent: DESKTOP_UA.to_string(),
                    audio_only,
                },
            );
            proxied.push(format!(
                "http://127.0.0.1:{}/stream/{token}",
                state.proxy_port
            ));
        }
    }
    proxied
}

#[tauri::command]
async fn play(
    state: State<'_, AppState>,
    key: String,
    index: usize,
    audio_only: Option<bool>,
    force_https: Option<bool>,
) -> Result<PlayPayload, String> {
    let tag = format!("play {key} #{index}");
    traced(&tag, play_task(state, key, index, audio_only, force_https).await)
}

async fn play_task(
    state: State<'_, AppState>,
    key: String,
    index: usize,
    audio_only: Option<bool>,
    force_https: Option<bool>,
) -> Result<PlayPayload, String> {
    let (detail, quality) = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "会话锁失效".to_string())?;
        let session = sessions
            .get(&key)
            .ok_or_else(|| "房间会话已失效，请重新进房".to_string())?;
        let quality = session
            .qualities
            .get(index)
            .ok_or_else(|| "清晰度不存在".to_string())?
            .clone();
        (session.detail.clone(), quality)
    };

    let platform = detail.platform;
    let room_id = detail.room_id.clone();
    let core = state.core(platform);
    let play = blocking(move || core.play(&detail, &quality)).await?;
    let play_headers = play.headers;
    let mut hls_urls = play.hls_urls;
    let mut flv_urls = Vec::with_capacity(play.urls.len());
    // 后端已按协议分流；这里再兜一层，防止某个平台把 m3u8 混进 urls。
    for url in play.urls {
        if url.to_ascii_lowercase().contains(".m3u8") {
            hls_urls.push(url);
        } else {
            flv_urls.push(url);
        }
    }
    if force_https.unwrap_or(false) {
        flv_urls = flv_urls.into_iter().map(force_https_url).collect();
        hls_urls = hls_urls.into_iter().map(force_https_url).collect();
    }
    if flv_urls.is_empty() && hls_urls.is_empty() {
        return Err("这个清晰度没有可用的播放地址".to_string());
    }
    logging::info(
        "play",
        format!(
            "{key} 清晰度 {index}：FLV {} 条 / HLS {} 条",
            flv_urls.len(),
            hls_urls.len()
        ),
    );
    let referer = match platform {
        Platform::Bilibili => format!("https://live.bilibili.com/{room_id}"),
        Platform::Huya => format!("https://www.huya.com/{room_id}"),
        Platform::Douyu => format!("https://www.douyu.com/{room_id}"),
        Platform::Douyin => format!("https://live.douyin.com/{room_id}"),
        Platform::Kuaishou => format!("https://live.kuaishou.com/u/{room_id}"),
    };
    // 直链里的 expire= 是 CDN 自己断流的时间点：斗鱼匿名地址只有 300 秒，
    // 其它平台可能没有这个参数。前端据此安排在到期前换新地址。
    let expires_in = flv_urls
        .iter()
        .filter_map(|url| url_expire_secs(url))
        .min();
    Ok(PlayPayload {
        urls: proxy_play_urls(
            &state,
            &key,
            index,
            flv_urls,
            referer.clone(),
            audio_only.unwrap_or(false),
        ),
        hls_urls,
        headers: play_headers,
        expires_in,
    })
}

// ---------------------------------------------------------------- 弹幕

/// 发送一条弹幕。只做纯文本，表情/图片/礼物弹幕不在支持范围内。
#[tauri::command]
async fn send_danmaku(
    state: State<'_, AppState>,
    key: String,
    text: String,
) -> Result<(), String> {
    let tag = format!("send_danmaku {key}");
    traced(&tag, send_danmaku_task(state, key, text).await)
}

async fn send_danmaku_task(
    state: State<'_, AppState>,
    key: String,
    text: String,
) -> Result<(), String> {
    let detail = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "会话锁失效".to_string())?;
        let session = sessions
            .get(&key)
            .ok_or_else(|| "房间会话已失效，请重新进房".to_string())?;
        session.detail.clone()
    };
    let core = state.core(detail.platform);
    blocking(move || core.send_danmaku(&detail, &text)).await
}

/// 启动弹幕会话；`signature` / `user_id` 仅抖音使用。
#[tauri::command]
async fn start_danmaku(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    signature: Option<String>,
    user_id: Option<String>,
) -> Result<(), String> {
    let tag = format!("start_danmaku {key}");
    traced(
        &tag,
        start_danmaku_task(app, state, key, signature, user_id).await,
    )
}

async fn start_danmaku_task(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    signature: Option<String>,
    user_id: Option<String>,
) -> Result<(), String> {
    if let Some(runtime) = take_danmaku(&state) {
        let _ = tauri::async_runtime::spawn_blocking(move || stop_danmaku_runtime(runtime)).await;
    }

    let mut detail = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "会话锁失效".to_string())?;
        sessions
            .get(&key)
            .map(|session| session.detail.clone())
            .ok_or_else(|| "房间会话已失效，请重新进房".to_string())?
    };

    // 抖音的签名只能在 JS 引擎里算，所以由前端算好传进来；其余平台用不到这两个参数。
    if let RoomExtra::Douyin {
        signature: slot_sig,
        user_id: slot_uid,
        ..
    } = &mut detail.extra
    {
        *slot_sig = signature.unwrap_or_default();
        *slot_uid = user_id.unwrap_or_default();
    }

    let session =
        DanmakuSession::start(detail.platform, &detail.extra).map_err(|error| error.to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();

    let handle = std::thread::spawn(move || {
        let mut session = session;
        while !flag.load(Ordering::Relaxed) {
            for status in session.drain_status() {
                let _ = app.emit("danmaku-status", &status);
            }
            // 每 100ms 合并成数组发送，减少 evaluateJavascript 次数。
            let messages = session.drain();
            for chunk in messages.chunks(120) {
                let _ = app.emit("danmaku-batch", chunk);
            }
            if !sleep_danmaku(&flag) {
                break;
            }
        }
        session.stop();
    });

    if let Ok(mut slot) = state.danmaku.lock() {
        *slot = Some(DanmakuRuntime { stop, handle, key });
    }
    Ok(())
}

/// 轮询间隔可中断：每 20ms 检查一次停止标记。
fn sleep_danmaku(stop: &AtomicBool) -> bool {
    for _ in 0..5 {
        if stop.load(Ordering::Relaxed) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    !stop.load(Ordering::Relaxed)
}

#[tauri::command]
async fn stop_danmaku(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(runtime) = take_danmaku(&state) {
        tauri::async_runtime::spawn_blocking(move || stop_danmaku_runtime(runtime))
            .await
            .map_err(|error| format!("停止弹幕失败：{error}"))?;
    }
    Ok(())
}

/// 取出当前弹幕运行时；停止动作由调用方放进阻塞线程。
fn take_danmaku(state: &AppState) -> Option<DanmakuRuntime> {
    state.danmaku.lock().ok().and_then(|mut slot| slot.take())
}

fn stop_danmaku_runtime(runtime: DanmakuRuntime) {
    runtime.stop.store(true, Ordering::Relaxed);
    let _ = runtime.handle.join();
}

/// 退出直播间：停弹幕线程、释放房间会话与本房间的流代理条目。
#[tauri::command]
async fn leave_room(state: State<'_, AppState>, key: String) -> Result<(), String> {
    let danmaku = state.danmaku.clone();
    let sessions = state.sessions.clone();
    let targets = state.proxy_targets.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let key = key.trim();
        // 只停本房间的会话：退房与进新房可能紧挨着发生。
        let runtime = danmaku.lock().ok().and_then(|mut slot| {
            if slot.as_ref().is_some_and(|item| item.key == key) {
                slot.take()
            } else {
                None
            }
        });
        if let Some(runtime) = runtime {
            stop_danmaku_runtime(runtime);
        }
        if key.is_empty() {
            return;
        }
        if let Ok(mut map) = sessions.lock() {
            map.remove(key);
        }
        let prefix = format!("{}-", key.replace(':', "_"));
        if let Ok(mut map) = targets.lock() {
            map.retain(|token, _| !token.starts_with(&prefix));
        }
    })
    .await
    .map_err(|error| format!("清理房间资源失败：{error}"))
}

fn shutdown_proxy(state: &AppState) {
    state.proxy.stop.store(true, Ordering::Relaxed);
    if let Ok(mut map) = state.proxy.sockets.lock() {
        for socket in map.values() {
            let _ = socket.shutdown(std::net::Shutdown::Both);
        }
        map.clear();
    }
    if let Ok(mut slot) = state.proxy.handle.lock()
        && let Some(handle) = slot.take()
    {
        let _ = handle.join();
    }
    if let Ok(mut map) = state.proxy_targets.lock() {
        map.clear();
    }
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DebugStats {
    cores: usize,
    sessions: usize,
    proxy_targets: usize,
    proxy_connections: usize,
    danmaku_running: bool,
    lan_running: bool,
}

/// 资源计数：核对进出直播间与退出应用后线程、会话、连接是否归零。
#[tauri::command]
fn debug_stats(state: State<'_, AppState>) -> DebugStats {
    DebugStats {
        cores: state.cores.lock().map(|map| map.len()).unwrap_or(0),
        sessions: state.sessions.lock().map(|map| map.len()).unwrap_or(0),
        proxy_targets: state.proxy_targets.lock().map(|map| map.len()).unwrap_or(0),
        proxy_connections: state.proxy.sockets.lock().map(|map| map.len()).unwrap_or(0),
        danmaku_running: state.danmaku.lock().map(|slot| slot.is_some()).unwrap_or(false),
        lan_running: state.lan.is_running(),
    }
}

// ---------------------------------------------------------------- 剪贴板 / 浏览器

/// 复制文本到系统剪贴板（Win32 API，见 `win32` 模块）。
#[tauri::command]
fn copy_text(app: AppHandle, text: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let copied = run_on_main_activity(&app, move || call_activity_static_str("copyText", &text))?;
        if copied {
            Ok(())
        } else {
            Err("写入剪贴板失败".to_string())
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        win32::copy_to_clipboard(&text)
    }
}

/// 用系统默认浏览器打开链接；安卓转由 MainActivity 处理。
#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    let url = url.trim().to_string();
    if url.is_empty() {
        return Err("链接为空".to_string());
    }
    // 只放行 http/https。这个命令 WebView 可以直接调，不校验的话
    // `file:///...exe`、UNC 路径都会被当成可执行目标。
    let lower = url.get(..8).map(str::to_ascii_lowercase).unwrap_or_default();
    let is_http = lower.starts_with("https://") || lower.starts_with("http://");
    if !is_http {
        return Err("只支持打开 http/https 链接".to_string());
    }
    #[cfg(target_os = "android")]
    {
        let opened = run_on_main_activity(&app, move || call_activity_static_str("openUrl", &url))?;
        if opened {
            Ok(())
        } else {
            Err("没有可以打开链接的浏览器".to_string())
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        win32::open_in_browser(&url)
    }
}

// ---------------------------------------------------------------- 账号登录

async fn build_core(cookie: String) -> Result<Arc<LiveCore>, String> {
    tauri::async_runtime::spawn_blocking(move || Arc::new(LiveCore::new().with_cookie(cookie)))
        .await
        .map_err(|error| format!("创建平台会话失败：{error}"))
}

#[tauri::command]
async fn set_cookie(
    state: State<'_, AppState>,
    platform: String,
    cookie: String,
) -> Result<(), String> {
    let platform = parse_platform(&platform)?;
    let cookie = cookie.trim().to_string();
    let core = build_core(cookie.clone()).await?;
    state.store_cookie(platform, cookie, core);
    Ok(())
}

#[tauri::command]
async fn clear_cookie(state: State<'_, AppState>, platform: String) -> Result<(), String> {
    let platform = parse_platform(&platform)?;
    let core = build_core(String::new()).await?;
    state.store_cookie(platform, String::new(), core);
    Ok(())
}

// ---------------------------------------------------------------- 网页登录

/// 各平台登录入口：(打开地址, 窗口标题, 读取 Cookie 的地址)。
/// 第三个值须与登录页同域，否则父域 Cookie 会被过滤。
fn login_page(platform: Platform) -> Option<(&'static str, &'static str, &'static str)> {
    match platform {
        Platform::Bilibili => Some((
            "https://passport.bilibili.com/login",
            "登录哔哩哔哩",
            "https://www.bilibili.com",
        )),
        Platform::Douyu => Some(("https://www.douyu.com/", "登录斗鱼", "https://www.douyu.com")),
        Platform::Douyin => Some((
            "https://live.douyin.com/",
            "登录抖音",
            "https://live.douyin.com",
        )),
        Platform::Kuaishou => Some((
            "https://live.kuaishou.com/",
            "登录快手",
            "https://live.kuaishou.com",
        )),
        Platform::Huya => None,
    }
}

fn login_window_label(platform: Platform) -> String {
    format!("login-{}", platform.id())
}

/// 新窗口的 WebView2 environment 参数须与主窗口完全一致，否则创建失败。
/// 主窗口参数见 tauri.conf.json 的 `additionalBrowserArgs`，改一处须同步另一处。
#[cfg(desktop)]
const LOGIN_BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --enable-features=OverlayScrollbar";

/// 打开独立登录窗口，与主窗口共享 WebView2 用户数据目录与 Cookie。
#[tauri::command]
async fn open_login_window(app: AppHandle, platform: String) -> Result<(), String> {
    let platform = parse_platform(&platform)?;
    let (url, title, _) = login_page(platform)
        .ok_or_else(|| format!("{}暂不支持账号登录", platform.name()))?;
    let label = login_window_label(platform);
    // 重复打开时先关掉旧的，否则同 label 建窗会直接报错。
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.close();
    }
    let parsed: tauri::Url = url
        .parse()
        .map_err(|error| format!("登录地址无效：{error}"))?;
    // `additional_browser_args` 与 `center` 只在桌面端存在（移动端窗口由系统管），
    // 所以这两个调用单独按平台加。
    #[allow(unused_mut)]
    let mut builder =
        tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::External(parsed))
            .title(title)
            .inner_size(520.0, 800.0)
            .min_inner_size(400.0, 560.0);
    #[cfg(desktop)]
    {
        builder = builder.additional_browser_args(LOGIN_BROWSER_ARGS).center();
    }
    builder
        .build()
        .map_err(|error| format!("打开登录窗口失败：{error}"))?;
    Ok(())
}

#[derive(Serialize)]
struct LoginCapture {
    user: LoginUser,
    cookie: String,
}

/// 读 Cookie 时按名字判断字段是否存在（值里可能有 `=`，所以只切第一个）。
fn cookie_has_field(cookie: &str, name: &str) -> bool {
    cookie.split(';').any(|part| {
        part.trim().split_once('=').is_some_and(|(key, value)| {
            key.trim().eq_ignore_ascii_case(name) && !value.trim().is_empty()
        })
    })
}

fn cookie_field<'a>(cookie: &'a str, name: &str) -> Option<&'a str> {
    cookie.split(';').find_map(|part| {
        let (key, value) = part.trim().split_once('=')?;
        (key.trim().eq_ignore_ascii_case(name) && !value.trim().is_empty()).then_some(value.trim())
    })
}

/// 抖音/快手没有「当前用户」的免签名接口，只能按登录凭据是否存在来判断。
/// 这一步只做提示，不拦人：Cookie 是否真的可用，取流或发弹幕时平台会给出答案。
fn web_login_user(platform: Platform, cookie: &str) -> LoginUser {
    let (fields, fallback_name): (&[&str], &str) = match platform {
        Platform::Douyin => (&["sessionid", "sessionid_ss", "sid_guard"], "抖音账号"),
        Platform::Kuaishou => (
            &["userId", "kuaishou.live.web_st", "kuaishou.web.cp.api_st"],
            "快手账号",
        ),
        Platform::Douyu => (&["acf_auth"], "斗鱼账号"),
        Platform::Bilibili => (&["SESSDATA"], "B 站用户"),
        Platform::Huya => (&[], "虎牙账号"),
    };
    let logged_in = fields
        .iter()
        .any(|field| cookie_has_field(cookie, field));
    if !logged_in {
        return LoginUser {
            logged_in: false,
            name: String::new(),
            avatar: String::new(),
            uid: String::new(),
            message: if cookie.trim().is_empty() {
                "登录窗口里还没有 Cookie，请先完成扫码或账号登录".to_string()
            } else {
                "没有检测到登录凭据，请确认窗口里已经登录成功（不是停在扫码页）".to_string()
            },
        };
    }
    // 快手 Cookie 里的 `userId` 就是账号的数字 ID，可以直接显示。
    let uid = cookie_field(cookie, "userId")
        .or_else(|| cookie_field(cookie, "DedeUserID"))
        .unwrap_or("")
        .to_string();
    LoginUser {
        logged_in: true,
        name: fallback_name.to_string(),
        avatar: String::new(),
        uid,
        message: format!("已读取登录 Cookie（{} 字符）", cookie.trim().len()),
    }
}

/// 从登录窗口（未开则主窗口）读取该平台 Cookie。
#[tauri::command]
async fn capture_login(app: AppHandle, platform: String) -> Result<LoginCapture, String> {
    let platform = parse_platform(&platform)?;
    let (_, _, cookie_url) =
        login_page(platform).ok_or_else(|| format!("{}暂不支持账号登录", platform.name()))?;
    let label = login_window_label(platform);
    let login_window = app.get_webview_window(&label);
    let window = login_window
        .clone()
        .or_else(|| app.get_webview_window("main"))
        .ok_or_else(|| "找不到可以读取 Cookie 的窗口".to_string())?;
    let url: tauri::Url = cookie_url
        .parse()
        .map_err(|error| format!("读取地址无效：{error}"))?;
    let cookies = window
        .cookies_for_url(url)
        .map_err(|error| format!("读取 Cookie 失败：{error}"))?;
    let cookie = cookies
        .iter()
        .map(|item| format!("{}={}", item.name(), item.value()))
        // 剔除 Cookie 值里的换行：它会破坏 HTTP 头。
        .filter(|pair| !pair.contains(['\r', '\n']))
        .collect::<Vec<_>>()
        .join("; ");
    let user = if platform == Platform::Bilibili && !cookie.is_empty() {
        // B 站有 nav 接口，能顺便把昵称和头像带出来。
        tauri::async_runtime::spawn_blocking({
            let cookie = cookie.clone();
            move || bili_user(&cookie)
        })
        .await
        .map_err(|error| format!("验证登录态失败：{error}"))?
        .unwrap_or_else(|_| web_login_user(platform, &cookie))
    } else {
        web_login_user(platform, &cookie)
    };
    if user.logged_in {
        // 只收掉独立登录窗口。回退到主窗口时读到的是共享 Cookie，
        // 这里关窗会把整个界面关掉。
        if let Some(window) = login_window {
            let _ = window.close();
        }
    }
    Ok(LoginCapture { user, cookie })
}

fn bili_user(cookie: &str) -> Result<LoginUser, String> {
    let http = HttpSession::new().with_cookie(cookie);
    let value = http
        .get_json(
            "https://api.bilibili.com/x/web-interface/nav",
            &[],
            &[
                ("user-agent", DESKTOP_UA),
                ("referer", BILIBILI_REFERER),
            ],
        )
        .map_err(fail)?;
    let code = value.get("code").and_then(Value::as_i64).unwrap_or(-1);
    let data = value.get("data").cloned().unwrap_or(Value::Null);
    let logged_in = code == 0
        && data
            .get("isLogin")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    if !logged_in {
        let message = value
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("B 站 Cookie 无效或已过期");
        return Ok(LoginUser {
            logged_in: false,
            name: String::new(),
            avatar: String::new(),
            uid: String::new(),
            message: message.to_string(),
        });
    }
    Ok(LoginUser {
        logged_in: true,
        name: data
            .get("uname")
            .and_then(Value::as_str)
            .unwrap_or("B 站用户")
            .to_string(),
        avatar: data
            .get("face")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        uid: data
            .get("mid")
            .and_then(Value::as_u64)
            .map(|mid| mid.to_string())
            .unwrap_or_default(),
        message: "已登录".to_string(),
    })
}

#[tauri::command]
async fn login_status(platform: String, cookie: String) -> Result<LoginUser, String> {
    let platform = parse_platform(&platform)?;
    tauri::async_runtime::spawn_blocking(move || match platform {
        Platform::Bilibili => bili_user(&cookie),
        Platform::Douyu => {
            let configured = !cookie.trim().is_empty();
            Ok(LoginUser {
                logged_in: configured,
                name: if configured {
                    "斗鱼账号".to_string()
                } else {
                    String::new()
                },
                avatar: String::new(),
                uid: String::new(),
                message: if configured {
                    format!("已配置 Cookie（{} 字符）", cookie.trim().len())
                } else {
                    "未配置 Cookie".to_string()
                },
            })
        }
        Platform::Douyin | Platform::Kuaishou => Ok(web_login_user(platform, &cookie)),
        _ => Ok(LoginUser {
            logged_in: false,
            name: String::new(),
            avatar: String::new(),
            uid: String::new(),
            message: "该平台暂不支持账号登录".to_string(),
        }),
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}

#[tauri::command]
async fn bili_qr_generate() -> Result<QrPayload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let http = HttpSession::new();
        let value = http
            .get_json(
                "https://passport.bilibili.com/x/passport-login/web/qrcode/generate",
                &[],
                &[
                    ("user-agent", DESKTOP_UA),
                    ("referer", BILIBILI_REFERER),
                    ("origin", "https://www.bilibili.com"),
                    ("accept", "application/json, text/plain, */*"),
                ],
            )
            .map_err(fail)?;
        let data = value
            .get("data")
            .filter(|data| !data.is_null())
            .ok_or_else(|| {
                format!(
                    "B 站二维码接口没有返回数据：{}",
                    value
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("接口异常")
                )
            })?;
        let url = data
            .get("url")
            .and_then(Value::as_str)
            .ok_or_else(|| "B 站没有返回二维码地址".to_string())?
            .to_string();
        // 有的返回不带 qrcode_key 字段，但 URL 查询串里一定有。
        let key = data
            .get("qrcode_key")
            .and_then(Value::as_str)
            .map(str::to_string)
            .or_else(|| {
                url::Url::parse(&url).ok().and_then(|parsed| {
                    parsed
                        .query_pairs()
                        .find(|(key, _)| key == "qrcode_key")
                        .map(|(_, value)| value.into_owned())
                })
            })
            .ok_or_else(|| "B 站没有返回二维码 key".to_string())?;
        Ok(QrPayload { url, key })
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}

const BILI_COOKIE_KEYS: [&str; 8] = [
    "SESSDATA",
    "bili_jct",
    "DedeUserID",
    "DedeUserID__ckMd5",
    "sid",
    "buvid3",
    "buvid4",
    "b_nut",
];

fn bili_cookie_parts_from_url(url: &str) -> Vec<String> {
    let Ok(parsed) = url::Url::parse(url) else {
        return Vec::new();
    };
    let mut parts = Vec::new();
    for (key, value) in parsed.query_pairs() {
        if BILI_COOKIE_KEYS.contains(&key.as_ref()) {
            parts.push(format!("{key}={value}"));
        }
    }
    parts
}

fn bili_cookie_parts_from_headers(headers: &reqwest::header::HeaderMap) -> Vec<String> {
    let mut parts = Vec::new();
    for value in headers.get_all("set-cookie").iter() {
        let Ok(text) = value.to_str() else {
            continue;
        };
        // 只取 name=value，忽略 Path/Domain/HttpOnly 等属性。
        let Some(first) = text.split(';').next() else {
            continue;
        };
        let Some((name, value)) = first.split_once('=') else {
            continue;
        };
        if BILI_COOKIE_KEYS.contains(&name) && !value.is_empty() {
            parts.push(format!("{name}={value}"));
        }
    }
    parts
}

fn merge_bili_cookies(url: &str, headers: &reqwest::header::HeaderMap) -> Result<String, String> {
    let mut merged: Vec<(String, String)> = Vec::new();
    for part in bili_cookie_parts_from_headers(headers)
        .into_iter()
        .chain(bili_cookie_parts_from_url(url))
    {
        let Some((name, value)) = part.split_once('=') else {
            continue;
        };
        if let Some(existing) = merged.iter_mut().find(|(key, _)| key == name) {
            existing.1 = value.to_string();
        } else {
            merged.push((name.to_string(), value.to_string()));
        }
    }
    if !merged.iter().any(|(name, _)| name == "SESSDATA") {
        return Err("B 站登录成功但没有返回 SESSDATA，请改用 Cookie 登录".to_string());
    }
    Ok(merged
        .into_iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; "))
}

#[tauri::command]
async fn bili_qr_poll(key: String) -> Result<QrPollResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let http = HttpSession::new();
        let (value, headers) = http
            .get_json_with_headers(
                "https://passport.bilibili.com/x/passport-login/web/qrcode/poll",
                &[("qrcode_key", key.as_str()), ("source", "main-fe-header")],
                &[
                    ("user-agent", DESKTOP_UA),
                    ("referer", BILIBILI_REFERER),
                    ("origin", "https://www.bilibili.com"),
                    ("accept", "application/json, text/plain, */*"),
                ],
            )
            .map_err(fail)?;
        let data = value.get("data").cloned().unwrap_or(Value::Null);
        if data.is_null() {
            return Err(format!(
                "B 站轮询接口没有返回数据：{}",
                value
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("接口异常")
            ));
        }
        let code = value_i64(data.get("code"));
        match code {
            0 => {
                let url = data.get("url").and_then(Value::as_str).unwrap_or("");
                let cookie = merge_bili_cookies(url, &headers)?;
                // 扫码成功后用 nav 接口补头像/昵称；nav 偶发风控时仍保留 Cookie。
                let user = bili_user(&cookie).unwrap_or_else(|error| LoginUser {
                    logged_in: true,
                    name: "B 站用户".to_string(),
                    avatar: String::new(),
                    uid: String::new(),
                    message: error,
                });
                let user = if user.logged_in {
                    user
                } else {
                    LoginUser {
                        logged_in: true,
                        name: "B 站用户".to_string(),
                        avatar: String::new(),
                        uid: String::new(),
                        message: user.message,
                    }
                };
                Ok(QrPollResult {
                    status: "authorized".to_string(),
                    message: "登录成功".to_string(),
                    cookie: Some(cookie),
                    user: Some(user),
                })
            }
            86101 => Ok(QrPollResult {
                status: "waiting".to_string(),
                message: "等待扫码".to_string(),
                cookie: None,
                user: None,
            }),
            86090 => Ok(QrPollResult {
                status: "scanned".to_string(),
                message: "已扫码，请在手机上确认".to_string(),
                cookie: None,
                user: None,
            }),
            86038 => Ok(QrPollResult {
                status: "expired".to_string(),
                message: "二维码已过期，请刷新".to_string(),
                cookie: None,
                user: None,
            }),
            _ => Ok(QrPollResult {
                status: "error".to_string(),
                message: data
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("二维码状态异常")
                    .to_string(),
                cookie: None,
                user: None,
            }),
        }
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}

// ---------------------------------------------------------------- 窗口与托盘

/// 便携版标记：与 exe 同级的 `portable.txt`。存在时数据写在 exe 同级的 `data` 目录。
#[cfg(windows)]
const PORTABLE_MARKER: &str = "portable.txt";

/// 数据根目录（设置与登录态所在的 WebView2 目录、日志、GPU 标记都在其下），进程内只判定一次。
#[cfg(windows)]
fn data_root() -> &'static Path {
    static ROOT: OnceLock<PathBuf> = OnceLock::new();
    ROOT.get_or_init(resolve_data_root)
}

/// 优先用 exe 同级的 `data`；目录不可写（Program Files、只读盘）时回到系统目录。
#[cfg(windows)]
fn resolve_data_root() -> PathBuf {
    let portable = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .and_then(|dir| portable_data_dir_in(&dir));
    match portable {
        Some(dir) if writable(&dir) => dir,
        _ => system_data_dir(),
    }
}

/// 目录能建出来且能写入。
#[cfg(windows)]
fn writable(dir: &Path) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".write-test");
    let ok = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

/// `dir` 下存在便携标记时返回 `<dir>\data`。
#[cfg(windows)]
fn portable_data_dir_in(dir: &Path) -> Option<PathBuf> {
    dir.join(PORTABLE_MARKER).is_file().then(|| dir.join("data"))
}

#[cfg(windows)]
fn system_data_dir() -> PathBuf {
    match std::env::var("LOCALAPPDATA") {
        Ok(local) => Path::new(&local).join("Starveil"),
        // 读不到时用临时目录，至少能起来并留下日志。
        Err(_) => std::env::temp_dir().join("starveil"),
    }
}

/// WebView2 用户数据目录：`<数据根>\WebView2`。
#[cfg(windows)]
fn webview_data_dir() -> PathBuf {
    data_root().join("WebView2")
}

/// 运行时日志目录。Windows 用数据根目录；安卓用私有目录下的
/// `files/logs`，落在 FileProvider 的 files-path 里，分享不需要额外声明路径。
fn log_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        Some(data_root().to_path_buf())
    }
    #[cfg(target_os = "android")]
    {
        android_files_dir().map(|dir| dir.join("logs"))
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        None
    }
}

/// 应用私有的 `files/` 目录，日志要落在这里才能走 FileProvider 分享。
#[cfg(target_os = "android")]
fn android_files_dir() -> Option<PathBuf> {
    with_jvm(|env| {
        // ndk-context 里存的是 Activity 的全局引用，直接用，不要自己释放。
        let context = unsafe {
            jni::objects::JObject::from_raw(ndk_context::android_context().context().cast())
        };
        let dir = env
            .call_method(&context, "getFilesDir", "()Ljava/io/File;", &[])
            .map_err(|error| format!("取 files 目录失败：{error}"))?
            .l()
            .map_err(|error| format!("取 files 目录失败：{error}"))?;
        let path = env
            .call_method(&dir, "getAbsolutePath", "()Ljava/lang/String;", &[])
            .map_err(|error| format!("取 files 路径失败：{error}"))?
            .l()
            .map_err(|error| format!("取 files 路径失败：{error}"))?;
        // 先绑成变量：`get_string` 借的是 JString 的局部引用，
        // 直接内联写 `&JString::from(path)` 会在语句结束就把临时值释放掉（E0716）。
        let text_ref = jni::objects::JString::from(path);
        let text = env
            .get_string(&text_ref)
            .map_err(|error| format!("读取 files 路径失败：{error}"))?;
        Ok(PathBuf::from(String::from(text)))
    })
    .ok()
}

/// 命令失败统一记一条 warn，成功不记：前端只有一句提示，原因要留在日志里。
fn traced<T>(command: &str, result: Result<T, String>) -> Result<T, String> {
    if let Err(error) = &result {
        logging::warn("cmd", format!("{command} 失败：{error}"));
    }
    result
}

/// 前端初始化完成后调用，便于确认页面真的跑起来了。
#[tauri::command]
fn frontend_log(level: Option<String>, module: Option<String>, message: String) {
    let module = module.unwrap_or_else(|| "web".to_string());
    match level.as_deref().unwrap_or("info") {
        "debug" => logging::debug(&module, &message),
        "warn" => logging::warn(&module, &message),
        "error" => logging::error(&module, &message),
        _ => logging::info(&module, &message),
    }
}

/// 读最近的日志行给设置页展示。
#[tauri::command]
async fn read_log(lines: Option<usize>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || logging::read_tail(lines.unwrap_or(300)))
        .await
        .map_err(|error| format!("读取日志任务失败：{error}"))?
}

/// 清空当前日志与轮转出来的 `.1`。
#[tauri::command]
async fn clear_log() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(logging::clear)
        .await
        .map_err(|error| format!("清空日志任务失败：{error}"))?
}

/// 当前日志文件路径，供设置页显示。
#[tauri::command]
fn log_path() -> Option<String> {
    logging::path().map(|path| path.to_string_lossy().into_owned())
}

/// 当前日志级别（`debug` / `info` / `warn` / `error`）。
#[tauri::command]
fn log_level() -> String {
    logging::level_name().to_string()
}

/// 调整日志级别，只对本次运行生效，重启回到 info（或 `STARVEIL_LOG`）。
#[tauri::command]
fn set_log_level(level: String) -> Result<String, String> {
    let parsed = logging::Level::parse(&level).ok_or_else(|| format!("未知日志级别：{level}"))?;
    logging::set_level(parsed);
    logging::info("app", format!("日志级别调整为 {}", logging::level_name()));
    Ok(logging::level_name().to_string())
}

/// 是否记录日志。关闭后不落盘、不写标准输出，已有内容保留可读。
#[tauri::command]
fn log_enabled() -> bool {
    logging::enabled()
}

/// 开关日志记录，立即生效并保留到下次启动。
#[tauri::command]
fn set_log_enabled(enabled: bool) -> bool {
    if enabled {
        logging::set_enabled(true);
        logging::info("app", "开始记录日志");
    } else {
        // 先记一条再关，日志文件末尾能看到关闭时间。
        logging::info("app", "停止记录日志");
        logging::set_enabled(false);
    }
    logging::enabled()
}

/// 安卓分享一段文本（日志面板的「分享」）；桌面端由前端复制到剪贴板。
#[tauri::command]
fn share_log_text(app: AppHandle, text: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let shared = run_on_main_activity(&app, move || call_activity_static_text("shareText", &text))?;
        if shared.is_empty() {
            Ok(())
        } else {
            Err(format!("分享日志失败：{shared}"))
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (&app, text);
        Err("当前平台不支持分享文本".to_string())
    }
}

/// 打开运行日志：Windows 打开目录，Android 通过系统分享导出文件。
#[tauri::command]
fn open_log_dir(app: AppHandle) -> Result<String, String> {
    let file = logging::path().ok_or_else(|| "当前平台没有日志目录".to_string())?;
    let dir = file
        .parent()
        .ok_or_else(|| "日志目录异常".to_string())?
        .to_path_buf();
    let _ = std::fs::create_dir_all(&dir);
    // 文件还不存在时先写一行：否则安卓分享拿到空文件，桌面打开的是空文件夹。
    if !file.exists() {
        // 记录关闭时不会再生成日志，也没有可分享的内容。
        if !logging::enabled() {
            return Err("日志记录已关闭，没有可分享的内容".to_string());
        }
        logging::info("app", "打开日志");
    }

    #[cfg(target_os = "android")]
    {
        let path = file.to_string_lossy().to_string();
        // 闭包要 move 一份进去（返回值里还要用 path），这里先克隆。
        let argument = path.clone();
        let reason = run_on_main_activity(&app, move || {
            call_activity_static_text("shareLog", &argument)
        })?;
        if reason.is_empty() {
            Ok(path)
        } else {
            Err(format!("分享日志失败：{reason}"))
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = &app;
        #[cfg(windows)]
        {
            win32::open_folder(&dir.to_string_lossy())?;
            Ok(dir.to_string_lossy().to_string())
        }
        #[cfg(not(windows))]
        {
            Err("当前平台暂不支持打开目录".to_string())
        }
    }
}

// ---------------------------------------------------------------- WebDAV 同步

/// 探测 WebDAV 目标：验证地址/账号，并报告同步文件是否已存在。
#[tauri::command]
async fn webdav_test(
    url: String,
    username: String,
    password: String,
    allow_insecure_tls: bool,
) -> Result<webdav::WebdavInfo, String> {
    let tag = format!("webdav_test {url}");
    let result = tauri::async_runtime::spawn_blocking(move || {
        webdav::probe(&url, &username, &password, allow_insecure_tls)
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

/// 把同步包整包上传（覆盖远端同名文件）。
#[tauri::command]
async fn webdav_upload(
    url: String,
    username: String,
    password: String,
    allow_insecure_tls: bool,
    content: String,
) -> Result<webdav::WebdavInfo, String> {
    let tag = format!("webdav_upload {url}");
    let result = tauri::async_runtime::spawn_blocking(move || {
        webdav::upload(&url, &username, &password, allow_insecure_tls, &content)
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

/// 拉取远端同步包，返回原文由前端解析。
#[tauri::command]
async fn webdav_download(
    url: String,
    username: String,
    password: String,
    allow_insecure_tls: bool,
) -> Result<webdav::WebdavDownload, String> {
    let tag = format!("webdav_download {url}");
    let result = tauri::async_runtime::spawn_blocking(move || {
        webdav::download(&url, &username, &password, allow_insecure_tls)
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

// ---------------------------------------------------------------- 局域网同步

/// 设备名：显示给对端的那一串。Windows 用计算机名（家里有两台就靠它区分），
/// 安卓用机型（`Build.MODEL`，走 MainActivity 的静态桥接）。
fn lan_device_name() -> String {
    #[cfg(target_os = "android")]
    {
        if let Some(name) = call_activity_static_string("deviceName") {
            let name = name.trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
        "Android 设备".to_string()
    }
    #[cfg(windows)]
    {
        if let Ok(name) = std::env::var("COMPUTERNAME") {
            let name = name.trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
        if let Ok(name) = std::env::var("USERNAME") {
            let name = name.trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
        "Windows 电脑".to_string()
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        std::env::var("HOSTNAME").unwrap_or_else(|_| "Starveil".to_string())
    }
}

/// 启动局域网同步服务（UDP 发现 + 本机 HTTP）。已在运行就只回状态。
#[tauri::command]
async fn lan_sync_start(state: State<'_, AppState>) -> Result<lan_sync::Status, String> {
    let lan = state.lan.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        lan.start()?;
        Ok::<_, String>(lan.status())
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced("lan_sync_start", result.and_then(std::convert::identity))
}

#[tauri::command]
fn lan_sync_stop(state: State<'_, AppState>) -> lan_sync::Status {
    state.lan.stop();
    state.lan.status()
}

#[tauri::command]
fn lan_sync_status(state: State<'_, AppState>) -> lan_sync::Status {
    state.lan.status()
}

#[tauri::command]
fn lan_sync_peers(state: State<'_, AppState>) -> Vec<lan_sync::Peer> {
    state.lan.peers()
}

/// 把前端打好的同步包交给后端缓存，别的设备来拉时拿到的就是它。
#[tauri::command]
fn lan_sync_publish(state: State<'_, AppState>, content: String) -> Result<usize, String> {
    state.lan.publish(content)
}

/// 取走对端推过来的包（取走即清空，前端确认后再决定要不要应用）。
#[tauri::command]
fn lan_sync_inbox(state: State<'_, AppState>) -> Vec<lan_sync::InboxItem> {
    state.lan.take_inbox()
}

#[tauri::command]
async fn lan_sync_pull(address: String, port: u16, token: String) -> Result<String, String> {
    let tag = format!("lan_sync_pull {address}:{port}");
    let result =
        tauri::async_runtime::spawn_blocking(move || lan_sync::pull(&address, port, &token))
            .await
            .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

#[tauri::command]
async fn lan_sync_push(
    address: String,
    port: u16,
    token: String,
    content: String,
) -> Result<lan_sync::PushResult, String> {
    let tag = format!("lan_sync_push {address}:{port}");
    let result = tauri::async_runtime::spawn_blocking(move || {
        lan_sync::push(&address, port, &token, &content)
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

#[tauri::command]
async fn lan_sync_probe(address: String, port: u16) -> Result<lan_sync::Peer, String> {
    let tag = format!("lan_sync_probe {address}:{port}");
    let result = tauri::async_runtime::spawn_blocking(move || lan_sync::probe(&address, port))
        .await
        .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

/// 准备 WebView2 数据目录，并经 `WEBVIEW2_USER_DATA_FOLDER` 交给 WebView2。
#[cfg(windows)]
fn prepare_webview_data() {
    let data_dir = webview_data_dir();
    let _ = std::fs::create_dir_all(&data_dir);

    if std::env::var("STARVEIL_NO_DATADIR").is_err() {
        // WebView2 在没有显式 user data folder 时会读这个变量。
        unsafe { std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &data_dir) };
    }
}

/// 移动端与其它平台不需要指定 WebView 数据目录（由系统按包名分配）。
#[cfg(not(windows))]
fn prepare_webview_data() {}

/// GPU 沙箱不可用的标记文件路径。
#[cfg(windows)]
fn gpu_sandbox_broken_marker() -> PathBuf {
    data_root().join("gpu-sandbox-broken.flag")
}

/// 当前进程是否位于 Job Object 中（`IsProcessInJob(NULL, ...)`）。
#[cfg(windows)]
fn current_process_in_job() -> Option<bool> {
    use std::ffi::c_void;

    #[repr(C)]
    struct Bool {
        value: i32,
    }

    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn IsProcessInJob(
            process: *mut c_void,
            job: *mut c_void,
            result: *mut Bool,
        ) -> i32;
    }

    unsafe {
        let mut in_job = Bool { value: 0 };
        // 第二个参数传 NULL 表示「进程所属的任意 Job」。
        let ok = IsProcessInJob(GetCurrentProcess(), std::ptr::null_mut(), &mut in_job);
        if ok == 0 {
            return None;
        }
        Some(in_job.value != 0)
    }
}

/// 按需追加 `--disable-gpu-sandbox`。
#[cfg(windows)]
fn apply_gpu_sandbox_workaround() {
    // 用户显式要求保留沙箱时不动。
    if std::env::var("STARVEIL_FORCE_GPU_SANDBOX").is_ok() {
        logging::info("gpu", "沙箱：按环境变量要求保持开启");
        return;
    }
    // 用户显式要求关闭时直接关。
    if std::env::var("STARVEIL_DISABLE_GPU_SANDBOX").is_ok() {
        append_browser_args("--disable-gpu-sandbox");
        logging::info("gpu", "沙箱：按环境变量要求关闭");
        return;
    }

    let marker = gpu_sandbox_broken_marker();
    if marker.exists() {
        // 之前已经判定为不可用，直接沿用结论。
        append_browser_args("--disable-gpu-sandbox");
        logging::info("gpu", "沙箱：沿用上次的结论（已禁用）");
        return;
    }

    match current_process_in_job() {
        Some(true) => {
            // 在 Job 里 → GPU 沙箱起不来，直接关掉。
            let _ = std::fs::create_dir_all(data_root());
            let _ = std::fs::write(&marker, b"1");
            append_browser_args("--disable-gpu-sandbox");
            logging::warn("gpu", "沙箱：进程处于 Job Object 中，GPU 沙箱无法启动，已关闭");
        }
        Some(false) => {
            logging::info("gpu", "沙箱：未处于 Job Object 中，保持开启");
        }
        None => {
            logging::warn("gpu", "沙箱：无法判定 Job 状态，先按正常启动");
        }
    }
}

/// WebView2 的 GPU 沙箱问题不存在于移动端。
#[cfg(not(windows))]
fn apply_gpu_sandbox_workaround() {}

/// GPU 模式文件：内容为 `auto` / `low` / `high` / `off`。
#[cfg(windows)]
fn gpu_mode_path() -> PathBuf {
    data_root().join("gpu-mode")
}

/// 0.7.5 之前的布尔标记，只在读取时迁移。
#[cfg(windows)]
fn legacy_gpu_marker() -> PathBuf {
    data_root().join("high-performance-gpu.flag")
}

/// 读取 GPU 模式，缺省为 `auto`。
#[cfg(windows)]
fn read_gpu_mode() -> String {
    if let Ok(text) = std::fs::read_to_string(gpu_mode_path()) {
        let mode = text.trim();
        if matches!(mode, "auto" | "low" | "high" | "off") {
            return mode.to_string();
        }
    }
    if legacy_gpu_marker().exists() {
        return "high".to_string();
    }
    "auto".to_string()
}

/// 按模式追加 WebView2 启动参数：`low` 走核显，`high` 走独显，`off` 关掉 GPU 进程。
#[cfg(windows)]
fn apply_gpu_mode() {
    // 参数导致无法启动时的逃生门。
    if std::env::var("STARVEIL_DEFAULT_GPU").is_ok() {
        logging::info("gpu", "按环境变量要求使用系统默认选择");
        return;
    }
    let mode = read_gpu_mode();
    match mode.as_str() {
        "off" => append_browser_args("--disable-gpu"),
        "low" => append_browser_args("--force_low_power_gpu"),
        "high" => append_browser_args("--force_high_performance_gpu"),
        _ => return,
    }
    logging::info("gpu", format!("按设置使用 {mode}"));
}

/// GPU 选择只对 Windows 的 WebView2 有效。
#[cfg(not(windows))]
fn apply_gpu_mode() {}

/// 当前 GPU 模式。非 Windows 恒为 `auto`。
#[tauri::command]
fn gpu_mode() -> String {
    #[cfg(windows)]
    {
        read_gpu_mode()
    }
    #[cfg(not(windows))]
    {
        "auto".to_string()
    }
}

/// 写入 GPU 模式，重启后生效。
#[tauri::command]
fn set_gpu_mode(mode: String) -> Result<String, String> {
    #[cfg(windows)]
    {
        if !matches!(mode.as_str(), "auto" | "low" | "high" | "off") {
            return Err(format!("未知的 GPU 模式：{mode}"));
        }
        std::fs::create_dir_all(data_root())
            .map_err(|e| format!("创建数据目录失败：{e}"))?;
        std::fs::write(gpu_mode_path(), mode.as_bytes())
            .map_err(|e| format!("写入设置失败：{e}"))?;
        // 旧标记会让 auto/low 失效，一并清掉。
        if legacy_gpu_marker().exists() {
            let _ = std::fs::remove_file(legacy_gpu_marker());
        }
        logging::info("gpu", format!("切换为 {mode}，重启生效"));
        Ok(mode)
    }
    #[cfg(not(windows))]
    {
        let _ = mode;
        Ok("auto".to_string())
    }
}

/// 往 WebView2 浏览器参数末尾追加内容（环境变量为追加语义，不覆盖配置）。
/// 配置里显式写 `additionalBrowserArgs` 会使 wry 的默认参数整份失效，须自行写全。
#[cfg(windows)]
fn append_browser_args(extra: &str) {
    let key = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    let current = std::env::var(key).unwrap_or_default();
    if current.split_whitespace().any(|a| a == extra) {
        return;
    }
    let merged = if current.trim().is_empty() {
        extra.to_string()
    } else {
        format!("{current} {extra}")
    };
    unsafe { std::env::set_var(key, merged) };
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
            open_room,
            probe_rooms,
            douyu_qualities,
            douyu_play,
            play,
            start_danmaku,
            stop_danmaku,
            leave_room,
            debug_stats,
            send_danmaku,
            copy_text,
            open_url,
            set_cookie,
            clear_cookie,
            open_login_window,
            capture_login,
            login_status,
            bili_qr_generate,
            bili_qr_poll,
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
            webdav_test,
            webdav_upload,
            webdav_download,
            lan_sync_start,
            lan_sync_stop,
            lan_sync_status,
            lan_sync_peers,
            lan_sync_publish,
            lan_sync_inbox,
            lan_sync_pull,
            lan_sync_push,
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

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn portable_marker_points_data_next_to_exe() {
        let dir = std::env::temp_dir().join("starveil-portable-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("建临时目录");
        assert_eq!(portable_data_dir_in(&dir), None);
        std::fs::write(dir.join(PORTABLE_MARKER), b"").expect("写标记");
        assert_eq!(portable_data_dir_in(&dir), Some(dir.join("data")));
        // 便携目录建不出来时不算可用。
        let blocked = dir.join("blocked");
        std::fs::write(&blocked, b"").expect("占位文件");
        assert!(!writable(&blocked));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
