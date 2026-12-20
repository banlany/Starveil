// 账号与登录。
use crate::*;

use reqwest::header::HeaderMap;
use reqwest::redirect::Policy;
use serde::Serialize;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use url::Url;

#[derive(Serialize, Clone)]
pub(crate) struct LoginUser {
    logged_in: bool,
    name: String,
    avatar: String,
    uid: String,
    message: String,
}

#[derive(Serialize)]
pub(crate) struct QrPayload {
    url: String,
    key: String,
}

#[derive(Serialize)]
pub(crate) struct QrPollResult {
    status: String,
    message: String,
    cookie: Option<String>,
    user: Option<LoginUser>,
    /// 登录 Cookie 的到期时间（毫秒时间戳），取认证字段里最早到期的一个；未知为 None。
    expires_at: Option<i64>,
}

async fn build_core(cookie: String) -> Result<Arc<LiveCore>, String> {
    tauri::async_runtime::spawn_blocking(move || Arc::new(LiveCore::new().with_cookie(cookie)))
        .await
        .map_err(|error| format!("创建平台会话失败：{error}"))
}

/// 各平台登录入口：(打开地址, 窗口标题, 读取 Cookie 的地址列表)。
/// 列表按优先级排列，同名 Cookie 取靠前地址的值。
/// 每个地址须与登录页同域或为父域，否则 Cookie 会被过滤。
fn login_page(platform: Platform) -> Option<(&'static str, &'static str, &'static [&'static str])> {
    match platform {
        Platform::Bilibili => Some((
            "https://passport.bilibili.com/login",
            "登录哔哩哔哩",
            &["https://www.bilibili.com"],
        )),
        Platform::Douyu => Some((
            "https://passport.douyu.com/index/login",
            "登录斗鱼",
            &["https://www.douyu.com", "https://passport.douyu.com"],
        )),
        Platform::Douyin => Some((
            "https://live.douyin.com/",
            "登录抖音",
            &["https://live.douyin.com"],
        )),
        Platform::Kuaishou => Some((
            "https://passport.kuaishou.com/pc/account/login/?sid=kuaishou.live.web",
            "登录快手",
            &["https://live.kuaishou.com", "https://passport.kuaishou.com"],
        )),
        Platform::Huya => Some((
            "https://www.huya.com/",
            "登录虎牙",
            &["https://www.huya.com"],
        )),
    }
}

fn login_window_label(platform: Platform) -> String {
    format!("login-{}", platform.id())
}

/// 新窗口的 WebView2 environment 参数须与主窗口完全一致，否则创建失败。
/// 主窗口参数见 tauri.conf.json 的 `additionalBrowserArgs`，改一处须同步另一处。
#[cfg(desktop)]
const LOGIN_BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --enable-features=OverlayScrollbar";

#[derive(Serialize)]
pub(crate) struct LoginCapture {
    user: LoginUser,
    cookie: String,
    window_open: bool,
    /// 登录 Cookie 的到期时间（毫秒时间戳），取认证字段里最早到期的一个；未知为 None。
    expires_at: Option<i64>,
}

/// 读 Cookie 时按名字判断字段是否存在（值里可能有 `=`，所以只切第一个）。
fn cookie_has_field(cookie: &str, name: &str) -> bool {
    cookie.split(';').any(|part| {
        part.trim().split_once('=').is_some_and(|(key, value)| {
            key.trim().eq_ignore_ascii_case(name) && !value.trim().is_empty()
        })
    })
}

fn cookie_field<'a>(cookie: &'a str, name: &str) -> Option<&'a str> {
    cookie.split(';').find_map(|part| {
        let (key, value) = part.trim().split_once('=')?;
        (key.trim().eq_ignore_ascii_case(name) && !value.trim().is_empty()).then_some(value.trim())
    })
}

fn not_logged(message: impl Into<String>) -> LoginUser {
    LoginUser {
        logged_in: false,
        name: String::new(),
        avatar: String::new(),
        uid: String::new(),
        message: message.into(),
    }
}

/// Cookie 里的昵称可能是 URL 编码的 UTF-8。
fn decode_cookie_text(raw: &str) -> String {
    if !raw.contains('%') && !raw.contains('+') {
        return raw.to_string();
    }
    url::form_urlencoded::parse(format!("v={raw}").as_bytes())
        .find_map(|(key, value)| (key == "v").then(|| value.into_owned()))
        .unwrap_or_else(|| raw.to_string())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .unwrap_or(0)
}

/// 取更早的到期时间；任一方未知时用另一方。
fn min_expiry(current: Option<i64>, next: Option<i64>) -> Option<i64> {
    match (current, next) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (Some(a), None) => Some(a),
        (None, next) => next,
    }
}

/// 决定登录有效期的 Cookie 字段。到期时间取其中最早到期的一个。
fn auth_cookie_names(platform: Platform) -> &'static [&'static str] {
    match platform {
        Platform::Bilibili => &["SESSDATA", "bili_jct"],
        Platform::Douyu => &["acf_auth", "dy_auth"],
        Platform::Douyin => &["sessionid", "sessionid_ss", "sid_guard", "sid_tt"],
        Platform::Kuaishou => &["userId", "kuaishou.live.web_st", "kuaishou.web.cp.api_st"],
        Platform::Huya => &["udb_biztoken"],
    }
}

fn cookie_expires_ms(cookie: &tauri::webview::cookie::Cookie<'_>) -> Option<i64> {
    if let Some(expires) = cookie.expires_datetime() {
        return Some(expires.unix_timestamp().saturating_mul(1000));
    }
    cookie
        .max_age()
        .map(|max_age| now_ms().saturating_add(max_age.whole_seconds().saturating_mul(1000)))
}

/// 从响应 `Set-Cookie` 里读指定 Cookie 的最早到期时间。只有 Max-Age 时按当前时间换算。
fn set_cookie_expires_ms(headers: &HeaderMap, names: &[&str]) -> Option<i64> {
    let mut earliest: Option<i64> = None;
    for value in headers.get_all("set-cookie").iter() {
        let Ok(text) = value.to_str() else {
            continue;
        };
        let Ok(parsed) = tauri::webview::cookie::Cookie::parse(text.to_string()) else {
            continue;
        };
        if !names.iter().any(|name| *name == parsed.name()) {
            continue;
        }
        earliest = min_expiry(earliest, cookie_expires_ms(&parsed));
    }
    earliest
}

/// 读 URL 查询串里的过期时间（如 B 站回调地址的 `Expires`），秒或毫秒都能识别。
fn url_expires_ms(url: &str, key: &str) -> Option<i64> {
    let value = Url::parse(url)
        .ok()?
        .query_pairs()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.into_owned())?;
    let timestamp: i64 = value.trim().parse().ok()?;
    if timestamp <= 0 {
        return None;
    }
    Some(if timestamp > 100_000_000_000 {
        timestamp
    } else {
        timestamp.saturating_mul(1000)
    })
}

/// 按平台校验登录态：B 站 / 斗鱼 / 抖音做在线校验，其余只查关键字段。
fn login_user(platform: Platform, cookie: &str) -> Result<LoginUser, String> {
    if cookie.trim().is_empty() {
        return Ok(web_login_user(platform, ""));
    }
    match platform {
        Platform::Bilibili if cookie_has_field(cookie, "SESSDATA") => bili_user(cookie),
        Platform::Douyu
            if cookie_has_field(cookie, "acf_auth") || cookie_has_field(cookie, "dy_auth") =>
        {
            douyu_user(cookie)
        }
        Platform::Douyin if web_login_user(platform, cookie).logged_in => douyin_user(cookie),
        _ => Ok(web_login_user(platform, cookie)),
    }
}

/// 抖音登录态探针：会话过期时 `error_code` 非 0（如 1 提示「会话过期，请重新登录」）。
fn douyin_user(cookie: &str) -> Result<LoginUser, String> {
    let base = web_login_user(Platform::Douyin, cookie);
    if !base.logged_in {
        return Ok(base);
    }
    let http = HttpSession::new().with_cookie(cookie.trim());
    let value = http
        .get_json(
            "https://www.douyin.com/passport/web/account/info/",
            &[],
            &[
                ("user-agent", DESKTOP_UA),
                ("referer", "https://www.douyin.com/"),
            ],
        )
        .map_err(fail)?;
    let data = value.get("data").cloned().unwrap_or(Value::Null);
    if data
        .get("error_code")
        .and_then(Value::as_i64)
        .is_some_and(|code| code != 0)
    {
        let message = data
            .get("description")
            .and_then(Value::as_str)
            .filter(|text| !text.is_empty())
            .unwrap_or("抖音 Cookie 无效或已过期");
        return Ok(not_logged(message));
    }
    // 认不出用户字段时按字段校验通过处理，不据此判失效。
    let uid = data
        .get("user_id_str")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| match data.get("user_id") {
            Some(Value::String(text)) => Some(text.clone()),
            Some(Value::Number(number)) => Some(number.to_string()),
            _ => None,
        })
        .or_else(|| data.get("uid").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    let name = data
        .get("nickname")
        .or_else(|| data.get("screen_name"))
        .or_else(|| data.get("user_name"))
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    let avatar = data
        .get("avatar_url")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
        .or_else(|| {
            data.pointer("/avatar_thumb/url_list/0")
                .and_then(Value::as_str)
                .filter(|text| !text.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_default();
    Ok(LoginUser {
        logged_in: true,
        name: name.unwrap_or(base.name),
        avatar,
        uid: if uid.is_empty() { base.uid } else { uid },
        message: "已登录".to_string(),
    })
}

/// 快手/虎牙没有免签名的在线校验接口，只能按登录凭据是否存在来判断。
/// 这一步只做提示，不拦人：Cookie 是否真的可用，取流或发弹幕时平台会给出答案。
fn web_login_user(platform: Platform, cookie: &str) -> LoginUser {
    let (fields, fallback_name): (&[&str], &str) = match platform {
        Platform::Douyin => (&["sessionid", "sessionid_ss", "sid_guard"], "抖音账号"),
        Platform::Kuaishou => (
            &["userId", "kuaishou.live.web_st", "kuaishou.web.cp.api_st"],
            "快手账号",
        ),
        Platform::Douyu => (&["acf_auth", "dy_auth"], "斗鱼账号"),
        Platform::Bilibili => (&["SESSDATA"], "B 站用户"),
        Platform::Huya => (&["udb_biztoken"], "虎牙账号"),
    };
    let logged_in = fields.iter().any(|field| cookie_has_field(cookie, field));
    if !logged_in {
        return not_logged(if cookie.trim().is_empty() {
            "登录窗口里还没有 Cookie，请先完成扫码或账号登录"
        } else {
            "没有检测到登录凭据，请确认窗口里已经登录成功（不是停在扫码页）"
        });
    }
    let uid = match platform {
        Platform::Douyu => cookie_field(cookie, "acf_uid"),
        Platform::Huya => cookie_field(cookie, "yyuid").or_else(|| cookie_field(cookie, "udb_uid")),
        Platform::Kuaishou => cookie_field(cookie, "userId"),
        Platform::Bilibili => cookie_field(cookie, "DedeUserID"),
        Platform::Douyin => None,
    }
    .unwrap_or("")
    .to_string();
    let nickname = match platform {
        Platform::Douyu => cookie_field(cookie, "acf_nickname").map(decode_cookie_text),
        Platform::Huya => cookie_field(cookie, "udb_passport")
            .or_else(|| cookie_field(cookie, "username"))
            .map(decode_cookie_text),
        _ => None,
    }
    .filter(|name| !name.is_empty());
    LoginUser {
        logged_in: true,
        name: nickname.unwrap_or_else(|| fallback_name.to_string()),
        avatar: String::new(),
        uid,
        message: format!("已读取登录 Cookie（{} 字符）", cookie.trim().len()),
    }
}

fn bili_user(cookie: &str) -> Result<LoginUser, String> {
    let http = HttpSession::new().with_cookie(cookie);
    let value = http
        .get_json(
            "https://api.bilibili.com/x/web-interface/nav",
            &[],
            &[("user-agent", DESKTOP_UA), ("referer", BILIBILI_REFERER)],
        )
        .map_err(fail)?;
    let code = value.get("code").and_then(Value::as_i64).unwrap_or(-1);
    let data = value.get("data").cloned().unwrap_or(Value::Null);
    let logged_in = code == 0
        && data
            .get("isLogin")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    if !logged_in {
        let message = value
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("B 站 Cookie 无效或已过期");
        return Ok(LoginUser {
            logged_in: false,
            name: String::new(),
            avatar: String::new(),
            uid: String::new(),
            message: message.to_string(),
        });
    }
    Ok(LoginUser {
        logged_in: true,
        name: data
            .get("uname")
            .and_then(Value::as_str)
            .unwrap_or("B 站用户")
            .to_string(),
        avatar: data
            .get("face")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        uid: data
            .get("mid")
            .and_then(Value::as_u64)
            .map(|mid| mid.to_string())
            .unwrap_or_default(),
        message: "已登录".to_string(),
    })
}

const BILI_COOKIE_KEYS: [&str; 8] = [
    "SESSDATA",
    "bili_jct",
    "DedeUserID",
    "DedeUserID__ckMd5",
    "sid",
    "buvid3",
    "buvid4",
    "b_nut",
];

fn bili_cookie_parts_from_url(url: &str) -> Vec<String> {
    let Ok(parsed) = url::Url::parse(url) else {
        return Vec::new();
    };
    let mut parts = Vec::new();
    for (key, value) in parsed.query_pairs() {
        if BILI_COOKIE_KEYS.contains(&key.as_ref()) {
            parts.push(format!("{key}={value}"));
        }
    }
    parts
}

fn bili_cookie_parts_from_headers(headers: &reqwest::header::HeaderMap) -> Vec<String> {
    let mut parts = Vec::new();
    for value in headers.get_all("set-cookie").iter() {
        let Ok(text) = value.to_str() else {
            continue;
        };
        // 只取 name=value，忽略 Path/Domain/HttpOnly 等属性。
        let Some(first) = text.split(';').next() else {
            continue;
        };
        let Some((name, value)) = first.split_once('=') else {
            continue;
        };
        if BILI_COOKIE_KEYS.contains(&name) && !value.is_empty() {
            parts.push(format!("{name}={value}"));
        }
    }
    parts
}

fn merge_bili_cookies(url: &str, headers: &reqwest::header::HeaderMap) -> Result<String, String> {
    let mut merged: Vec<(String, String)> = Vec::new();
    for part in bili_cookie_parts_from_headers(headers)
        .into_iter()
        .chain(bili_cookie_parts_from_url(url))
    {
        let Some((name, value)) = part.split_once('=') else {
            continue;
        };
        if let Some(existing) = merged.iter_mut().find(|(key, _)| key == name) {
            existing.1 = value.to_string();
        } else {
            merged.push((name.to_string(), value.to_string()));
        }
    }
    if !merged.iter().any(|(name, _)| name == "SESSDATA") {
        return Err("B 站登录成功但没有返回 SESSDATA，请改用 Cookie 登录".to_string());
    }
    Ok(merged
        .into_iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; "))
}

fn login_client() -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .connect_timeout(std::time::Duration::from_secs(8))
        .redirect(Policy::none())
        .user_agent(DESKTOP_UA)
        .build()
        .map_err(|error| format!("初始化 HTTP 客户端失败：{error}"))
}

fn response_cookie_pairs(headers: &HeaderMap) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    for value in headers.get_all("set-cookie").iter() {
        let Ok(text) = value.to_str() else {
            continue;
        };
        let Some(first) = text.split(';').next() else {
            continue;
        };
        let Some((name, value)) = first.split_once('=') else {
            continue;
        };
        let (name, value) = (name.trim(), value.trim());
        if !name.is_empty() && !value.is_empty() {
            pairs.push((name.to_string(), value.to_string()));
        }
    }
    pairs
}

fn merge_cookie_pairs(target: &mut Vec<(String, String)>, incoming: &[(String, String)]) {
    for (name, value) in incoming {
        if let Some(existing) = target.iter_mut().find(|(key, _)| key == name) {
            existing.1 = value.clone();
        } else {
            target.push((name.clone(), value.clone()));
        }
    }
}

fn join_cookie_pairs(pairs: &[(String, String)]) -> String {
    pairs
        .iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ")
}

fn is_douyu_qr_code(code: &str) -> bool {
    code.len() == 32 && code.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn is_douyu_url(url: &Url) -> bool {
    url.scheme() == "https"
        && url
            .host_str()
            .is_some_and(|host| host == "douyu.com" || host.ends_with(".douyu.com"))
}

fn qr_state(status: &str, message: &str) -> QrPollResult {
    QrPollResult {
        status: status.to_string(),
        message: message.to_string(),
        cookie: None,
        user: None,
        expires_at: None,
    }
}

/// 斗鱼扫码确认后回调地址会经过多次 302，登录 Cookie 分布在各跳的 Set-Cookie。
/// 手动逐跳请求，把每一跳的 Set-Cookie 合起来。
fn douyu_exchange_login(raw_url: &str) -> Result<(Vec<(String, String)>, Option<i64>), String> {
    let mut current =
        Url::parse(raw_url).map_err(|error| format!("斗鱼登录回调地址无效：{error}"))?;
    if !is_douyu_url(&current) {
        return Err("斗鱼登录回调地址不属于斗鱼域名".to_string());
    }
    let client = login_client()?;
    let mut cookies: Vec<(String, String)> = Vec::new();
    let mut expires_at: Option<i64> = None;
    for _ in 0..8 {
        let mut request = client
            .get(current.clone())
            .header("user-agent", DESKTOP_UA)
            .header("referer", "https://passport.douyu.com/index/login");
        if !cookies.is_empty() {
            request = request.header("cookie", join_cookie_pairs(&cookies));
        }
        let response = request
            .send()
            .map_err(|error| format!("请求斗鱼登录回调失败：{error}"))?;
        let status = response.status();
        expires_at = min_expiry(
            expires_at,
            set_cookie_expires_ms(response.headers(), auth_cookie_names(Platform::Douyu)),
        );
        merge_cookie_pairs(&mut cookies, &response_cookie_pairs(response.headers()));
        if status.is_redirection() {
            let next = response
                .headers()
                .get("location")
                .and_then(|value| value.to_str().ok())
                .and_then(|location| current.join(location).ok())
                .ok_or_else(|| "斗鱼登录回调缺少跳转地址".to_string())?;
            if !is_douyu_url(&next) {
                return Err("斗鱼登录回调跳转到了非斗鱼域名".to_string());
            }
            current = next;
            continue;
        }
        if status.is_client_error() || status.is_server_error() {
            return Err(format!("斗鱼登录回调返回 HTTP {}", status.as_u16()));
        }
        // 终点响应是 JSONP，Cookie 已从各跳的 Set-Cookie 收齐。
        let _ = response.bytes();
        return Ok((cookies, expires_at));
    }
    Err("斗鱼登录回调跳转次数过多".to_string())
}

fn douyu_qr_generate() -> Result<QrPayload, String> {
    let client = login_client()?;
    let response = client
        .post("https://passport.douyu.com/scan/generateCode")
        .header("referer", "https://passport.douyu.com/index/login")
        .header("origin", "https://passport.douyu.com")
        .header("x-requested-with", "XMLHttpRequest")
        .header("content-type", "application/x-www-form-urlencoded")
        .body("client_id=1&isMultiAccount=0")
        .send()
        .map_err(|error| format!("获取斗鱼二维码失败：{error}"))?;
    let status = response.status();
    let text = response
        .text()
        .map_err(|error| format!("读取斗鱼二维码响应失败：{error}"))?;
    if !status.is_success() {
        return Err(format!("斗鱼二维码接口返回 HTTP {}", status.as_u16()));
    }
    let value: Value = serde_json::from_str(&text)
        .map_err(|_| format!("斗鱼二维码接口返回的不是 JSON（HTTP {}）", status.as_u16()))?;
    let Some(error) = value.get("error").and_then(Value::as_i64) else {
        return Err("斗鱼二维码接口响应缺少状态字段".to_string());
    };
    if error != 0 {
        let message = value
            .get("msg")
            .and_then(Value::as_str)
            .unwrap_or("请求失败");
        return Err(format!("斗鱼二维码接口报错：{message}"));
    }
    let code = value
        .pointer("/data/code")
        .and_then(Value::as_str)
        .unwrap_or("");
    let url = value
        .pointer("/data/url")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !is_douyu_qr_code(code) || url.is_empty() {
        return Err("斗鱼二维码响应缺少 code 或 url".to_string());
    }
    Ok(QrPayload {
        url: url.to_string(),
        key: code.to_string(),
    })
}

fn douyu_qr_poll(code: &str) -> Result<QrPollResult, String> {
    if !is_douyu_qr_code(code) {
        return Err("斗鱼二维码 code 无效".to_string());
    }
    let client = login_client()?;
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let url = format!("https://passport.douyu.com/japi/scan/auth?time={millis}&code={code}");
    let response = client
        .get(&url)
        .header("referer", "https://passport.douyu.com/index/login")
        .header("x-requested-with", "XMLHttpRequest")
        .send()
        .map_err(|error| format!("轮询斗鱼扫码状态失败：{error}"))?;
    let status = response.status();
    let poll_expires_at =
        set_cookie_expires_ms(response.headers(), auth_cookie_names(Platform::Douyu));
    let poll_cookies = response_cookie_pairs(response.headers());
    let text = response
        .text()
        .map_err(|error| format!("读取斗鱼扫码响应失败：{error}"))?;
    if !status.is_success() {
        return Err(format!("斗鱼扫码接口返回 HTTP {}", status.as_u16()));
    }
    let value: Value = serde_json::from_str(&text)
        .map_err(|_| format!("斗鱼扫码接口返回的不是 JSON（HTTP {}）", status.as_u16()))?;
    let Some(error) = value.get("error").and_then(Value::as_i64) else {
        return Err("斗鱼扫码响应缺少状态字段".to_string());
    };
    let fallback = value.get("msg").and_then(Value::as_str).unwrap_or("");
    match error {
        0 => {
            let exchange_url = value
                .pointer("/data/url")
                .and_then(Value::as_str)
                .filter(|url| !url.is_empty())
                .ok_or_else(|| "斗鱼登录确认成功但没有返回回调地址".to_string())?;
            let (exchange_cookies, exchange_expires_at) = douyu_exchange_login(exchange_url)?;
            let mut merged = poll_cookies;
            merge_cookie_pairs(&mut merged, &exchange_cookies);
            let cookie = join_cookie_pairs(&merged);
            if !cookie_has_field(&cookie, "acf_auth") && !cookie_has_field(&cookie, "acf_uid") {
                return Err("斗鱼登录成功但没有获取到登录 Cookie".to_string());
            }
            let user = match douyu_user(&cookie) {
                Ok(user) if user.logged_in => user,
                Ok(user) => return Err(format!("斗鱼登录 Cookie 校验失败：{}", user.message)),
                Err(_) => web_login_user(Platform::Douyu, &cookie),
            };
            Ok(QrPollResult {
                status: "authorized".to_string(),
                message: "登录成功".to_string(),
                cookie: Some(cookie),
                user: Some(LoginUser {
                    message: "登录成功".to_string(),
                    ..user
                }),
                expires_at: min_expiry(poll_expires_at, exchange_expires_at),
            })
        }
        1 => Ok(qr_state("scanned", "已扫码，请在手机上确认")),
        -2 => Ok(qr_state("waiting", "等待扫码")),
        -1 => Ok(qr_state("expired", "二维码已过期，请刷新")),
        _ => Ok(qr_state(
            "error",
            if fallback.is_empty() {
                "扫码登录失败"
            } else {
                fallback
            },
        )),
    }
}

/// 用关注列表探针校验斗鱼 Cookie：未登录时 HTTP 200、error=-1。
fn douyu_user(cookie: &str) -> Result<LoginUser, String> {
    let cookie = cookie.trim();
    if cookie.is_empty() {
        return Ok(not_logged("请先粘贴斗鱼 Cookie"));
    }
    let http = HttpSession::new().with_cookie(cookie);
    let value = http
        .get_json(
            "https://www.douyu.com/wgapi/livenc/liveweb/follow/top3",
            &[],
            &[
                ("user-agent", DESKTOP_UA),
                ("referer", "https://www.douyu.com/"),
            ],
        )
        .map_err(fail)?;
    let error = value.get("error").and_then(Value::as_i64).unwrap_or(-1);
    if error != 0 {
        return Ok(not_logged("斗鱼 Cookie 无效或已过期"));
    }
    let user = web_login_user(Platform::Douyu, cookie);
    if !user.logged_in {
        return Ok(not_logged("斗鱼 Cookie 缺少 acf_auth 或 dy_auth"));
    }
    Ok(LoginUser {
        message: "已登录".to_string(),
        ..user
    })
}

#[tauri::command]
pub(crate) async fn set_cookie(
    state: State<'_, AppState>,
    platform: String,
    cookie: String,
) -> Result<(), String> {
    let platform = parse_platform(&platform)?;
    let cookie = cookie.trim().to_string();
    let core = build_core(cookie.clone()).await?;
    state.store_cookie(platform, cookie, core);
    Ok(())
}

#[tauri::command]
pub(crate) async fn clear_cookie(
    state: State<'_, AppState>,
    platform: String,
) -> Result<(), String> {
    let platform = parse_platform(&platform)?;
    let core = build_core(String::new()).await?;
    state.store_cookie(platform, String::new(), core);
    Ok(())
}

/// 打开独立登录窗口，与主窗口共享 WebView2 用户数据目录与 Cookie。
#[tauri::command]
pub(crate) async fn open_login_window(app: AppHandle, platform: String) -> Result<(), String> {
    let platform = parse_platform(&platform)?;
    let (url, title, _) =
        login_page(platform).ok_or_else(|| format!("{}暂不支持账号登录", platform.name()))?;
    let label = login_window_label(platform);
    // 同一 label 只能有一个窗口，先关掉旧的那个。
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.close();
    }
    let parsed: tauri::Url = url
        .parse()
        .map_err(|error| format!("登录地址无效：{error}"))?;
    // 虎牙是桌面版整页，窄窗口里登录入口会被挤到屏幕外。
    let (width, height) = if platform == Platform::Huya {
        (960.0, 760.0)
    } else {
        (520.0, 800.0)
    };
    // `additional_browser_args` 与 `center` 只在桌面端存在，按平台分别加。
    #[allow(unused_mut)]
    let mut builder =
        tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::External(parsed))
            .title(title)
            .inner_size(width, height)
            .min_inner_size(400.0, 560.0);
    #[cfg(desktop)]
    {
        builder = builder.additional_browser_args(LOGIN_BROWSER_ARGS).center();
    }
    builder
        .build()
        .map_err(|error| format!("打开登录窗口失败：{error}"))?;
    Ok(())
}

/// 从登录窗口（`window_only` 为 false 时未开则回退主窗口）读取该平台 Cookie。
#[tauri::command]
pub(crate) async fn capture_login(
    app: AppHandle,
    platform: String,
    window_only: bool,
) -> Result<LoginCapture, String> {
    let platform = parse_platform(&platform)?;
    let (_, _, cookie_urls) =
        login_page(platform).ok_or_else(|| format!("{}暂不支持账号登录", platform.name()))?;
    let label = login_window_label(platform);
    let login_window = app.get_webview_window(&label);
    let window_open = login_window.is_some();
    let window = match (login_window.clone(), window_only) {
        (Some(window), _) => Some(window),
        (None, true) => None,
        (None, false) => app.get_webview_window("main"),
    };
    let Some(window) = window else {
        return Ok(LoginCapture {
            user: not_logged("登录窗口已关闭"),
            cookie: String::new(),
            window_open: false,
            expires_at: None,
        });
    };
    let mut pairs: Vec<(String, String)> = Vec::new();
    let mut expires_at: Option<i64> = None;
    let auth_names = auth_cookie_names(platform);
    for cookie_url in cookie_urls {
        let url: tauri::Url = cookie_url
            .parse()
            .map_err(|error| format!("读取地址无效：{error}"))?;
        let cookies = window
            .cookies_for_url(url)
            .map_err(|error| format!("读取 Cookie 失败：{error}"))?;
        for item in cookies {
            let (name, value) = (item.name(), item.value());
            if name.is_empty() || value.is_empty() || name.contains(['\r', '\n']) {
                continue;
            }
            // 剔除 Cookie 值里的换行：它会破坏 HTTP 头。
            if value.contains(['\r', '\n']) {
                continue;
            }
            if auth_names.iter().any(|item| *item == name) {
                expires_at = min_expiry(expires_at, cookie_expires_ms(&item));
            }
            // 靠前地址优先，避免父域与子域的重复字段互相覆盖。
            if pairs.iter().any(|(existing, _)| existing == name) {
                continue;
            }
            pairs.push((name.to_string(), value.to_string()));
        }
    }
    let cookie = join_cookie_pairs(&pairs);
    let user = tauri::async_runtime::spawn_blocking({
        let cookie = cookie.clone();
        move || login_user(platform, &cookie)
    })
    .await
    .map_err(|error| format!("验证登录态失败：{error}"))?
    .unwrap_or_else(|_| web_login_user(platform, &cookie));
    if user.logged_in {
        // 只收掉独立登录窗口。回退到主窗口时读到的是共享 Cookie，
        // 这里关窗会把整个界面关掉。
        if let Some(window) = login_window {
            let _ = window.close();
        }
    }
    Ok(LoginCapture {
        user,
        cookie,
        window_open,
        expires_at,
    })
}

#[tauri::command]
pub(crate) async fn login_status(platform: String, cookie: String) -> Result<LoginUser, String> {
    let platform = parse_platform(&platform)?;
    tauri::async_runtime::spawn_blocking(move || login_user(platform, &cookie))
        .await
        .map_err(|error| format!("任务执行失败：{error}"))?
}

fn bili_qr_generate() -> Result<QrPayload, String> {
    let http = HttpSession::new();
    let value = http
        .get_json(
            "https://passport.bilibili.com/x/passport-login/web/qrcode/generate",
            &[],
            &[
                ("user-agent", DESKTOP_UA),
                ("referer", BILIBILI_REFERER),
                ("origin", "https://www.bilibili.com"),
                ("accept", "application/json, text/plain, */*"),
            ],
        )
        .map_err(fail)?;
    let data = value
        .get("data")
        .filter(|data| !data.is_null())
        .ok_or_else(|| {
            format!(
                "B 站二维码接口没有返回数据：{}",
                value
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("接口异常")
            )
        })?;
    let url = data
        .get("url")
        .and_then(Value::as_str)
        .ok_or_else(|| "B 站没有返回二维码地址".to_string())?
        .to_string();
    // 有的返回不带 qrcode_key 字段，但 URL 查询串里一定有。
    let key = data
        .get("qrcode_key")
        .and_then(Value::as_str)
        .map(str::to_string)
        .or_else(|| {
            url::Url::parse(&url).ok().and_then(|parsed| {
                parsed
                    .query_pairs()
                    .find(|(key, _)| key == "qrcode_key")
                    .map(|(_, value)| value.into_owned())
            })
        })
        .ok_or_else(|| "B 站没有返回二维码 key".to_string())?;
    Ok(QrPayload { url, key })
}

fn bili_qr_poll(key: &str) -> Result<QrPollResult, String> {
    let http = HttpSession::new();
    let (value, headers) = http
        .get_json_with_headers(
            "https://passport.bilibili.com/x/passport-login/web/qrcode/poll",
            &[("qrcode_key", key), ("source", "main-fe-header")],
            &[
                ("user-agent", DESKTOP_UA),
                ("referer", BILIBILI_REFERER),
                ("origin", "https://www.bilibili.com"),
                ("accept", "application/json, text/plain, */*"),
            ],
        )
        .map_err(fail)?;
    let data = value.get("data").cloned().unwrap_or(Value::Null);
    if data.is_null() {
        return Err(format!(
            "B 站轮询接口没有返回数据：{}",
            value
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("接口异常")
        ));
    }
    let code = value_i64(data.get("code"));
    match code {
        0 => {
            let url = data.get("url").and_then(Value::as_str).unwrap_or("");
            let cookie = merge_bili_cookies(url, &headers)?;
            let expires_at = min_expiry(
                set_cookie_expires_ms(&headers, auth_cookie_names(Platform::Bilibili)),
                url_expires_ms(url, "Expires"),
            );
            // 扫码成功后用 nav 接口补头像/昵称；nav 偶发风控时仍保留 Cookie。
            let user = bili_user(&cookie).unwrap_or_else(|error| LoginUser {
                logged_in: true,
                name: "B 站用户".to_string(),
                avatar: String::new(),
                uid: String::new(),
                message: error,
            });
            let user = if user.logged_in {
                user
            } else {
                LoginUser {
                    logged_in: true,
                    name: "B 站用户".to_string(),
                    avatar: String::new(),
                    uid: String::new(),
                    message: user.message,
                }
            };
            Ok(QrPollResult {
                status: "authorized".to_string(),
                message: "登录成功".to_string(),
                cookie: Some(cookie),
                user: Some(user),
                expires_at,
            })
        }
        86101 => Ok(qr_state("waiting", "等待扫码")),
        86090 => Ok(qr_state("scanned", "已扫码，请在手机上确认")),
        86038 => Ok(qr_state("expired", "二维码已过期，请刷新")),
        _ => Ok(QrPollResult {
            status: "error".to_string(),
            message: data
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("二维码状态异常")
                .to_string(),
            cookie: None,
            user: None,
            expires_at: None,
        }),
    }
}

#[tauri::command]
pub(crate) async fn login_qr_generate(platform: String) -> Result<QrPayload, String> {
    let platform = parse_platform(&platform)?;
    tauri::async_runtime::spawn_blocking(move || match platform {
        Platform::Bilibili => bili_qr_generate(),
        Platform::Douyu => douyu_qr_generate(),
        _ => Err(format!("{}暂不支持应用内扫码", platform.name())),
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn login_qr_poll(platform: String, key: String) -> Result<QrPollResult, String> {
    let platform = parse_platform(&platform)?;
    tauri::async_runtime::spawn_blocking(move || match platform {
        Platform::Bilibili => bili_qr_poll(&key),
        Platform::Douyu => douyu_qr_poll(&key),
        _ => Err(format!("{}暂不支持应用内扫码", platform.name())),
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}
