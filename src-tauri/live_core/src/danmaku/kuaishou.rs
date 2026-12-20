use super::*;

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

pub(super) fn run_kuaishou(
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
