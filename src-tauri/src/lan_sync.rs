//! 局域网同步：UDP 23245 广播发现 + 本机 HTTP 23244 交换配置包与观看统计。
//! 配置包的打包与合并由前端完成；观看统计的合并由 stats 模块完成。

use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Value};

/// HTTP 交换同步包用（对方来拉，或推给对方）。
pub const HTTP_PORT: u16 = 23244;
/// UDP 发现广播用。
pub const UDP_PORT: u16 = 23245;

const APP_NAME: &str = "Starveil";
/// 同步协议版本。同步包结构与 HTTP 接口不变时保持不变；改到旧版无法解析时递增，
/// 两端不一致就拒绝互推，而不是把解析错误抛给用户。
pub const SYNC_PROTOCOL: u32 = 2;
const ANNOUNCE_INTERVAL: Duration = Duration::from_secs(3);
/// 超过这个时间没再收到广播就把对方从列表里去掉（广播每 3 秒一次）。
const PEER_TTL: Duration = Duration::from_secs(16);
/// 同步包上限：关注几百个、统计几百个主播也就几 MB，16MB 足够挡住乱发的包。
const MAX_BODY: usize = 16 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// 同时处理的连接数上限：每个连接一个线程，被批量建连时不能无限开。
const MAX_CONNECTIONS: usize = 8;

/// 允许跨域访问本服务的页面来源。应用自身的 WebView 是前三条，后两条给
/// `tools/serve.py` 的本地预览用。不在这里的来源不回 CORS 头，浏览器读不到响应，
/// 也就拿不到同步包。
const ALLOWED_ORIGINS: [&str; 5] = [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:1420",
    "http://127.0.0.1:1420",
];

#[derive(Clone, Debug, Serialize)]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub app: String,
    pub platform: String,
    pub version: String,
    pub port: u16,
    /// 本机的同步协议版本，前端据此判断能否与对端互推。
    pub protocol: u32,
    /// 配对令牌：随 UDP 广播下发，交换同步包的请求必须带上。
    pub token: String,
}

#[derive(Clone, Debug, Serialize)]
pub struct Peer {
    pub id: String,
    pub name: String,
    pub platform: String,
    pub address: String,
    pub port: u16,
    pub version: String,
    /// 对端的同步协议版本。
    pub protocol: u32,
    /// 对端的配对令牌，拉取 / 发送时放进 `X-Starveil-Token`。
    pub token: String,
    /// 秒级时间戳，前端只用来显示「刚刚 / 12 秒前」。
    pub last_seen: u64,
}

#[derive(Clone, Debug, Serialize)]
pub struct InboxItem {
    pub from: String,
    pub address: String,
    pub received_at: u64,
    pub bytes: usize,
    pub payload: String,
}

#[derive(Debug, Serialize)]
pub struct Status {
    pub running: bool,
    pub device: DeviceInfo,
    pub http_port: u16,
    pub udp_port: u16,
    pub addresses: Vec<String>,
    /// 本机这份同步包是什么时候交给后端的（秒级时间戳）；`None` 表示还没发布过。
    pub published_at: Option<u64>,
    /// 启动失败的原因（端口被占用最常见），前端直接显示出来。
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct PushResult {
    pub bytes: usize,
}

/// 观看统计互同步结果：合并后本机的主播数，以及对端的统计设备标识与名字。
#[derive(Debug, Serialize)]
pub struct StatsSyncResult {
    pub rooms: usize,
    pub peer_device_id: String,
    pub peer_device_name: String,
}

/// 局域网同步页一次轮询的结果：状态、设备清单、尚未取走的收件箱与学到的设备名。
#[derive(Debug, Serialize)]
pub struct Snapshot {
    pub status: Status,
    pub peers: Vec<Peer>,
    pub inbox: Vec<InboxItem>,
    /// 观看统计互同步时收到的对端设备名（设备 id → 名字），前端补进本机设备表。
    pub devices: HashMap<String, String>,
}

struct Bundle {
    content: String,
    updated_at: u64,
}

#[derive(Default)]
struct Inner {
    /// 本机准备好给对方拉取的数据（前端 `buildBundle()` 的原文）。
    bundle: Option<Bundle>,
    /// 收到还没被前端取走的包。
    inbox: Vec<InboxItem>,
    peers: HashMap<String, Peer>,
    /// 观看统计互同步时学到的对端设备名（设备 id → 名字）。
    devices: HashMap<String, String>,
}

pub struct LanSync {
    device: DeviceInfo,
    /// 显示给对端的设备名：默认取 `device.name`，用户改名后以这里为准。
    name: Mutex<String>,
    /// 本机观看统计用的设备 id（前端 localStorage 的 `dev-...`），统计互同步时随响应告诉对端。
    stats_device: Mutex<String>,
    inner: Mutex<Inner>,
    running: AtomicBool,
    active: AtomicUsize,
    error: Mutex<Option<String>>,
    threads: Mutex<Vec<thread::JoinHandle<()>>>,
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0)
}

/// 每次启动生成一个新令牌。它只解决「谁可以读同步包」：令牌随 UDP 广播发给
/// 局域网里的应用，网页拿不到广播，也读不到被 CORS 拦住的响应。
fn new_token() -> String {
    let mut hasher = DefaultHasher::new();
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0)
        .hash(&mut hasher);
    std::process::id().hash(&mut hasher);
    let first = hasher.finish();
    first.rotate_left(23).hash(&mut hasher);
    format!("{first:016x}{:016x}", hasher.finish())
}

impl LanSync {
    /// `name` 是显示给对端看的设备名（Windows 取计算机名，安卓取机型）。
    pub fn new(name: String, platform: String) -> Self {
        // 设备 id 只用来区分「谁在广播」：自己发的 hello 会从自己的 socket 里回来，
        // 靠它过滤。随机生成即可，进程重启换一个新 id 不影响使用。
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0);
        let id = format!("{:x}{:x}", nanos, std::process::id());
        Self {
            name: Mutex::new(name.clone()),
            device: DeviceInfo {
                id,
                name,
                app: APP_NAME.to_string(),
                platform,
                version: env!("CARGO_PKG_VERSION").to_string(),
                port: HTTP_PORT,
                protocol: SYNC_PROTOCOL,
                token: new_token(),
            },
            stats_device: Mutex::new(String::new()),
            inner: Mutex::new(Inner::default()),
            running: AtomicBool::new(false),
            active: AtomicUsize::new(0),
            error: Mutex::new(None),
            threads: Mutex::new(Vec::new()),
        }
    }

    /// 当前对外展示的设备名字：用户改过就用改过的。
    pub fn display_name(&self) -> String {
        match self.name.lock() {
            Ok(value) => value.clone(),
            Err(_) => self.device.name.clone(),
        }
    }

    /// 登记本机统计设备 id：统计互同步的响应里带给对端，方便对端标出设备名。
    pub fn set_stats_device(&self, id: String) {
        if let Ok(mut value) = self.stats_device.lock() {
            *value = id.trim().to_string();
        }
    }

    fn stats_device(&self) -> String {
        self.stats_device
            .lock()
            .map(|value| value.clone())
            .unwrap_or_default()
    }

    /// 对外展示的完整设备信息：名字换成用户设置的那份。
    fn device_info(&self) -> DeviceInfo {
        let mut device = self.device.clone();
        device.name = self.display_name();
        device
    }

    /// 改名：只影响广播、`/info` 与状态，配对令牌与端口不变。
    pub fn set_name(&self, name: String) -> Result<(), String> {
        let text = name.trim().to_string();
        if text.is_empty() {
            return Err("设备名不能为空".to_string());
        }
        if let Ok(mut value) = self.name.lock() {
            *value = text.chars().take(24).collect();
        }
        Ok(())
    }

    pub fn is_running(&self) -> bool {
        self.running.load(Ordering::SeqCst)
    }

    /// 启动 HTTP 服务与 UDP 发现。重复调用是安全的（已在跑就直接返回）。
    pub fn start(self: &Arc<Self>) -> Result<(), String> {
        if self.running.load(Ordering::SeqCst) {
            return Ok(());
        }
        let listener = TcpListener::bind(("0.0.0.0", HTTP_PORT))
            .map_err(|error| port_error(&error, HTTP_PORT, "局域网同步服务"))?;
        let udp = UdpSocket::bind(("0.0.0.0", UDP_PORT))
            .map_err(|error| port_error(&error, UDP_PORT, "局域网发现服务"))?;
        // 广播和接收共用一个 socket：自己的 hello 也会回到自己手里，
        // `on_datagram` 会按设备 id 丢掉，不用另开一个发送 socket。
        let _ = udp.set_broadcast(true);
        let _ = udp.set_read_timeout(Some(Duration::from_millis(150)));
        // 非阻塞失败会让 accept() 永久占住线程，stop() 的 join 再也无法返回。
        listener
            .set_nonblocking(true)
            .map_err(|error| format!("设置局域网监听非阻塞失败: {error}"))?;

        self.running.store(true, Ordering::SeqCst);
        *self.error.lock().unwrap() = None;

        let http_sync = self.clone();
        let udp_sync = self.clone();
        let handles = vec![
            thread::spawn(move || http_sync.serve(listener)),
            thread::spawn(move || udp_sync.discover(udp)),
        ];
        *self.threads.lock().unwrap() = handles;
        Ok(())
    }

    /// 停止服务并等待两个线程退出，监听端口随即释放，可立即再次启动。
    pub fn stop(&self) {
        self.running.store(false, Ordering::SeqCst);
        for handle in self.threads.lock().unwrap().drain(..) {
            let _ = handle.join();
        }
        *self.inner.lock().unwrap() = Inner::default();
    }

    pub fn status(&self) -> Status {
        Status {
            running: self.is_running(),
            device: self.device_info(),
            http_port: HTTP_PORT,
            udp_port: UDP_PORT,
            addresses: local_addresses(),
            published_at: self.inner.lock().unwrap().bundle.as_ref().map(|item| item.updated_at),
            error: self.error.lock().unwrap().clone(),
        }
    }

    /// 前端把最新的同步包交过来，别的设备来拉时拿到的就是它。
    pub fn publish(&self, content: String) -> Result<usize, String> {
        if content.len() > MAX_BODY {
            return Err("同步包太大，已拒绝发布".to_string());
        }
        if serde_json::from_str::<Value>(&content).is_err() {
            return Err("同步包不是合法 JSON".to_string());
        }
        let bytes = content.len();
        self.inner.lock().unwrap().bundle = Some(Bundle {
            content,
            updated_at: now_secs(),
        });
        Ok(bytes)
    }

    /// 取走尚未处理的包（取走即清空，避免前端每轮轮询都重复弹窗）。
    pub fn take_inbox(&self) -> Vec<InboxItem> {
        std::mem::take(&mut self.inner.lock().unwrap().inbox)
    }

    /// 尚未取走的包：只读一份给轮询判断，避免页面离开时丢掉收到的配置。
    pub fn peek_inbox(&self) -> Vec<InboxItem> {
        self.inner.lock().unwrap().inbox.clone()
    }

    /// 取走最早的一条，保留后面排队收到的包（前一条确认或自动合并后再处理）。
    pub fn take_inbox_head(&self) -> Vec<InboxItem> {
        let mut inner = self.inner.lock().unwrap();
        if inner.inbox.is_empty() {
            Vec::new()
        } else {
            vec![inner.inbox.remove(0)]
        }
    }

    /// 同步页轮询快照。
    pub fn snapshot(&self) -> Snapshot {
        let devices = self.inner.lock().unwrap().devices.clone();
        Snapshot {
            status: self.status(),
            peers: self.peers(),
            inbox: self.peek_inbox(),
            devices,
        }
    }

    pub fn peers(&self) -> Vec<Peer> {
        let mut inner = self.inner.lock().unwrap();
        let now = now_secs();
        inner
            .peers
            .retain(|_, peer| now.saturating_sub(peer.last_seen) <= PEER_TTL.as_secs());
        let mut list: Vec<Peer> = inner.peers.values().cloned().collect();
        list.sort_by(|a, b| a.name.cmp(&b.name));
        list
    }

    // ------------------------------------------------------------ HTTP 服务

    fn serve(self: Arc<Self>, listener: TcpListener) {
        while self.is_running() {
            match listener.accept() {
                Ok((mut stream, _)) => {
                    if self.active.load(Ordering::Relaxed) >= MAX_CONNECTIONS {
                        let _ = stream.write_all(
                            b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                        );
                        continue;
                    }
                    self.active.fetch_add(1, Ordering::Relaxed);
                    let sync = self.clone();
                    thread::spawn(move || {
                        sync.handle(stream);
                        sync.active.fetch_sub(1, Ordering::Relaxed);
                    });
                }
                Err(ref error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(120));
                }
                Err(_) => thread::sleep(Duration::from_millis(200)),
            }
        }
    }

    fn handle(&self, mut stream: TcpStream) {
        let _ = stream.set_read_timeout(Some(Duration::from_secs(6)));
        let _ = stream.set_write_timeout(Some(Duration::from_secs(6)));
        let Some(request) = read_request(&mut stream) else {
            return;
        };
        let origin = request.origin.as_deref();
        // 跨域预检：只对白名单来源回允许，其它来源的浏览器请求到此为止。
        if request.method == "OPTIONS" {
            respond(&mut stream, 204, "No Content", "", origin);
            return;
        }
        match (request.method.as_str(), request.path.as_str()) {
            // 浏览器里直接打开 http://<ip>:23244 也能看到服务在跑，方便排查。
            ("GET", "/") => respond(
                &mut stream,
                200,
                "OK",
                &json!({
                    "status": true,
                    "message": "starveil lan sync is running",
                    "app": APP_NAME,
                    "version": env!("CARGO_PKG_VERSION"),
                    "platform": self.device.platform,
                    "protocol": SYNC_PROTOCOL,
                })
                .to_string(),
                origin,
            ),
            ("GET", "/info") => respond(
                &mut stream,
                200,
                "OK",
                &device_json(&self.device_info()),
                origin,
            ),
            ("GET", "/sync/bundle") => {
                if !self.token_matches(request.token.as_deref()) {
                    respond(&mut stream, 401, "Unauthorized", &unauthorized(), origin);
                    return;
                }
                if !protocol_matches(request.protocol.as_deref()) {
                    respond(&mut stream, 426, "Upgrade Required", &protocol_mismatch(), origin);
                    return;
                }
                let bundle = self.inner.lock().unwrap().bundle.as_ref().map(|item| item.content.clone());
                match bundle {
                    Some(content) => respond_gzip(&mut stream, 200, "OK", &content, origin),
                    None => respond(
                        &mut stream,
                        409,
                        "Conflict",
                        &json!({
                            "status": false,
                            "message": "对方还没有准备好数据，请让对方停留在「数据同步」页面",
                        })
                        .to_string(),
                        origin,
                    ),
                }
            }
            ("POST", "/sync/bundle") => {
                if !self.token_matches(request.token.as_deref()) {
                    respond(&mut stream, 401, "Unauthorized", &unauthorized(), origin);
                    return;
                }
                if !protocol_matches(request.protocol.as_deref()) {
                    respond(&mut stream, 426, "Upgrade Required", &protocol_mismatch(), origin);
                    return;
                }
                let size = request.body.len();
                let body = match request_body(&request) {
                    Ok(body) => body,
                    Err(message) => {
                        respond(
                            &mut stream,
                            400,
                            "Bad Request",
                            &json!({ "status": false, "message": message }).to_string(),
                            origin,
                        );
                        return;
                    }
                };
                let text = match String::from_utf8(body) {
                    Ok(text) => text,
                    Err(_) => {
                        respond(
                            &mut stream,
                            400,
                            "Bad Request",
                            r#"{"status":false,"message":"同步包不是 UTF-8 文本"}"#,
                            origin,
                        );
                        return;
                    }
                };
                if serde_json::from_str::<Value>(&text).is_err() {
                    respond(
                        &mut stream,
                        400,
                        "Bad Request",
                        r#"{"status":false,"message":"同步包不是合法 JSON"}"#,
                        origin,
                    );
                    return;
                }
                let from = peer_name(&stream);
                let mut inner = self.inner.lock().unwrap();
                inner.inbox.push(InboxItem {
                    from,
                    address: peer_address(&stream),
                    received_at: now_secs(),
                    bytes: size,
                    payload: text,
                });
                // 只留最近 8 份，正常用不到这么多，纯粹防止对端狂发把内存吃满。
                let extra = inner.inbox.len().saturating_sub(8);
                if extra > 0 {
                    inner.inbox.drain(0..extra);
                }
                drop(inner);
                respond(
                    &mut stream,
                    200,
                    "OK",
                    &json!({ "status": true, "bytes": size }).to_string(),
                    origin,
                );
            }
            ("POST", "/sync/stats") => {
                if !self.token_matches(request.token.as_deref()) {
                    respond(&mut stream, 401, "Unauthorized", &unauthorized(), origin);
                    return;
                }
                if !protocol_matches(request.protocol.as_deref()) {
                    respond(&mut stream, 426, "Upgrade Required", &protocol_mismatch(), origin);
                    return;
                }
                let body = match request_body(&request) {
                    Ok(body) => body,
                    Err(message) => {
                        respond(
                            &mut stream,
                            400,
                            "Bad Request",
                            &json!({ "status": false, "message": message }).to_string(),
                            origin,
                        );
                        return;
                    }
                };
                let value: Value = match serde_json::from_slice(&body) {
                    Ok(value) => value,
                    Err(_) => {
                        respond(
                            &mut stream,
                            400,
                            "Bad Request",
                            r#"{"status":false,"message":"统计同步内容不是合法 JSON"}"#,
                            origin,
                        );
                        return;
                    }
                };
                let Some(stats) = value
                    .get("stats")
                    .filter(|stats| stats.get("rooms").is_some_and(Value::is_object))
                else {
                    respond(
                        &mut stream,
                        400,
                        "Bad Request",
                        r#"{"status":false,"message":"没有收到观看统计"}"#,
                        origin,
                    );
                    return;
                };
                let remote_id = value["deviceId"].as_str().unwrap_or("").trim().to_string();
                let remote_name = value["deviceName"].as_str().unwrap_or("").trim().to_string();
                let local_stats_id = self.stats_device();
                let (merged, rooms) = match crate::stats::merge_incoming(stats) {
                    Ok(result) => result,
                    Err(error) => {
                        respond(
                            &mut stream,
                            500,
                            "Internal Server Error",
                            &json!({ "status": false, "message": error }).to_string(),
                            origin,
                        );
                        return;
                    }
                };
                if !remote_id.is_empty() && !remote_name.is_empty() && remote_id != local_stats_id {
                    self.inner.lock().unwrap().devices.insert(remote_id, remote_name);
                }
                let body = json!({
                    "status": true,
                    "rooms": rooms,
                    "stats": merged,
                    "deviceId": local_stats_id,
                    "deviceName": self.display_name(),
                })
                .to_string();
                respond_gzip(&mut stream, 200, "OK", &body, origin);
            }
            _ => respond(
                &mut stream,
                404,
                "Not Found",
                r#"{"status":false,"message":"没有这个接口"}"#,
                origin,
            ),
        }
    }

    /// 交换同步包要求带上广播里发出去的令牌。
    fn token_matches(&self, token: Option<&str>) -> bool {
        token.is_some_and(|value| value == self.device.token)
    }

    // ------------------------------------------------------------ UDP 发现

    fn discover(self: Arc<Self>, socket: UdpSocket) {
        // 起来先喊一嗓子，别等第一个 3 秒周期。
        self.announce(&socket);
        let mut last_announce = Instant::now();
        let mut buffer = [0u8; 4096];
        while self.is_running() {
            if last_announce.elapsed() >= ANNOUNCE_INTERVAL {
                self.announce(&socket);
                last_announce = Instant::now();
            }
            match socket.recv_from(&mut buffer) {
                Ok((len, from)) => self.on_datagram(&socket, &buffer[..len], from),
                Err(ref error)
                    if matches!(
                        error.kind(),
                        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                    ) => {}
                // 其它错误（网卡切换、接口没了）等一下再来，别把线程打死。
                Err(_) => thread::sleep(Duration::from_millis(300)),
            }
        }
    }

    fn announce(&self, socket: &UdpSocket) {
        let payload = json!({
            "id": self.device.id,
            "type": "hello",
            "name": self.display_name(),
            "platform": self.device.platform,
            "version": self.device.version,
            "protocol": SYNC_PROTOCOL,
            "token": self.device.token,
        })
        .to_string();
        let target = SocketAddr::from(([255, 255, 255, 255], UDP_PORT));
        let _ = socket.send_to(payload.as_bytes(), target);
    }

    fn on_datagram(&self, socket: &UdpSocket, data: &[u8], from: SocketAddr) {
        let Ok(value) = serde_json::from_slice::<Value>(data) else {
            return;
        };
        let id = value["id"].as_str().unwrap_or("").to_string();
        // 空 id 或者自己的回声都直接丢：不做这个判断，自己的广播会让自己
        // 无限「发现」自己，并在列表里堆出一条本机设备。
        if id.is_empty() || id == self.device.id {
            return;
        }
        let kind = value["type"].as_str().unwrap_or("");
        if kind == "hello" {
            // 有人在找伴，把自己的信息回给它（单播回去，不用再广播一次）。
            let reply = device_json(&self.device_info());
            let _ = socket.send_to(reply.as_bytes(), from);
            return;
        }
        // 其余消息都当成对端的信息：地址以数据包来源为准——能收到就说明这条路通。
        let address = from.ip().to_string();
        let port = value["port"]
            .as_u64()
            .map(|value| value as u16)
            .filter(|port| *port > 0)
            .unwrap_or(HTTP_PORT);
        let peer = Peer {
            id: id.clone(),
            name: value["name"].as_str().unwrap_or("未知设备").to_string(),
            platform: value["platform"].as_str().unwrap_or(kind).to_string(),
            address,
            port,
            version: value["version"].as_str().unwrap_or("").to_string(),
            protocol: protocol_of(&value),
            token: value["token"].as_str().unwrap_or("").to_string(),
            last_seen: now_secs(),
        };
        self.inner.lock().unwrap().peers.insert(id, peer);
    }
}

/// 对端声明的同步协议版本；缺省或非法时为 0，不匹配任何协议。
fn protocol_of(value: &Value) -> u32 {
    value["protocol"]
        .as_u64()
        .map(|value| value as u32)
        .filter(|value| *value > 0)
        .unwrap_or(0)
}

/// 请求头里的协议版本必须与本机一致。
fn protocol_matches(header: Option<&str>) -> bool {
    header.and_then(|text| text.trim().parse::<u32>().ok()) == Some(SYNC_PROTOCOL)
}

fn protocol_mismatch() -> String {
    format!(
        r#"{{"status":false,"message":"两端的同步协议不一致（本机 {SYNC_PROTOCOL}），请把两台设备升级到同一版本"}}"#
    )
}

fn device_json(device: &DeviceInfo) -> String {
    json!({
        "id": device.id,
        "type": device.platform,
        "name": device.name,
        "platform": device.platform,
        "app": device.app,
        "version": device.version,
        "port": device.port,
        "protocol": SYNC_PROTOCOL,
        "token": device.token,
    })
    .to_string()
}

/// 把 socket 的对端地址拼成 `ip:port`，写在收到的包里方便前端显示来源。
fn peer_address(stream: &TcpStream) -> String {
    stream
        .peer_addr()
        .map(|addr| format!("{}:{}", addr.ip(), addr.port()))
        .unwrap_or_default()
}

/// 对端 IP（不带端口）。推送方没在包里带名字，就显示它的 IP。
fn peer_name(stream: &TcpStream) -> String {
    stream
        .peer_addr()
        .map(|addr| addr.ip().to_string())
        .unwrap_or_else(|_| "局域网设备".to_string())
}

fn port_error(error: &std::io::Error, port: u16, what: &str) -> String {
    if error.kind() == std::io::ErrorKind::AddrInUse {
        format!("{port} 端口已被占用：请关闭另一个 Starveil 窗口或占用该端口的程序后重试")
    } else {
        format!("{what}启动失败：{error}")
    }
}

/// 本机局域网 IPv4 地址（通过 UDP connect 取默认路由出口 IP）。
fn local_addresses() -> Vec<String> {
    let mut list = Vec::new();
    if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
        if socket.connect("223.5.5.5:80").is_ok() {
            if let Ok(addr) = socket.local_addr() {
                let ip = addr.ip().to_string();
                if ip != "0.0.0.0" {
                    list.push(ip);
                }
            }
        }
    }
    list
}

// ---------------------------------------------------------------- HTTP 解析

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack
        .windows(needle.len())
        .position(|window| window == needle)
}

struct Request {
    method: String,
    path: String,
    body: Vec<u8>,
    /// 浏览器请求的来源，用来决定要不要回 CORS 头。
    origin: Option<String>,
    /// 配对令牌，交换同步包时必须与广播里的一致。
    token: Option<String>,
    /// 对端声明的同步协议版本。
    protocol: Option<String>,
    /// 请求体压缩方式；目前只认 gzip。
    encoding: Option<String>,
}

fn header_value(head: &str, name: &str) -> Option<String> {
    head.lines().skip(1).find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim()
            .eq_ignore_ascii_case(name)
            .then(|| value.trim().to_string())
    })
}

/// 读一个完整的 HTTP 请求：请求行 + 头（按 Content-Length 读包体）。
fn read_request(stream: &mut TcpStream) -> Option<Request> {
    let mut buffer: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 8192];
    let head_end = loop {
        if let Some(position) = find_subsequence(&buffer, b"\r\n\r\n") {
            break position;
        }
        if buffer.len() > 64 * 1024 {
            return None;
        }
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
    };

    let head = String::from_utf8_lossy(&buffer[..head_end]).to_string();
    let content_length = head
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.trim().eq_ignore_ascii_case("content-length") {
                value.trim().parse::<usize>().ok()
            } else {
                None
            }
        })
        .unwrap_or(0);
    if content_length > MAX_BODY {
        // 明确回 413：直接断连接的话，推送方只会看到「连接被关闭」。
        let _ = stream.write_all(
            b"HTTP/1.1 413 Payload Too Large\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
        return None;
    }

    let mut body = buffer[head_end + 4..].to_vec();
    while body.len() < content_length {
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..read]);
    }
    body.truncate(content_length);

    let mut parts = head.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    // 查询串不参与路由（局域网接口没有参数，留着只是为了别被 `?t=1` 打挂）。
    let path = parts
        .next()
        .unwrap_or("/")
        .split('?')
        .next()
        .unwrap_or("/")
        .to_string();
    Some(Request {
        method,
        path,
        body,
        origin: header_value(&head, "origin"),
        token: header_value(&head, "x-starveil-token"),
        protocol: header_value(&head, "x-starveil-protocol"),
        encoding: header_value(&head, "x-starveil-encoding"),
    })
}

fn unauthorized() -> String {
    r#"{"status":false,"message":"缺少配对令牌，请从设备列表里操作"}"#.to_string()
}

/// CORS 头只回给白名单来源。其它来源拿不到这个头，浏览器就拦下响应体。
fn cors_headers(origin: Option<&str>) -> String {
    match origin {
        Some(origin) if ALLOWED_ORIGINS.contains(&origin) => format!(
            "Access-Control-Allow-Origin: {origin}\r\n\
             Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n\
             Access-Control-Allow-Headers: content-type, x-starveil-token, x-starveil-protocol, x-starveil-encoding\r\n\
             Access-Control-Max-Age: 600\r\n\
             Vary: Origin\r\n"
        ),
        _ => String::new(),
    }
}

/// 请求体按 `X-Starveil-Encoding` 解压；缺省视为明文。
fn request_body(request: &Request) -> Result<Vec<u8>, String> {
    match request.encoding.as_deref() {
        Some(value) if value.eq_ignore_ascii_case("gzip") => crate::wire::gunzip(&request.body),
        _ => Ok(request.body.clone()),
    }
}

fn respond_bytes(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    body: &[u8],
    gzip: bool,
    origin: Option<&str>,
) {
    let encoding = if gzip { "X-Starveil-Encoding: gzip\r\n" } else { "" };
    let head = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\n{encoding}{}Connection: close\r\n\r\n",
        body.len(),
        cors_headers(origin)
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn respond(stream: &mut TcpStream, code: u16, reason: &str, body: &str, origin: Option<&str>) {
    respond_bytes(stream, code, reason, body.as_bytes(), false, origin);
}

/// 同步包与统计的响应统一 gzip 压缩。
fn respond_gzip(stream: &mut TcpStream, code: u16, reason: &str, body: &str, origin: Option<&str>) {
    match crate::wire::gzip(body.as_bytes()) {
        Ok(bytes) => respond_bytes(stream, code, reason, &bytes, true, origin),
        Err(_) => respond(stream, code, reason, body, origin),
    }
}

// ---------------------------------------------------------------- 客户端

fn build_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .connect_timeout(Duration::from_secs(5))
        // 局域网内网地址不能走系统代理：代理对未知内网目标的回应是 403 或无法解析的页面。
        .no_proxy()
        // 局域网里没有证书这回事，走的是明文 http://<ip>:23244。
        .build()
        .map_err(|error| format!("创建 HTTP 客户端失败：{error}"))
}

/// 读响应状态与文本：gzip 响应按魔数自动解压，错误响应仍是明文 JSON。
fn response_text(response: reqwest::blocking::Response) -> Result<(u16, String), String> {
    let status = response.status().as_u16();
    let bytes = response
        .bytes()
        .map_err(|error| format!("读取响应失败：{error}"))?;
    Ok((status, crate::wire::decode_text(&bytes)?))
}

fn base_url(address: &str, port: u16) -> String {
    let host = address.trim().trim_start_matches("http://").trim_end_matches('/');
    if host.is_empty() {
        return String::new();
    }
    format!("http://{host}:{port}")
}

fn explain(error: reqwest::Error, url: &str) -> String {
    if error.is_timeout() {
        return format!("{url} 超时：确认两台设备在同一 Wi-Fi，且对方没有锁屏退出");
    }
    if error.is_connect() {
        return format!("连不上 {url}：对方可能已经离开「数据同步」页面，或端口被系统防火墙拦了");
    }
    format!("请求 {url} 失败：{error}")
}

/// 拉取对端准备好的同步包（原文 JSON 文本）。
pub fn pull(address: &str, port: u16, token: &str) -> Result<String, String> {
    let base = base_url(address, port);
    if base.is_empty() {
        return Err("地址不能为空".to_string());
    }
    let url = format!("{base}/sync/bundle");
    let client = build_client()?;
    let response = client
        .get(&url)
        .header("X-Starveil-Token", token)
        .header("X-Starveil-Protocol", SYNC_PROTOCOL.to_string())
        .send()
        .map_err(|error| explain(error, &url))?;
    let (status, text) = response_text(response)?;
    if status == 409 {
        return Err("对方还没有准备好数据，请让对方停留在「数据同步」页面".to_string());
    }
    if status == 401 {
        return Err("对方不认这个配对令牌：请重新搜索设备后再试".to_string());
    }
    if status == 426 {
        return Err("两端的同步协议不一致，请把两台设备升级到同一版本".to_string());
    }
    if status == 403 {
        return Err("对方拒绝了请求（403）：检查对端是否被代理或防火墙拦截".to_string());
    }
    if !(200..300).contains(&status) {
        return Err(format!("对方返回 {status}：{text}"));
    }
    if serde_json::from_str::<Value>(&text).is_err() {
        return Err("对方返回的内容不是合法的同步包".to_string());
    }
    Ok(text)
}

/// 把本机同步包推给对端（对端收到后由用户确认是否应用）。
pub fn push(address: &str, port: u16, token: &str, content: &str) -> Result<PushResult, String> {
    let base = base_url(address, port);
    if base.is_empty() {
        return Err("地址不能为空".to_string());
    }
    if content.len() > MAX_BODY {
        return Err(format!(
            "同步包 {} 超过上限 {}，已停止发送",
            content.len(),
            MAX_BODY
        ));
    }
    let url = format!("{base}/sync/bundle");
    let client = build_client()?;
    let body = crate::wire::gzip(content.as_bytes())?;
    let response = client
        .post(&url)
        .header("Content-Type", "application/json; charset=utf-8")
        .header("X-Starveil-Encoding", "gzip")
        .header("X-Starveil-Token", token)
        .header("X-Starveil-Protocol", SYNC_PROTOCOL.to_string())
        .body(body.clone())
        .send()
        .map_err(|error| explain(error, &url))?;
    let (status, text) = response_text(response)?;
    if status == 401 {
        return Err("对方不认这个配对令牌：请重新搜索设备后再试".to_string());
    }
    if status == 413 {
        return Err("对方拒收：同步包超过 16MB".to_string());
    }
    if status == 426 {
        return Err("两端的同步协议不一致，请把两台设备升级到同一版本".to_string());
    }
    if status == 403 {
        return Err("对方拒绝了请求（403）：检查对端是否被代理或防火墙拦截".to_string());
    }
    if !(200..300).contains(&status) {
        return Err(format!("对方拒绝了这次发送（{status}）：{text}"));
    }
    Ok(PushResult { bytes: body.len() })
}

/// 把本机统计推给对端互相同步：对端合并后返回它合并后的统计与设备信息，
/// 由调用方再把返回的统计并回本机。
pub fn push_stats(address: &str, port: u16, token: &str, content: &str) -> Result<Value, String> {
    let base = base_url(address, port);
    if base.is_empty() {
        return Err("地址不能为空".to_string());
    }
    if content.len() > MAX_BODY {
        return Err(format!(
            "统计同步内容 {} 超过上限 {}，已停止发送",
            content.len(),
            MAX_BODY
        ));
    }
    let url = format!("{base}/sync/stats");
    let client = build_client()?;
    let body = crate::wire::gzip(content.as_bytes())?;
    let response = client
        .post(&url)
        .header("Content-Type", "application/json; charset=utf-8")
        .header("X-Starveil-Encoding", "gzip")
        .header("X-Starveil-Token", token)
        .header("X-Starveil-Protocol", SYNC_PROTOCOL.to_string())
        .body(body)
        .send()
        .map_err(|error| explain(error, &url))?;
    let (status, text) = response_text(response)?;
    if status == 401 {
        return Err("对方不认这个配对令牌：请重新搜索设备后再试".to_string());
    }
    if status == 404 {
        return Err("对方版本不支持观看统计互同步，请把两台设备升级到同一版本".to_string());
    }
    if status == 413 {
        return Err("对方拒收：统计文件超过 16MB".to_string());
    }
    if status == 426 {
        return Err("两端的同步协议不一致，请把两台设备升级到同一版本".to_string());
    }
    if status == 403 {
        return Err("对方拒绝了请求（403）：检查对端是否被代理或防火墙拦截".to_string());
    }
    if !(200..300).contains(&status) {
        return Err(format!("对方拒绝了这次同步（{status}）：{text}"));
    }
    let value: Value =
        serde_json::from_str(&text).map_err(|_| "对方返回的统计同步结果不是合法 JSON".to_string())?;
    let valid = value
        .get("stats")
        .is_some_and(|stats| stats.get("rooms").is_some_and(Value::is_object));
    if !valid {
        return Err("对方返回的统计同步结果缺少观看统计".to_string());
    }
    Ok(value)
}

/// 手动填地址时先问一句「你是谁」，确认对方真的是 Starveil。
pub fn probe(address: &str, port: u16) -> Result<Peer, String> {
    let base = base_url(address, port);
    if base.is_empty() {
        return Err("地址不能为空".to_string());
    }
    let url = format!("{base}/info");
    let client = build_client()?;
    let response = client.get(&url).send().map_err(|error| explain(error, &url))?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(format!("对方返回 {status}，可能不是 Starveil 的同步服务"));
    }
    let value: Value = response
        .json()
        .map_err(|error| format!("对方信息无法解析：{error}"))?;
    let id = value["id"].as_str().unwrap_or("").to_string();
    if id.is_empty() {
        return Err("对方不是 Starveil 的同步服务（缺少设备标识）".to_string());
    }
    Ok(Peer {
        id,
        name: value["name"].as_str().unwrap_or("未知设备").to_string(),
        platform: value["platform"].as_str().unwrap_or("").to_string(),
        address: address.trim().trim_start_matches("http://").to_string(),
        port,
        version: value["version"].as_str().unwrap_or("").to_string(),
        protocol: protocol_of(&value),
        token: value["token"].as_str().unwrap_or("").to_string(),
        last_seen: now_secs(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 改名：状态与 `/info` 都换成新名字，空名拒绝。
    #[test]
    fn set_name_changes_device_name() {
        let sync = Arc::new(LanSync::new("旧名".to_string(), "windows".to_string()));
        assert_eq!(sync.status().device.name, "旧名");
        sync.set_name("新名".to_string()).expect("改名应成功");
        assert_eq!(sync.status().device.name, "新名");
        assert!(sync.set_name("   ".to_string()).is_err());
        assert_eq!(sync.status().device.name, "新名");
    }

    /// 起一个只服务一次请求的临时监听器，用真实 socket 走完「解析请求 → 路由 → 回包」。
    fn serve_once(sync: &Arc<LanSync>) -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").expect("绑定端口失败");
        let port = listener.local_addr().expect("读取端口失败").port();
        let sync = sync.clone();
        thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                sync.handle(stream);
            }
        });
        port
    }

    fn new_sync() -> Arc<LanSync> {
        Arc::new(LanSync::new("测试机".to_string(), "windows".to_string()))
    }

    #[test]
    fn serves_device_info() {
        let sync = new_sync();
        let port = serve_once(&sync);
        let value: Value = reqwest::blocking::get(format!("http://127.0.0.1:{port}/info"))
            .expect("请求失败")
            .json()
            .expect("解析失败");
        assert_eq!(value["name"], "测试机");
        assert_eq!(value["platform"], "windows");
        assert_eq!(value["port"], HTTP_PORT);
        assert_eq!(value["protocol"], SYNC_PROTOCOL);
        assert!(!value["id"].as_str().unwrap_or("").is_empty());
    }

    /// 协议号只在不兼容时递增；缺失或不一致都拒绝。
    #[test]
    fn rejects_mismatched_protocol() {
        let sync = new_sync();
        let token = sync.device.token.clone();
        sync.publish(r#"{"version":2}"#.to_string()).expect("发布失败");
        for (header, expect) in [(None, 426), (Some("1"), 426), (Some("2"), 200)] {
            let port = serve_once(&sync);
            let mut request = reqwest::blocking::Client::new()
                .get(format!("http://127.0.0.1:{port}/sync/bundle"))
                .header("X-Starveil-Token", &token);
            if let Some(value) = header {
                request = request.header("X-Starveil-Protocol", value);
            }
            assert_eq!(
                request.send().expect("请求失败").status().as_u16(),
                expect,
                "协议 {header:?} 的处理不对"
            );
        }
    }

    #[test]
    fn accepts_and_serves_bundle() {
        let sync = new_sync();
        let token = sync.device.token.clone();
        let port = serve_once(&sync);
        let body = r#"{"version":2,"follow":[{"platform":"bilibili","roomId":"1"}]}"#;
        let response = reqwest::blocking::Client::new()
            .post(format!("http://127.0.0.1:{port}/sync/bundle"))
            .header("X-Starveil-Token", &token)
            .header("X-Starveil-Protocol", SYNC_PROTOCOL.to_string())
            .body(body)
            .send()
            .expect("推送失败");
        assert_eq!(response.status().as_u16(), 200);
        let inbox = sync.take_inbox();
        assert_eq!(inbox.len(), 1);
        assert_eq!(inbox[0].payload, body);
        assert_eq!(inbox[0].bytes, body.len());
        // 取走即清空，下一次轮询不会重复弹窗。
        assert!(sync.take_inbox().is_empty());

        // 本机发布后，对端拉到的应是同一份内容（gzip 响应）。
        sync.publish(body.to_string()).expect("发布失败");
        let port = serve_once(&sync);
        let response = reqwest::blocking::Client::new()
            .get(format!("http://127.0.0.1:{port}/sync/bundle"))
            .header("X-Starveil-Token", &token)
            .header("X-Starveil-Protocol", SYNC_PROTOCOL.to_string())
            .send()
            .expect("拉取失败");
        assert_eq!(
            response.headers().get("x-starveil-encoding").and_then(|value| value.to_str().ok()),
            Some("gzip")
        );
        let text = crate::wire::decode_text(&response.bytes().expect("读取失败")).expect("解压失败");
        assert_eq!(text, body);
    }

    /// gzip 请求体解压后进收件箱；收件箱按先进先出逐条取走。
    #[test]
    fn accepts_gzip_bundle_and_pops_inbox_in_order() {
        let sync = new_sync();
        let token = sync.device.token.clone();
        let bodies = [r#"{"v":3,"s":{"theme":"dark"}}"#, r#"{"v":3,"h":[]}"#];
        for body in bodies {
            let port = serve_once(&sync);
            let compressed = crate::wire::gzip(body.as_bytes()).expect("压缩");
            let response = reqwest::blocking::Client::new()
                .post(format!("http://127.0.0.1:{port}/sync/bundle"))
                .header("X-Starveil-Token", &token)
                .header("X-Starveil-Protocol", SYNC_PROTOCOL.to_string())
                .header("X-Starveil-Encoding", "gzip")
                .body(compressed.clone())
                .send()
                .expect("推送失败");
            assert_eq!(response.status().as_u16(), 200);
            let inbox = sync.peek_inbox();
            assert_eq!(inbox.last().expect("收到包").bytes, compressed.len());
        }
        assert_eq!(sync.peek_inbox().len(), 2);
        let first = sync.take_inbox_head();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].payload, bodies[0]);
        assert_eq!(sync.peek_inbox().len(), 1);
        assert_eq!(sync.peek_inbox()[0].payload, bodies[1]);
    }

    #[test]
    fn bundle_requires_pairing_token() {
        let sync = new_sync();
        sync.publish(r#"{"version":2}"#.to_string()).expect("发布失败");
        for token in [None, Some("wrong")] {
            let port = serve_once(&sync);
            let mut request = reqwest::blocking::Client::new()
                .get(format!("http://127.0.0.1:{port}/sync/bundle"));
            if let Some(token) = token {
                request = request.header("X-Starveil-Token", token);
            }
            let response = request.send().expect("请求失败");
            assert_eq!(response.status().as_u16(), 401, "令牌不对时必须拒绝");
            assert!(!response.text().unwrap().contains("version"));
        }
        // 推送同样要令牌，否则任何人都能往收件箱里塞包。
        let port = serve_once(&sync);
        let response = reqwest::blocking::Client::new()
            .post(format!("http://127.0.0.1:{port}/sync/bundle"))
            .body(r#"{"version":2}"#)
            .send()
            .expect("推送失败");
        assert_eq!(response.status().as_u16(), 401);
        assert!(sync.take_inbox().is_empty());
    }

    #[test]
    fn cors_only_for_known_origins() {
        let sync = new_sync();
        let token = sync.device.token.clone();
        let port = serve_once(&sync);
        let allowed = reqwest::blocking::Client::new()
            .get(format!("http://127.0.0.1:{port}/info"))
            .header("Origin", "tauri://localhost")
            .send()
            .expect("请求失败");
        assert_eq!(
            allowed
                .headers()
                .get("access-control-allow-origin")
                .and_then(|value| value.to_str().ok()),
            Some("tauri://localhost")
        );
        let port = serve_once(&sync);
        let denied = reqwest::blocking::Client::new()
            .get(format!("http://127.0.0.1:{port}/sync/bundle"))
            .header("Origin", "https://evil.example")
            .header("X-Starveil-Token", &token)
            .send()
            .expect("请求失败");
        assert!(
            denied.headers().get("access-control-allow-origin").is_none(),
            "白名单之外的来源不回 CORS 头"
        );
    }

    #[test]
    fn rejects_broken_payload() {
        let sync = new_sync();
        let token = sync.device.token.clone();
        let port = serve_once(&sync);
        let response = reqwest::blocking::Client::new()
            .post(format!("http://127.0.0.1:{port}/sync/bundle"))
            .header("X-Starveil-Token", &token)
            .header("X-Starveil-Protocol", SYNC_PROTOCOL.to_string())
            .body("not json")
            .send()
            .expect("推送失败");
        assert_eq!(response.status().as_u16(), 400);
        assert!(sync.take_inbox().is_empty());
        assert!(sync.publish("{oops".to_string()).is_err());
    }

    #[test]
    fn reports_not_ready_when_bundle_missing() {
        let sync = new_sync();
        let token = sync.device.token.clone();
        let port = serve_once(&sync);
        let response = reqwest::blocking::Client::new()
            .get(format!("http://127.0.0.1:{port}/sync/bundle"))
            .header("X-Starveil-Token", &token)
            .header("X-Starveil-Protocol", SYNC_PROTOCOL.to_string())
            .send()
            .expect("请求失败");
        assert_eq!(response.status().as_u16(), 409);
        assert!(response.text().unwrap().contains("还没有准备好"));
    }

    #[test]
    fn hello_gets_answered_with_device_info() {
        let sync = new_sync();
        let ours = UdpSocket::bind("127.0.0.1:0").expect("绑定失败");
        let theirs = UdpSocket::bind("127.0.0.1:0").expect("绑定失败");
        theirs
            .set_read_timeout(Some(Duration::from_secs(2)))
            .expect("设置超时失败");

        let hello = json!({ "id": "peer-1", "type": "hello" }).to_string();
        theirs
            .send_to(hello.as_bytes(), ours.local_addr().unwrap())
            .expect("发送失败");
        let mut buffer = [0u8; 1024];
        let (len, from) = ours.recv_from(&mut buffer).expect("接收失败");
        sync.on_datagram(&ours, &buffer[..len], from);

        let (len, _) = theirs.recv_from(&mut buffer).expect("没收到回复");
        let reply: Value = serde_json::from_slice(&buffer[..len]).expect("回复不是 JSON");
        assert_eq!(reply["name"], "测试机");
        assert_eq!(reply["port"], HTTP_PORT);

        // 收到对端信息后要进列表；自己的广播则必须被丢掉。
        let info = json!({
            "id": "peer-1",
            "type": "windows",
            "name": "客厅电脑",
            "platform": "windows",
            "version": "0.6.2",
            "port": HTTP_PORT,
        })
        .to_string();
        let from: SocketAddr = format!("127.0.0.1:{}", theirs.local_addr().unwrap().port())
            .parse()
            .unwrap();
        sync.on_datagram(&ours, info.as_bytes(), from);
        let peers = sync.peers();
        assert_eq!(peers.len(), 1);
        assert_eq!(peers[0].name, "客厅电脑");
        assert_eq!(peers[0].port, HTTP_PORT);

        let own = json!({ "id": sync.device.id, "type": "hello" }).to_string();
        sync.on_datagram(&ours, own.as_bytes(), from);
        assert_eq!(sync.peers().len(), 1);
    }

    #[test]
    fn request_with_query_string_still_routes() {
        let sync = new_sync();
        let port = serve_once(&sync);
        let response =
            reqwest::blocking::get(format!("http://127.0.0.1:{port}/info?t=1")).expect("请求失败");
        assert_eq!(response.status().as_u16(), 200);
    }

    #[test]
    fn stats_endpoint_checks_token_protocol_and_payload() {
        let sync = new_sync();
        let token = sync.device.token.clone();
        for (token_header, protocol_header, body, expect) in [
            (None, Some("2"), r#"{"stats":{"rooms":{}}}"#, 401),
            (Some("wrong"), Some("2"), r#"{"stats":{"rooms":{}}}"#, 401),
            (Some(token.as_str()), Some("1"), r#"{"stats":{"rooms":{}}}"#, 426),
            (Some(token.as_str()), Some("2"), "not json", 400),
            (Some(token.as_str()), Some("2"), r#"{"stats":{}}"#, 400),
        ] {
            let port = serve_once(&sync);
            let mut request = reqwest::blocking::Client::new()
                .post(format!("http://127.0.0.1:{port}/sync/stats"))
                .body(body);
            if let Some(token_header) = token_header {
                request = request.header("X-Starveil-Token", token_header);
            }
            if let Some(protocol_header) = protocol_header {
                request = request.header("X-Starveil-Protocol", protocol_header);
            }
            assert_eq!(
                request.send().expect("请求失败").status().as_u16(),
                expect
            );
        }
        // 没有成功合并时不会登记设备名。
        assert!(sync.snapshot().devices.is_empty());
    }
}
