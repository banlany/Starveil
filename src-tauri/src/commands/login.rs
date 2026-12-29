// 账号与登录。
use crate::*;

use base64::Engine as _;
use reqwest::header::HeaderMap;
use reqwest::redirect::Policy;
use serde::Serialize;
use std::sync::Arc;
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use url::Url;

#[derive(Serialize)]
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
    /// 平台直接下发二维码图片（data URL）时非空，前端直接展示，不再本地生成。
    #[serde(skip_serializing_if = "String::is_empty")]
    image: String,
}

#[derive(Serialize)]
pub(crate) struct QrPollResult {
    status: String,
    message: String,
    cookie: Option<String>,
    user: Option<LoginUser>,
    /// 轮询过程中需要换下一阶段的 key（快手扫码后进入确认长轮询）。
    #[serde(skip_serializing_if = "Option::is_none")]
    key: Option<String>,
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
            &[
                "https://www.bilibili.com",
                "https://passport.bilibili.com",
                "https://m.bilibili.com",
            ],
        )),
        Platform::Douyu => Some((
            "https://passport.douyu.com/index/login",
            "登录斗鱼",
            &[
                "https://www.douyu.com",
                "https://douyu.com",
                "https://passport.douyu.com",
            ],
        )),
        Platform::Douyin => Some((
            "https://www.douyin.com/",
            "登录抖音",
            &["https://www.douyin.com", "https://douyin.com", "https://live.douyin.com"],
        )),
        Platform::Kuaishou => Some((
            "https://live.kuaishou.com/",
            "登录快手",
            &["https://live.kuaishou.com", "https://kuaishou.com", "https://www.kuaishou.com"],
        )),
        Platform::Huya => Some((
            "https://www.huya.com/",
            "登录虎牙",
            &[
                "https://www.huya.com",
                "https://huya.com",
                "https://du.huya.com",
            ],
        )),
    }
}

#[cfg(desktop)]
fn login_window_label(platform: Platform) -> String {
    format!("login-{}", platform.id())
}

/// 新窗口的 WebView2 environment 参数须与主窗口完全一致，否则创建失败。
/// 主窗口参数见 tauri.conf.json 的 `additionalBrowserArgs`，改一处须同步另一处。
#[cfg(desktop)]
pub(super) const LOGIN_BROWSER_ARGS: &str = "--autoplay-policy=no-user-gesture-required --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --enable-features=OverlayScrollbar";

#[derive(Serialize)]
pub(crate) struct LoginCapture {
    user: LoginUser,
    cookie: String,
    window_open: bool,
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

/// 按登录凭据是否存在判断是否已登录，不做在线校验：Cookie 是否可用由取流与平台行为决定。
fn web_login_user(platform: Platform, cookie: &str) -> LoginUser {
    let (fields, fallback_name): (&[&str], &str) = match platform {
        // 只认会话 Cookie。扫码过程中页面会先写入 sid_guard、passport_assist_user
        // 等中间态字段，拿它当已登录会在流程走完前就保存并关窗。
        Platform::Douyin => (&["sessionid", "sessionid_ss"], "抖音账号"),
        Platform::Kuaishou => (
            &[
                "userId",
                "kuaishou.live.web_st",
                "kuaishou.live.web_at",
                "kuaishou.server.web_st",
                "kuaishou.web.cp.api_st",
                "passToken",
            ],
            "快手账号",
        ),
        Platform::Douyu => (&["acf_auth", "dy_auth"], "斗鱼账号"),
        Platform::Bilibili => (&["SESSDATA"], "B 站用户"),
        Platform::Huya => (&["udb_biztoken", "udb_cred"], "虎牙账号"),
    };
    // 虎牙登出后浏览器可能留下 yyuid=0，不能当成登录态。
    let logged_in = fields.iter().any(|field| cookie_has_field(cookie, field))
        || (platform == Platform::Huya
            && cookie_field(cookie, "yyuid").is_some_and(|value| value != "0"));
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
        return Ok(not_logged(message));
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

/// 扫码已拿到 Cookie 但 nav 风控或未确认登录时，仍保留 Cookie，用占位身份。
fn bili_cookie_user(message: String) -> LoginUser {
    LoginUser {
        logged_in: true,
        name: "B 站用户".to_string(),
        avatar: String::new(),
        uid: String::new(),
        message,
    }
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

fn bili_cookie_pairs_from_url(url: &str) -> Vec<(String, String)> {
    let Ok(parsed) = url::Url::parse(url) else {
        return Vec::new();
    };
    parsed
        .query_pairs()
        .filter(|(key, value)| BILI_COOKIE_KEYS.contains(&key.as_ref()) && !value.is_empty())
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect()
}

fn merge_bili_cookies(url: &str, headers: &HeaderMap) -> Result<String, String> {
    let mut merged: Vec<(String, String)> = Vec::new();
    let from_headers: Vec<(String, String)> = response_cookie_pairs(headers)
        .into_iter()
        .filter(|(name, _)| BILI_COOKIE_KEYS.contains(&name.as_str()))
        .collect();
    merge_cookie_pairs(&mut merged, &from_headers);
    merge_cookie_pairs(&mut merged, &bili_cookie_pairs_from_url(url));
    if !merged.iter().any(|(name, _)| name == "SESSDATA") {
        return Err("B 站登录成功但没有返回 SESSDATA，请改用 Cookie 登录".to_string());
    }
    Ok(join_cookie_pairs(&merged))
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
        key: None,
    }
}

fn qr_state_with_key(status: &str, message: &str, key: String) -> QrPollResult {
    QrPollResult {
        key: Some(key),
        ..qr_state(status, message)
    }
}

/// 斗鱼扫码确认后回调地址会经过多次 302，登录 Cookie 分布在各跳的 Set-Cookie。
/// 手动逐跳请求，把每一跳的 Set-Cookie 合起来。
fn douyu_exchange_login(raw_url: &str) -> Result<Vec<(String, String)>, String> {
    let mut current =
        Url::parse(raw_url).map_err(|error| format!("斗鱼登录回调地址无效：{error}"))?;
    if !is_douyu_url(&current) {
        return Err("斗鱼登录回调地址不属于斗鱼域名".to_string());
    }
    let client = login_client()?;
    let mut cookies: Vec<(String, String)> = Vec::new();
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
        return Ok(cookies);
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
        image: String::new(),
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
            let exchange_cookies = douyu_exchange_login(exchange_url)?;
            let mut merged = poll_cookies;
            merge_cookie_pairs(&mut merged, &exchange_cookies);
            let cookie = join_cookie_pairs(&merged);
            if !cookie_has_field(&cookie, "acf_auth") && !cookie_has_field(&cookie, "acf_uid") {
                return Err("斗鱼登录成功但没有获取到登录 Cookie".to_string());
            }
            let user = web_login_user(Platform::Douyu, &cookie);
            if !user.logged_in {
                return Err(format!("斗鱼登录 Cookie 缺少登录凭据：{}", user.message));
            }
            Ok(QrPollResult {
                status: "authorized".to_string(),
                message: "登录成功".to_string(),
                cookie: Some(cookie),
                user: Some(LoginUser {
                    message: "登录成功".to_string(),
                    ..user
                }),
                key: None,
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

/// 打开独立登录窗口：桌面用 WebView2 窗口，安卓用原生居中弹窗，
/// 都与主 WebView 共享 Cookie 存储。
#[tauri::command]
pub(crate) async fn open_login_window(app: AppHandle, platform: String) -> Result<(), String> {
    let platform = parse_platform(&platform)?;
    let (url, title, _) =
        login_page(platform).ok_or_else(|| format!("{}暂不支持账号登录", platform.name()))?;
    #[cfg(target_os = "android")]
    {
        let result = crate::android::run_on_main_activity(&app, move || {
            crate::android::call_activity_static_text2("openLoginDialog", url, title)
        })?;
        if result.is_empty() {
            return Ok(());
        }
        return Err(result);
    }
    #[cfg(not(target_os = "android"))]
    {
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
}

/// 读出窗口在给定地址上的全部 Cookie，靠前地址优先（与 SimpleLive 一致）。
#[cfg(not(target_os = "android"))]
fn window_cookies(
    window: &tauri::WebviewWindow,
    cookie_urls: &[&str],
) -> Result<Vec<(String, String)>, String> {
    let mut pairs: Vec<(String, String)> = Vec::new();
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
            // Cookie 值里的换行会破坏 HTTP 头。
            if value.contains(['\r', '\n']) {
                continue;
            }
            if pairs.iter().any(|(existing, _)| existing == name) {
                continue;
            }
            pairs.push((name.to_string(), value.to_string()));
        }
    }
    Ok(pairs)
}

/// 登录成功后 Cookie 仍会被后续跳转与页面脚本补齐，连续读到同一份值才收窗口。
/// 每平台记录「上一份 Cookie 与连续相同次数」，第三次相同即视为稳定。
static LOGIN_SETTLE: OnceLock<std::sync::Mutex<std::collections::HashMap<Platform, (String, u8)>>> =
    OnceLock::new();

fn login_cookie_settled(platform: Platform, cookie: &str) -> bool {
    let Ok(mut seen) = LOGIN_SETTLE
        .get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
        .lock()
    else {
        return true;
    };
    match seen.get_mut(&platform) {
        Some((last, count)) if last == cookie => {
            *count = count.saturating_add(1);
            if *count >= 3 {
                seen.remove(&platform);
                true
            } else {
                false
            }
        }
        _ => {
            seen.insert(platform, (cookie.to_string(), 1));
            false
        }
    }
}

fn reset_login_settle(platform: Platform) {
    if let Ok(mut seen) = LOGIN_SETTLE
        .get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
        .lock()
    {
        seen.remove(&platform);
    }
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
    #[cfg(target_os = "android")]
    {
        let window_open = crate::android::run_on_main_activity(&app, || {
            crate::android::call_activity_static("isLoginDialogOpen", &[])
        })
        .unwrap_or(false);
        if window_only && !window_open {
            return Ok(LoginCapture {
                user: not_logged("登录窗口已关闭"),
                cookie: String::new(),
                window_open: false,
            });
        }
        let urls = cookie_urls.join("\n");
        let cookie = crate::android::run_on_main_activity(&app, move || {
            crate::android::call_activity_static_text("captureLoginCookies", &urls)
        })
        .unwrap_or_default()
        .trim()
        .to_string();
        let user = if platform == Platform::Bilibili && cookie_has_field(&cookie, "SESSDATA") {
            // B 站有 nav 接口，能顺便把昵称和头像带出来。
            tauri::async_runtime::spawn_blocking({
                let cookie = cookie.clone();
                move || bili_user(&cookie)
            })
            .await
            .map_err(|error| format!("验证登录态失败：{error}"))?
            .unwrap_or_else(|_| web_login_user(platform, &cookie))
        } else {
            web_login_user(platform, &cookie)
        };
        if user.logged_in && window_open && !login_cookie_settled(platform, &cookie) {
            return Ok(LoginCapture {
                user: not_logged("检测到登录成功，正在读取完整 Cookie…"),
                cookie,
                window_open,
            });
        }
        if !user.logged_in {
            reset_login_settle(platform);
        }
        if user.logged_in && window_open {
            reset_login_settle(platform);
        }
        if user.logged_in && window_open {
            let _ = crate::android::run_on_main_activity(&app, || {
                crate::android::call_activity_static("closeLoginDialog", &[])
            });
        }
        return Ok(LoginCapture {
            user,
            cookie,
            window_open,
        });
    }
    #[cfg(not(target_os = "android"))]
    {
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
            });
        };
        let mut pairs = window_cookies(&window, cookie_urls)?;
        // 快手网页把 kwfv1 放在 localStorage，部分情况下不同步成 Cookie；
        // 搜索与弹幕都认它，缺了就从页面存储补写一份再来读（SimpleLive 同款处理）。
        if platform == Platform::Kuaishou
            && window_open
            && !pairs.iter().any(|(name, _)| name == "kwfv1")
        {
            let script = "try{var v=localStorage.getItem('kwfv1');if(v){document.cookie='kwfv1='+encodeURIComponent(v)+'; path=/; domain=.kuaishou.com; max-age=31536000';}}catch(e){}";
            let _ = window.eval(script);
            std::thread::sleep(Duration::from_millis(60));
            pairs = window_cookies(&window, cookie_urls)?;
        }
        let cookie = join_cookie_pairs(&pairs);
        let user = if platform == Platform::Bilibili && cookie_has_field(&cookie, "SESSDATA") {
            // B 站有 nav 接口，能顺便把昵称和头像带出来。
            tauri::async_runtime::spawn_blocking({
                let cookie = cookie.clone();
                move || bili_user(&cookie)
            })
            .await
            .map_err(|error| format!("验证登录态失败：{error}"))?
            .unwrap_or_else(|_| web_login_user(platform, &cookie))
        } else {
            web_login_user(platform, &cookie)
        };
        if user.logged_in && window_open && !login_cookie_settled(platform, &cookie) {
            return Ok(LoginCapture {
                user: not_logged("检测到登录成功，正在读取完整 Cookie…"),
                cookie,
                window_open,
            });
        }
        if !user.logged_in {
            reset_login_settle(platform);
        }
        if user.logged_in && window_open {
            reset_login_settle(platform);
        }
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
        })
    }
}

#[tauri::command]
pub(crate) async fn login_status(platform: String, cookie: String) -> Result<LoginUser, String> {
    let platform = parse_platform(&platform)?;
    tauri::async_runtime::spawn_blocking(move || match platform {
        Platform::Bilibili => bili_user(&cookie),
        Platform::Douyu | Platform::Douyin | Platform::Kuaishou | Platform::Huya => {
            Ok(web_login_user(platform, &cookie))
        }
    })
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
    Ok(QrPayload {
        url,
        key,
        image: String::new(),
    })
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
            // 扫码成功后用 nav 接口补头像/昵称；nav 偶发风控时仍保留 Cookie。
            let user = match bili_user(&cookie) {
                Ok(user) if user.logged_in => user,
                Ok(user) => bili_cookie_user(user.message),
                Err(error) => bili_cookie_user(error),
            };
            Ok(QrPollResult {
                status: "authorized".to_string(),
                message: "登录成功".to_string(),
                cookie: Some(cookie),
                user: Some(user),
                key: None,
            })
        }
        86101 => Ok(qr_state("waiting", "等待扫码")),
        86090 => Ok(qr_state("scanned", "已扫码，请在手机上确认")),
        86038 => Ok(qr_state("expired", "二维码已过期，请刷新")),
        _ => Ok(qr_state(
            "error",
            data.get("message")
                .and_then(Value::as_str)
                .unwrap_or("二维码状态异常"),
        )),
    }
}


// ---------------------------------------------------------------- 虎牙 / 快手扫码登录

fn scalar_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Number(number)) => number.to_string(),
        Some(Value::Bool(flag)) => flag.to_string(),
        _ => String::new(),
    }
}

fn scalar_i64(value: Option<&Value>) -> Option<i64> {
    match value {
        Some(Value::Number(number)) => number.as_i64().or_else(|| number.as_f64().map(|v| v as i64)),
        Some(Value::String(text)) => text.trim().parse().ok(),
        _ => None,
    }
}

fn random_hex32() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let mut state = (nanos as u64) ^ ((nanos >> 64) as u64) ^ (std::process::id() as u64).rotate_left(17);
    if state == 0 {
        state = 0x9e37_79b9_7f4a_7c15;
    }
    let mut out = String::with_capacity(32);
    for _ in 0..32 {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        out.push(char::from_digit((state as u32) & 0xF, 16).unwrap_or('0'));
    }
    out
}

const HUYA_QR_APP_ID: &str = "5002";
const HUYA_QR_VERSION: &str = "2.6";
const HUYA_QR_APP_KEY: &str = "bfd434f70d40433c6b57a781dbcee91a";
const HUYA_QR_BEHAVIOR: &str = "%7B%22user_action%22%3A%5B%5D%2C%22enterTime%22%3A0%7D";

fn huya_qr_jars() -> &'static std::sync::Mutex<std::collections::HashMap<String, Vec<(String, String)>>> {
    static JARS: OnceLock<std::sync::Mutex<std::collections::HashMap<String, Vec<(String, String)>>>> =
        OnceLock::new();
    JARS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn huya_qr_app_sign() -> String {
    let digest = md5::compute(format!(
        "{HUYA_QR_APP_ID}_{HUYA_QR_VERSION}_{HUYA_QR_APP_KEY}"
    ));
    format!("{digest:x}")
}

/// 按虎牙网页 UDB SDK 的签名 JSON 协议发请求，返回响应里的 data 对象。
fn huya_qr_post_signed(
    path: &str,
    uri: &str,
    data: Value,
    jar: &mut Vec<(String, String)>,
) -> Result<Value, String> {
    let guid = random_hex32();
    let request_id = random_hex32();
    let context = format!("{uri}-{guid}--{guid}");
    let url = format!("https://udblgn.huya.com{path}");
    let body = serde_json::json!({
        "url": url,
        "method": "post",
        "uri": uri,
        "version": HUYA_QR_VERSION,
        "context": context,
        "appId": HUYA_QR_APP_ID,
        "appSign": huya_qr_app_sign(),
        "authId": "",
        "sdid": "",
        "lcid": 2052,
        "byPass": 3,
        "requestId": request_id,
        "data": data,
    });
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(8))
        .redirect(Policy::none())
        .user_agent(DESKTOP_UA)
        .build()
        .map_err(|error| format!("初始化虎牙登录客户端失败：{error}"))?;
    let mut request = client
        .post(&url)
        .header("content-type", "application/json")
        .header("referer", "https://www.huya.com/")
        .header("lcid", "2052")
        .header("uri", uri)
        .header("reqid", request_id)
        .header("context", context)
        .body(body.to_string());
    if !jar.is_empty() {
        request = request.header("cookie", join_cookie_pairs(jar));
    }
    let response = request
        .send()
        .map_err(|error| format!("请求虎牙登录接口失败：{error}"))?;
    merge_cookie_pairs(jar, &response_cookie_pairs(response.headers()));
    let status = response.status();
    let text = response
        .text()
        .map_err(|error| format!("读取虎牙登录响应失败：{error}"))?;
    if !status.is_success() {
        return Err(format!("虎牙登录接口返回 HTTP {}", status.as_u16()));
    }
    let raw: Value = serde_json::from_str(&text)
        .map_err(|_| "虎牙登录接口返回的不是 JSON".to_string())?;
    let return_code = scalar_text(raw.get("returnCode"));
    if return_code != "0" {
        let message = scalar_text(raw.get("description"));
        let fallback = scalar_text(raw.get("message"));
        let text = if !message.is_empty() {
            message
        } else if !fallback.is_empty() {
            fallback
        } else {
            format!("虎牙登录接口返回异常（{return_code}）")
        };
        return Err(text);
    }
    raw.get("data")
        .filter(|value| value.is_object())
        .cloned()
        .ok_or_else(|| "虎牙登录接口未返回数据".to_string())
}

fn huya_qr_generate() -> Result<QrPayload, String> {
    let mut jar: Vec<(String, String)> = Vec::new();
    let data = huya_qr_post_signed(
        "/qrLgn/getQrId",
        "70001",
        serde_json::json!({
            "behavior": HUYA_QR_BEHAVIOR,
            "type": "",
            "domainList": "",
            "page": "https://www.huya.com/",
        }),
        &mut jar,
    )?;
    let qr_id = scalar_text(data.get("qrId"));
    if qr_id.is_empty() {
        return Err("虎牙未返回二维码标识".to_string());
    }
    let client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(8))
        .user_agent(DESKTOP_UA)
        .build()
        .map_err(|error| format!("初始化虎牙二维码客户端失败：{error}"))?;
    let response = client
        .get("https://udblgn.huya.com/qrLgn/getQrImg")
        .query(&[("k", qr_id.as_str()), ("appId", HUYA_QR_APP_ID)])
        .header("referer", "https://www.huya.com/")
        .send()
        .map_err(|error| format!("获取虎牙登录二维码失败：{error}"))?;
    let status = response.status();
    let bytes = response
        .bytes()
        .map_err(|error| format!("读取虎牙登录二维码失败：{error}"))?;
    if !status.is_success() {
        return Err(format!("虎牙二维码接口返回 HTTP {}", status.as_u16()));
    }
    if bytes.len() < 8 || bytes[0] != 0x89 || bytes[1] != 0x50 {
        return Err("获取虎牙登录二维码失败：图片数据异常".to_string());
    }
    if let Ok(mut jars) = huya_qr_jars().lock() {
        jars.insert(qr_id.clone(), jar);
    }
    let image = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    );
    Ok(QrPayload {
        url: String::new(),
        key: qr_id,
        image,
    })
}

fn huya_complete_login(
    login_time: &str,
    sign: &str,
    jar: &mut Vec<(String, String)>,
) -> Result<String, String> {
    let mut current = Url::parse("https://l.huya.com/udb_web/udbport2.php")
        .map_err(|error| format!("虎牙登录回调地址无效：{error}"))?;
    current
        .query_pairs_mut()
        .append_pair("m", "HuyaLogin")
        .append_pair("do", "huyaCallback")
        .append_pair("loginTime", login_time)
        .append_pair("sign", sign);
    let client = login_client()?;
    for _ in 0..6 {
        let mut request = client
            .get(current.clone())
            .header("referer", "https://www.huya.com/");
        if !jar.is_empty() {
            request = request.header("cookie", join_cookie_pairs(jar));
        }
        let response = request
            .send()
            .map_err(|error| format!("完成虎牙登录回调失败：{error}"))?;
        let status = response.status();
        merge_cookie_pairs(jar, &response_cookie_pairs(response.headers()));
        if status.is_redirection() {
            let next = response
                .headers()
                .get("location")
                .and_then(|value| value.to_str().ok())
                .and_then(|location| current.join(location).ok())
                .ok_or_else(|| "虎牙登录回调缺少跳转地址".to_string())?;
            current = next;
            continue;
        }
        if status.is_client_error() || status.is_server_error() {
            return Err(format!("虎牙登录回调返回 HTTP {}", status.as_u16()));
        }
        let _ = response.bytes();
        break;
    }
    let cookie = join_cookie_pairs(jar);
    let has_login = ["udb_uid", "udb_biztoken", "udb_cred", "yyuid", "udb_passport"]
        .iter()
        .any(|field| cookie_has_field(&cookie, field));
    if !has_login {
        return Err("虎牙登录回调未返回登录凭证，请重试或改用 Cookie 登录".to_string());
    }
    Ok(cookie)
}

fn huya_qr_poll(qr_id: &str) -> Result<QrPollResult, String> {
    if qr_id.is_empty() {
        return Err("虎牙二维码标识无效".to_string());
    }
    let stored = huya_qr_jars()
        .lock()
        .ok()
        .and_then(|mut jars| jars.remove(qr_id))
        .unwrap_or_default();
    let mut jar = stored;
    let data = match huya_qr_post_signed(
        "/qrLgn/tryQrLogin",
        "70003",
        serde_json::json!({
            "qrId": qr_id,
            "remember": 1,
            "domainList": "",
            "behavior": HUYA_QR_BEHAVIOR,
            "page": "https://www.huya.com/",
        }),
        &mut jar,
    ) {
        Ok(data) => data,
        Err(error) => return Err(error),
    };
    let stage = scalar_i64(data.get("stage")).unwrap_or(-1);
    match stage {
        0 | 4 => {
            if let Ok(mut jars) = huya_qr_jars().lock() {
                jars.insert(qr_id.to_string(), jar);
            }
            Ok(qr_state("waiting", "等待扫码"))
        }
        1 | 10 => {
            if let Ok(mut jars) = huya_qr_jars().lock() {
                jars.insert(qr_id.to_string(), jar);
            }
            Ok(qr_state("scanned", "已扫码，请在手机上确认"))
        }
        2 | 3 => {
            let login_time = scalar_text(data.get("loginTime"));
            let sign = scalar_text(data.get("sign"));
            let cookie = huya_complete_login(&login_time, &sign, &mut jar)?;
            let user = web_login_user(Platform::Huya, &cookie);
            if !user.logged_in {
                return Err(format!("虎牙登录 Cookie 缺少登录凭据：{}", user.message));
            }
            Ok(QrPollResult {
                status: "authorized".to_string(),
                message: "登录成功".to_string(),
                cookie: Some(cookie),
                user: Some(LoginUser {
                    message: "登录成功".to_string(),
                    ..user
                }),
                key: None,
            })
        }
        5 | 6 => Ok(qr_state("expired", "二维码已过期，请刷新")),
        7 => Ok(qr_state("error", "已取消登录授权")),
        8 => Ok(qr_state("error", "扫码账号异常")),
        _ => {
            let message = format!("虎牙扫码登录失败（stage={stage}）");
            Ok(qr_state("error", &message))
        }
    }
}

const KUAISHOU_QR_SID: &str = "kuaishou.live.web";

fn kuaishou_post_form(
    url: &str,
    form: &[(&str, &str)],
    timeout: Duration,
    cookie: Option<&str>,
) -> Result<(u16, Value, HeaderMap), String> {
    let client = reqwest::blocking::Client::builder()
        .timeout(timeout)
        .connect_timeout(Duration::from_secs(8))
        .redirect(Policy::none())
        .user_agent(DESKTOP_UA)
        .build()
        .map_err(|error| format!("初始化快手登录客户端失败：{error}"))?;
    let mut request = client
        .post(url)
        .form(form)
        .header("referer", "https://live.kuaishou.com/")
        .header("origin", "https://live.kuaishou.com");
    if let Some(cookie) = cookie.filter(|value| !value.trim().is_empty()) {
        request = request.header("cookie", cookie);
    }
    let response = request
        .send()
        .map_err(|error| format!("请求快手登录接口失败：{error}"))?;
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    let text = response
        .text()
        .map_err(|error| format!("读取快手登录响应失败：{error}"))?;
    if !(200..300).contains(&status) {
        return Err(format!("快手登录接口返回 HTTP {status}"));
    }
    let value: Value = serde_json::from_str(&text)
        .map_err(|_| "快手登录接口返回的不是 JSON".to_string())?;
    Ok((status, value, headers))
}

fn kuaishou_error_message(value: &Value, fallback: &str) -> String {
    let message = scalar_text(value.get("error_msg"));
    if message.is_empty() {
        fallback.to_string()
    } else {
        message
    }
}

fn kuaishou_format_image(raw: &str) -> String {
    if raw.starts_with("data:") {
        raw.to_string()
    } else {
        format!("data:image/png;base64,{raw}")
    }
}

fn kuaishou_qr_generate() -> Result<QrPayload, String> {
    let (_, data, _) = kuaishou_post_form(
        "https://id.kuaishou.com/rest/c/infra/ks/qr/start",
        &[("sid", KUAISHOU_QR_SID)],
        Duration::from_secs(15),
        None,
    )?;
    if scalar_i64(data.get("result")) != Some(1) {
        return Err(kuaishou_error_message(&data, "生成快手登录二维码失败"));
    }
    let token = scalar_text(data.get("qrLoginToken"));
    let sign = scalar_text(data.get("qrLoginSignature"));
    let image = scalar_text(data.get("imageData"));
    if token.is_empty() || sign.is_empty() || image.is_empty() {
        return Err("快手二维码响应缺少必要字段".to_string());
    }
    Ok(QrPayload {
        url: String::new(),
        key: format!("scan|{token}|{sign}"),
        image: kuaishou_format_image(&image),
    })
}

fn kuaishou_jar_cookie(jar: &[(String, String)], names: &[&str]) -> String {
    names
        .iter()
        .filter_map(|name| {
            jar.iter()
                .find(|(key, _)| key == name)
                .map(|(key, value)| format!("{key}={value}"))
        })
        .collect::<Vec<_>>()
        .join("; ")
}

fn kuaishou_exchange_callback(qr_token: &str) -> Result<String, String> {
    let mut jar: Vec<(String, String)> = Vec::new();
    let (status, callback, headers) = kuaishou_post_form(
        "https://id.kuaishou.com/pass/kuaishou/login/qr/callback",
        &[("qrToken", qr_token), ("sid", KUAISHOU_QR_SID)],
        Duration::from_secs(15),
        None,
    )?;
    if status != 200 {
        return Err(format!("快手登录回调请求失败：HTTP {status}"));
    }
    merge_cookie_pairs(&mut jar, &response_cookie_pairs(&headers));
    if let Some(result) = callback.get("result").and_then(|value| scalar_i64(Some(value)))
        && result != 1
    {
        return Err(kuaishou_error_message(&callback, "快手登录确认失败，请重新扫码"));
    }
    if !jar.iter().any(|(key, _)| key == "passToken") {
        let token = scalar_text(callback.get("passToken"));
        if !token.is_empty() {
            jar.push(("passToken".to_string(), token));
        }
    }
    if !jar.iter().any(|(key, _)| key == "passToken") {
        return Err("快手登录回调未返回登录态 Cookie，请重新扫码".to_string());
    }

    // 访问直播首页，补齐 live 域基础 Cookie。
    let page_client = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(8))
        .user_agent(DESKTOP_UA)
        .build()
        .map_err(|error| format!("初始化快手首页客户端失败：{error}"))?;
    let homepage = page_client
        .get("https://live.kuaishou.com/")
        .header("referer", "https://live.kuaishou.com/")
        .send()
        .map_err(|error| format!("访问快手直播首页失败：{error}"))?;
    merge_cookie_pairs(&mut jar, &response_cookie_pairs(homepage.headers()));

    // passToken 换 authToken。
    let cookie_header = kuaishou_jar_cookie(&jar, &["did", "passToken", "userId", "kpn"]);
    let (_, token_data, token_headers) = kuaishou_post_form(
        "https://id.kuaishou.com/pass/kuaishou/login/passToken",
        &[("sid", KUAISHOU_QR_SID)],
        Duration::from_secs(15),
        Some(&cookie_header),
    )?;
    merge_cookie_pairs(&mut jar, &response_cookie_pairs(&token_headers));
    if scalar_i64(token_data.get("result")) != Some(1) {
        return Err(kuaishou_error_message(
            &token_data,
            "快手登录态校验失败，请重新扫码",
        ));
    }
    let mut auth_token = scalar_text(token_data.get("authToken"));
    if auth_token.is_empty() {
        auth_token = scalar_text(token_data.get("kuaishou.live.web.at"));
    }
    if auth_token.is_empty() {
        if let Some(object) = token_data.as_object() {
            for (key, value) in object {
                if key.ends_with(".at") {
                    let text = scalar_text(Some(value));
                    if !text.is_empty() {
                        auth_token = text;
                        break;
                    }
                }
            }
        }
    }
    if auth_token.is_empty() {
        return Err("快手登录态未返回 authToken，请重新扫码".to_string());
    }
    let sts_base = {
        let raw = scalar_text(token_data.get("stsUrl"));
        if raw.is_empty() {
            "https://live.kuaishou.com/rest/infra/sts".to_string()
        } else {
            raw
        }
    };
    let mut sts_url =
        Url::parse(&sts_base).map_err(|error| format!("快手 sts 地址无效：{error}"))?;
    sts_url
        .query_pairs_mut()
        .append_pair("authToken", &auth_token)
        .append_pair("sid", KUAISHOU_QR_SID);

    let cookie_header = kuaishou_jar_cookie(
        &jar,
        &["did", "passToken", "userId", "kpn", "clientid", "client_key"],
    );
    let empty: [(&str, &str); 0] = [];
    let (_, sts_data, sts_headers) = kuaishou_post_form(
        sts_url.as_str(),
        &empty,
        Duration::from_secs(15),
        Some(&cookie_header),
    )?;
    merge_cookie_pairs(&mut jar, &response_cookie_pairs(&sts_headers));
    let st_key = format!("{KUAISHOU_QR_SID}_st");
    let cookie = join_cookie_pairs(&jar);
    if !cookie_has_field(&cookie, &st_key) {
        let body_st = scalar_text(sts_data.get(&st_key));
        if !body_st.is_empty() {
            jar.push((st_key.clone(), body_st));
        }
    }
    let cookie = join_cookie_pairs(&jar);
    if !cookie_has_field(&cookie, &st_key) {
        return Err("快手 web_st 换取失败：接口未下发凭证".to_string());
    }
    Ok(cookie)
}

fn kuaishou_qr_poll(key: &str) -> Result<QrPollResult, String> {
    let mut parts = key.splitn(3, '|');
    let stage = parts.next().unwrap_or("");
    let token = parts.next().unwrap_or("");
    let sign = parts.next().unwrap_or("");
    if token.is_empty() || sign.is_empty() {
        return Err("快手二维码标识无效".to_string());
    }
    let long_poll = Duration::from_secs(75);
    let timeout_state = qr_state("expired", "二维码已过期，请刷新");
    if stage == "accept" {
        let result = kuaishou_post_form(
            "https://id.kuaishou.com/rest/c/infra/ks/qr/acceptResult",
            &[
                ("qrLoginToken", token),
                ("qrLoginSignature", sign),
                ("sid", KUAISHOU_QR_SID),
            ],
            long_poll,
            None,
        );
        let (_, data, _) = match result {
            Ok(data) => data,
            Err(error) if error.contains("timed out") || error.contains("超时") => {
                return Ok(timeout_state);
            }
            Err(error) => return Err(error),
        };
        return match scalar_i64(data.get("result")) {
            Some(1) => {
                let qr_token = scalar_text(data.get("qrToken"));
                if qr_token.is_empty() {
                    return Ok(qr_state_with_key(
                        "scanned",
                        "已扫码，请在手机上确认",
                        key.to_string(),
                    ));
                }
                let cookie = kuaishou_exchange_callback(&qr_token)?;
                let user = web_login_user(Platform::Kuaishou, &cookie);
                if !user.logged_in {
                    return Err(format!("快手登录 Cookie 缺少登录凭据：{}", user.message));
                }
                Ok(QrPollResult {
                    status: "authorized".to_string(),
                    message: "登录成功".to_string(),
                    cookie: Some(cookie),
                    user: Some(LoginUser {
                        message: "登录成功".to_string(),
                        ..user
                    }),
                    key: None,
                })
            }
            Some(707) => Ok(timeout_state),
            other => {
                let fallback = format!("快手扫码接口返回 result={}", other.unwrap_or(-1));
                let message = kuaishou_error_message(&data, &fallback);
                Ok(qr_state("error", &message))
            }
        };
    }

    let result = kuaishou_post_form(
        "https://id.kuaishou.com/rest/c/infra/ks/qr/scanResult",
        &[
            ("qrLoginToken", token),
            ("qrLoginSignature", sign),
            ("sid", KUAISHOU_QR_SID),
        ],
        long_poll,
        None,
    );
    let (_, data, _) = match result {
        Ok(data) => data,
        Err(error) if error.contains("timed out") || error.contains("超时") => {
            return Ok(timeout_state);
        }
        Err(error) => return Err(error),
    };
    match scalar_i64(data.get("result")) {
        Some(1) => Ok(qr_state_with_key(
            "scanned",
            "已扫码，请在手机上确认",
            format!("accept|{token}|{sign}"),
        )),
        Some(707) => Ok(timeout_state),
        other => {
            let fallback = format!("快手扫码接口返回 result={}", other.unwrap_or(-1));
            let message = kuaishou_error_message(&data, &fallback);
            Ok(qr_state("error", &message))
        }
    }
}

#[tauri::command]
pub(crate) async fn login_qr_generate(platform: String) -> Result<QrPayload, String> {
    let platform = parse_platform(&platform)?;
    tauri::async_runtime::spawn_blocking(move || match platform {
        Platform::Bilibili => bili_qr_generate(),
        Platform::Douyu => douyu_qr_generate(),
        Platform::Huya => huya_qr_generate(),
        Platform::Kuaishou => kuaishou_qr_generate(),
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
        Platform::Huya => huya_qr_poll(&key),
        Platform::Kuaishou => kuaishou_qr_poll(&key),
        _ => Err(format!("{}暂不支持应用内扫码", platform.name())),
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::header::HeaderValue;

    fn headers_with(set_cookies: &[&'static str]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for value in set_cookies {
            headers.append("set-cookie", HeaderValue::from_static(value));
        }
        headers
    }

    #[test]
    fn merges_bili_cookies_from_headers_and_url() {
        let headers = headers_with(&[
            "SESSDATA=from-header; Path=/; HttpOnly",
            "bili_jct=csrf; Path=/",
            "other=skip; Path=/",
        ]);
        let url = "https://www.bilibili.com/?SESSDATA=from-url&DedeUserID=42";
        let cookie = merge_bili_cookies(url, &headers).unwrap();
        assert_eq!(cookie, "SESSDATA=from-url; bili_jct=csrf; DedeUserID=42");
    }

    #[test]
    fn rejects_bili_cookies_without_sessdata() {
        let error = merge_bili_cookies("https://www.bilibili.com/", &HeaderMap::new()).unwrap_err();
        assert!(error.contains("SESSDATA"));
    }

    #[test]
    fn douyu_qr_code_requires_32_hex() {
        assert!(is_douyu_qr_code("0123456789abcdef0123456789abcdef"));
        assert!(!is_douyu_qr_code("0123"));
        assert!(!is_douyu_qr_code("0123456789abcdef0123456789abcdeg"));
    }

    #[test]
    fn cookie_fields_match_exact_names() {
        assert!(cookie_has_field("a=1; acf_auth=token", "acf_auth"));
        assert!(!cookie_has_field("xacf_auth=token", "acf_auth"));
        assert_eq!(
            cookie_field("acf_uid=42; acf_auth=abc", "acf_uid"),
            Some("42")
        );
    }

    #[test]
    fn douyin_login_requires_session_cookie() {
        let scan_stage = "sid_guard=abc|1|2|3; passport_assist_user=u; UIFID=x; login_time=1";
        assert!(!web_login_user(Platform::Douyin, scan_stage).logged_in);
        assert!(!web_login_user(Platform::Douyin, "ttwid=t; __ac_nonce=n").logged_in);
        assert!(web_login_user(Platform::Douyin, "sid_guard=abc; sessionid=0123").logged_in);
        assert!(web_login_user(Platform::Douyin, "sessionid_ss=0123").logged_in);
    }

    #[test]
    fn other_platform_login_fields() {
        assert!(!web_login_user(Platform::Huya, "udb_anobiztoken=a; udb_anouid=1; yyuid=0").logged_in);
        assert!(web_login_user(Platform::Huya, "udb_biztoken=t").logged_in);
        assert!(web_login_user(Platform::Huya, "yyuid=12345").logged_in);
        assert!(web_login_user(Platform::Huya, "udb_cred=c").logged_in);
        assert!(!web_login_user(Platform::Kuaishou, "did=d; kwfv1=k; clientid=3").logged_in);
        assert!(web_login_user(Platform::Kuaishou, "passToken=p").logged_in);
        assert!(!web_login_user(Platform::Douyu, "dy_did=d; acf_ccn=1").logged_in);
        assert!(web_login_user(Platform::Douyu, "acf_auth=a").logged_in);
        assert!(!web_login_user(Platform::Bilibili, "buvid3=b; b_nut=1").logged_in);
        assert!(web_login_user(Platform::Bilibili, "SESSDATA=s").logged_in);
    }
}
