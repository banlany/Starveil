//! 弹幕接收。
//!
//! 四站四套协议，这里把它们收敛成一个 `Receiver<DanmakuMessage>`：
//! - 哔哩哔哩：WebSocket + 16 字节头，正文 JSON，ver=2 走 zlib、ver=3 走 brotli
//! - 斗鱼：8601 明文 TCP（裸 STT，12 字节头）；桌面另有 wss 兜底
//! - 虎牙：WebSocket + Tars 编码
//! - 快手：移动端网页评论 feed 的 HTTP 轮询（桌面 WebSocket 要签名与登录态）
//!
//! 只读不写：本项目不实现发送弹幕。

use crate::error::LiveError;
use crate::http::HttpSession;
use serde::Serialize;
use serde_json::Value;
use crate::model::{Platform, RoomExtra};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::collections::HashMap;
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;
use base64::Engine as _;
use crate::huya_token::{Reader, Writer};
use tungstenite::client::IntoClientRequest;

/// 房间实时数据。各平台能给的字段不同，只下发拿到的项。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct RoomStats {
    /// 贵宾 / 大航海 / 守护人数。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guards: Option<u64>,
    /// 付费粉丝团人数（斗鱼钻粉）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fans: Option<u64>,
}

impl RoomStats {
    pub fn is_empty(&self) -> bool {
        self.guards.is_none() && self.fans.is_none()
    }
}

/// 一条弹幕（或系统提示）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DanmakuMessage {
    pub user: String,
    pub text: String,
    /// RGB，`None` 表示默认白色。
    pub color: Option<u32>,
    /// 系统消息（进房提示、人气值等），UI 用弱化样式。
    pub system: bool,
    /// 0=滚动，1=顶部固定，2=底部固定（B 站弹幕模式 5/4）。
    #[serde(default)]
    pub position: u8,
    /// B 站醒目留言（SC）；普通弹幕为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sc: Option<SuperChatMessage>,
    /// 大额礼物播报（斗鱼房间礼物、钻粉开通/续费）；普通弹幕为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gift: Option<GiftNotice>,
    /// 表情弹幕（B 站大表情 / 内嵌小表情）；普通弹幕为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub emoticons: Option<Vec<Emoticon>>,
    /// 房间实时数据；只有数据包带这个字段，正文为空。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<RoomStats>,
}

/// 正文里的一个表情片段。
///
/// `key` 是它**在正文中出现的样子**：内嵌小表情是带中括号的占位符（`[热]`），
/// `info[0][13]` 那种整条表情则是正文本身（`冲鸭`，或 `[鸣潮_好呀]` 这种自带中括号的）。
/// 前端据此把正文换成 `[图片 id]` 占位符，交给弹幕库的图文混排渲染。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Emoticon {
    pub key: String,
    /// 已经统一成 https 的表情图地址（B 站下发的是 http，WebView 里会被拦）。
    pub url: String,
    pub width: u32,
    pub height: u32,
    /// 大表情（房间专属 / UP 主 / 收藏集这类整条图片表情）：只能整条单独发送，正文就是表情名。
    /// 前端据此放大到字号 2.5 倍——小表情按行高缩放，大表情按字号缩放，两者比例不一样。
    #[serde(default)]
    pub big: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct SuperChatMessage {
    /// 这条 SC 的 id（HTTP 快照与 WS 推送是同一套 id），前端用它去重。
    #[serde(default)]
    pub id: String,
    pub price: u64,
    pub avatar: String,
    pub background_color: String,
    pub background_bottom_color: String,
    pub start_time: u64,
    pub end_time: u64,
}

/// 礼物播报：正文写在 `DanmakuMessage::text`（如「送出了 超级火箭 ×1」），
/// 这里只带价签与配色需要的价格。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct GiftNotice {
    /// 总价（元），用于价签与档位配色；0 表示未知。
    pub price: u64,
}

impl DanmakuMessage {
    pub fn chat(user: impl Into<String>, text: impl Into<String>) -> Self {
        Self {
            user: user.into(),
            text: text.into(),
            color: None,
            system: false,
            position: 0,
            sc: None,
            gift: None,
            emoticons: None,
            stats: None,
        }
    }

    pub fn system(text: impl Into<String>) -> Self {
        Self {
            user: String::new(),
            text: text.into(),
            color: None,
            system: true,
            position: 0,
            sc: None,
            gift: None,
            emoticons: None,
            stats: None,
        }
    }

    /// 房间实时数据包：没有正文，前端只取 `stats`。
    pub fn room_stats(stats: RoomStats) -> Self {
        Self {
            stats: Some(stats),
            ..Self::system("")
        }
    }
}

/// 一次弹幕会话。丢到后台线程跑，UI 侧定时 `drain()`。
pub struct DanmakuSession {
    rx: Receiver<DanmakuMessage>,
    status_rx: Receiver<DanmakuStatus>,
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    platform: Platform,
}

/// 弹幕连接状态。和 `DanmakuMessage::system` 的区别：
/// 系统消息是一次性的聊天行，会被后面的弹幕顶走；状态是「当前这一刻」的结论，
/// 界面据此在聊天栏顶部常驻一条横幅（连接中 / 已连接 / 失败原因 / 本平台不支持）。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DanmakuStatus {
    /// `connecting` / `connected` / `failed` / `unsupported`
    pub state: String,
    pub reason: String,
}

impl DanmakuStatus {
    pub fn new(state: &str, reason: impl Into<String>) -> Self {
        Self {
            state: state.to_string(),
            reason: reason.into(),
        }
    }
}

/// 给各平台实现用的状态出口。
#[derive(Clone)]
pub struct StatusSink {
    tx: Sender<DanmakuStatus>,
}

impl StatusSink {
    pub fn connecting(&self, reason: impl Into<String>) {
        let _ = self.tx.send(DanmakuStatus::new("connecting", reason));
    }

    pub fn connected(&self, reason: impl Into<String>) {
        let _ = self.tx.send(DanmakuStatus::new("connected", reason));
    }

    pub fn failed(&self, reason: impl Into<String>) {
        let _ = self.tx.send(DanmakuStatus::new("failed", reason));
    }

    pub fn unsupported(&self, reason: impl Into<String>) {
        let _ = self.tx.send(DanmakuStatus::new("unsupported", reason));
    }
}

impl DanmakuSession {
    pub fn start(platform: Platform, extra: &RoomExtra) -> Result<Self, LiveError> {
        let (tx, rx) = channel();
        let (status_tx, status_rx) = channel();
        let sink = StatusSink { tx: status_tx };
        let stop = Arc::new(AtomicBool::new(false));

        let thread_stop = stop.clone();
        let extra = extra.clone();
        let thread = thread::Builder::new()
            .name("danmaku".to_string())
            .spawn(move || match platform {
                Platform::Bilibili => run_bilibili(&extra, &tx, &sink, &thread_stop),
                Platform::Douyu => run_douyu(&extra, &tx, &sink, &thread_stop),
                Platform::Huya => run_huya(&extra, &tx, &sink, &thread_stop),
                Platform::Douyin => crate::douyin_im::run(&extra, &tx, &sink, &thread_stop),
                Platform::Kuaishou => run_kuaishou(&extra, &tx, &sink, &thread_stop),
            })
            .map_err(|error| LiveError::network(format!("启动弹幕线程失败：{error}")))?;

        Ok(Self {
            rx,
            status_rx,
            stop,
            thread: Some(thread),
            platform,
        })
    }

    pub fn run_danmaku_platform(&self) -> Platform {
        self.platform
    }

    /// 取走已到达的弹幕（非阻塞）。
    pub fn drain(&self) -> Vec<DanmakuMessage> {
        self.rx.try_iter().collect()
    }

    /// 取走已产生的状态变化（非阻塞）。
    pub fn drain_status(&self) -> Vec<DanmakuStatus> {
        self.status_rx.try_iter().collect()
    }


    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        let Some(thread) = self.thread.take() else { return };
        // 网络读可能仍阻塞，最多等 2 秒；超时后线程靠 stop 标记自行退出。
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while !thread.is_finished() && std::time::Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        if thread.is_finished() {
            let _ = thread.join();
        }
    }
}

impl Drop for DanmakuSession {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

/// tungstenite 的 rustls 没带默认 CryptoProvider，进程内装一次即可。
pub(crate) fn ensure_crypto_provider() {
    use std::sync::Once;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

pub(crate) fn sleep_while(stop: &AtomicBool, duration: Duration) -> bool {
    let step = Duration::from_millis(100);
    let mut left = duration;
    while left > Duration::ZERO {
        if stop.load(Ordering::Relaxed) {
            return false;
        }
        thread::sleep(step.min(left));
        left = left.saturating_sub(step);
    }
    !stop.load(Ordering::Relaxed)
}

/// 断线重连的起始间隔。
pub(crate) const RECONNECT_MIN: Duration = Duration::from_secs(3);
/// 连续失败时的退避上限。
const RECONNECT_MAX: Duration = Duration::from_secs(30);

/// 断线重连退避：连上过一次就回到最短间隔，连续失败逐次翻倍。
pub(crate) fn next_backoff(current: Duration) -> Duration {
    (current * 2).min(RECONNECT_MAX)
}

/// 失败提示的节流：前两次都提示，之后每 10 次提示一次，避免挂机时刷屏。
pub(crate) fn should_report(failures: u32) -> bool {
    failures <= 2 || failures % 10 == 0
}

/// 给 WebSocket 底层 TCP 设读超时：房间安静时 `read()` 会永久阻塞，
/// 切房后线程退不出去，socket 与缓冲区一起泄漏。
///
/// 三站都走 rustls（斗鱼另包 native-tls），正常路径命中 `Rustls`，其余分支只打日志。
pub(crate) fn set_read_timeout(
    socket: &mut tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>,
) {
    const TIMEOUT: Option<Duration> = Some(Duration::from_millis(600));
    match socket.get_ref() {
        tungstenite::stream::MaybeTlsStream::Rustls(stream) => {
            let _ = stream.sock.set_read_timeout(TIMEOUT);
        }
        tungstenite::stream::MaybeTlsStream::Plain(stream) => {
            let _ = stream.set_read_timeout(TIMEOUT);
        }
        _ => crate::log("danmaku: 未预期的 TLS 后端，读超时没有设置"),
    }
}

// ---------------------------------------------------------------- 哔哩哔哩

fn run_bilibili(extra: &RoomExtra, tx: &Sender<DanmakuMessage>, status: &StatusSink, stop: &AtomicBool) {
    ensure_crypto_provider();
    let RoomExtra::Bilibili {
        token,
        host,
        buvid3,
        buvid4,
        cookie,
        uid,
        room_id: _,
        ..
    } = extra
    else {
        status.unsupported("B 站弹幕参数缺失，已跳过弹幕");
        return;
    };
    if token.is_empty() {
        status.unsupported("未取到 B 站弹幕 token，弹幕不可用");
        return;
    }
    let Some(room_id) = bilibili_room_id(extra) else {
        status.unsupported("B 站弹幕房间号缺失，弹幕不可用");
        return;
    };

    let url = format!("wss://{host}/sub");
    let mut backoff = RECONNECT_MIN;
    let mut failures = 0u32;
    status.connecting("正在连接 B 站弹幕服务器…");
    while !stop.load(Ordering::Relaxed) {
        // B 站弹幕服务器会校验 Origin，并可能根据 buvid 下发不同的房间流。
        let mut request = match url.as_str().into_client_request() {
            Ok(request) => request,
            Err(error) => {
                let _ = tx.send(DanmakuMessage::system(format!(
                    "B 站弹幕握手失败：{error}"
                )));
                return;
            }
        };
        let mut ws_cookie = cookie.trim().to_string();
        if !ws_cookie.contains("buvid3=") {
            if !ws_cookie.is_empty() {
                ws_cookie.push_str("; ");
            }
            ws_cookie.push_str(&format!("buvid3={buvid3}; buvid4={buvid4}"));
        }
        if let Ok(value) = tungstenite::http::HeaderValue::from_str(&ws_cookie) {
            request.headers_mut().insert("Cookie", value);
        }

        match tungstenite::connect(request) {
            Ok((mut socket, _)) => {
                // 连上就算一次成功：退避和失败计数都归零，下一次断线重新从 3 秒起步。
                backoff = RECONNECT_MIN;
                failures = 0;
                set_read_timeout(&mut socket);
                status.connected("B 站弹幕已连接");
                if let Err(error) = socket.send(tungstenite::Message::Binary(
                    bilibili_packet(7, bilibili_join_body(&room_id, token, buvid3, *uid)).into(),
                )) {
                    let _ = tx.send(DanmakuMessage::system(format!(
                        "B 站弹幕进房失败：{error}"
                    )));
                }

                let mut last_heartbeat = std::time::Instant::now();
                loop {
                    if stop.load(Ordering::Relaxed) {
                        let _ = socket.close(None);
                        return;
                    }
                    if last_heartbeat.elapsed() >= Duration::from_secs(25) {
                        let _ = socket.send(tungstenite::Message::Binary(
                            bilibili_packet(2, Vec::new()).into(),
                        ));
                        last_heartbeat = std::time::Instant::now();
                    }

                    match socket.read() {
                        Ok(tungstenite::Message::Binary(data)) => {
                            bilibili_handle(&data, tx);
                        }
                        Ok(tungstenite::Message::Close(_)) => break,
                        Ok(_) => {}
                        Err(tungstenite::Error::Io(error))
                            if matches!(
                                error.kind(),
                                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                            ) => {}
                        Err(_) => break,
                    }
                }
                // 连上之后又断了：提示一次（后续静默重试，别刷屏）。
                failures += 1;
                if !stop.load(Ordering::Relaxed) && failures == 1 {
                    status.connecting("B 站弹幕已断开，正在重连…");
                }
            }
            Err(error) => {
                failures += 1;
                if should_report(failures) {
                    status.failed(format!("B 站弹幕连接失败：{error}"));
                }
            }
        }
        if !sleep_while(stop, backoff) {
            return;
        }
        backoff = next_backoff(backoff);
    }
}

/// 弹幕参数里没有单独存房间号，token 请求时用 detail.room_id；这里从 token 无法反推，
/// 因此由调用方把 room_id 放在 `RoomExtra::Bilibili` 里（见 model 注释）。
fn bilibili_room_id(extra: &RoomExtra) -> Option<String> {
    match extra {
        RoomExtra::Bilibili { room_id, .. } if !room_id.is_empty() => Some(room_id.clone()),
        _ => None,
    }
}

fn bilibili_join_body(room_id: &str, token: &str, buvid: &str, uid: u64) -> Vec<u8> {
    format!(
        r#"{{"uid":{uid},"roomid":{room_id},"protover":3,"buvid":"{buvid}","platform":"web","type":2,"key":"{token}"}}"#
    )
    .into_bytes()
}

fn bilibili_packet(action: u32, body: Vec<u8>) -> Vec<u8> {
    let mut packet = Vec::with_capacity(16 + body.len());
    packet.extend_from_slice(&((16 + body.len()) as u32).to_be_bytes());
    packet.extend_from_slice(&16u16.to_be_bytes());
    // 发送包 version=0（JSON 正文）；原版 Dart 也是这样写的。
    packet.extend_from_slice(&0u16.to_be_bytes());
    packet.extend_from_slice(&action.to_be_bytes());
    packet.extend_from_slice(&1u32.to_be_bytes());
    packet.extend_from_slice(&body);
    packet
}

fn bilibili_handle(data: &[u8], tx: &Sender<DanmakuMessage>) {
    if data.len() < 16 {
        return;
    }
    let version = u16::from_be_bytes([data[6], data[7]]);
    let operation = u32::from_be_bytes([data[8], data[9], data[10], data[11]]);
    let body = &data[16..];

    match operation {
        5 => {
            let decoded = match version {
                2 => inflate(body),
                3 => {
                    let mut out = Vec::new();
                    let mut reader = brotli::Decompressor::new(body, 8192);
                    match std::io::Read::read_to_end(&mut reader, &mut out) {
                        Ok(_) => out,
                        Err(_) => return,
                    }
                }
                _ => body.to_vec(),
            };
            bilibili_parse_json(&String::from_utf8_lossy(&decoded), tx);
        }
        3 => {
            // operation=3 是心跳应答（body 前 4 字节是人气值）。
            // 这里只用来确认连接还在，不再往聊天区塞「人气 N」系统消息：
            // 直播间头部已经显示平台给的观众/大航海数据，重复推送只会刷屏。
        }
        _ => {}
    }
}

fn inflate(data: &[u8]) -> Vec<u8> {
    use std::io::Read;
    let mut decoder = flate2::read::ZlibDecoder::new(data);
    let mut out = Vec::new();
    let _ = decoder.read_to_end(&mut out);
    out
}

/// 解析一条 SC 的 `data`。
///
/// WS 的 `SUPER_CHAT_MESSAGE` 与进房接口 `getInfoByRoom` 的
/// `super_chat_info.message_list` 字段名一致（`message` / `user_info.uname|face` /
/// `price` / `background_*` / `start_time` / `end_time` / `id`），所以共用一份解析。
///
/// 两处唯一不同的是 `time`：WS 里是总时长、HTTP 快照里是「剩余秒数」，
/// 语义正好相反。前端只按 `end_time`（绝对时间戳）算到期，这里干脆不转 `time`，
/// 免得哪天有人拿它去显示倒计时，两边对不上。
pub fn bilibili_super_chat(data: &serde_json::Value) -> Option<DanmakuMessage> {
    let text = data
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if text.is_empty() {
        return None;
    }
    let item = |key: &str| data.pointer(&format!("/user_info/{key}"));
    // 匿名 SC（`is_mystery`）没有 user_info，名字与头像退到 uinfo。
    let user = item("uname")
        .or_else(|| data.pointer("/uinfo/base/name"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let avatar = item("face")
        .or_else(|| data.pointer("/uinfo/base/face"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let id = data
        .get("id")
        .map(|value| match value {
            serde_json::Value::String(text) => text.clone(),
            other => other.to_string(),
        })
        .or_else(|| data.get("token").and_then(|v| v.as_str()).map(str::to_string))
        .unwrap_or_default();
    let background_color = data
        .get("background_color")
        .and_then(|v| v.as_str())
        .unwrap_or("#fb7299")
        .to_string();
    let background_bottom_color = data
        .get("background_bottom_color")
        .and_then(|v| v.as_str())
        .unwrap_or("#fb7299")
        .to_string();
    Some(DanmakuMessage {
        user,
        text,
        color: None,
        system: false,
        position: 0,
        sc: Some(SuperChatMessage {
            id,
            price: data.get("price").and_then(|v| v.as_u64()).unwrap_or(0),
            avatar,
            background_color,
            background_bottom_color,
            start_time: data.get("start_time").and_then(|v| v.as_u64()).unwrap_or(0),
            end_time: data.get("end_time").and_then(|v| v.as_u64()).unwrap_or(0),
        }),
        gift: None,
        emoticons: None,
        stats: None,
    })
}

fn bilibili_parse_json(text: &str, tx: &Sender<DanmakuMessage>) {
    for chunk in text.split(|ch: char| ch.is_control()) {
        let chunk = chunk.trim();
        if chunk.len() < 3 || !chunk.starts_with('{') {
            continue;
        }
        let Ok(value) = serde_json::from_str::<serde_json::Value>(chunk) else {
            continue;
        };
        let cmd = value.get("cmd").and_then(|cmd| cmd.as_str()).unwrap_or("");
        if cmd == "SUPER_CHAT_MESSAGE" {
            let Some(data) = value.get("data") else {
                continue;
            };
            if let Some(message) = bilibili_super_chat(data) {
                let _ = tx.send(message);
            }
            continue;
        }
        if !cmd.starts_with("DANMU_MSG") {
            continue;
        }
        let Some(info) = value.get("info").and_then(|info| info.as_array()) else {
            continue;
        };
        let text = info.get(1).and_then(|v| v.as_str()).unwrap_or("").to_string();
        if text.is_empty() {
            continue;
        }
        let user = info
            .get(2)
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.get(1))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let meta = info.first().and_then(|v| v.as_array());
        // B 站 info[0]: [1]=mode(1 滚动/4 底部/5 顶部), [3]=颜色。
        let mode = meta
            .and_then(|arr| arr.get(1))
            .and_then(|v| v.as_i64())
            .unwrap_or(1);
        let position = match mode {
            5 => 1,
            4 => 2,
            _ => 0,
        };
        let color = bilibili_extract_color(info);
        let emoticons = bilibili_extract_emoticons(info, &text);

        let _ = tx.send(DanmakuMessage {
            user,
            text,
            color,
            system: false,
            position,
            sc: None,
            gift: None,
            emoticons,
            stats: None,
        });
    }
}

/// 把 B 站各种形态的颜色值归一化成 RGB888（丢掉 alpha）。
///
/// 平台的下发格式并不统一：`"#FF7204"`、`"16777215"`、纯数字 `16777215`、
/// 甚至 32 位带 alpha 的值都可能出现。统一截到低 24 位，避免前端拿到
/// 8 位十六进制字符串拼出非法 `#xxxxxxxx`（canvas 会直接不画）。
fn normalize_color(value: &serde_json::Value) -> Option<u32> {
    let raw: u64 = if let Some(text) = value.as_str() {
        let text = text.trim();
        if text.is_empty() {
            return None;
        }
        match text.strip_prefix('#') {
            Some(hex) => u64::from_str_radix(hex, 16).ok()?,
            None if text.chars().all(|ch| ch.is_ascii_digit()) => text.parse().ok()?,
            None => u64::from_str_radix(text, 16).ok()?,
        }
    } else {
        value.as_u64()?
    };
    let rgb = (raw & 0x00FF_FFFF) as u32;
    // 0 在弹幕里等于「没给颜色」，交给下一层回退。
    (rgb > 0).then_some(rgb)
}

/// 值可能是对象，也可能是「对象序列化成的 JSON 字符串」，统一解析成对象。
///
/// 平台这两种形态都会下发（同一字段在不同客户端/版本里不一致），
/// 所以凡是要读 `info[0][13]` / `info[0][15]` 的地方都得先过这一层。
fn bilibili_as_object(value: &serde_json::Value) -> Option<serde_json::Value> {
    match value {
        serde_json::Value::String(text) => {
            let parsed = serde_json::from_str::<serde_json::Value>(text).ok()?;
            parsed.is_object().then_some(parsed)
        }
        other => other.is_object().then(|| other.clone()),
    }
}

/// B 站下发的表情图都是 `http://`，在 WebView 里会被当作混合内容拦掉，
/// 表现为「表情占位符在、图片不出来」。这里统一升到 https。
fn bilibili_upgrade_scheme(url: &str) -> String {
    match url.strip_prefix("http://") {
        Some(rest) => format!("https://{rest}"),
        None => url.to_string(),
    }
}

fn emoticon_dimension(object: &serde_json::Value, key: &str) -> u32 {
    object
        .get(key)
        .and_then(|value| {
            value
                .as_u64()
                .or_else(|| value.as_str().and_then(|text| text.trim().parse::<u64>().ok()))
        })
        .unwrap_or(20)
        .clamp(1, 4096) as u32
}

/// 房间表情这类正方形的显示尺寸门槛（实测 162×162）。
/// 比通用小表情的 20×20 高出一个数量级，留足余量。
const BILIBILI_BIG_EMOTICON_MIN: u32 = 96;

/// `info[0][13]` 里的表情该不该按「大表情」（设置里那几行高）画。
///
/// 这一格是「整条弹幕就是一张图片表情」，实测抓包确认有三种：
/// - 房间专属表情：162×162 正方形（`room_<房间号>_<id>`），主播上传、房间内自用；
/// - UP 主图片表情：`upower_[名]`。显示尺寸写着 20×20，但那是行内占位，
///   实际是一张整条的图片表情，同样按大表情画；
/// - 收藏集 / 官方大表情：横条 200×60（`official_*`）。
///
/// 三种都是「图片表情」，一律按大表情画。真正的类 emoji 小表情（狗头那一页：
/// `[吃瓜]`、`[爱]`、`[狗头]`，视频评论区也有）尺寸只有 20×20，认不出这些前缀、
/// 也过不了尺寸门槛，所以按小表情画。收藏集尺寸同样够大，走哪条路径都会被认成大表情。
fn bilibili_emoticon_is_big(unique: &str, width: u32, height: u32) -> bool {
    unique.starts_with("room_")
        || unique.starts_with("upower_")
        || unique.starts_with("official_")
        || bilibili_emoticon_is_large(width, height)
}

/// 只看尺寸：横条（宽高比 ≥ 2）或明显的大图才算大表情。
///
/// `emots` 那一格通用 emoji 与图片表情混在一起、前缀又不可靠（狗头小表情也可能挂着
/// `official_`），所以那里只用尺寸判断：20×20 的一律小表情，收藏集这种大图才放大。
fn bilibili_emoticon_is_large(width: u32, height: u32) -> bool {
    if height > 0 && width as f32 >= height as f32 * 2.0 {
        return true;
    }
    width >= BILIBILI_BIG_EMOTICON_MIN && height >= BILIBILI_BIG_EMOTICON_MIN
}

/// 从一条 `DANMU_MSG` 里挖出表情，两种形态都要处理：
///
/// 1. **整条弹幕就是一个表情**：`info[0][13]` 是表情对象，正文就是表情名，
///    可能带中括号（`[2026嘉然的画册_顿悟]`）也可能不带（`冲鸭`）。普通弹幕这里是 `"{}"`。
///    这一格是房间专属 / UP 主 / 收藏集这类整条图片表情，一律按大表情算
///    （见 [`bilibili_emoticon_is_big`]）。
/// 2. **内嵌表情**：`info[0][15].extra` 里的 `emots`，key 是正文中的 `[表情名]` 占位符。
///    多数是「类 emoji」的通用表情（狗头那一页，`[吃瓜]`、`[爱]`，视频评论区也有），只占一行；
///    收藏集这类图片表情也会走这条路，尺寸够大同样按大表情画。
///
/// 返回的 `key` 一律取「它在正文里的原样」，前端负责替换成图片占位符。
fn bilibili_extract_emoticons(
    info: &[serde_json::Value],
    text: &str,
) -> Option<Vec<Emoticon>> {
    let meta = info.first()?.as_array()?;
    let mut list: Vec<Emoticon> = Vec::new();

    // ① 整条弹幕就是一个表情。
    if let Some(object) = meta.get(13).and_then(bilibili_as_object) {
        let url = object
            .get("url")
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .trim();
        let word = text.trim();
        if !url.is_empty() && !word.is_empty() {
            let unique = object
                .get("emoticon_unique")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .trim();
            let width = emoticon_dimension(&object, "width");
            let height = emoticon_dimension(&object, "height");
            list.push(Emoticon {
                key: word.to_string(),
                url: bilibili_upgrade_scheme(url),
                width,
                height,
                big: bilibili_emoticon_is_big(unique, width, height),
            });
        }
    }

    // ② 内嵌小表情：`info[0][15].extra` 是 JSON 字符串，里面的 `emots` 以占位符为 key。
    let emots = meta
        .get(15)
        .and_then(bilibili_as_object)
        .and_then(|object| object.get("extra").and_then(bilibili_as_object))
        .and_then(|extra| extra.get("emots").cloned());
    if let Some(serde_json::Value::Object(map)) = emots {
        for (key, value) in &map {
            // 正文里没出现的占位符不用管（平台会把整套表情都塞进来）。
            if key.is_empty() || !text.contains(key.as_str()) {
                continue;
            }
            let Some(object) = bilibili_as_object(value) else {
                continue;
            };
            let url = object
                .get("url")
                .and_then(|value| value.as_str())
                .unwrap_or("")
                .trim();
            if url.is_empty() {
                continue;
            }
            let width = emoticon_dimension(&object, "width");
            let height = emoticon_dimension(&object, "height");
            list.push(Emoticon {
                key: key.clone(),
                url: bilibili_upgrade_scheme(url),
                width,
                height,
                // 这一格通用 emoji 与图片表情混在一起，只按尺寸认（见 [`bilibili_emoticon_is_large`]）。
                big: bilibili_emoticon_is_large(width, height),
            });
        }
    }

    (!list.is_empty()).then_some(list)
}

/// 从 `info[15]` 里挖颜色。
///
/// 这一格可能是对象，也可能是「对象序列化成的 JSON 字符串」，
/// 颜色还可能再套一层 `extra` 里，所以按「取 color → 否则递归进 extra」处理。
fn bilibili_color_from_extra(extra: &serde_json::Value) -> Option<u32> {
    let owned;
    let object = match extra {
        serde_json::Value::String(text) => {
            owned = serde_json::from_str::<serde_json::Value>(text).ok()?;
            owned.as_object()?
        }
        serde_json::Value::Object(map) => map,
        _ => return None,
    };
    if let Some(color) = object.get("color").and_then(normalize_color) {
        return Some(color);
    }
    object.get("extra").and_then(bilibili_color_from_extra)
}

/// B 站彩色弹幕 / UP 主自定义色：颜色可能藏在三个地方，按可靠性依次取。
///
/// 1. `info[0][15].extra` —— 平台下发的扩展 JSON（`{"color":"#FF7204",...}`），
///    彩色弹幕与舰长高亮色基本都在这里；
/// 2. `info[0][7]` —— 数值形式的颜色；
/// 3. `info[0][3]` —— 传统字段（普通弹幕是 16777215 白色）。
fn bilibili_extract_color(info: &[serde_json::Value]) -> Option<u32> {
    let meta = info.first()?.as_array()?;
    if let Some(color) = meta.get(15).and_then(bilibili_color_from_extra) {
        return Some(color);
    }
    if let Some(color) = meta.get(7).and_then(normalize_color) {
        return Some(color);
    }
    meta.get(3).and_then(normalize_color)
}

// ---------------------------------------------------------------- 斗鱼

/// 斗鱼弹幕主机。8501~8506 是 wss，8601 是老式明文 STT。
const DOUYU_HOST: &str = "danmuproxy.douyu.com";
/// 明文 STT 端口。
///
/// 斗鱼的 wss 只支持静态 RSA 密钥交换（`TLS_RSA_WITH_AES_256_GCM_SHA384`），
/// rustls 不实现静态 RSA，握手必失败；桌面端能用是因为 SChannel 支持它。
/// 8601 是裸 TCP，三端一致。
const DOUYU_PLAIN_PORT: u16 = 8601;
/// 单个 STT 帧的上限。帧头是 4 字节长度，脏数据能声明到 4GB，
/// 不设上限的话一个坏包就能把内存吃穿。
const DOUYU_MAX_FRAME: usize = 256 * 1024;

fn run_douyu(extra: &RoomExtra, tx: &Sender<DanmakuMessage>, status: &StatusSink, stop: &AtomicBool) {
    ensure_crypto_provider();
    let RoomExtra::Douyu { rid } = extra else {
        status.unsupported("斗鱼弹幕参数缺失，已跳过弹幕");
        return;
    };
    // wss 的端口轮换（8501~8506）单独维护；明文口只有一个。
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    let mut attempt = 0u16;
    let mut backoff = RECONNECT_MIN;
    let mut failures = 0u32;
    status.connecting("正在连接斗鱼弹幕服务器…");
    let gifts = douyu_fetch_gifts(rid);
    while !stop.load(Ordering::Relaxed) {
        // 第一顺位：8601 明文 STT。
        match douyu_plain_connect(DOUYU_HOST, DOUYU_PLAIN_PORT) {
            Ok(socket) => {
                backoff = RECONNECT_MIN;
                failures = 0;
                status.connected("斗鱼弹幕已连接");
                douyu_plain_session(socket, &rid, &gifts, tx, stop);
                failures += 1;
                if !stop.load(Ordering::Relaxed) {
                    status.connecting("斗鱼弹幕已断开，正在重连…");
                }
            }
            Err(plain_error) => {
                failures += 1;
                // 第二顺位：wss。只有桌面能做——移动端没有支持静态 RSA 的 TLS 后端，
                // 那条路在手机上永远握手失败，不如省下这六次无谓的尝试。
                #[cfg(not(any(target_os = "android", target_os = "ios")))]
                {
                    let port = 8501 + attempt % 6;
                    attempt = attempt.wrapping_add(1);
                    match douyu_connect(DOUYU_HOST, port) {
                        Ok(socket) => {
                            backoff = RECONNECT_MIN;
                            failures = 0;
                            status.connected("斗鱼弹幕已连接");
                            douyu_ws_session(socket, &rid, &gifts, tx, stop);
                            failures += 1;
                            if !stop.load(Ordering::Relaxed) {
                                status.connecting("斗鱼弹幕已断开，正在重连…");
                            }
                        }
                        Err(ws_error) => {
                            if should_report(failures) {
                                status.failed(format!(
                                    "斗鱼弹幕连接失败：8601 明文口 {plain_error}；wss {port} 口 {ws_error}"
                                ));
                            }
                        }
                    }
                }
                #[cfg(any(target_os = "android", target_os = "ios"))]
                {
                    if should_report(failures) {
                        status.failed(format!("斗鱼弹幕连接失败：{plain_error}"));
                    }
                }
            }
        }
        if !sleep_while(stop, backoff) {
            return;
        }
        backoff = next_backoff(backoff);
    }
}

/// 8601 明文 STT：裸 TCP，只设读超时（让循环有机会看停止标志）。
fn douyu_plain_connect(
    host: &str,
    port: u16,
) -> Result<std::net::TcpStream, Box<dyn std::error::Error>> {
    use std::net::{TcpStream, ToSocketAddrs};

    let address = (host, port)
        .to_socket_addrs()?
        .next()
        .ok_or("无法解析斗鱼弹幕域名")?;
    let tcp = TcpStream::connect(address)?;
    tcp.set_read_timeout(Some(Duration::from_millis(600)))?;
    tcp.set_nodelay(true).ok();
    Ok(tcp)
}

/// 明文会话：登录 + 进房，然后按 4 字节长度前缀切帧。
///
/// 与 wss 那条路的区别只在传输层——帧内容、心跳、解析全部复用
/// （`douyu_packet` / `DouyuSession::handle`），所以两边的行为是一致的。
fn douyu_plain_session(
    mut socket: std::net::TcpStream,
    rid: &str,
    gifts: &DouyuGifts,
    tx: &Sender<DanmakuMessage>,
    stop: &AtomicBool,
) {
    use std::io::{Read, Write};

    let _ = socket.write_all(&douyu_packet(&format!("type@=loginreq/roomid@={rid}/")));
    let _ = socket.write_all(&douyu_packet(&format!("type@=joingroup/rid@={rid}/gid@=-9999/")));

    let mut buffer: Vec<u8> = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut last_heartbeat = std::time::Instant::now();
    let mut session = DouyuSession::with_gifts(rid, gifts);
    loop {
        if stop.load(Ordering::Relaxed) {
            return;
        }
        if last_heartbeat.elapsed() >= Duration::from_secs(40) {
            let _ = socket.write_all(&douyu_packet("type@=mrkl/"));
            last_heartbeat = std::time::Instant::now();
        }
        match socket.read(&mut chunk) {
            // 对端关闭
            Ok(0) => return,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                douyu_drain_frames(&mut buffer, tx, &mut session);
            }
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(_) => return,
        }
    }
}

/// 从缓冲区里按「4 字节小端长度 + 帧体」切成一条条 STT 帧交给解析。
///
/// 长度字段声明的是「帧体 + 9」，所以整帧是 `declared + 4` 字节。
/// 半包留在缓冲区等下次读，坏包（长度离谱）直接丢弃。
fn douyu_drain_frames(
    buffer: &mut Vec<u8>,
    tx: &Sender<DanmakuMessage>,
    session: &mut DouyuSession<'_>,
) {
    loop {
        if buffer.len() < 4 {
            return;
        }
        let declared = u32::from_le_bytes([buffer[0], buffer[1], buffer[2], buffer[3]]) as usize;
        if declared < 9 || declared + 4 > DOUYU_MAX_FRAME {
            buffer.clear();
            return;
        }
        let total = declared + 4;
        if buffer.len() < total {
            return;
        }
        session.handle(&buffer[..total], tx);
        buffer.drain(..total);
    }
}

/// wss 会话（桌面兜底）。协议与明文那条完全一致，只是多了一层 WebSocket 消息边界。
#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn douyu_ws_session(
    mut socket: tungstenite::WebSocket<native_tls::TlsStream<std::net::TcpStream>>,
    rid: &str,
    gifts: &DouyuGifts,
    tx: &Sender<DanmakuMessage>,
    stop: &AtomicBool,
) {
    let _ = socket.send(tungstenite::Message::Binary(
        douyu_packet(&format!("type@=loginreq/roomid@={rid}/")).into(),
    ));
    let _ = socket.send(tungstenite::Message::Binary(
        douyu_packet(&format!("type@=joingroup/rid@={rid}/gid@=-9999/")).into(),
    ));

    let mut last_heartbeat = std::time::Instant::now();
    let mut session = DouyuSession::with_gifts(rid, gifts);
    loop {
        if stop.load(Ordering::Relaxed) {
            let _ = socket.close(None);
            return;
        }
        if last_heartbeat.elapsed() >= Duration::from_secs(40) {
            let _ = socket.send(tungstenite::Message::Binary(douyu_packet("type@=mrkl/").into()));
            last_heartbeat = std::time::Instant::now();
        }

        match socket.read() {
            Ok(tungstenite::Message::Binary(data)) => session.handle(&data, tx),
            Ok(tungstenite::Message::Close(_)) => return,
            Ok(_) => {}
            Err(tungstenite::Error::Io(error))
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(_) => return,
        }
    }
}

/// 桌面兜底用的 wss 连接：斗鱼只认系统 TLS（静态 RSA 套件），
/// 所以这里用 Schannel / Secure Transport 自己包一层，再做 WebSocket 升级。
#[cfg(not(any(target_os = "android", target_os = "ios")))]
fn douyu_connect(
    host: &str,
    port: u16,
) -> Result<
    tungstenite::WebSocket<native_tls::TlsStream<std::net::TcpStream>>,
    Box<dyn std::error::Error>,
> {
    use std::net::{TcpStream, ToSocketAddrs};

    let address = (host, port)
        .to_socket_addrs()?
        .next()
        .ok_or("无法解析斗鱼弹幕域名")?;
    let tcp = TcpStream::connect(address)?;
    tcp.set_read_timeout(Some(Duration::from_millis(600)))?;
    tcp.set_nodelay(true).ok();

    let tls = native_tls::TlsConnector::new()?.connect(host, tcp)?;
    let (socket, _response) =
        tungstenite::client::client(format!("wss://{host}:{port}/"), tls)?;
    Ok(socket)
}

fn douyu_packet(body: &str) -> Vec<u8> {
    let bytes = body.as_bytes();
    let declared = (bytes.len() + 9) as u32; // 斗鱼把长度声明成 9+body，比实际头短 4
    let mut packet = Vec::with_capacity(bytes.len() + 13);
    packet.extend_from_slice(&declared.to_le_bytes());
    packet.extend_from_slice(&declared.to_le_bytes());
    packet.extend_from_slice(&689u16.to_le_bytes()); // client send to server
    packet.push(0); // encrypted
    packet.push(0); // reserved
    packet.extend_from_slice(bytes);
    packet.push(0);
    packet
}

/// 斗鱼房间礼物价格表：键是 `gfid` 与礼物名，值单位元。
/// 背包礼物 `gfid` 为 0，只能靠名称；经典大礼物查不到配置时用内置价。
#[derive(Clone, Debug, Default)]
struct DouyuGifts {
    by_id: HashMap<String, u64>,
    by_name: HashMap<String, u64>,
}

impl DouyuGifts {
    fn classic() -> Self {
        let mut gifts = Self::default();
        gifts.insert(Some("20003"), Some("飞机"), 100);
        gifts.insert(Some("20004"), Some("火箭"), 500);
        gifts.insert(Some("20005"), Some("超级火箭"), 2000);
        gifts
    }

    fn insert(&mut self, id: Option<&str>, name: Option<&str>, price: u64) {
        if let Some(id) = id.map(str::trim).filter(|value| !value.is_empty()) {
            self.by_id.entry(id.to_string()).or_insert(price);
        }
        if let Some(name) = name.map(str::trim).filter(|value| !value.is_empty()) {
            self.by_name.entry(name.to_string()).or_insert(price);
        }
    }

    fn price(&self, gfid: Option<&str>, name: Option<&str>) -> Option<u64> {
        name.and_then(|name| self.by_name.get(name.trim()))
            .or_else(|| gfid.and_then(|gfid| self.by_id.get(gfid.trim())))
            .copied()
    }
}

/// 拉当前房间的礼物列表，供 `dgb` 按 `gfid` / 礼物名查价；请求失败时只剩经典大礼物价。
fn douyu_fetch_gifts(rid: &str) -> DouyuGifts {
    let http = HttpSession::new();
    let referer = format!("https://www.douyu.com/{rid}");
    match http.get_json(
        "https://gift.douyucdn.cn/api/gift/v3/web/list",
        &[("rid", rid)],
        &[("referer", &referer)],
    ) {
        Ok(value) => parse_douyu_gifts(&value),
        Err(_) => DouyuGifts::classic(),
    }
}

fn parse_douyu_gifts(value: &Value) -> DouyuGifts {
    let mut gifts = DouyuGifts::classic();
    let Some(list) = value.pointer("/data/giftList").and_then(Value::as_array) else {
        return gifts;
    };
    for item in list {
        let price_type = item
            .pointer("/priceInfo/priceType")
            .and_then(Value::as_str);
        if price_type.is_some_and(|kind| kind != "YUCHI") {
            continue;
        }
        let price = item
            .pointer("/priceInfo/price")
            .and_then(Value::as_u64)
            .unwrap_or(0)
            / 100;
        if price == 0 {
            continue;
        }
        let id = item.get("id").and_then(|value| {
            value
                .as_u64()
                .map(|id| id.to_string())
                .or_else(|| value.as_str().map(str::to_string))
        });
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .filter(|name| !name.is_empty());
        gifts.insert(id.as_deref(), name, price);
    }
    gifts
}

/// 斗鱼消息解析的会话状态：当前房间号与礼物价格表。
struct DouyuSession<'a> {
    rid: &'a str,
    gifts: Option<&'a DouyuGifts>,
}

impl<'a> DouyuSession<'a> {
    #[cfg(test)]
    fn new(rid: &'a str) -> Self {
        Self { rid, gifts: None }
    }

    fn with_gifts(rid: &'a str, gifts: &'a DouyuGifts) -> Self {
        Self {
            rid,
            gifts: Some(gifts),
        }
    }

    fn handle(&mut self, data: &[u8], tx: &Sender<DanmakuMessage>) {
        if data.len() < 13 {
            return;
        }
        let declared = u32::from_le_bytes([data[0], data[1], data[2], data[3]]) as usize;
        if declared < 9 || data.len() < declared - 9 + 12 {
            return;
        }
        let body_len = declared - 9;
        let body = &data[12..12 + body_len];
        let Ok(text) = std::str::from_utf8(body) else {
            return;
        };

        // 斗鱼把房间实时数据也推在这条长连接上，HTTP 侧没有对应接口。
        let Some(kind) = stt_value(text, "type") else {
            return;
        };
        match kind.as_str() {
            "chatmsg" => {
                let user = stt_value(text, "nn").unwrap_or_default();
                let message = stt_value(text, "txt").unwrap_or_default();
                let color = stt_value(text, "col")
                    .and_then(|col| col.parse::<u32>().ok())
                    .and_then(douyu_color);
                if !message.is_empty() {
                    let _ = tx.send(DanmakuMessage {
                        user,
                        text: message,
                        color,
                        system: false,
                        position: 0,
                        sc: None,
                        gift: None,
                        emoticons: None,
                        stats: None,
                    });
                }
            }
            "dgb" => douyu_room_gift(self, text, tx),
            "dfobc" => douyu_diamond(self, text, tx, "开通了 钻粉"),
            "dfrbc" => douyu_diamond(self, text, tx, "续费了 钻粉"),
            // 钻粉团人数。
            "dfnum" => douyu_stats(tx, |stats| stats.fans = stt_num(text, "dfc")),
            // 贵宾人数；`un` 是「1.3万」这种格式化字符串，取数字字段 `vn`。
            "oni" => douyu_stats(tx, |stats| stats.guards = stt_num(text, "vn")),
            _ => {}
        }
    }
}

fn douyu_in_room(text: &str, rid: &str) -> bool {
    stt_value(text, "rid").is_none_or(|value| value == rid)
}

/// 房间礼物 `dgb`：飞机 / 火箭 / 超级火箭按名称认，其余只播单价高于 100 元的礼物。
fn douyu_room_gift(session: &mut DouyuSession<'_>, text: &str, tx: &Sender<DanmakuMessage>) {
    if !douyu_in_room(text, session.rid) {
        return;
    }
    let name = stt_value(text, "gfn");
    let gfid = stt_value(text, "gfid");
    let unit = douyu_classic_gift(name.as_deref(), gfid.as_deref()).or_else(|| {
        session
            .gifts
            .and_then(|gifts| gifts.price(gfid.as_deref(), name.as_deref()))
            .filter(|price| *price > 100)
    });
    let Some(unit) = unit else {
        return;
    };
    let sender = stt_value(text, "nn").unwrap_or_default();
    if sender.is_empty() {
        return;
    }
    let count = stt_num(text, "gfcnt").unwrap_or(1).max(1);
    douyu_announce(tx, sender, format!("送出了礼物 ×{count}"), unit * count);
}

/// 钻粉开通（`dfobc`）/ 续费（`dfrbc`），价格单位是分。
fn douyu_diamond(
    session: &mut DouyuSession<'_>,
    text: &str,
    tx: &Sender<DanmakuMessage>,
    action: &str,
) {
    if !douyu_in_room(text, session.rid) {
        return;
    }
    let sender = stt_value(text, "nick").unwrap_or_default();
    if sender.is_empty() {
        return;
    }
    let price = stt_num(text, "price").unwrap_or(0) / 100;
    douyu_announce(tx, sender, action.to_string(), price);
}

/// 经典大礼物与单价（元）：名称优先，覆盖同名变体和背包礼物；没有名称时退回经典 `gfid`。
fn douyu_classic_gift(name: Option<&str>, gfid: Option<&str>) -> Option<u64> {
    match name.map(str::trim) {
        Some("飞机") => return Some(100),
        Some("火箭") => return Some(500),
        Some("超级火箭") => return Some(2000),
        Some(_) => return None,
        None => {}
    }
    match gfid.map(str::trim) {
        Some("20003") => Some(100),
        Some("20004") => Some(500),
        Some("20005") => Some(2000),
        _ => None,
    }
}

fn douyu_announce(tx: &Sender<DanmakuMessage>, user: String, text: String, price: u64) {
    let _ = tx.send(DanmakuMessage {
        user,
        text,
        color: None,
        system: false,
        position: 0,
        sc: None,
        gift: Some(GiftNotice { price }),
        emoticons: None,
        stats: None,
    });
}

fn stt_num(text: &str, key: &str) -> Option<u64> {
    stt_value(text, key).and_then(|value| value.trim().parse::<u64>().ok())
}

fn douyu_stats(tx: &Sender<DanmakuMessage>, fill: impl FnOnce(&mut RoomStats)) {
    let mut stats = RoomStats::default();
    fill(&mut stats);
    if stats.is_empty() {
        return;
    }
    let _ = tx.send(DanmakuMessage::room_stats(stats));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn b站封包头部符合协议() {
        let packet = bilibili_packet(7, vec![b'{', b'}']);
        assert_eq!(packet.len(), 18);
        assert_eq!(u32::from_be_bytes([packet[0], packet[1], packet[2], packet[3]]), 18);
        assert_eq!(u16::from_be_bytes([packet[4], packet[5]]), 16);
        assert_eq!(u32::from_be_bytes([packet[8], packet[9], packet[10], packet[11]]), 7);
    }

    #[test]
    fn b站弹幕json能解析出用户文本与颜色() {
        let json = r#"{"cmd":"DANMU_MSG","info":[[0,1,25,16711680],"你好","[uid]"]}"#;
        let (tx, rx) = channel();
        bilibili_parse_json(json, &tx);
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].user, "");
        assert_eq!(messages[0].text, "你好");
        assert_eq!(messages[0].color, Some(16711680));
        assert_eq!(messages[0].position, 0);
    }

    #[test]
    fn 颜色归一化支持十六进制十进制与alpha截断() {
        use serde_json::json;
        assert_eq!(normalize_color(&json!("#FF7204")), Some(0xFF7204));
        assert_eq!(normalize_color(&json!("16711680")), Some(0xFF0000));
        assert_eq!(normalize_color(&json!(16711680u64)), Some(0xFF0000));
        // 32 位带 alpha 的值截断到低 24 位，否则前端会拼出非法 hex
        assert_eq!(normalize_color(&json!(0xFF11_2233u64)), Some(0x11_2233));
        // 0 视为「没给颜色」，交给下一层回退
        assert_eq!(normalize_color(&json!(0)), None);
        assert_eq!(normalize_color(&json!("")), None);
    }

    #[test]
    fn 颜色优先取扩展字段再回落() {
        use serde_json::json;
        // info[15] 常见形态：JSON 字符串里再套一层 extra
        let extra = json!(r##"{"extra":"{\"color\":\"#FF7204\"}"}"##);
        assert_eq!(bilibili_color_from_extra(&extra), Some(0xFF7204));
        // 直接是对象也认
        assert_eq!(bilibili_color_from_extra(&json!({"color": "#00FF00"})), Some(0x00FF00));

        let mut meta: Vec<serde_json::Value> = vec![serde_json::Value::Null; 16];
        meta[1] = json!(1);
        meta[3] = json!(16777215);
        meta[15] = json!(r##"{"extra":"{\"color\":\"#FF7204\"}"}"##);
        let info = vec![serde_json::Value::Array(meta.clone())];
        assert_eq!(bilibili_extract_color(&info), Some(0xFF7204), "扩展字段优先");

        // 没有扩展字段时用 info[7]
        meta[15] = serde_json::Value::Null;
        meta[7] = json!(0x33_6699u64);
        let info = vec![serde_json::Value::Array(meta.clone())];
        assert_eq!(bilibili_extract_color(&info), Some(0x33_6699));

        // 都没有再回落 info[3]
        meta[7] = serde_json::Value::Null;
        let info = vec![serde_json::Value::Array(meta)];
        assert_eq!(bilibili_extract_color(&info), Some(0xFF_FFFF));
    }

    #[test]
    fn b站固定弹幕和sc能解析() {
        let fixed = r#"{"cmd":"DANMU_MSG","info":[[0,5,25,16777215],"顶部","[uid]"]}"#;
        let (tx, rx) = channel();
        bilibili_parse_json(fixed, &tx);
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].position, 1);

        let sc = r##"{"cmd":"SUPER_CHAT_MESSAGE","data":{"id":20371246,"message":"SC 内容","price":30,"background_color":"#111111","background_bottom_color":"#222222","start_time":10,"end_time":20,"time":60,"user_info":{"uname":"用户","face":"https://example.com/a.jpg"}}}"##;
        let (tx, rx) = channel();
        bilibili_parse_json(sc, &tx);
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].text, "SC 内容");
        assert_eq!(messages[0].sc.as_ref().unwrap().price, 30);
        assert_eq!(messages[0].sc.as_ref().unwrap().avatar, "https://example.com/a.jpg");
        // id 是前端去重用（进房补的历史 SC 与 WS 推送可能是同一条）。
        assert_eq!(messages[0].sc.as_ref().unwrap().id, "20371246");
    }

    #[test]
    fn b站匿名sc退到uinfo取名字() {
        // `is_mystery` 的 SC 没有 user_info，名字和头像在 uinfo.base 里。
        let data = r#"{"id":7,"price":100,"message":"匿名","start_time":1,"end_time":2,"is_mystery":true,"user_info":{},"uinfo":{"base":{"name":"神秘人","face":"https://example.com/m.jpg"}}}"#;
        let value: serde_json::Value = serde_json::from_str(data).unwrap();
        let message = bilibili_super_chat(&value).expect("应当解析成功");
        assert_eq!(message.user, "神秘人");
        assert_eq!(message.sc.as_ref().unwrap().avatar, "https://example.com/m.jpg");
        // 空正文的（平台偶尔下发）要丢掉，别在列表里留一条空白 SC。
        assert!(bilibili_super_chat(&serde_json::json!({"id": 1, "message": ""})).is_none());
    }

    #[test]
    fn 斗鱼封包长度声明是9加正文() {
        let packet = douyu_packet("type@=mrkl/");
        let declared = u32::from_le_bytes([packet[0], packet[1], packet[2], packet[3]]);
        assert_eq!(declared as usize, "type@=mrkl/".len() + 9);
        assert_eq!(packet[12], b't');
        assert_eq!(*packet.last().unwrap(), 0);
    }

    #[test]
    fn 斗鱼chatmsg解析() {
        // 手工拼一个 chatmsg 包
        let body = "type@=chatmsg/nn@=测试用户/txt@=你好世界/col@=1/";
        let mut data = vec![0u8; 12];
        data[0..4].copy_from_slice(&(body.len() as u32 + 9).to_le_bytes());
        data.extend_from_slice(body.as_bytes());
        data.push(0);
        let (tx, rx) = channel();
        DouyuSession::new("36252").handle(&data, &tx);
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].user, "测试用户");
        assert_eq!(messages[0].text, "你好世界");
        assert_eq!(messages[0].color, Some(0xFF0000));
    }

    #[test]
    fn 斗鱼房间数据解析出贵宾与钻粉() {
        for (body, guards, fans) in [
            ("type@=oni/vn@=13000/rid@=36252/un@=1.3万/", Some(13000), None),
            ("type@=dfnum/dfc@=29/rid@=36252/", None, Some(29)),
        ] {
            let mut data = vec![0u8; 12];
            data[0..4].copy_from_slice(&(body.len() as u32 + 9).to_le_bytes());
            data.extend_from_slice(body.as_bytes());
            data.push(0);
            let (tx, rx) = channel();
            DouyuSession::new("36252").handle(&data, &tx);
            let messages: Vec<_> = rx.try_iter().collect();
            assert_eq!(messages.len(), 1, "{body}");
            let stats = messages[0].stats.clone().expect("应有 stats");
            assert_eq!((stats.guards, stats.fans), (guards, fans), "{body}");
            assert!(messages[0].text.is_empty());
        }
    }

    #[test]
    fn 斗鱼明文流能按长度切出多条弹幕() {
        // 8601 是连续字节流，一次 read 里可能躺着好几帧，得按 4 字节长度切开。
        let mut stream = douyu_packet("type@=chatmsg/nn@=甲/txt@=第一条/");
        stream.extend_from_slice(&douyu_packet("type@=chatmsg/nn@=乙/txt@=第二条/"));
        stream.extend_from_slice(&douyu_packet("type@=loginres/userid@=0/"));

        let (tx, rx) = channel();
        let mut session = DouyuSession::new("36252");
        let mut buffer = stream;
        douyu_drain_frames(&mut buffer, &tx, &mut session);
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].text, "第一条");
        assert_eq!(messages[1].user, "乙");
        assert!(buffer.is_empty(), "整包喂进去应该被全部消费");
    }

    #[test]
    fn 斗鱼明文流半包要等下一次读取() {
        let frame = douyu_packet("type@=chatmsg/nn@=甲/txt@=半包/");
        let cut = frame.len() / 2;
        let (tx, rx) = channel();
        let mut session = DouyuSession::new("36252");
        let mut buffer = frame[..cut].to_vec();
        douyu_drain_frames(&mut buffer, &tx, &mut session);
        assert_eq!(rx.try_iter().count(), 0, "不完整的帧不该被解析");

        buffer.extend_from_slice(&frame[cut..]);
        douyu_drain_frames(&mut buffer, &tx, &mut session);
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].text, "半包");
    }

    #[test]
    fn 斗鱼明文流遇到坏长度丢包而不是崩() {
        // 脏数据能把长度声明到 4GB，不设上限就会一直等一个永远读不满的帧。
        let (tx, rx) = channel();
        let mut session = DouyuSession::new("36252");
        let mut buffer = 0xFFFF_FFFFu32.to_le_bytes().to_vec();
        buffer.extend_from_slice(b"garbage");
        douyu_drain_frames(&mut buffer, &tx, &mut session);
        assert!(buffer.is_empty(), "坏包应该被整块丢弃");
        assert_eq!(rx.try_iter().count(), 0);
    }

    #[test]
    fn b站大表情取正文并升https() {
        // info[0][13] 是表情对象，正文就是表情名（官方表情不带中括号）。
        let json = r#"{"cmd":"DANMU_MSG","info":[[0,1,25,16777215,1700000000,0,0,0,0,0,0,0,0,{"url":"http://i0.hdslb.com/big.png","emoticon_unique":"official_332","width":200,"height":60,"bulge_display":0},0,{}],"冲鸭","[uid,名字]"]}"#;
        let (tx, rx) = channel();
        bilibili_parse_json(json, &tx);
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 1);
        let emoticons = messages[0].emoticons.as_ref().expect("应该有表情");
        assert_eq!(emoticons.len(), 1);
        assert_eq!(emoticons[0].key, "冲鸭");
        assert_eq!(emoticons[0].url, "https://i0.hdslb.com/big.png");
        assert_eq!(emoticons[0].width, 200);
        assert_eq!(emoticons[0].height, 60);
        assert!(emoticons[0].big, "横条是大表情");
    }

    #[test]
    fn b站整条图片表情都按大表情画() {
        // 实测抓包：这一格是「整条弹幕就是一张图片表情」，房间专属、UP 主、收藏集都算大表情。
        for (name, unique, size, text) in [
            ("房间表情", "room_1883358196_84743", (162, 162), "盯"),
            ("UP 主表情", "upower_[鸣潮_好呀]", (20, 20), "[鸣潮_好呀]"),
            ("收藏集横条", "official_332", (200, 60), "冲鸭"),
            ("收藏集方块", "official_8848", (200, 200), "[BLG·2026为信念干杯第二弹_BLG！]"),
        ] {
            let info = format!(
                r#"[0,1,25,16777215,1700000000,0,0,0,0,0,0,0,0,{{"url":"http://i0.hdslb.com/s.png","emoticon_unique":"{unique}","width":{},"height":{}}},0,{{}}]"#,
                size.0, size.1
            );
            let json = format!(r#"{{"cmd":"DANMU_MSG","info":[{info},"{text}","[uid,名字]"]}}"#);
            let (tx, rx) = channel();
            bilibili_parse_json(&json, &tx);
            let messages: Vec<_> = rx.try_iter().collect();
            let emoticons = messages[0].emoticons.as_ref().expect("应该有表情");
            assert_eq!(emoticons[0].key, text, "{name} 的 key 应该是正文");
            assert!(emoticons[0].big, "{name} 应该按大表情画");
        }
    }

    #[test]
    fn b站内嵌小表情按正文占位符取() {
        // info[0][15].extra 是 JSON 字符串，emots 以正文里的 [表情名] 为 key；
        // 平台会把整套表情都塞进来，正文没出现的不能收。
        let json = r#"{"cmd":"DANMU_MSG","info":[[0,1,25,16777215,1700000000,0,0,0,0,0,0,0,0,{},0,{"extra":"{\"emots\":{\"[热]\":{\"url\":\"http://i0.hdslb.com/hot.png\",\"width\":20,\"height\":20},\"[冷]\":{\"url\":\"http://i0.hdslb.com/cold.png\",\"width\":20,\"height\":20}}}"}],"白花300块[热]","[uid,名字]"]}"#;
        let (tx, rx) = channel();
        bilibili_parse_json(json, &tx);
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 1);
        let emoticons = messages[0].emoticons.as_ref().expect("应该有表情");
        assert_eq!(emoticons.len(), 1);
        assert_eq!(emoticons[0].key, "[热]");
        assert_eq!(emoticons[0].url, "https://i0.hdslb.com/hot.png");
        assert!(!emoticons[0].big, "通用 emoji 只占一行");
    }

    #[test]
    fn 普通弹幕没有表情字段() {
        let json = r#"{"cmd":"DANMU_MSG","info":[[0,1,25,16777215],"普通弹幕","[uid]"]}"#;
        let (tx, rx) = channel();
        bilibili_parse_json(json, &tx);
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 1);
        assert!(messages[0].emoticons.is_none());
    }

    #[test]
    fn 未转发时直接丢弃() {
        let (tx, rx) = channel::<DanmakuMessage>();
        let data = {
            let body = "type@=uenter/nn@=某人/";
            let mut data = vec![0u8; 12];
            data[0..4].copy_from_slice(&(body.len() as u32 + 9).to_le_bytes());
            data.extend_from_slice(body.as_bytes());
            data.push(0);
            data
        };
        DouyuSession::new("36252").handle(&data, &tx);
        assert!(rx.try_iter().next().is_none());
    }

    #[test]
    fn 斗鱼房间大礼物按名称播报并过滤别的房间() {
        let (tx, rx) = channel();
        let mut session = DouyuSession::new("36252");
        // 房间礼物 dgb：数量乘以单价，正文只写礼物与数量。
        session.handle(
            &douyu_packet("type@=dgb/rid@=36252/nn@=甲/gfid@=20004/gfn@=火箭/gfcnt@=2/"),
            &tx,
        );
        // 别的房间的 dgb 不算。
        session.handle(
            &douyu_packet("type@=dgb/rid@=9999/nn@=乙/gfid@=20003/gfn@=飞机/gfcnt@=1/"),
            &tx,
        );
        // 全站广播不播报。
        session.handle(
            &douyu_packet("type@=spbc/sn@=丙/gn@=超级火箭/gc@=1/gfid@=20005/drid@=36252/"),
            &tx,
        );
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].user, "甲");
        assert_eq!(messages[0].text, "送出了礼物 ×2");
        assert_eq!(messages[0].gift, Some(GiftNotice { price: 1000 }));
    }

    #[test]
    fn 斗鱼房间礼物按价格表播报高于100元的礼物() {
        let gifts = parse_douyu_gifts(&serde_json::json!({
            "data": {
                "giftList": [
                    {"id": 23583, "name": "乾坤一掷", "priceInfo": {"price": 500000}},
                    {"id": 24678, "name": "钻粉飞机", "priceInfo": {"price": 10000}},
                    {"id": 24655, "name": "钻粉666", "priceInfo": {"price": 100}}
                ]
            }
        }));
        let (tx, rx) = channel();
        let mut session = DouyuSession::with_gifts("36252", &gifts);
        // 高于 100 元：显示；背包礼物 gfid 为 0 时按名称查价。
        session.handle(
            &douyu_packet("type@=dgb/rid@=36252/nn@=甲/gfid@=23583/gfn@=乾坤一掷/gfcnt@=1/"),
            &tx,
        );
        session.handle(
            &douyu_packet("type@=dgb/rid@=36252/nn@=乙/gfid@=0/gfn@=乾坤一掷/gfcnt@=2/"),
            &tx,
        );
        // 非经典礼物单价不足 100 元或正好 100 元都不播报。
        session.handle(
            &douyu_packet("type@=dgb/rid@=36252/nn@=丙/gfid@=24678/gfn@=钻粉飞机/gfcnt@=1/"),
            &tx,
        );
        session.handle(
            &douyu_packet("type@=dgb/rid@=36252/nn@=丁/gfid@=24655/gfn@=钻粉666/gfcnt@=1/"),
            &tx,
        );
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].user, "甲");
        assert_eq!(messages[0].text, "送出了礼物 ×1");
        assert_eq!(messages[0].gift, Some(GiftNotice { price: 5000 }));
        assert_eq!(messages[1].user, "乙");
        assert_eq!(messages[1].text, "送出了礼物 ×2");
        assert_eq!(messages[1].gift, Some(GiftNotice { price: 10000 }));
    }

    #[test]
    fn 斗鱼钻粉开通续费播报() {
        let (tx, rx) = channel();
        let mut session = DouyuSession::new("11073934");
        session.handle(
            &douyu_packet("type@=dfobc/uid@=1/rid@=11073934/nick@=甲/cdays@=1/price@=15800/dfgm@=1/"),
            &tx,
        );
        session.handle(
            &douyu_packet("type@=dfrbc/uid@=2/rid@=11073934/nick@=乙/cdays@=24/price@=15800/dfgm@=2/"),
            &tx,
        );
        session.handle(
            &douyu_packet("type@=dfobc/uid@=3/rid@=9999/nick@=丙/price@=15800/dfgm@=1/"),
            &tx,
        );
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].user, "甲");
        assert_eq!(messages[0].text, "开通了 钻粉");
        assert_eq!(messages[0].gift, Some(GiftNotice { price: 158 }));
        assert_eq!(messages[1].user, "乙");
        assert_eq!(messages[1].text, "续费了 钻粉");
    }
}

/// 斗鱼 STT：`key@=value` 用 `/` 分隔，`@S` 还原成 `/`、`@A` 还原成 `@`。
fn stt_value(text: &str, key: &str) -> Option<String> {
    let prefix = format!("{key}@=");
    for field in text.split('/') {
        if let Some(value) = field.strip_prefix(&prefix) {
            return Some(value.replace("@S", "/").replace("@A", "@"));
        }
    }
    None
}

/// 斗鱼用颜色编号而不是色值。
fn douyu_color(code: u32) -> Option<u32> {
    match code {
        1 => Some(0xFF0000),
        2 => Some(0x1E87F0),
        3 => Some(0x7AC84B),
        4 => Some(0xFF7F00),
        5 => Some(0x9B39F4),
        6 => Some(0xFF69B4),
        _ => None,
    }
}

// ---------------------------------------------------------------- 虎牙

fn huya_join_packet(ayyuid: u64, top_sid: u64) -> Vec<u8> {
    // 原版 HuyaDanmaku.getJoinData 的 Tars 结构：
    // {0: ayyuid, 1: true, 2:"", 3:"", 4: topSid, 5: sid, 6:0, 7:0}
    let mut args = Writer::new();
    args.int(ayyuid as i64, 0);
    args.int(1, 1);
    args.string("", 2);
    args.string("", 3);
    args.int(top_sid as i64, 4);
    args.int(top_sid as i64, 5);
    args.int(0, 6);
    args.int(0, 7);

    let mut packet = Writer::new();
    packet.int(1, 0);
    packet.bytes(&args.buf, 1);
    packet.buf
}

fn huya_read_sender(reader: &mut Reader<'_>) -> String {
    let mut nickname = String::new();
    while !reader.eof() {
        let Ok((ty, tag)) = reader.head() else {
            break;
        };
        if ty == 11 {
            break;
        }
        match tag {
            2 => nickname = reader.string_with_type(ty).unwrap_or_default(),
            _ => {
                let _ = reader.skip(ty);
            }
        }
    }
    nickname
}

fn huya_read_bullet_color(reader: &mut Reader<'_>) -> u32 {
    let mut color = 0;
    while !reader.eof() {
        let Ok((ty, tag)) = reader.head() else {
            break;
        };
        if ty == 11 {
            break;
        }
        match tag {
            0 => color = reader.int_with_type(ty).unwrap_or(0).max(0) as u32,
            _ => {
                let _ = reader.skip(ty);
            }
        }
    }
    color
}

fn huya_parse_message(data: &[u8], tx: &Sender<DanmakuMessage>) {
    let mut reader = Reader::new(data);
    let mut user = String::new();
    let mut text = String::new();
    let mut color = 0;
    while !reader.eof() {
        let Ok((ty, tag)) = reader.head() else {
            break;
        };
        match tag {
            0 if ty == 10 => user = huya_read_sender(&mut reader),
            3 => text = reader.string_with_type(ty).unwrap_or_default(),
            6 if ty == 10 => color = huya_read_bullet_color(&mut reader),
            _ => {
                let _ = reader.skip(ty);
            }
        }
    }
    if text.is_empty() {
        return;
    }
    // 虎牙默认弹幕色是纯蓝 0x0000FF，不能把整个直播间都染蓝；
    // 白色/无颜色也交给主题文字色。
    let color = if color == 0 || color == 0x00FF_FFFF || color == 0x0000_00FF {
        None
    } else {
        Some(color & 0x00FF_FFFF)
    };
    let _ = tx.send(DanmakuMessage {
        user,
        text,
        color,
        system: false,
        position: 0,
        sc: None,
        gift: None,
        emoticons: None,
        stats: None,
    });
}

fn huya_handle(data: &[u8], tx: &Sender<DanmakuMessage>) {
    let mut outer = Reader::new(data);
    let Ok((ty, _)) = outer.head() else {
        return;
    };
    if outer.int_with_type(ty).unwrap_or(0) != 7 {
        return;
    }
    let Ok((ty, _)) = outer.head() else {
        return;
    };
    if ty != 13 {
        return;
    }
    let Ok(push_bytes) = outer.bytes_after_head() else {
        return;
    };
    let mut push = Reader::new(&push_bytes);
    let mut uri = 0;
    let mut message = Vec::new();
    while !push.eof() {
        let Ok((ty, tag)) = push.head() else {
            break;
        };
        match tag {
            1 => uri = push.int_with_type(ty).unwrap_or(0),
            2 => message = push.bytes_after_head().unwrap_or_default(),
            _ => {
                let _ = push.skip(ty);
            }
        }
    }
    if uri == 1400 && !message.is_empty() {
        huya_parse_message(&message, tx);
    }
}

fn run_huya(extra: &RoomExtra, tx: &Sender<DanmakuMessage>, status: &StatusSink, stop: &AtomicBool) {
    ensure_crypto_provider();
    let RoomExtra::Huya {
        presenter_uid,
        yyid,
        ..
    } = extra
    else {
        return;
    };
    if *presenter_uid == 0 {
        status.unsupported("虎牙弹幕参数缺失");
        return;
    }
    let top_sid = *presenter_uid;
    let ayyuid = if *yyid > 0 { *yyid } else { top_sid };
    let heartbeat = base64::engine::general_purpose::STANDARD
        .decode("ABQdAAwsNgBM")
        .unwrap_or_default();
    let url = "wss://cdnws.api.huya.com";
    let mut backoff = RECONNECT_MIN;
    let mut failures = 0u32;
    status.connecting("正在连接虎牙弹幕服务器…");
    while !stop.load(Ordering::Relaxed) {
        match tungstenite::connect(url) {
            Ok((mut socket, _)) => {
                backoff = RECONNECT_MIN;
                failures = 0;
                set_read_timeout(&mut socket);
                status.connected("虎牙弹幕已连接");
                // 进房包发不出去说明这条连接已经废了：照常进读取循环，
                // 第一次 read 就会报错退出，交给外层统一退避。
                // （这里不能用 continue —— 会跳过下面的 sleep，变成紧循环狂连。）
                let _ = socket.send(tungstenite::Message::Binary(
                    huya_join_packet(ayyuid, top_sid).into(),
                ));
                let mut last_heartbeat = std::time::Instant::now();
                loop {
                    if stop.load(Ordering::Relaxed) {
                        let _ = socket.close(None);
                        return;
                    }
                    if last_heartbeat.elapsed() >= Duration::from_secs(60) {
                        let _ = socket.send(tungstenite::Message::Binary(
                            heartbeat.clone().into(),
                        ));
                        last_heartbeat = std::time::Instant::now();
                    }
                    match socket.read() {
                        Ok(tungstenite::Message::Binary(data)) => huya_handle(&data, tx),
                        Ok(tungstenite::Message::Close(_)) => break,
                        Ok(_) => {}
                        Err(tungstenite::Error::Io(error))
                            if matches!(
                                error.kind(),
                                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                            ) => {}
                        Err(_) => break,
                    }
                }
                failures += 1;
                if !stop.load(Ordering::Relaxed) && failures == 1 {
                    status.connecting("虎牙弹幕已断开，正在重连…");
                }
            }
            Err(error) => {
                failures += 1;
                if should_report(failures) {
                    status.failed(format!("虎牙弹幕连接失败：{error}"));
                }
            }
        }
        if !sleep_while(stop, backoff) {
            return;
        }
        backoff = next_backoff(backoff);
    }
}

// 快手弹幕走移动端网页的评论 feed 轮询：桌面端的 WebSocket 要浏览器签名与登录态，
// 匿名拿不到 `websocketinfo` 的 token（返回 `result: 2`）；移动端接口匿名可用，
// 能给出评论与在线人数，代价是每 `pullCycleSeconds` 秒一个请求、没有礼物。
const KUAISHOU_FEED_HOSTS: [&str; 2] = [
    "https://livev.m.chenzhongtech.com/wap/live/feed",
    "https://m.gifshow.com/wap/live/feed",
];

const KUAISHOU_FEED_UA: &str =
    "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36";

const KUAISHOU_FEED_HEADERS: [(&str, &str); 3] = [
    ("accept", "application/json, text/plain, */*"),
    ("referer", "https://livev.m.chenzhongtech.com/"),
    ("user-agent", KUAISHOU_FEED_UA),
];

fn run_kuaishou(
    extra: &RoomExtra,
    tx: &Sender<DanmakuMessage>,
    status: &StatusSink,
    stop: &AtomicBool,
) {
    let RoomExtra::Kuaishou { stream_id, .. } = extra else {
        return;
    };
    let stream_id = stream_id.trim();
    if stream_id.is_empty() {
        status.unsupported("快手没有直播流，弹幕不可用");
        return;
    }
    let http = HttpSession::new();
    let mut cursor = String::new();
    let mut failures = 0u32;
    let mut ready = false;
    status.connecting("正在连接快手弹幕…");
    while !stop.load(Ordering::Relaxed) {
        match kuaishou_poll(&http, stream_id, &cursor) {
            Ok((value, next_cursor, cycle)) => {
                let resumed = failures > 0;
                failures = 0;
                if !next_cursor.is_empty() {
                    cursor = next_cursor;
                }
                if !ready {
                    ready = true;
                    status.connected("快手弹幕已连接");
                } else if resumed {
                    status.connected("快手弹幕已恢复");
                }
                kuaishou_dispatch(&value, tx);
                if !sleep_while(stop, Duration::from_secs(cycle)) {
                    return;
                }
            }
            Err(error) => {
                failures += 1;
                // 起手连续三次拿不到回答就放弃；连上过之后允许八次退避重试。
                if (!ready && failures >= 3) || (ready && failures > 8) {
                    status.failed(format!("快手弹幕已断开：{error}"));
                    return;
                }
                if should_report(failures) {
                    status.connecting(format!("快手弹幕连接中断，正在重试：{error}"));
                }
                let wait = if ready {
                    kuaishou_backoff(failures)
                } else {
                    Duration::from_millis(if failures == 1 { 600 } else { 1400 })
                };
                if !sleep_while(stop, wait) {
                    return;
                }
            }
        }
    }
}

/// 拉一次评论 feed。主域名失败换备用域名；被接口明确拒绝时不换。
fn kuaishou_poll(
    http: &HttpSession,
    stream_id: &str,
    cursor: &str,
) -> Result<(Value, String, u64), LiveError> {
    let mut query = vec![("liveStreamId", stream_id)];
    if !cursor.is_empty() {
        query.push(("cursor", cursor));
    }
    let mut last: Option<LiveError> = None;
    for host in KUAISHOU_FEED_HOSTS {
        let text = match http.get_text(host, &query, &KUAISHOU_FEED_HEADERS) {
            Ok(text) => text,
            Err(error) => {
                last = Some(error);
                continue;
            }
        };
        let value = match kuaishou_parse(&text) {
            Ok(value) => value,
            Err(error) => {
                last = Some(error);
                continue;
            }
        };
        if let Some(result) = kuaishou_rejected(&value) {
            return Err(LiveError::risk_control(format!(
                "快手弹幕接口返回 result={result}"
            )));
        }
        let next_cursor = value
            .get("cursor")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string();
        // 服务端给的下次轮询间隔夹在 1~10 秒，缺省 3 秒。
        let cycle = value
            .get("pullCycleSeconds")
            .and_then(Value::as_f64)
            .unwrap_or(3.0)
            .round()
            .clamp(1.0, 10.0) as u64;
        return Ok((value, next_cursor, cycle));
    }
    Err(last.unwrap_or_else(|| LiveError::protocol("快手弹幕接口没有响应")))
}

/// feed 的正文是「装着 JSON 的 JSON 字符串」，最多解三层。
fn kuaishou_parse(text: &str) -> Result<Value, LiveError> {
    let mut value: Value = serde_json::from_str(text.trim())
        .map_err(|_| LiveError::protocol("快手弹幕接口返回的不是 JSON"))?;
    for _ in 0..3 {
        let Value::String(inner) = &value else { break };
        value = serde_json::from_str(inner)
            .map_err(|_| LiveError::protocol("快手弹幕接口返回的 JSON 无法解析"))?;
    }
    if !value.is_object() {
        return Err(LiveError::protocol("快手弹幕接口返回的数据不是对象"));
    }
    Ok(value)
}

/// `result` 不是 1 时返回平台给的原值（数字、字符串、浮点都认）。
fn kuaishou_rejected(value: &Value) -> Option<String> {
    let raw = value.get("result")?;
    let ok = match raw {
        Value::Number(number) => number.as_f64() == Some(1.0),
        Value::String(text) => text.trim() == "1",
        _ => false,
    };
    if ok {
        return None;
    }
    Some(match raw {
        Value::String(text) => text.clone(),
        other => other.to_string(),
    })
}

fn kuaishou_dispatch(value: &Value, tx: &Sender<DanmakuMessage>) {
    for feed in value
        .get("liveStreamFeeds")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let kind = feed.get("type").and_then(Value::as_str).unwrap_or_default();
        if !kind.eq_ignore_ascii_case("comment") {
            continue;
        }
        let text = feed
            .get("content")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        if text.is_empty() {
            continue;
        }
        let user = feed
            .get("author")
            .and_then(|author| author.get("userName"))
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim();
        let user = if user.is_empty() { "快手用户" } else { user };
        let _ = tx.send(DanmakuMessage::chat(user, text));
    }
}

/// 轮询失败的退避：1、2、4、8 秒封顶。
fn kuaishou_backoff(failures: u32) -> Duration {
    let seconds = 1u64 << failures.saturating_sub(1).min(3);
    Duration::from_secs(seconds)
}
