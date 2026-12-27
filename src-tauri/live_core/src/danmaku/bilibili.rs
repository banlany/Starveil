use super::*;
use tungstenite::client::IntoClientRequest;

// ---------------------------------------------------------------- 哔哩哔哩

pub(super) fn run_bilibili(extra: &RoomExtra, tx: &Sender<DanmakuMessage>, status: &StatusSink, stop: &AtomicBool) {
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
    let user_info = data.get("user_info");
    let uinfo = data.get("uinfo").and_then(|v| v.get("base"));
    // 匿名 SC（`is_mystery`）没有 user_info，名字与头像退到 uinfo。
    let user = user_info
        .and_then(|v| v.get("uname"))
        .or_else(|| uinfo.and_then(|v| v.get("name")))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let avatar = user_info
        .and_then(|v| v.get("face"))
        .or_else(|| uinfo.and_then(|v| v.get("face")))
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
            kind: None,
        }),
        guard: None,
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
        if cmd == "USER_TOAST_MSG" {
            let Some(data) = value.get("data") else {
                continue;
            };
            if let Some(message) = bilibili_guard(data) {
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
        // info[0][15] 的扩展对象同时供颜色与表情读取，只解析一次。
        let extra = meta.and_then(|arr| arr.get(15)).and_then(bilibili_as_object);
        let meta = meta.map(Vec::as_slice);
        let color = bilibili_extract_color(meta, extra.as_ref());
        let emoticons = bilibili_extract_emoticons(meta, &text, extra.as_ref());

        let _ = tx.send(DanmakuMessage {
            user,
            text,
            color,
            system: false,
            position,
            sc: None,
            guard: None,
            emoticons,
            stats: None,
        });
    }
}

/// 舰长 / 提督 / 总督的开通与续费提示。B 站会同时推 `GUARD_BUY`，只解析带昵称、时长和
/// 续费文案的 `USER_TOAST_MSG`，避免同一次购买播报两遍。
fn bilibili_guard(data: &serde_json::Value) -> Option<DanmakuMessage> {
    let user = data
        .get("username")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if user.is_empty() {
        return None;
    }
    let role = data
        .get("role_name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|role| !role.is_empty())
        .map(str::to_string)
        .or_else(|| match data.get("guard_level").and_then(Value::as_u64)? {
            1 => Some("总督".to_string()),
            2 => Some("提督".to_string()),
            3 => Some("舰长".to_string()),
            _ => None,
        })?;
    let toast = data.get("toast_msg").and_then(Value::as_str).unwrap_or("");
    let action = if toast.contains("续费") { "续费" } else { "开通" };
    let count = data.get("num").and_then(Value::as_u64).unwrap_or(1);
    let unit = data.get("unit").and_then(Value::as_str);
    Some(DanmakuMessage {
        user,
        text: format!("{action}了{role}"),
        color: None,
        system: false,
        position: 0,
        sc: None,
        guard: Some(GuardNotice {
            role,
            action: action.to_string(),
            duration: guard_duration(count, unit),
        }),
        emoticons: None,
        stats: None,
    })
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
            // 普通弹幕这两格常是空对象字符串，空对象没有可读字段，跳过解析。
            let text = text.trim();
            if text.len() <= 2 {
                return None;
            }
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
    meta: Option<&[serde_json::Value]>,
    text: &str,
    extra: Option<&serde_json::Value>,
) -> Option<Vec<Emoticon>> {
    let meta = meta?;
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
    let nested = extra
        .and_then(|object| object.get("extra"))
        .and_then(bilibili_as_object);
    let emots = nested
        .as_ref()
        .and_then(|object| object.get("emots"))
        .and_then(serde_json::Value::as_object);
    if let Some(map) = emots {
        for (key, value) in map {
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
fn bilibili_extract_color(
    meta: Option<&[serde_json::Value]>,
    extra: Option<&serde_json::Value>,
) -> Option<u32> {
    let meta = meta?;
    if let Some(color) = extra.and_then(bilibili_color_from_extra) {
        return Some(color);
    }
    if let Some(color) = meta.get(7).and_then(normalize_color) {
        return Some(color);
    }
    meta.get(3).and_then(normalize_color)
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
        let extra = bilibili_as_object(&meta[15]);
        assert_eq!(bilibili_extract_color(Some(meta.as_slice()), extra.as_ref()), Some(0xFF7204), "扩展字段优先");

        // 没有扩展字段时用 info[7]
        meta[15] = serde_json::Value::Null;
        meta[7] = json!(0x33_6699u64);
        assert_eq!(bilibili_extract_color(Some(meta.as_slice()), None), Some(0x33_6699));

        // 都没有再回落 info[3]
        meta[7] = serde_json::Value::Null;
        assert_eq!(bilibili_extract_color(Some(meta.as_slice()), None), Some(0xFF_FFFF));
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
    fn b站舰长开通续费解析() {
        let json = r#"{"cmd":"GUARD_BUY","data":{"uid":1,"username":"甲","guard_level":3,"num":1,"price":198000,"gift_id":10003,"gift_name":"舰长","start_time":1,"end_time":1}}
{"cmd":"USER_TOAST_MSG","data":{"uid":1,"username":"甲","guard_level":3,"role_name":"舰长","num":1,"unit":"月","price":138000,"toast_msg":"<%甲%> 开通了舰长"}}
{"cmd":"USER_TOAST_MSG","data":{"uid":2,"username":"乙","guard_level":2,"role_name":"提督","num":12,"unit":"月","price":1998000,"toast_msg":"<%乙%> 自动续费了提督"}}"#;
        let (tx, rx) = channel();
        bilibili_parse_json(json, &tx);
        let messages: Vec<_> = rx.try_iter().collect();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages[0].user, "甲");
        assert_eq!(messages[0].text, "开通了舰长");
        let guard = messages[0].guard.as_ref().expect("舰长应走 guard 字段");
        assert_eq!(guard.role, "舰长");
        assert_eq!(guard.action, "开通");
        assert_eq!(guard.duration, "1 个月");
        assert_eq!(messages[1].user, "乙");
        assert_eq!(messages[1].text, "续费了提督");
        let guard = messages[1].guard.as_ref().expect("提督应走 guard 字段");
        assert_eq!(guard.role, "提督");
        assert_eq!(guard.action, "续费");
        assert_eq!(guard.duration, "1 年");
    }
}
