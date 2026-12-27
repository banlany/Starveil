//! 弹幕接收。
//!
//! 五站五套协议，这里把它们收敛成一个 `Receiver<DanmakuMessage>`：
//! - 哔哩哔哩：WebSocket + 16 字节头，正文 JSON，ver=2 走 zlib、ver=3 走 brotli
//! - 斗鱼：8601 明文 TCP（裸 STT，12 字节头）；桌面另有 wss 兜底
//! - 虎牙：WebSocket + Tars 编码
//! - 快手：移动端网页评论 feed 的 HTTP 轮询（桌面 WebSocket 要签名与登录态）
//! - 抖音：WebSocket + protobuf，握手签名由 WebView 侧计算（见 `douyin_im`）
//!
//! 弹幕发送只实现了哔哩哔哩。

use crate::error::LiveError;
use crate::http::HttpSession;
use serde::Serialize;
use serde_json::Value;
use crate::model::{Platform, RoomExtra};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use base64::Engine as _;
use crate::huya_token::{Reader, Writer};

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
    /// 醒目留言（B 站 SC、斗鱼飞机 / 火箭 / 超级火箭）；普通弹幕为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sc: Option<SuperChatMessage>,
    /// 舰长 / 钻粉播报（B 站大航海、斗鱼钻粉）；普通弹幕为 None。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guard: Option<GuardNotice>,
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
    /// 来源标记：`gift` 表示平台大礼物（斗鱼飞机 / 火箭 / 超级火箭），平台 SC 留空。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

/// 舰长 / 钻粉播报：只出现在聊天区。
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct GuardNotice {
    /// 舰长 / 提督 / 总督 / 钻粉。
    pub role: String,
    /// 开通 / 续费。
    pub action: String,
    /// 1 个月 / 1 年 / N 个月。
    pub duration: String,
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
            guard: None,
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
            guard: None,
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
/// 各站都走 rustls（斗鱼另包 native-tls），正常路径命中 `Rustls`，其余分支只打日志。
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


/// 舰长 / 钻粉的期限文案：12 的整数倍写成「N 年」，其余按月。
pub(crate) fn guard_duration(count: u64, unit: Option<&str>) -> String {
    let count = count.max(1);
    match unit.map(str::trim) {
        Some("年") => duration_months(count.saturating_mul(12)),
        Some("天") => format!("{count} 天"),
        Some(unit) if !unit.is_empty() && unit != "月" => format!("{count} {unit}"),
        _ => duration_months(count),
    }
}

fn duration_months(months: u64) -> String {
    if months >= 12 && months % 12 == 0 {
        format!("{} 年", months / 12)
    } else {
        format!("{months} 个月")
    }
}

mod bilibili;
mod douyu;
mod huya;
mod kuaishou;

use bilibili::run_bilibili;
use douyu::run_douyu;
use huya::run_huya;
use kuaishou::run_kuaishou;

pub use bilibili::bilibili_super_chat;
