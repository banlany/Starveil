// 目录、搜索与输入解析。
use crate::*;

use serde::Serialize;

#[derive(Serialize)]
pub(crate) struct ResolvedInput {
    platform: String,
    room_id: String,
    is_short_link: bool,
    raw: String,
}

#[derive(Serialize, Clone)]
pub(crate) struct AnchorItem {
    platform: String,
    room_id: String,
    user_name: String,
    avatar: String,
    live: bool,
    uid: String,
}

/// 快手主播搜索条目：`id` 既是主播 id 也是直播间 id（`/u/{id}`）。
fn kuaishou_anchor(item: &Value) -> Option<AnchorItem> {
    let room_id = value_text(item.get("id"));
    if room_id.is_empty() {
        return None;
    }
    let name = value_text(item.get("name"));
    Some(AnchorItem {
        platform: "kuaishou".to_string(),
        user_name: if name.is_empty() {
            "快手主播".to_string()
        } else {
            name
        },
        avatar: value_text(item.get("avatar")),
        live: value_bool(item.get("living")),
        uid: room_id.clone(),
        room_id,
    })
}

#[tauri::command]
pub(crate) async fn search_anchors(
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
    // 抖音分支要 LiveCore；`State` 的生命周期进不了 'static 的阻塞任务，先取出 Arc<LiveCore>。
    let core = state.core(platform);
    tauri::async_runtime::spawn_blocking(move || match platform {
        Platform::Bilibili => {
            let http = HttpSession::new();
            let mut cookie_header = cookie.trim().to_string();
            if live_core::bilibili::cookie_value(&cookie_header, "buvid3").is_none()
                && let Some((b3, b4)) = bili_buvid()
            {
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
        // 快手主播搜索：与 SimpleLive 一致走 search/author，空结果退回 overview 的 authors。
        Platform::Kuaishou => {
            let http = HttpSession::new().with_cookie(cookie);
            let referer = format!(
                "https://live.kuaishou.com/search?keyword={}",
                url::form_urlencoded::byte_serialize(keyword.as_bytes()).collect::<String>()
            );
            let headers = [
                ("user-agent", DESKTOP_UA),
                ("referer", referer.as_str()),
                ("accept", "application/json, text/plain, */*"),
            ];
            let mut items = Vec::new();
            let value = http
                .get_json(
                    "https://live.kuaishou.com/live_api/search/author",
                    &[
                        ("key", keyword.as_str()),
                        ("keyword", keyword.as_str()),
                        ("page", &page.to_string()),
                        ("count", "15"),
                        ("ussid", ""),
                        ("lssid", ""),
                    ],
                    &headers,
                )
                .map_err(fail)?;
            let data = value.get("data").unwrap_or(&Value::Null);
            if data.get("result").and_then(Value::as_i64) == Some(1) {
                for entry in data
                    .get("list")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    if let Some(item) = kuaishou_anchor(entry) {
                        items.push(item);
                    }
                }
            }
            if items.is_empty()
                && let Ok(overview) = http.get_json(
                    "https://live.kuaishou.com/live_api/search/overview",
                    &[("keyword", keyword.as_str()), ("ussid", "")],
                    &headers,
                )
            {
                let sections = overview
                    .get("data")
                    .and_then(|data| data.get("list"))
                    .and_then(Value::as_array);
                if let Some(section) = sections.into_iter().flatten().find(|section| {
                    section.get("type").and_then(Value::as_str) == Some("authors")
                }) {
                    for entry in section
                        .get("list")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                    {
                        if let Some(item) = kuaishou_anchor(entry) {
                            items.push(item);
                        }
                    }
                }
            }
            Ok(items)
        }
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}

/// 抖音列表签名：查询串由 `douyin_query` 拼好交给前端签名，请求按同一串发送。
#[tauri::command]
pub(crate) fn douyin_query(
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
pub(crate) async fn recommend(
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
pub(crate) async fn search(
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
pub(crate) async fn categories(
    state: State<'_, AppState>,
    platform: String,
) -> Result<Vec<live_core::LiveCategory>, String> {
    let platform = parse_platform(&platform)?;
    let tag = format!("categories {platform:?}");
    let core = state.core(platform);
    traced(&tag, blocking(move || core.categories(platform)).await)
}

#[tauri::command]
pub(crate) async fn category_rooms(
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
pub(crate) fn resolve_input(current: String, input: String) -> Result<ResolvedInput, String> {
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
