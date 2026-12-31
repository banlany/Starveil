//! 哔哩哔哩直播。
//!
//! 关键点：
//! - 房间信息接口必须带 `buvid3/buvid4` Cookie **且** 做 wbi 签名，否则稳定返回 `-352`。
//! - 取流接口 `getRoomPlayInfo` 反而无需签名，只要房间号。
//!
//! 所有 `parse_*` 都是纯函数：只吃 JSON，不碰网络，因此可以用 fixture 离线测试。

use crate::error::LiveError;
use crate::http::{HttpSession, check_code};
use crate::model::{
    LiveCategory, LiveRoomDetail, LiveRoomItem, LiveSubCategory, Platform, PlayQuality, PlayUrls,
    QualityData, QuerySign, RoomExtra,
};
use crate::danmaku::bilibili_super_chat;
use crate::site::LiveSite;
use crate::util::{absolute, dig, strip_tags, text, u32_of, u64_of};
use crate::wbi::WbiKeys;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::time::{Duration, Instant};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const REFERER: &str = "https://live.bilibili.com/";
const ROOM_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

// ---------------------------------------------------------------- 纯解析

/// 解析 `search/type` 响应。
pub fn parse_search(value: &Value) -> Vec<LiveRoomItem> {
    dig(value, "data.result.live_room")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter_map(|item| {
            let room_id = text(item, "roomid")?;
            if room_id.is_empty() {
                return None;
            }
            Some(LiveRoomItem {
                platform: Platform::Bilibili,
                room_id,
                // 搜索结果的标题带 <em class="keyword"> 高亮标签。
                title: strip_tags(&text(item, "title").unwrap_or_default()),
                user_name: strip_tags(&text(item, "uname").unwrap_or_default()),
                avatar: absolute(
                    &text(item, "uface")
                        .or_else(|| text(item, "face"))
                        .unwrap_or_default(),
                ),
                cover: absolute(&text(item, "cover").unwrap_or_default()),
                area: text(item, "area_name")
                    .or_else(|| text(item, "area_v2_name"))
                    .unwrap_or_default(),
                online: u64_of(item, "online"),
            })
        })
        .collect()
}

/// 解析 `getInfoByRoom` 响应。
pub fn parse_detail(
    value: &Value,
    buvid3: String,
    buvid4: String,
    fallback_room_id: &str,
) -> Result<LiveRoomDetail, LiveError> {
    check_code(value, "getInfoByRoom")?;
    let data = dig(value, "data").ok_or_else(|| LiveError::protocol("getInfoByRoom 缺少 data"))?;
    if dig(data, "room_info").is_none() {
        return Err(LiveError::protocol("getInfoByRoom 缺少 room_info"));
    }
    let room_id = text(data, "room_info.room_id").unwrap_or_else(|| fallback_room_id.to_string());
    Ok(LiveRoomDetail {
        platform: Platform::Bilibili,
        title: text(data, "room_info.title").unwrap_or_default(),
        user_name: text(data, "anchor_info.base_info.uname").unwrap_or_default(),
        avatar: absolute(&text(data, "anchor_info.base_info.face").unwrap_or_default()),
        cover: absolute(&text(data, "room_info.cover").unwrap_or_default()),
        online: u64_of(data, "room_info.online"),
        // 「看过人数」在 getInfoByRoom 里挂在 data 顶层，
        // 老接口 room/v1/Room/get_info 则挂在 room_info 下，两处都认一下。
        viewers: u64_of(data, "watched_show.num").max(u64_of(data, "room_info.watched_show.num")),
        guard_count: u64_of(data, "guard_info.count"),
        live_start_time: u64_of(data, "room_info.live_start_time"),
        live: u32_of(data, "room_info.live_status") == 1,
        area: text(data, "room_info.area_name").filter(|value| !value.is_empty()),
        intro: strip_tags(&text(data, "room_info.description").unwrap_or_default()),
        url: format!("https://live.bilibili.com/{room_id}"),
        // 进房时还挂在屏幕上的 SC。`message_list` 里 `time` 是「剩余秒数」，
        // 前端按 `end_time` 自己算到期，所以这里不做额外处理。
        super_chats: data
            .pointer("/super_chat_info/message_list")
            .and_then(Value::as_array)
            .map(|list| list.iter().filter_map(bilibili_super_chat).collect())
            .unwrap_or_default(),
        extra: RoomExtra::Bilibili {
            buvid3,
            buvid4,
            token: String::new(),
            host: "broadcastlv.chat.bilibili.com".to_string(),
            room_id: room_id.clone(),
            cookie: String::new(),
            uid: 0,
        },
        room_id,
    })
}

/// 一档清晰度的显示名。
///
/// 平台把「分辨率 + 商业名」放在 `media_base_desc.detail_desc.desc` 里
/// （`1080P 蓝光`、`720P 超清`），`tag` 里还会带 `高帧率`；2K / 4K / 杜比
/// 这几档没有 detail，只有 `desc`（`2K` / `4K` / `杜比`），自行补上「原画」前缀。
fn quality_label(item: &Value, qn: u32) -> String {
    let base = item
        .get("desc")
        .and_then(Value::as_str)
        .unwrap_or("未知");
    if let Some(detail) = item.pointer("/media_base_desc/detail_desc") {
        let mut label = detail
            .get("desc")
            .and_then(Value::as_str)
            .unwrap_or(base)
            .to_string();
        let tags: Vec<&str> = detail
            .get("tag")
            .and_then(Value::as_array)
            .map(|tags| tags.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        if !tags.is_empty() {
            label.push_str(" · ");
            label.push_str(&tags.join(" · "));
        }
        return label;
    }
    match qn {
        20000 => "原画 4K".to_string(),
        15000 => "原画 2K".to_string(),
        _ => base.to_string(),
    }
}

/// 解析 `playurl_info.playurl`，得到可用清晰度（高码率在前）。
pub fn parse_qualities(playurl: &Value) -> Result<Vec<PlayQuality>, LiveError> {
    let mut descs: BTreeMap<u32, String> = BTreeMap::new();
    for item in array_of(playurl, "g_qn_desc") {
        let Some(qn) = item.get("qn").and_then(Value::as_u64).map(|qn| qn as u32) else {
            continue;
        };
        descs.insert(qn, quality_label(item, qn));
    }

    let mut accepted: BTreeSet<u32> = BTreeSet::new();
    for stream in array_of(playurl, "stream") {
        for format in array_of(stream, "format") {
            for codec in array_of(format, "codec") {
                for qn in array_of(codec, "accept_qn") {
                    if let Some(qn) = qn.as_u64() {
                        accepted.insert(qn as u32);
                    }
                }
            }
        }
    }
    if accepted.is_empty() {
        return Err(LiveError::protocol("B 站播放信息里没有可用的清晰度"));
    }

    Ok(accepted
        .iter()
        .rev()
        .map(|qn| PlayQuality {
            name: descs
                .get(qn)
                .cloned()
                .unwrap_or_else(|| format!("清晰度 {qn}")),
            data: QualityData::Bilibili { qn: *qn },
        })
        .collect())
}

#[derive(Default)]
struct PlayBucket {
    flv: Vec<String>,
    hls: Vec<String>,
    /// 第一条 HLS 地址对应的视频编码。
    hls_codec: String,
}

/// 码流条目的视频编码：优先取 `codecs`（RFC 6381），没有时按 `codecid` 映射。
fn codec_name(codec: &Value) -> String {
    if let Some(codecs) = codec.get("codecs").and_then(Value::as_str) {
        if !codecs.is_empty() {
            return codecs.to_string();
        }
    }
    match codec.get("codecid").and_then(Value::as_u64) {
        Some(7) => "h264".to_string(),
        Some(12) => "hevc".to_string(),
        Some(13) => "av1".to_string(),
        _ => String::new(),
    }
}

/// 解析 `playurl_info.playurl`，拼出直链（非 mcdn 节点优先）。
///
/// `protocol=0,1` 同时要了 http_stream(FLV) 与 http_hls，两者的直链混在
/// 同一棵 `stream` 树里，靠 `protocol_name` / URL 后缀区分：
/// FLV 结尾是 `.flv`，HLS 结尾是 `.m3u8`。
pub fn parse_play_urls(playurl: &Value, expected_qn: Option<u32>) -> Result<PlayUrls, LiveError> {
    // 同一份响应里会同时带 AVC / HEVC、FLV / HLS 好几套码流，各自的 `current_qn`
    // 可能不一样：选 4K 时如果只挑到 1080P 那套，画面就降级了（统计里看得见）。
    // 所以先按请求的 qn 过滤，过滤后为空再退回全部，至少保证能播。
    let mut matched = PlayBucket::default();
    let mut fallback = PlayBucket::default();
    for stream in array_of(playurl, "stream") {
        let protocol = stream
            .get("protocol_name")
            .and_then(Value::as_str)
            .unwrap_or_default();
        for format in array_of(stream, "format") {
            for codec in array_of(format, "codec") {
                let current_qn = codec
                    .get("current_qn")
                    .and_then(Value::as_u64)
                    .map(|qn| qn as u32);
                let bucket = if expected_qn.is_none() || current_qn == expected_qn {
                    &mut matched
                } else {
                    &mut fallback
                };
                let name = codec_name(codec);
                let base = codec
                    .get("base_url")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                for info in array_of(codec, "url_info") {
                    let host = info.get("host").and_then(Value::as_str).unwrap_or_default();
                    let extra = info.get("extra").and_then(Value::as_str).unwrap_or_default();
                    let url = format!("{host}{base}{extra}");
                    if !url.starts_with("http") {
                        continue;
                    }
                    let is_hls = protocol == "http_hls" || url.contains(".m3u8");
                    if is_hls {
                        if bucket.hls_codec.is_empty() {
                            bucket.hls_codec = name.clone();
                        }
                        bucket.hls.push(url);
                    } else {
                        bucket.flv.push(url);
                    }
                }
            }
        }
    }
    let bucket = if matched.flv.is_empty() && matched.hls.is_empty() {
        fallback
    } else {
        matched
    };
    let (mut urls, mut hls_urls, hls_codec) = (bucket.flv, bucket.hls, bucket.hls_codec);
    // HLS 只作为兜底线路，去重后限几条就够，避免线路列表被刷屏。
    hls_urls.dedup();
    if urls.is_empty() && hls_urls.is_empty() {
        return Err(LiveError::protocol("B 站没有返回可播放的直链"));
    }
    urls.sort_by_key(|url| url.contains("mcdn"));
    Ok(PlayUrls::new(urls)
        .with_hls(hls_urls)
        .with_hls_codec(hls_codec)
        .header("referer", REFERER)
        .header("user-agent", ROOM_UA))
}

/// `getListByArea` / `getRoomList` 的房间列表。
pub fn parse_rooms(value: &Value, path: &str) -> Vec<LiveRoomItem> {
    let mut rooms = Vec::new();
    for item in dig(value, path)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        let Some(room_id) = text(item, "roomid") else {
            continue;
        };
        let cover = text(item, "cover")
            .filter(|cover| !cover.is_empty())
            .or_else(|| text(item, "user_cover"))
            .or_else(|| text(item, "system_cover"))
            .unwrap_or_default();
        rooms.push(LiveRoomItem {
            platform: Platform::Bilibili,
            room_id,
            title: strip_tags(&text(item, "title").unwrap_or_default()),
            user_name: strip_tags(&text(item, "uname").unwrap_or_default()),
            avatar: absolute(
                &text(item, "face")
                    .or_else(|| text(item, "uface"))
                    .unwrap_or_default(),
            ),
            cover: absolute(&cover),
            area: text(item, "area_name")
                .or_else(|| text(item, "area_v2_name"))
                .unwrap_or_default(),
            online: u64_of(item, "online"),
        });
    }
    rooms
}

/// `Area/getList` 的分类树。
pub fn parse_categories(value: &Value) -> Vec<LiveCategory> {
    let mut categories = Vec::new();
    for item in dig(value, "data")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        let Some(id) = text(item, "id") else {
            continue;
        };
        let mut children = Vec::new();
        for sub in dig(item, "list")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default()
        {
            children.push(LiveSubCategory {
                id: text(sub, "id").unwrap_or_default(),
                name: text(sub, "name").unwrap_or_default(),
                parent_id: id.clone(),
                pic: absolute(&text(sub, "pic").unwrap_or_default()),
            });
        }
        categories.push(LiveCategory {
            id,
            name: text(item, "name").unwrap_or_default(),
            children,
        });
    }
    categories
}

fn array_of<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

// ---------------------------------------------------------------- 站点实现

pub struct BilibiliSite {
    buvid: Mutex<Option<(String, String)>>,
    /// wbi 密钥与取到的时间：平台会轮换，不能一直用启动时那一份。
    wbi: Mutex<Option<(WbiKeys, Instant)>>,
}

impl Default for BilibiliSite {
    fn default() -> Self {
        Self::new()
    }
}

impl BilibiliSite {
    pub fn new() -> Self {
        Self {
            buvid: Mutex::new(None),
            wbi: Mutex::new(None),
        }
    }

    /// 设备指纹。缺了它 `getInfoByRoom` 在风控下返回 -352。
    pub fn buvid(&self, http: &HttpSession) -> Result<(String, String), LiveError> {
        if let Some(cached) = self.buvid.lock().expect("buvid 锁").clone() {
            return Ok(cached);
        }
        let value = http.get_json(
            "https://api.bilibili.com/x/frontend/finger/spi",
            &[],
            &[("referer", REFERER), ("user-agent", ROOM_UA)],
        )?;
        let b3 = text(&value, "data.b_3").unwrap_or_default();
        let b4 = text(&value, "data.b_4").unwrap_or_default();
        if b3.is_empty() {
            return Err(LiveError::protocol("finger/spi 未返回 buvid3"));
        }
        let pair = (b3, b4);
        *self.buvid.lock().expect("buvid 锁") = Some(pair.clone());
        Ok(pair)
    }

    fn cookie_header(&self, http: &HttpSession) -> Result<String, LiveError> {
        let login = http.cookie().map(str::trim).filter(|text| !text.is_empty());
        // 登录 Cookie 已带 buvid 时直接用：再拼一份会出现同名 Cookie。
        if let Some(login) = login
            && cookie_value(login, "buvid3").is_some()
        {
            return Ok(login.to_string());
        }
        let (b3, b4) = self.buvid(http)?;
        let base = format!("buvid3={b3};buvid4={b4};");
        Ok(match login {
            Some(login) => format!("{base}{login}"),
            None => base,
        })
    }

    /// wbi 密钥（nav 未登录也返回，只是 code=-101）。
    ///
    /// 密钥会随平台轮换，缓存半小时后重取：一直用旧密钥会让签名请求全部返回 -352。
    pub fn wbi(&self, http: &HttpSession) -> Result<WbiKeys, LiveError> {
        const WBI_TTL: Duration = Duration::from_secs(30 * 60);
        if let Some((keys, at)) = self.wbi.lock().expect("wbi 锁").clone()
            && at.elapsed() < WBI_TTL
        {
            return Ok(keys);
        }
        let cookie = self.cookie_header(http)?;
        let value = http.get_json(
            "https://api.bilibili.com/x/web-interface/nav",
            &[],
            &[
                ("referer", REFERER),
                ("user-agent", ROOM_UA),
                ("cookie", cookie.as_str()),
            ],
        )?;
        let keys = WbiKeys::from_nav(&value)?;
        *self.wbi.lock().expect("wbi 锁") = Some((keys.clone(), Instant::now()));
        Ok(keys)
    }

    fn signed_url(
        &self,
        http: &HttpSession,
        base: &str,
        params: &[(&str, &str)],
    ) -> Result<String, LiveError> {
        let keys = self.wbi(http)?;
        let mut map = BTreeMap::new();
        for (key, value) in params {
            map.insert((*key).to_string(), (*value).to_string());
        }
        let query = keys.sign(&map, now_secs());
        Ok(format!("{base}?{query}"))
    }

    /// 弹幕服务器地址与 token（需要 wbi 签名）。
    fn danmu_info(
        &self,
        http: &HttpSession,
        room_id: &str,
        cookie: &str,
    ) -> Result<(String, String), LiveError> {
        let url = self.signed_url(
            http,
            "https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo",
            &[("id", room_id)],
        )?;
        let value = http.get_json_raw(
            &url,
            &[
                ("referer", REFERER),
                ("user-agent", ROOM_UA),
                ("cookie", cookie),
            ],
        )?;
        let token = text(&value, "data.token").unwrap_or_default();
        if token.is_empty() {
            return Err(LiveError::protocol("getDanmuInfo 未返回 token"));
        }
        let host = dig(&value, "data.host_list.0.host")
            .and_then(Value::as_str)
            .unwrap_or("broadcastlv.chat.bilibili.com")
            .to_string();
        Ok((token, host))
    }

    /// 调 `getRoomPlayInfo`，返回 `data.playurl_info.playurl`。
    fn playurl(
        &self,
        http: &HttpSession,
        room_id: &str,
        extra: &[(&str, &str)],
    ) -> Result<Value, LiveError> {
        let cookie = self.cookie_header(http)?;
        let mut params: Vec<(&str, &str)> =
            vec![("room_id", room_id), ("protocol", "0,1"), ("platform", "web")];
        params.extend_from_slice(extra);
        let value = http.get_json(
            "https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo",
            &params,
            &[
                ("referer", REFERER),
                ("user-agent", ROOM_UA),
                ("cookie", cookie.as_str()),
            ],
        )?;
        check_code(&value, "getRoomPlayInfo")?;
        dig(&value, "data.playurl_info.playurl")
            .cloned()
            .ok_or_else(|| {
                LiveError::unsupported("房间当前没有可用的播放地址（可能未开播或仅限录播）")
            })
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or_default()
}

impl LiveSite for BilibiliSite {
    fn platform(&self) -> Platform {
        Platform::Bilibili
    }

    fn search(
        &self,
        http: &HttpSession,
        keyword: &str,
        _sign: &QuerySign,
    ) -> Result<Vec<LiveRoomItem>, LiveError> {
        let cookie = self.cookie_header(http)?;
        let value = http.get_json(
            "https://api.bilibili.com/x/web-interface/search/type",
            &[
                ("context", ""),
                ("search_type", "live"),
                ("cover_type", "user_cover"),
                ("order", ""),
                ("keyword", keyword),
                ("page", "1"),
            ],
            &[
                ("referer", REFERER),
                ("user-agent", ROOM_UA),
                ("cookie", cookie.as_str()),
            ],
        )?;
        check_code(&value, "search/type")?;
        Ok(parse_search(&value))
    }

    fn detail(&self, http: &HttpSession, room_id: &str) -> Result<LiveRoomDetail, LiveError> {
        let cookie = self.cookie_header(http)?;
        let (buvid3, buvid4) = self.buvid(http)?;
        let url = self.signed_url(
            http,
            "https://api.live.bilibili.com/xlive/web-room/v1/index/getInfoByRoom",
            &[("room_id", room_id)],
        )?;
        let value = http.get_json_raw(
            &url,
            &[
                ("referer", REFERER),
                ("user-agent", ROOM_UA),
                ("cookie", cookie.as_str()),
            ],
        )?;
        let mut detail = parse_detail(&value, buvid3, buvid4, room_id)?;
        if let RoomExtra::Bilibili {
            cookie: slot_cookie,
            uid: slot_uid,
            ..
        } = &mut detail.extra
        {
            *slot_cookie = cookie.clone();
            *slot_uid = cookie
                .split(';')
                .find_map(|part| part.trim().strip_prefix("DedeUserID="))
                .and_then(|value| value.parse().ok())
                .unwrap_or(0);
        }
        // 弹幕 token 拿不到不影响进房，只是没有弹幕。
        if let Ok((token, host)) = self.danmu_info(http, &detail.room_id, &cookie)
            && let RoomExtra::Bilibili {
                token: slot_token,
                host: slot_host,
                ..
            } = &mut detail.extra
        {
            *slot_token = token;
            *slot_host = host;
        }
        Ok(detail)
    }

    fn qualities(
        &self,
        http: &HttpSession,
        detail: &LiveRoomDetail,
    ) -> Result<Vec<PlayQuality>, LiveError> {
        let playurl = self.playurl(
            http,
            &detail.room_id,
            &[("format", "0,1,2"), ("codec", "0,1")],
        )?;
        parse_qualities(&playurl)
    }

    fn recommend(
        &self,
        http: &HttpSession,
        page: u32,
        _sign: &QuerySign,
    ) -> Result<Vec<LiveRoomItem>, LiveError> {
        let cookie = self.cookie_header(http)?;
        let page = page.to_string();
        let url = self.signed_url(
            http,
            "https://api.live.bilibili.com/xlive/web-interface/v1/second/getListByArea",
            &[
                ("platform", "web"),
                ("sort", "online"),
                ("page_size", "30"),
                ("page", page.as_str()),
            ],
        )?;
        let value = http.get_json_raw(
            &url,
            &[
                ("referer", REFERER),
                ("user-agent", ROOM_UA),
                ("cookie", cookie.as_str()),
            ],
        )?;
        check_code(&value, "getListByArea")?;
        Ok(parse_rooms(&value, "data.list"))
    }

    fn categories(&self, http: &HttpSession) -> Result<Vec<LiveCategory>, LiveError> {
        let cookie = self.cookie_header(http)?;
        let value = http.get_json(
            "https://api.live.bilibili.com/room/v1/Area/getList",
            &[("need_entrance", "1"), ("parent_id", "0")],
            &[
                ("referer", REFERER),
                ("user-agent", ROOM_UA),
                ("cookie", cookie.as_str()),
            ],
        )?;
        check_code(&value, "Area/getList")?;
        Ok(parse_categories(&value))
    }

    fn category_rooms(
        &self,
        http: &HttpSession,
        category: &LiveSubCategory,
        page: u32,
        _sign: &QuerySign,
    ) -> Result<Vec<LiveRoomItem>, LiveError> {
        let cookie = self.cookie_header(http)?;
        let page = page.to_string();
        let value = http.get_json(
            "https://api.live.bilibili.com/room/v1/Area/getRoomList",
            &[
                ("platform", "web"),
                ("parent_area_id", category.parent_id.as_str()),
                ("area_id", category.id.as_str()),
                ("page", page.as_str()),
                ("page_size", "30"),
            ],
            &[
                ("referer", REFERER),
                ("user-agent", ROOM_UA),
                ("cookie", cookie.as_str()),
            ],
        )?;
        check_code(&value, "Area/getRoomList")?;
        Ok(parse_rooms(&value, "data"))
    }

    fn play(
        &self,
        http: &HttpSession,
        detail: &LiveRoomDetail,
        quality: &PlayQuality,
        _hevc: bool,
    ) -> Result<PlayUrls, LiveError> {
        let QualityData::Bilibili { qn } = quality.data else {
            return Err(LiveError::parse("清晰度句柄与平台不匹配"));
        };
        let qn_text = qn.to_string();
        // 2K / 4K 有时只在 HEVC 或 HLS 里提供，只问 AVC+FLV 会被降级到 1080P。
        let playurl = self.playurl(
            http,
            &detail.room_id,
            &[
                ("format", "0,1,2"),
                ("codec", "0,1"),
                ("qn", qn_text.as_str()),
            ],
        )?;
        parse_play_urls(&playurl, Some(qn))
    }

    fn send_danmaku(
        &self,
        http: &HttpSession,
        detail: &LiveRoomDetail,
        text: &str,
    ) -> Result<(), LiveError> {
        // 发弹幕用的是 Cookie 里的 bili_jct（CSRF token），匿名态一定没有。
        let cookie = http.cookie().unwrap_or_default();
        let csrf = cookie_value(cookie, "bili_jct").ok_or_else(|| {
            LiveError::unsupported("发送弹幕需要先登录哔哩哔哩账号（缺少 bili_jct）")
        })?;
        let full_cookie = self.cookie_header(http)?;
        let value = http.post_form(
            "https://api.live.bilibili.com/msg/send",
            &[
                ("bubble", "0".to_string()),
                ("msg", text.to_string()),
                ("color", "16777215".to_string()),
                ("mode", "1".to_string()),
                ("fontsize", "25".to_string()),
                ("rnd", now_secs().to_string()),
                ("roomid", detail.room_id.clone()),
                ("csrf", csrf.clone()),
                ("csrf_token", csrf),
            ],
            &[
                (
                    "referer",
                    &format!("https://live.bilibili.com/{}", detail.room_id),
                ),
                ("user-agent", ROOM_UA),
                ("cookie", full_cookie.as_str()),
            ],
        )?;
        // 0 = 成功；10030 是「发送过于频繁」，其余按平台原文返回。
        let code = value.get("code").and_then(Value::as_i64).unwrap_or(-1);
        if code == 0 {
            return Ok(());
        }
        let message = value
            .get("message")
            .or_else(|| value.get("msg"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if code == -101 {
            return Err(LiveError::unsupported("登录态已失效，请重新登录哔哩哔哩"));
        }
        Err(LiveError::protocol(format!(
            "B 站拒绝发送弹幕 code={code} {message}"
        )))
    }
}

/// 从 Cookie 串里取一个键值（`a=1; b=2` 这种格式）。
pub fn cookie_value(cookie: &str, key: &str) -> Option<String> {
    cookie
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find(|(name, _)| *name == key)
        .map(|(_, value)| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hls线路带上码流编码() {
        let playurl = json!({
            "stream": [
                {
                    "protocol_name": "http_hls",
                    "format": [{
                        "codec": [{
                            "codecid": 12,
                            "codecs": "hvc1.1.6.L150.90",
                            "current_qn": 10000,
                            "base_url": "/live-bvc/a.m3u8",
                            "url_info": [{"host": "https://cdn.example", "extra": "?k=1"}]
                        }]
                    }]
                },
                {
                    "protocol_name": "http_stream",
                    "format": [{
                        "codec": [{
                            "codecid": 7,
                            "current_qn": 10000,
                            "base_url": "/live-bvc/a.flv",
                            "url_info": [{"host": "https://cdn.example", "extra": ""}]
                        }]
                    }]
                }
            ]
        });
        let urls = parse_play_urls(&playurl, Some(10000)).expect("解析失败");
        assert_eq!(urls.urls, vec!["https://cdn.example/live-bvc/a.flv"]);
        assert_eq!(urls.hls_urls, vec!["https://cdn.example/live-bvc/a.m3u8?k=1"]);
        assert_eq!(urls.hls_codec, "hvc1.1.6.L150.90");
    }

    #[test]
    fn 登录cookie已带buvid时不重复拼接() {
        let site = BilibiliSite::new();
        let http = HttpSession::new().with_cookie("SESSDATA=s; buvid3=b3; buvid4=b4");
        assert_eq!(
            site.cookie_header(&http).expect("拼接失败"),
            "SESSDATA=s; buvid3=b3; buvid4=b4"
        );
    }
}
