// 直播间与取流。
use crate::*;

use live_core::douyu::{device_id as douyu_device_id, play_cookie as douyu_play_cookie};
use serde::Serialize;

#[tauri::command]
pub(crate) async fn open_room(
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

#[tauri::command]
pub(crate) async fn probe_rooms(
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
        let failure: Mutex<Option<String>> = Mutex::new(None);
        std::thread::scope(|scope| {
            for _ in 0..limit.min(jobs.len()) {
                scope.spawn(|| loop {
                    let index = cursor.fetch_add(1, Ordering::Relaxed);
                    let Some((core, platform, room_id)) = jobs.get(index) else {
                        break;
                    };
                    // 单个房间失败不影响其他主播：失败的条目前端保留原状态。
                    match core.detail(*platform, room_id.as_str()) {
                        Ok(detail) => {
                            if let Ok(mut results) = results.lock() {
                                results.push(detail);
                            }
                        }
                        Err(error) => {
                            if let Ok(mut failure) = failure.lock() {
                                if failure.is_none() {
                                    *failure = Some(error.to_string());
                                }
                            }
                        }
                    }
                });
            }
        });
        let results = results.into_inner().unwrap_or_default();
        if results.is_empty() {
            if let Some(error) = failure.into_inner().unwrap_or_default() {
                return Err(error);
            }
        }
        Ok(results)
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn douyu_qualities(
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
pub(crate) async fn douyu_play(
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

#[tauri::command]
pub(crate) async fn play(
    state: State<'_, AppState>,
    key: String,
    index: usize,
    audio_only: Option<bool>,
    force_https: Option<bool>,
    hevc: Option<bool>,
    stream: Option<usize>,
) -> Result<PlayPayload, String> {
    let stream = stream.unwrap_or(0);
    let tag = format!("play {key} #{index} s{stream}");
    traced(
        &tag,
        play_task(state, key, index, stream, audio_only, force_https, hevc).await,
    )
}

/// 多路画面列表项：`index` 就是 `play` 的 `stream` 参数（主画面是 0，不出现在这里）。
#[derive(Serialize)]
pub(crate) struct StreamPayload {
    index: usize,
    label: String,
    qualities: Vec<String>,
    default_quality: usize,
}

#[derive(Serialize)]
pub(crate) struct RoomPayload {
    key: String,
    detail: LiveRoomDetail,
    qualities: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    streams: Vec<StreamPayload>,
    #[serde(skip_serializing_if = "Option::is_none")]
    douyu_script: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    douyu_did: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct PlayPayload {
    urls: Vec<String>,
    /// HLS（m3u8）线路，交给前端的 hls.js；为空表示没有 HLS 出口。
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    hls_urls: Vec<String>,
    headers: Vec<(String, String)>,
    /// 直链剩余有效期秒数（读地址里的 `expire`），读不到为 None。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expires_in: Option<u64>,
    /// 视频编码提示（如 `h264` / `bytevc1`），HLS 清单没有 CODECS 时前端据此显示。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    video_codec: String,
    /// HLS 线路的视频编码；为空时前端退回 `video_codec`。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    hls_codec: String,
}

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

async fn open_room_task(
    state: State<'_, AppState>,
    platform: String,
    room_id: String,
) -> Result<RoomPayload, String> {
    let platform = parse_platform(&platform)?;
    let core = state.core(platform);
    let login_cookie = state.cookie(platform.id());
    let requested = room_id.clone();

    let (detail, qualities, streams, script, did) = tauri::async_runtime::spawn_blocking(move || {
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
            Ok::<_, String>((detail, Vec::new(), Vec::new(), script, Some(did)))
        } else {
            let qualities = match core.qualities(&detail) {
                Ok(qualities) => qualities,
                Err(_) if !detail.live => Vec::new(),
                Err(error) => return Err(fail(error)),
            };
            // 多路画面只是附加信息，解析失败不影响主画面进房。
            let streams = core.extra_streams(&detail).unwrap_or_default();
            Ok::<_, String>((detail, qualities, streams, None, None))
        }
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))??;

    let key = format!("{}:{}", detail.platform.id(), detail.room_id);
    let names = qualities.iter().map(|quality| quality.name.clone()).collect();
    let stream_payloads = streams
        .iter()
        .enumerate()
        .map(|(index, stream)| StreamPayload {
            index: index + 1,
            label: stream.label.clone(),
            qualities: stream.qualities.iter().map(|item| item.name.clone()).collect(),
            default_quality: stream.default_quality,
        })
        .collect();
    let payload = RoomPayload {
        key: key.clone(),
        detail: detail.clone(),
        qualities: names,
        streams: stream_payloads,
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
                streams,
                douyu_did: did,
            },
        );
    }
    Ok(payload)
}

/// 关注列表的批量状态查询：前端发一次请求，后端按线程数并发拉，省掉每个主播一次 IPC。
#[derive(serde::Deserialize)]
pub(crate) struct ProbeTarget {
    platform: String,
    room_id: String,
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
            0,
            urls,
            referer,
            audio_only.unwrap_or(false),
            None,
            false,
        ),
        hls_urls: Vec::new(),
        headers: Vec::new(),
        expires_in,
        video_codec: String::new(),
        hls_codec: String::new(),
    })
}

async fn play_task(
    state: State<'_, AppState>,
    key: String,
    index: usize,
    stream: usize,
    audio_only: Option<bool>,
    force_https: Option<bool>,
    hevc: Option<bool>,
) -> Result<PlayPayload, String> {
    let (detail, quality) = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "会话锁失效".to_string())?;
        let session = sessions
            .get(&key)
            .ok_or_else(|| "房间会话已失效，请重新进房".to_string())?;
        let quality = if stream == 0 {
            session.qualities.get(index)
        } else {
            session
                .streams
                .get(stream - 1)
                .and_then(|item| item.qualities.get(index))
        }
        .ok_or_else(|| "清晰度不存在".to_string())?
        .clone();
        (session.detail.clone(), quality)
    };

    let platform = detail.platform;
    let room_id = detail.room_id.clone();
    let core = state.core(platform);
    let play = blocking(move || core.play(&detail, &quality, hevc.unwrap_or(false))).await?;
    let video_codec = play.video_codec;
    let hls_codec = play.hls_codec;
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
    // 虎牙会员清晰度拉流需要登录态 Cookie；浏览器的 fetch/XHR 不能设 Cookie 头，
    // 统一由本机流代理转发。
    let proxy_cookie = if platform == Platform::Huya {
        let cookie = state.cookie(platform.id());
        (!cookie.trim().is_empty()).then_some(cookie)
    } else {
        None
    };
    // 虎牙的 265 流是 Annex-B FLV，代理层转成标准 hvcC/AVCC 后再交给 mpegts.js。
    let normalize_hevc = platform == Platform::Huya
        && flv_urls.iter().any(|url| url.contains("codec=265"));
    Ok(PlayPayload {
        urls: proxy_play_urls(
            &state,
            &key,
            index,
            stream,
            flv_urls,
            referer.clone(),
            audio_only.unwrap_or(false),
            proxy_cookie,
            normalize_hevc,
        ),
        hls_urls,
        headers: play_headers,
        expires_in,
        video_codec,
        hls_codec,
    })
}
