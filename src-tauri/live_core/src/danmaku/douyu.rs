use super::*;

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

pub(super) fn run_douyu(extra: &RoomExtra, tx: &Sender<DanmakuMessage>, status: &StatusSink, stop: &AtomicBool) {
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
    while !stop.load(Ordering::Relaxed) {
        // 第一顺位：8601 明文 STT。
        match douyu_plain_connect(DOUYU_HOST, DOUYU_PLAIN_PORT) {
            Ok(socket) => {
                backoff = RECONNECT_MIN;
                failures = 0;
                status.connected("斗鱼弹幕已连接");
                douyu_plain_session(socket, &rid, tx, stop);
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
                            douyu_ws_session(socket, &rid, tx, stop);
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
    tx: &Sender<DanmakuMessage>,
    stop: &AtomicBool,
) {
    use std::io::{Read, Write};

    let _ = socket.write_all(&douyu_packet(&format!("type@=loginreq/roomid@={rid}/")));
    let _ = socket.write_all(&douyu_packet(&format!("type@=joingroup/rid@={rid}/gid@=-9999/")));

    let mut buffer: Vec<u8> = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut last_heartbeat = std::time::Instant::now();
    let mut session = DouyuSession::new(rid);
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
    let mut session = DouyuSession::new(rid);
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

/// 斗鱼消息解析的会话状态：当前房间号与播报序号。
struct DouyuSession<'a> {
    rid: &'a str,
    seq: u64,
}

impl<'a> DouyuSession<'a> {
    fn new(rid: &'a str) -> Self {
        Self { rid, seq: 0 }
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
                        guard: None,
                        emoticons: None,
                        stats: None,
                    });
                }
            }
            "dgb" => douyu_room_gift(self, text, tx),
            "dfobc" => douyu_diamond(self, text, tx, "开通"),
            "dfrbc" => douyu_diamond(self, text, tx, "续费"),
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

/// 房间礼物 `dgb`：只处理飞机 / 火箭 / 超级火箭，其他礼物不解析。
fn douyu_room_gift(session: &mut DouyuSession<'_>, text: &str, tx: &Sender<DanmakuMessage>) {
    if !douyu_in_room(text, session.rid) {
        return;
    }
    let name = stt_value(text, "gfn");
    let gfid = stt_value(text, "gfid");
    let Some((gift, unit)) = douyu_classic_gift(name.as_deref(), gfid.as_deref()) else {
        return;
    };
    let sender = stt_value(text, "nn").unwrap_or_default();
    if sender.is_empty() {
        return;
    }
    let count = stt_num(text, "gfcnt").unwrap_or(1).max(1);
    let icon = stt_value(text, "ic");
    douyu_announce(
        session,
        tx,
        sender,
        icon.as_deref(),
        format!("送出{gift}×{count}"),
        unit * count,
    );
}

/// 钻粉开通（`dfobc`）/ 续费（`dfrbc`）：`mn` 是购买月数。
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
    let months = stt_num(text, "mn").unwrap_or(1).max(1);
    let _ = tx.send(DanmakuMessage {
        user: sender,
        text: format!("{action}了钻粉"),
        color: None,
        system: false,
        position: 0,
        sc: None,
        guard: Some(GuardNotice {
            role: "钻粉".to_string(),
            action: action.to_string(),
            duration: guard_duration(months, None),
        }),
        emoticons: None,
        stats: None,
    });
}

/// 经典大礼物的名称与单价（元）：名称优先，覆盖同名变体和背包礼物；没有名称时退回经典 `gfid`。
fn douyu_classic_gift(name: Option<&str>, gfid: Option<&str>) -> Option<(&'static str, u64)> {
    match name.map(str::trim) {
        Some("飞机") => return Some(("飞机", 100)),
        Some("火箭") => return Some(("火箭", 500)),
        Some("超级火箭") => return Some(("超级火箭", 2000)),
        Some(_) => return None,
        None => {}
    }
    match gfid.map(str::trim) {
        Some("20003") => Some(("飞机", 100)),
        Some("20004") => Some(("火箭", 500)),
        Some("20005") => Some(("超级火箭", 2000)),
        _ => None,
    }
}

/// 斗鱼礼物播报的停留时长（秒）：到期从 SC 列表归档。
const DOUYU_GIFT_SECONDS: u64 = 60;

/// 斗鱼飞机 / 火箭 / 超级火箭生成一条与 B 站 SC 相同的消息：聊天区胶囊行、SC 页签与浮动层共用一套渲染。
fn douyu_announce(
    session: &mut DouyuSession<'_>,
    tx: &Sender<DanmakuMessage>,
    user: String,
    icon: Option<&str>,
    text: String,
    price: u64,
) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    session.seq += 1;
    let _ = tx.send(DanmakuMessage {
        user,
        text,
        color: None,
        system: false,
        position: 0,
        sc: Some(SuperChatMessage {
            id: format!("douyu-{now}-{}", session.seq),
            price,
            avatar: douyu_avatar(icon),
            background_color: String::new(),
            background_bottom_color: String::new(),
            start_time: now,
            end_time: now + DOUYU_GIFT_SECONDS,
            kind: Some("gift".to_string()),
        }),
        guard: None,
        emoticons: None,
        stats: None,
    });
}

/// 斗鱼头像路径 `avatar_v3/...` 拼成完整地址；其他格式不拼，前端回退文字头像。
fn douyu_avatar(icon: Option<&str>) -> String {
    match icon.map(str::trim).filter(|icon| icon.starts_with("avatar_v3/")) {
        Some(icon) => format!("https://apic.douyucdn.cn/upload/{icon}_big.jpg"),
        None => String::new(),
    }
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
        // 房间礼物 dgb：数量乘以单价，正文写礼物与数量。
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
        assert_eq!(messages[0].text, "送出火箭×2");
        let sc = messages[0].sc.as_ref().expect("礼物播报应走 SC 字段");
        assert_eq!(sc.price, 1000);
        assert!(sc.id.starts_with("douyu-"));
        assert_eq!(sc.end_time - sc.start_time, 60);
        assert_eq!(sc.avatar, "");
        assert_eq!(sc.kind.as_deref(), Some("gift"));
    }

    #[test]
    fn 斗鱼礼物缺少名称时按编号识别() {
        let (tx, rx) = channel();
        let mut session = DouyuSession::new("36252");
        session.handle(
            &douyu_packet("type@=dgb/rid@=36252/nn@=甲/gfid@=20005/gfcnt@=1/"),
            &tx,
        );
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].text, "送出超级火箭×1");
        assert_eq!(messages[0].sc.as_ref().map(|sc| sc.price), Some(2000));
    }

    #[test]
    fn 斗鱼其他类型礼物不解析() {
        let (tx, rx) = channel();
        let mut session = DouyuSession::new("36252");
        for body in [
            "type@=dgb/rid@=36252/nn@=甲/gfid@=23583/gfn@=乾坤一掷/gfcnt@=1/",
            "type@=dgb/rid@=36252/nn@=乙/gfid@=0/gfn@=乾坤一掷/gfcnt@=2/",
            "type@=dgb/rid@=36252/nn@=丙/gfid@=24678/gfn@=钻粉飞机/gfcnt@=1/",
        ] {
            session.handle(&douyu_packet(body), &tx);
        }
        assert_eq!(rx.try_iter().count(), 0);
    }

    #[test]
    fn 斗鱼钻粉开通续费播报() {
        let (tx, rx) = channel();
        let mut session = DouyuSession::new("11073934");
        session.handle(
            &douyu_packet("type@=dfobc/uid@=1/rid@=11073934/nick@=甲/mn@=1/cdays@=1/price@=15800/dfgm@=1/"),
            &tx,
        );
        session.handle(
            &douyu_packet("type@=dfrbc/uid@=2/rid@=11073934/nick@=乙/mn@=12/cdays@=24/price@=189600/dfgm@=2/"),
            &tx,
        );
        session.handle(
            &douyu_packet("type@=dfobc/uid@=3/rid@=9999/nick@=丙/mn@=1/price@=15800/dfgm@=1/"),
            &tx,
        );
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].user, "甲");
        assert_eq!(messages[0].text, "开通了钻粉");
        assert!(messages[0].sc.is_none());
        let guard = messages[0].guard.as_ref().expect("钻粉应走 guard 字段");
        assert_eq!(guard.role, "钻粉");
        assert_eq!(guard.action, "开通");
        assert_eq!(guard.duration, "1 个月");
        assert_eq!(messages[1].user, "乙");
        assert_eq!(messages[1].text, "续费了钻粉");
        let guard = messages[1].guard.as_ref().expect("续费应走 guard 字段");
        assert_eq!(guard.action, "续费");
        assert_eq!(guard.duration, "1 年");
    }

    #[test]
    fn 斗鱼礼物带斗鱼头像时拼出头像地址() {
        let (tx, rx) = channel();
        let mut session = DouyuSession::new("36252");
        session.handle(
            &douyu_packet("type@=dgb/rid@=36252/nn@=甲/gfid@=20004/gfn@=火箭/ic@=avatar_v3@S202110@S2fb8/gfcnt@=1/"),
            &tx,
        );
        session.handle(
            &douyu_packet("type@=dgb/rid@=36252/nn@=乙/gfid@=20003/gfn@=飞机/ic@=12345/gfcnt@=1/"),
            &tx,
        );
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 2);
        assert_eq!(
            messages[0].sc.as_ref().map(|sc| sc.avatar.as_str()),
            Some("https://apic.douyucdn.cn/upload/avatar_v3/202110/2fb8_big.jpg")
        );
        assert_eq!(messages[1].sc.as_ref().map(|sc| sc.avatar.as_str()), Some(""));
    }
}

/// 斗鱼 STT：`key@=value` 用 `/` 分隔，`@S` 还原成 `/`、`@A` 还原成 `@`。
fn stt_value(text: &str, key: &str) -> Option<String> {
    for field in text.split('/') {
        let Some(value) = field.strip_prefix(key).and_then(|rest| rest.strip_prefix("@=")) else {
            continue;
        };
        if value.contains("@S") || value.contains("@A") {
            return Some(value.replace("@S", "/").replace("@A", "@"));
        }
        return Some(value.to_string());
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
