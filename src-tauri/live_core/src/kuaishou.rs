//! 快手直播。
//!
//! 来源：`dart_simple_live/simple_live_core/lib/src/kuaishou_site.dart`（GPL-3.0，
//! 上游 xiaoyaocz/dart_simple_live），快手协议的完整支持还参考了
//! `xuanxuan123xuan/simple-live-kuaishou`；许可与素材声明见根目录 `THANKS.md`。
//!
//! 快手网页版的接口相对宽松：首页推荐、分类、分区、搜索都是普通 JSON 接口，
//! 不需要签名；房间详情页则把整份数据塞在 `window.__INITIAL_STATE__` 里，
//! 连播放地址（`liveStream.playUrls`）都一起给了，所以取流也不必再请求一次。

use crate::error::LiveError;
use crate::http::HttpSession;
use crate::model::{
    LiveCategory, LiveRoomDetail, LiveRoomItem, LiveSubCategory, Platform, PlayQuality, PlayUrls,
    QualityData, QuerySign, RoomExtra,
};
use crate::site::LiveSite;
use serde_json::Value;

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36";
const REFERER: &str = "https://live.kuaishou.com";
const API: &str = "https://live.kuaishou.com/live_api";

/// 一级分类是写死的：快手的 `category/data` 只按 type 返回二级分类。
const ROOT_CATEGORIES: [(&str, &str); 8] = [
    ("1", "热门"),
    ("2", "网游"),
    ("3", "单机"),
    ("4", "手游"),
    ("5", "棋牌"),
    ("6", "娱乐"),
    ("7", "综合"),
    ("8", "文化"),
];

pub struct KuaishouSite;

impl KuaishouSite {
    pub fn new() -> Self {
        Self
    }

    fn headers(referer: &str) -> Vec<(&'static str, String)> {
        vec![
            ("user-agent", UA.to_string()),
            ("referer", referer.to_string()),
            ("accept", "application/json, text/plain, */*".to_string()),
        ]
    }

    fn json(
        http: &HttpSession,
        url: &str,
        query: &[(&str, &str)],
        referer: &str,
    ) -> Result<Value, LiveError> {
        let owned = Self::headers(referer);
        let borrowed: Vec<(&str, &str)> = owned
            .iter()
            .map(|(key, value)| (*key, value.as_str()))
            .collect();
        http.get_json(url, query, &borrowed)
    }
}

impl Default for KuaishouSite {
    fn default() -> Self {
        Self::new()
    }
}

fn text_of(value: &Value, key: &str) -> String {
    match value.get(key) {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        _ => String::new(),
    }
}

fn number_of(value: &Value, key: &str) -> u64 {
    match value.get(key) {
        Some(Value::Number(number)) => number.as_u64().unwrap_or(0),
        Some(Value::String(text)) => text.trim().parse().unwrap_or(0),
        _ => 0,
    }
}

fn is_live_flag(value: Option<&Value>) -> bool {
    match value {
        Some(Value::Bool(flag)) => *flag,
        Some(Value::Number(number)) => number.as_i64() == Some(1),
        Some(Value::String(text)) => text == "1" || text.eq_ignore_ascii_case("true"),
        _ => false,
    }
}

/// 快手封面经常省略扩展名，缺了要补 `.jpg` 才显示得出来。
fn normalize_image(url: &str) -> String {
    let url = url.trim();
    if url.is_empty() || url.contains(".jpg") || url.contains(".png") || url.contains(".webp") {
        return url.to_string();
    }
    if url.rsplit('/').next().is_some_and(|name| name.contains('.')) {
        return url.to_string();
    }
    format!("{url}.jpg")
}

/// 从 HTML 里切出 `window.__INITIAL_STATE__=` 后面那一个 JSON 对象。
///
/// 不能用正则截到分号：快手的对象里含大量字符串与嵌套，必须按括号配对，
/// 同时跳过字符串内部的括号（否则 `"title":"a{b}"` 会把深度算错）。
fn extract_state(html: &str) -> Option<Value> {
    const MARK: &str = "window.__INITIAL_STATE__=";
    let start = html.find(MARK)? + MARK.len();
    let body = &html[start..];
    let begin = body.find('{')?;
    let chars: Vec<char> = body[begin..].chars().collect();
    let mut depth = 0i32;
    let mut in_string = false;
    let mut escaped = false;
    for (index, ch) in chars.iter().enumerate() {
        if in_string {
            if escaped {
                escaped = false;
            } else if *ch == '\\' {
                escaped = true;
            } else if *ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' | '[' => depth += 1,
            '}' | ']' => {
                depth -= 1;
                if depth == 0 {
                    let raw: String = chars[..=index].iter().collect();
                    // 快手的 SSR 数据里会内联 `undefined`，不是合法 JSON。
                    let fixed = raw.replace("undefined", "null");
                    return serde_json::from_str(&fixed).ok();
                }
            }
            _ => {}
        }
    }
    None
}

/// 快手限流时 HTTP 仍是 200，只把原因塞在 `playList[0].errorType` 里，例如
/// `{ "type": 2, "title": "请求过快，请稍后重试" }`，同时作者、标题、流地址全空。
///
/// 认不出这一段，用户看到的就是「未开播、没有标题和主播 id」——把平台限流
/// 说成房间不存在，既误导又没法自救。
fn check_rate_limit(room: &Value) -> Result<(), LiveError> {
    let Some(error) = room.get("errorType").filter(|value| value.is_object()) else {
        return Ok(());
    };
    let kind = error.get("type").and_then(Value::as_i64).unwrap_or(0);
    if kind == 0 {
        return Ok(());
    }
    let title = text_of(error, "title");
    Err(LiveError::risk_control(if title.is_empty() {
        format!("快手返回错误码 {kind}")
    } else {
        title
    }))
}

/// 把 `playUrls` 里所有码率抽出来。结构可能是数组，也可能是按编码分组的对象，
/// 所以不写死路径，递归找 `representation` 列表；编码取自条目字段或外层的分组键。
fn collect_representations(node: &Value, out: &mut Vec<KuaishouStream>, inherited_codec: &str) {
    match node {
        Value::Object(map) => {
            if let Some(list) = map.get("representation").and_then(Value::as_array) {
                for item in list {
                    let url = text_of(item, "url");
                    if url.is_empty() {
                        continue;
                    }
                    let name = {
                        let name = text_of(item, "name");
                        if name.is_empty() {
                            text_of(item, "qualityType")
                        } else {
                            name
                        }
                    };
                    let level = item.get("level").and_then(Value::as_i64).unwrap_or(0);
                    let own = ["codec", "videoCodec", "codecName"]
                        .iter()
                        .map(|field| normalize_codec(&text_of(item, field)))
                        .find(|codec| !codec.is_empty())
                        .unwrap_or_default();
                    out.push(KuaishouStream {
                        name,
                        level,
                        url,
                        codec: if own.is_empty() {
                            inherited_codec.to_string()
                        } else {
                            own
                        },
                    });
                }
            }
            for (key, value) in map {
                let keyed = normalize_codec(key);
                let next = if keyed.is_empty() {
                    inherited_codec
                } else {
                    keyed.as_str()
                };
                collect_representations(value, out, next);
            }
        }
        Value::Array(list) => {
            for value in list {
                collect_representations(value, out, inherited_codec);
            }
        }
        _ => {}
    }
}

struct KuaishouStream {
    name: String,
    level: i64,
    url: String,
    codec: String,
}

/// 把 `h264` / `h265` / `hevc` / `avc1.*` 之类的写法归一成播放统计认的编码名。
fn normalize_codec(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return String::new();
    }
    if lower.contains("265") || lower.contains("hevc") || lower.contains("hvc1") || lower.contains("hev1") {
        "hevc".to_string()
    } else if lower.contains("264") || lower.contains("avc") {
        "h264".to_string()
    } else if lower.contains("av1") || lower.contains("av01") {
        "av1".to_string()
    } else {
        String::new()
    }
}

/// 某条地址对应的视频编码。
fn url_codec(play_urls: &Value, url: &str) -> String {
    let mut flat = Vec::new();
    collect_representations(play_urls, &mut flat, "");
    flat.into_iter()
        .find(|item| item.url == url)
        .map(|item| item.codec)
        .unwrap_or_default()
}

/// 按清晰度名归并：同一档位可能有多条线路（不同 CDN），都保留。
fn group_qualities(play_urls: &Value) -> Vec<(String, i64, Vec<String>)> {
    let mut flat = Vec::new();
    collect_representations(play_urls, &mut flat, "");
    let mut groups: Vec<(String, i64, Vec<String>)> = Vec::new();
    for item in flat {
        match groups.iter_mut().find(|(existing, _, _)| *existing == item.name) {
            Some((_, _, urls)) => {
                if !urls.contains(&item.url) {
                    urls.push(item.url);
                }
            }
            None => {
                let label = if item.name.is_empty() {
                    format!("线路 {}", groups.len() + 1)
                } else {
                    item.name
                };
                groups.push((label, item.level, vec![item.url]));
            }
        }
    }
    groups.sort_by(|left, right| right.1.cmp(&left.1));
    groups
}

impl LiveSite for KuaishouSite {
    fn platform(&self) -> Platform {
        Platform::Kuaishou
    }

    fn search(
        &self,
        http: &HttpSession,
        keyword: &str,
        _sign: &QuerySign,
    ) -> Result<Vec<LiveRoomItem>, LiveError> {
        let referer = format!("{REFERER}/search?keyword={}", encode_component(keyword));
        // 结果为空（接口繁忙 result=10 或未登录）时和 SimpleLive 一样再查 overview。
        let live = Self::json(
            http,
            &format!("{API}/search/liveStream"),
            &[("keyword", keyword), ("page", "1"), ("ussid", "")],
            &referer,
        );
        let items = live
            .as_ref()
            .map(|value| parse_search_rooms(value.get("data").unwrap_or(&Value::Null)))
            .unwrap_or_default();
        if !items.is_empty() {
            return Ok(items);
        }
        let overview = Self::json(
            http,
            &format!("{API}/search/overview"),
            &[("keyword", keyword), ("ussid", "")],
            &referer,
        )?;
        Ok(parse_overview_rooms(
            overview.get("data").unwrap_or(&Value::Null),
            "liveStreams",
        ))
    }

    fn detail(&self, http: &HttpSession, room_id: &str) -> Result<LiveRoomDetail, LiveError> {
        let room_id = room_id.trim();
        let url = format!("{REFERER}/u/{room_id}");
        let owned = Self::headers(&url);
        let borrowed: Vec<(&str, &str)> = owned
            .iter()
            .map(|(key, value)| (*key, value.as_str()))
            .collect();
        let html = http.get_text(&url, &[], &borrowed)?;
        let state = extract_state(&html).ok_or_else(|| {
            LiveError::protocol("快手房间页没有内嵌数据（页面结构可能已变化，或触发了风控）")
        })?;
        let liveroom = state
            .get("liveroom")
            .ok_or_else(|| LiveError::protocol("快手房间页缺少 liveroom 数据"))?;
        let play_list = liveroom
            .get("playList")
            .and_then(Value::as_array)
            .ok_or_else(|| LiveError::protocol("快手房间页缺少 playList"))?;

        // playList 可能一次给出多个房间（同页推荐），优先挑作者 ID 匹配的那条。
        let matched = play_list
            .iter()
            .filter(|entry| entry.is_object())
            .find(|entry| {
                entry
                    .get("author")
                    .is_some_and(|author| text_of(author, "id") == room_id)
            });
        let first = matched
            .or_else(|| play_list.iter().find(|entry| entry.is_object()))
            .ok_or_else(|| LiveError::protocol("快手没有返回房间信息"))?;

        // 快手限流时不改 HTTP 状态，也不报错，只在 playList[0] 里放一个
        // `errorType`：`{ type: 2, title: "请求过快，请稍后重试" }`，其余字段全空。
        // 不认这个字段的话，界面上只会显示「未开播、没有标题和主播」——把
        // 「被限流」说成「房间是空的」，用户根本不知道该怎么办。
        check_rate_limit(first)?;
        let author = first.get("author").cloned().unwrap_or(Value::Null);
        if text_of(&author, "id").is_empty() && text_of(&author, "name").is_empty() {
            return Err(LiveError::risk_control(
                "快手返回的房间数据是空的（通常是短时限流，稍等几秒再进）",
            ));
        }
        let live_stream = first.get("liveStream").cloned().unwrap_or(Value::Null);
        let game = first.get("gameInfo").cloned().unwrap_or(Value::Null);
        let stream_id = text_of(&live_stream, "id");
        let living = is_live_flag(first.get("isLiving"))
            || is_live_flag(first.get("living"))
            || !stream_id.is_empty();
        let title = {
            let mut title = text_of(first, "caption");
            if title.is_empty() {
                title = text_of(&live_stream, "caption");
            }
            if title.is_empty() {
                title = text_of(&game, "name");
            }
            if title.is_empty() {
                title = text_of(&author, "name");
            }
            title
        };
        let author_id = {
            let value = text_of(&author, "id");
            if value.is_empty() {
                room_id.to_string()
            } else {
                value
            }
        };

        Ok(LiveRoomDetail {
            platform: Platform::Kuaishou,
            room_id: author_id.clone(),
            title,
            user_name: text_of(&author, "name"),
            avatar: normalize_image(&text_of(&author, "avatar")),
            cover: normalize_image(&text_of(&live_stream, "poster")),
            online: if living {
                number_of(&game, "watchingCount")
            } else {
                0
            },
            viewers: 0,
            guard_count: 0,
            live_start_time: 0,
            live: living,
            area: {
                let name = text_of(&game, "name");
                if name.is_empty() { None } else { Some(name) }
            },
            intro: text_of(&author, "description"),
            url: url.clone(),
            super_chats: Vec::new(),
            extra: RoomExtra::Kuaishou {
                author_id,
                stream_id,
                play_urls: live_stream
                    .get("playUrls")
                    .cloned()
                    .or_else(|| first.get("playUrls").cloned())
                    .unwrap_or(Value::Null),
            },
        })
    }

    fn qualities(
        &self,
        _http: &HttpSession,
        detail: &LiveRoomDetail,
    ) -> Result<Vec<PlayQuality>, LiveError> {
        let RoomExtra::Kuaishou { play_urls, .. } = &detail.extra else {
            return Err(LiveError::protocol("快手房间缺少取流上下文"));
        };
        let groups = group_qualities(play_urls);
        if groups.is_empty() {
            return Err(LiveError::protocol(if detail.live {
                "快手没有返回播放地址（可能正在切换 CDN，稍后重试）"
            } else {
                "主播不在播，没有可用的清晰度"
            }));
        }
        Ok(groups
            .into_iter()
            .map(|(name, _, urls)| PlayQuality {
                name,
                data: QualityData::Kuaishou { urls },
            })
            .collect())
    }

    fn recommend(
        &self,
        http: &HttpSession,
        page: u32,
        _sign: &QuerySign,
    ) -> Result<Vec<LiveRoomItem>, LiveError> {
        // 首页分两套接口：`home/list` 是首屏，固定 4 个 label 分组、每组 12 个房间，
        // 不接受分页参数；`home/more?labelId=N` 才是「换一批」。
        if page > 1 {
            // labelId 2~5 对应首屏那四个分组（热推 / 端游 / 手游 / 主机），
            // 按页轮换，避免每次「加载更多」都只翻同一个分组。
            let label = 2 + (page.saturating_sub(2) % 4);
            let label_id = label.to_string();
            let value = Self::json(
                http,
                &format!("{API}/home/more"),
                &[("labelId", label_id.as_str())],
                REFERER,
            )?;
            let Some(list) = value
                .get("data")
                .and_then(|data| data.get("list"))
                .and_then(Value::as_array)
            else {
                return Ok(Vec::new());
            };
            let items: Vec<LiveRoomItem> = list.iter().filter_map(room_item).collect();
            return Ok(sort_by_online(items));
        }
        let value = Self::json(http, &format!("{API}/home/list"), &[], REFERER)?;
        let groups = value
            .get("data")
            .and_then(|data| data.get("list"))
            .and_then(Value::as_array)
            .ok_or_else(|| LiveError::protocol("快手推荐接口返回格式异常"))?;
        let mut items = Vec::new();
        for group in groups {
            for block in group
                .get("gameLiveInfo")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
            {
                for entry in block
                    .get("liveInfo")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    if let Some(item) = room_item(entry) {
                        items.push(item);
                    }
                }
            }
        }
        Ok(sort_by_online(items))
    }

    fn categories(&self, http: &HttpSession) -> Result<Vec<LiveCategory>, LiveError> {
        let mut categories = Vec::new();
        for (id, name) in ROOT_CATEGORIES {
            let mut children = Vec::new();
            // 热门没有二级分类，跳过请求。
            if id != "1" {
                let value = Self::json(
                    http,
                    &format!("{API}/category/data"),
                    &[("type", id), ("page", "1"), ("size", "100")],
                    REFERER,
                )?;
                for entry in value
                    .get("data")
                    .and_then(|data| data.get("list"))
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                {
                    children.push(LiveSubCategory {
                        id: text_of(entry, "id"),
                        name: text_of(entry, "name"),
                        parent_id: id.to_string(),
                        pic: normalize_image(&text_of(entry, "poster")),
                    });
                }
            }
            if !children.is_empty() || id == "1" {
                categories.push(LiveCategory {
                    id: id.to_string(),
                    name: name.to_string(),
                    children,
                });
            }
        }
        Ok(categories)
    }

    fn category_rooms(
        &self,
        http: &HttpSession,
        category: &LiveSubCategory,
        page: u32,
        _sign: &QuerySign,
    ) -> Result<Vec<LiveRoomItem>, LiveError> {
        // 游戏分区的 id 是短数字，非游戏分区是长串；两个接口分开。
        let api = if category.id.len() < 7 {
            format!("{API}/gameboard/list")
        } else {
            format!("{API}/non-gameboard/list")
        };
        let page_text = page.to_string();
        let value = Self::json(
            http,
            &api,
            &[
                ("filterType", "0"),
                ("pageSize", "20"),
                ("gameId", category.id.as_str()),
                ("page", page_text.as_str()),
            ],
            REFERER,
        )?;
        let mut items = Vec::new();
        for entry in value
            .get("data")
            .and_then(|data| data.get("list"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let author = entry.get("author").cloned().unwrap_or(Value::Null);
            let room_id = text_of(&author, "id");
            if room_id.is_empty() {
                continue;
            }
            let game = entry.get("gameInfo").cloned().unwrap_or(Value::Null);
            items.push(LiveRoomItem {
                platform: Platform::Kuaishou,
                room_id,
                title: text_of(entry, "caption"),
                user_name: text_of(&author, "name"),
                avatar: normalize_image(&text_of(&author, "avatar")),
                cover: normalize_image(&text_of(entry, "poster")),
                area: text_of(&game, "name"),
                online: number_of(entry, "watchingCount"),
            });
        }
        Ok(items)
    }

    fn play(
        &self,
        _http: &HttpSession,
        detail: &LiveRoomDetail,
        quality: &PlayQuality,
        _hevc: bool,
    ) -> Result<PlayUrls, LiveError> {
        let QualityData::Kuaishou { urls } = &quality.data else {
            return Err(LiveError::parse("清晰度与平台不匹配"));
        };
        let mut flv = Vec::new();
        let mut hls = Vec::new();
        for url in urls {
            if url.to_ascii_lowercase().contains(".m3u8") {
                hls.push(url.clone());
            } else {
                flv.push(url.clone());
            }
        }
        if flv.is_empty() && hls.is_empty() {
            return Err(LiveError::protocol("快手没有返回这个清晰度的播放地址"));
        }
        // 同抖音：HLS 需要 Referer，WebView 里补不上，只在没有 FLV 时兜底。
        let hls = if flv.is_empty() { hls } else { Vec::new() };
        let hls_codec = match (&detail.extra, hls.first()) {
            (RoomExtra::Kuaishou { play_urls, .. }, Some(url)) => url_codec(play_urls, url),
            _ => String::new(),
        };
        Ok(PlayUrls::new(flv)
            .with_hls(hls)
            .with_hls_codec(hls_codec)
            .header("referer", REFERER)
            .header("user-agent", UA))
    }
}

/// 首页推荐与搜索里的条目结构基本一致，统一成一个提取函数。
/// 有人气数据时按人气降序，否则保持接口给的顺序。
fn sort_by_online(mut items: Vec<LiveRoomItem>) -> Vec<LiveRoomItem> {
    if items.iter().any(|item| item.online > 0) {
        items.sort_by(|left, right| right.online.cmp(&left.online));
    }
    items
}

/// 等价于 JS 的 `encodeURIComponent`（空格编码成 `%20` 而不是 `+`）。
fn encode_component(text: &str) -> String {
    form_urlencoded::byte_serialize(text.as_bytes()).collect()
}

fn first_text(values: &[String]) -> String {
    values
        .iter()
        .find(|value| !value.is_empty())
        .cloned()
        .unwrap_or_default()
}

/// 搜索结果（`liveStream` 接口）：`data.result == 1` 才是成功，其余（如 10 繁忙）当空。
fn parse_search_rooms(data: &Value) -> Vec<LiveRoomItem> {
    if data.get("result").and_then(Value::as_i64) != Some(1) {
        return Vec::new();
    }
    data.get("list")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(room_item)
        .collect()
}

/// overview 接口按 `type` 分区（`liveStreams` / `authors`），取对应数组解析。
fn parse_overview_rooms(data: &Value, kind: &str) -> Vec<LiveRoomItem> {
    data.get("list")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|section| section.get("type").and_then(Value::as_str) == Some(kind))
        .and_then(|section| section.get("list"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(room_item)
        .collect()
}

fn room_item(entry: &Value) -> Option<LiveRoomItem> {
    let author = entry.get("author").cloned().unwrap_or(Value::Null);
    // 推荐/分类里的字段在 author.id；搜索结果偶尔只带 authorId / userId。
    let room_id = first_text(&[
        text_of(&author, "id"),
        text_of(entry, "authorId"),
        text_of(entry, "userId"),
    ]);
    if room_id.is_empty() {
        return None;
    }
    let stream = entry.get("liveStream").cloned().unwrap_or(Value::Null);
    let game = entry.get("gameInfo").cloned().unwrap_or(Value::Null);
    let title = first_text(&[
        text_of(entry, "caption"),
        text_of(entry, "title"),
        text_of(&stream, "caption"),
        text_of(&stream, "title"),
        text_of(&game, "name"),
        text_of(&author, "name"),
    ]);
    // 首页卡片用游戏封面，房间页用直播截图，搜索结果还可能是 poster/coverUrl。
    let cover = normalize_image(&first_text(&[
        text_of(entry, "poster"),
        text_of(entry, "coverUrl"),
        text_of(&game, "poster"),
        text_of(&stream, "poster"),
    ]));
    Some(LiveRoomItem {
        platform: Platform::Kuaishou,
        room_id,
        title,
        user_name: first_text(&[text_of(&author, "name"), text_of(entry, "userName")]),
        avatar: normalize_image(&text_of(&author, "avatar")),
        cover,
        area: text_of(&game, "name"),
        online: number_of(entry, "watchingCount"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 切出内嵌状态并处理字符串里的括号() {
        let html = r#"<script>window.__INITIAL_STATE__={"a":{"b":"x}y"},"c":[1,2]};</script>"#;
        let value = extract_state(html).expect("应当解析成功");
        assert_eq!(value["a"]["b"], "x}y");
        assert_eq!(value["c"][1], 2);
    }

    #[test]
    fn 内嵌状态里的undefined当成null() {
        let html = r#"window.__INITIAL_STATE__={"a":undefined,"b":1}"#;
        let value = extract_state(html).expect("应当解析成功");
        assert!(value["a"].is_null());
        assert_eq!(value["b"], 1);
    }

    #[test]
    fn 缺少标记时返回None() {
        assert!(extract_state("<html></html>").is_none());
    }

    #[test]
    fn 按清晰度归并并保序() {
        let play_urls = serde_json::json!([{
            "adaptationSet": {"representation": [
                {"name": "蓝光", "level": 50, "url": "https://a/1.flv"},
                {"name": "蓝光", "level": 50, "url": "https://a/2.flv"},
                {"name": "标清", "level": 10, "url": "https://a/3.flv"}
            ]}
        }]);
        let groups = group_qualities(&play_urls);
        assert_eq!(groups.len(), 2);
        assert_eq!(groups[0].0, "蓝光");
        assert_eq!(groups[0].2.len(), 2);
        assert_eq!(groups[1].0, "标清");
    }

    #[test]
    fn 取地址对应的视频编码() {
        let grouped = serde_json::json!({
            "h265": {"adaptationSet": {"representation": [
                {"name": "原画", "level": 50, "url": "https://a/1.m3u8"}
            ]}},
            "h264": {"adaptationSet": {"representation": [
                {"name": "原画", "level": 50, "url": "https://a/2.flv"}
            ]}}
        });
        assert_eq!(url_codec(&grouped, "https://a/1.m3u8"), "hevc");
        assert_eq!(url_codec(&grouped, "https://a/2.flv"), "h264");

        let field = serde_json::json!([{
            "adaptationSet": {"representation": [
                {"name": "高清", "level": 30, "url": "https://a/3.m3u8", "codec": "avc1.640028"}
            ]}
        }]);
        assert_eq!(url_codec(&field, "https://a/3.m3u8"), "h264");
    }

    #[test]
    fn 封面缺扩展名时补jpg() {
        assert_eq!(normalize_image("https://a/b/c"), "https://a/b/c.jpg");
        assert_eq!(normalize_image("https://a/b/c.webp"), "https://a/b/c.webp");
        assert_eq!(normalize_image(""), "");
    }

    #[test]
    fn 限流条目要报出平台原话而不是当成空房间() {
        // 真实抓到的形状：作者、流、标题全空，只有 errorType 说明原因。
        let room = serde_json::json!({
            "liveStream": {},
            "author": {},
            "gameInfo": {},
            "isLiving": false,
            "errorType": {"type": 2, "title": "请求过快，请稍后重试", "content": "浏览其他内容"}
        });
        let error = check_rate_limit(&room).expect_err("应该报限流");
        assert!(matches!(error, LiveError::RiskControl(_)), "错误类型要能被 UI 认出来");
        assert!(error.to_string().contains("请求过快"), "要带上平台原话：{error}");

        // 正常条目（没有 errorType，或 type 为 0）不能被误判。
        assert!(check_rate_limit(&serde_json::json!({"author": {"id": "3x"}})).is_ok());
        assert!(
            check_rate_limit(&serde_json::json!({"errorType": {"type": 0, "title": ""}})).is_ok()
        );
    }

    #[test]
    fn 搜索结果按result1判成功并解析字段() {
        let data = serde_json::json!({
            "result": 1,
            "list": [{
                "author": {"id": "3xabc", "name": "主播", "avatar": "https://a/avatar"},
                "caption": "标题",
                "poster": "https://a/cover",
                "watchingCount": "1.2万"
            }]
        });
        let items = parse_search_rooms(&data);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].room_id, "3xabc");
        assert_eq!(items[0].title, "标题");
        assert_eq!(items[0].user_name, "主播");
        assert_eq!(items[0].cover, "https://a/cover.jpg");
        // result=10（服务器繁忙）是失败，不能当结果。
        assert!(parse_search_rooms(&serde_json::json!({"result": 10, "list": []})).is_empty());
        // 缺 author 时退到 authorId / userId。
        let items = parse_overview_rooms(
            &serde_json::json!({"list": [{"type": "liveStreams", "list": [{
                "authorId": "3xdef", "title": "只有作者ID"
            }]}]}),
            "liveStreams",
        );
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].room_id, "3xdef");
        assert_eq!(items[0].title, "只有作者ID");
    }
}
