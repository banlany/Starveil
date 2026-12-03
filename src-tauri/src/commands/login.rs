// 账号与登录。命令名是前后端契约，移动文件不改名字。
use crate::*;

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
    // 重复打开时先关掉旧的，否则同 label 建窗会直接报错。
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.close();
    }
    let parsed: tauri::Url = url
        .parse()
        .map_err(|error| format!("登录地址无效：{error}"))?;
    // `additional_browser_args` 与 `center` 只在桌面端存在（移动端窗口由系统管），
    // 所以这两个调用单独按平台加。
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
