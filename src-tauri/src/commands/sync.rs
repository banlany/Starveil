// 数据同步。
use crate::*;

/// 探测 WebDAV 目标：验证地址/账号，并报告同步文件是否已存在。
#[tauri::command]
pub(crate) async fn webdav_test(
    url: String,
    username: String,
    password: String,
    allow_insecure_tls: bool,
) -> Result<webdav::WebdavInfo, String> {
    let tag = format!("webdav_test {url}");
    let result = tauri::async_runtime::spawn_blocking(move || {
        webdav::probe(&url, &username, &password, allow_insecure_tls)
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

/// 把同步包整包上传（覆盖远端同名文件）。
#[tauri::command]
pub(crate) async fn webdav_upload(
    url: String,
    username: String,
    password: String,
    allow_insecure_tls: bool,
    content: String,
) -> Result<webdav::WebdavInfo, String> {
    let tag = format!("webdav_upload {url}");
    let result = tauri::async_runtime::spawn_blocking(move || {
        webdav::upload(&url, &username, &password, allow_insecure_tls, &content)
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

/// 拉取远端同步包，返回原文由前端解析。
#[tauri::command]
pub(crate) async fn webdav_download(
    url: String,
    username: String,
    password: String,
    allow_insecure_tls: bool,
) -> Result<webdav::WebdavDownload, String> {
    let tag = format!("webdav_download {url}");
    let result = tauri::async_runtime::spawn_blocking(move || {
        webdav::download(&url, &username, &password, allow_insecure_tls)
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

/// 启动局域网同步服务（UDP 发现 + 本机 HTTP）。已在运行就只回状态。
#[tauri::command]
pub(crate) async fn lan_sync_start(state: State<'_, AppState>) -> Result<lan_sync::Status, String> {
    let lan = state.lan.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        lan.start()?;
        Ok::<_, String>(lan.status())
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced("lan_sync_start", result.and_then(std::convert::identity))
}

#[tauri::command]
pub(crate) fn lan_sync_stop(state: State<'_, AppState>) -> lan_sync::Status {
    state.lan.stop();
    state.lan.status()
}

/// 改本机在局域网里显示的名字，与观看记录、统计用的是同一个名字。
#[tauri::command]
pub(crate) fn lan_sync_set_device_name(state: State<'_, AppState>, name: String) -> Result<(), String> {
    state.lan.set_name(name)
}

/// 登记本机观看统计的设备 id；统计互同步时随响应告诉对端。
#[tauri::command]
pub(crate) fn lan_sync_set_stats_device(state: State<'_, AppState>, device_id: String) {
    state.lan.set_stats_device(device_id);
}

/// 与对端互相合并观看统计：本机统计推给对端，对端合并后返回它的合并结果，再并回本机。
#[tauri::command]
pub(crate) async fn lan_sync_stats(
    state: State<'_, AppState>,
    address: String,
    port: u16,
    token: String,
    local_device_id: String,
) -> Result<lan_sync::StatsSyncResult, String> {
    let tag = format!("lan_sync_stats {address}:{port}");
    let lan = state.lan.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let local = crate::stats::load_snapshot();
        let envelope = serde_json::json!({
            "stats": serde_json::to_value(&local)
                .map_err(|error| format!("统计序列化失败：{error}"))?,
            "deviceId": local_device_id.clone(),
            "deviceName": lan.display_name(),
        })
        .to_string();
        let reply = lan_sync::push_stats(&address, port, &token, &envelope)?;
        let incoming = reply
            .get("stats")
            .ok_or_else(|| "对方返回的统计同步结果缺少观看统计".to_string())?;
        let rooms = crate::stats::merge_back(incoming)?;
        Ok(lan_sync::StatsSyncResult {
            rooms,
            peer_device_id: reply["deviceId"].as_str().unwrap_or("").to_string(),
            peer_device_name: reply["deviceName"].as_str().unwrap_or("").to_string(),
        })
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

/// 局域网同步页的一次轮询：状态、设备清单与待处理收件箱一次取回。
/// 收件箱只读不取，前端确认仍在页面后再调 `lan_sync_inbox` 取走。
#[tauri::command]
pub(crate) fn lan_sync_snapshot(state: State<'_, AppState>) -> lan_sync::Snapshot {
    state.lan.snapshot()
}

/// 把前端打好的同步包交给后端缓存，别的设备来拉时拿到的就是它。
#[tauri::command]
pub(crate) fn lan_sync_publish(state: State<'_, AppState>, content: String) -> Result<usize, String> {
    state.lan.publish(content)
}

/// 取走对端推过来最早的一条包（每次只取一条，避免连同排队中的其它包一起丢掉）。
#[tauri::command]
pub(crate) fn lan_sync_inbox(state: State<'_, AppState>) -> Vec<lan_sync::InboxItem> {
    state.lan.take_inbox_head()
}

#[tauri::command]
pub(crate) async fn lan_sync_pull(address: String, port: u16, token: String) -> Result<String, String> {
    let tag = format!("lan_sync_pull {address}:{port}");
    let result =
        tauri::async_runtime::spawn_blocking(move || lan_sync::pull(&address, port, &token))
            .await
            .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

/// 推送同步包：前端传真编码后的 v3 文本与推送形式，由后端补上 `applyMode` 后压缩发送。
#[tauri::command]
pub(crate) async fn lan_sync_push(
    address: String,
    port: u16,
    token: String,
    content: String,
    apply_mode: Option<String>,
) -> Result<lan_sync::PushResult, String> {
    let tag = format!("lan_sync_push {address}:{port}");
    let content = attach_push_mode(&content, apply_mode.as_deref())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        lan_sync::push(&address, port, &token, &content)
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

fn attach_push_mode(content: &str, apply_mode: Option<&str>) -> Result<String, String> {
    let mut bundle: Value =
        serde_json::from_str(content).map_err(|_| "同步包不是合法 JSON".to_string())?;
    let Some(object) = bundle.as_object_mut() else {
        return Err("同步包必须是 JSON 对象".to_string());
    };
    let mode = match apply_mode {
        Some("replace") => "replace",
        Some("history") => "history",
        _ => "merge",
    };
    object.insert("applyMode".to_string(), Value::String(mode.to_string()));
    serde_json::to_string(&bundle).map_err(|error| format!("同步包序列化失败：{error}"))
}

#[tauri::command]
pub(crate) async fn lan_sync_probe(address: String, port: u16) -> Result<lan_sync::Peer, String> {
    let tag = format!("lan_sync_probe {address}:{port}");
    let result = tauri::async_runtime::spawn_blocking(move || lan_sync::probe(&address, port))
        .await
        .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

/// 设备名：显示给对端的那一串。Windows 用计算机名（家里有两台就靠它区分），
/// 安卓用机型（`Build.MODEL`，走 MainActivity 的静态桥接）。
pub(crate) fn lan_device_name() -> String {
    #[cfg(target_os = "android")]
    {
        if let Some(name) = call_activity_static_string("deviceName") {
            let name = name.trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
        "Android 设备".to_string()
    }
    #[cfg(windows)]
    {
        if let Ok(name) = std::env::var("COMPUTERNAME") {
            let name = name.trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
        if let Ok(name) = std::env::var("USERNAME") {
            let name = name.trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
        "Windows 电脑".to_string()
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        std::env::var("HOSTNAME").unwrap_or_else(|_| "Starveil".to_string())
    }
}
