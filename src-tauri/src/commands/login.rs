// 账号与登录。
use crate::*;

use serde::Serialize;
use std::sync::Arc;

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
}

async fn build_core(cookie: String) -> Result<Arc<LiveCore>, String> {
    tauri::async_runtime::spawn_blocking(move || Arc::new(LiveCore::new().with_cookie(cookie)))
        .await
        .map_err(|error| format!("创建平台会话失败：{error}"))
}

/// 各平台登录入口：(打开地址, 窗口标题, 读取 Cookie 的地址)。
/// 第三个值须与登录页同域，否则父域 Cookie 会被过滤。
fn login_page(platform: Platform) -> Option<(&'static str, &'static str, &'static str)> {
    match platform {
        Platform::Bilibili => Some((
            "https://passport.bilibili.com/login",
            "登录哔哩哔哩",
            "https://www.bilibili.com",
        )),
        Platform::Douyu => Some(("https://www.douyu.com/", "登录斗鱼", "https://www.douyu.com")),
        Platform::Douyin => Some((
            "https://live.douyin.com/",
            "登录抖音",
            "https://live.douyin.com",
        )),
        Platform::Kuaishou => Some((
            "https://live.kuaishou.com/",
            "登录快手",
            "https://live.kuaishou.com",
        )),
        Platform::Huya => None,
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

/// 抖音/快手没有「当前用户」的免签名接口，只能按登录凭据是否存在来判断。
/// 这一步只做提示，不拦人：Cookie 是否真的可用，取流或发弹幕时平台会给出答案。
fn web_login_user(platform: Platform, cookie: &str) -> LoginUser {
    let (fields, fallback_name): (&[&str], &str) = match platform {
        Platform::Douyin => (&["sessionid", "sessionid_ss", "sid_guard"], "抖音账号"),
        Platform::Kuaishou => (
            &["userId", "kuaishou.live.web_st", "kuaishou.web.cp.api_st"],
            "快手账号",
        ),
        Platform::Douyu => (&["acf_auth"], "斗鱼账号"),
        Platform::Bilibili => (&["SESSDATA"], "B 站用户"),
        Platform::Huya => (&[], "虎牙账号"),
    };
    let logged_in = fields
        .iter()
        .any(|field| cookie_has_field(cookie, field));
    if !logged_in {
        return LoginUser {
            logged_in: false,
            name: String::new(),
            avatar: String::new(),
            uid: String::new(),
            message: if cookie.trim().is_empty() {
                "登录窗口里还没有 Cookie，请先完成扫码或账号登录".to_string()
            } else {
                "没有检测到登录凭据，请确认窗口里已经登录成功（不是停在扫码页）".to_string()
            },
        };
    }
    // 快手 Cookie 里的 `userId` 就是账号的数字 ID，可以直接显示。
    let uid = cookie_field(cookie, "userId")
        .or_else(|| cookie_field(cookie, "DedeUserID"))
        .unwrap_or("")
        .to_string();
    LoginUser {
        logged_in: true,
        name: fallback_name.to_string(),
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
            &[
                ("user-agent", DESKTOP_UA),
                ("referer", BILIBILI_REFERER),
            ],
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
pub(crate) async fn clear_cookie(state: State<'_, AppState>, platform: String) -> Result<(), String> {
    let platform = parse_platform(&platform)?;
    let core = build_core(String::new()).await?;
    state.store_cookie(platform, String::new(), core);
    Ok(())
}

/// 打开独立登录窗口，与主窗口共享 WebView2 用户数据目录与 Cookie。
#[tauri::command]
pub(crate) async fn open_login_window(app: AppHandle, platform: String) -> Result<(), String> {
    let platform = parse_platform(&platform)?;
    let (url, title, _) = login_page(platform)
        .ok_or_else(|| format!("{}暂不支持账号登录", platform.name()))?;
    let label = login_window_label(platform);
    // 同一 label 只能有一个窗口，先关掉旧的那个。
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.close();
    }
    let parsed: tauri::Url = url
        .parse()
        .map_err(|error| format!("登录地址无效：{error}"))?;
    // `additional_browser_args` 与 `center` 只在桌面端存在，按平台分别加。
    #[allow(unused_mut)]
    let mut builder =
        tauri::WebviewWindowBuilder::new(&app, label, tauri::WebviewUrl::External(parsed))
            .title(title)
            .inner_size(520.0, 800.0)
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

/// 从登录窗口（未开则主窗口）读取该平台 Cookie。
#[tauri::command]
pub(crate) async fn capture_login(app: AppHandle, platform: String) -> Result<LoginCapture, String> {
    let platform = parse_platform(&platform)?;
    let (_, _, cookie_url) =
        login_page(platform).ok_or_else(|| format!("{}暂不支持账号登录", platform.name()))?;
    let label = login_window_label(platform);
    let login_window = app.get_webview_window(&label);
    let window = login_window
        .clone()
        .or_else(|| app.get_webview_window("main"))
        .ok_or_else(|| "找不到可以读取 Cookie 的窗口".to_string())?;
    let url: tauri::Url = cookie_url
        .parse()
        .map_err(|error| format!("读取地址无效：{error}"))?;
    let cookies = window
        .cookies_for_url(url)
        .map_err(|error| format!("读取 Cookie 失败：{error}"))?;
    let cookie = cookies
        .iter()
        .map(|item| format!("{}={}", item.name(), item.value()))
        // 剔除 Cookie 值里的换行：它会破坏 HTTP 头。
        .filter(|pair| !pair.contains(['\r', '\n']))
        .collect::<Vec<_>>()
        .join("; ");
    let user = if platform == Platform::Bilibili && !cookie.is_empty() {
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
    if user.logged_in {
        // 只收掉独立登录窗口。回退到主窗口时读到的是共享 Cookie，
        // 这里关窗会把整个界面关掉。
        if let Some(window) = login_window {
            let _ = window.close();
        }
    }
    Ok(LoginCapture { user, cookie })
}

#[tauri::command]
pub(crate) async fn login_status(platform: String, cookie: String) -> Result<LoginUser, String> {
    let platform = parse_platform(&platform)?;
    tauri::async_runtime::spawn_blocking(move || match platform {
        Platform::Bilibili => bili_user(&cookie),
        Platform::Douyu => {
            let configured = !cookie.trim().is_empty();
            Ok(LoginUser {
                logged_in: configured,
                name: if configured {
                    "斗鱼账号".to_string()
                } else {
                    String::new()
                },
                avatar: String::new(),
                uid: String::new(),
                message: if configured {
                    format!("已配置 Cookie（{} 字符）", cookie.trim().len())
                } else {
                    "未配置 Cookie".to_string()
                },
            })
        }
        Platform::Douyin | Platform::Kuaishou => Ok(web_login_user(platform, &cookie)),
        _ => Ok(LoginUser {
            logged_in: false,
            name: String::new(),
            avatar: String::new(),
            uid: String::new(),
            message: "该平台暂不支持账号登录".to_string(),
        }),
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn bili_qr_generate() -> Result<QrPayload, String> {
    tauri::async_runtime::spawn_blocking(move || {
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
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}

#[tauri::command]
pub(crate) async fn bili_qr_poll(key: String) -> Result<QrPollResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let http = HttpSession::new();
        let (value, headers) = http
            .get_json_with_headers(
                "https://passport.bilibili.com/x/passport-login/web/qrcode/poll",
                &[("qrcode_key", key.as_str()), ("source", "main-fe-header")],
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
                })
            }
            86101 => Ok(QrPollResult {
                status: "waiting".to_string(),
                message: "等待扫码".to_string(),
                cookie: None,
                user: None,
            }),
            86090 => Ok(QrPollResult {
                status: "scanned".to_string(),
                message: "已扫码，请在手机上确认".to_string(),
                cookie: None,
                user: None,
            }),
            86038 => Ok(QrPollResult {
                status: "expired".to_string(),
                message: "二维码已过期，请刷新".to_string(),
                cookie: None,
                user: None,
            }),
            _ => Ok(QrPollResult {
                status: "error".to_string(),
                message: data
                    .get("message")
                    .and_then(Value::as_str)
                    .unwrap_or("二维码状态异常")
                    .to_string(),
                cookie: None,
                user: None,
            }),
        }
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))?
}
