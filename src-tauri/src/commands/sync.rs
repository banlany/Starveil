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

#[tauri::command]
pub(crate) fn lan_sync_status(state: State<'_, AppState>) -> lan_sync::Status {
    state.lan.status()
}

#[tauri::command]
pub(crate) fn lan_sync_peers(state: State<'_, AppState>) -> Vec<lan_sync::Peer> {
    state.lan.peers()
}

/// 把前端打好的同步包交给后端缓存，别的设备来拉时拿到的就是它。
#[tauri::command]
pub(crate) fn lan_sync_publish(state: State<'_, AppState>, content: String) -> Result<usize, String> {
    state.lan.publish(content)
}

/// 取走对端推过来的包（取走即清空，前端确认后再决定要不要应用）。
#[tauri::command]
pub(crate) fn lan_sync_inbox(state: State<'_, AppState>) -> Vec<lan_sync::InboxItem> {
    state.lan.take_inbox()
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

#[tauri::command]
pub(crate) async fn lan_sync_push(
    address: String,
    port: u16,
    token: String,
    content: String,
) -> Result<lan_sync::PushResult, String> {
    let tag = format!("lan_sync_push {address}:{port}");
    let result = tauri::async_runtime::spawn_blocking(move || {
        lan_sync::push(&address, port, &token, &content)
    })
    .await
    .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}

#[tauri::command]
pub(crate) async fn lan_sync_probe(address: String, port: u16) -> Result<lan_sync::Peer, String> {
    let tag = format!("lan_sync_probe {address}:{port}");
    let result = tauri::async_runtime::spawn_blocking(move || lan_sync::probe(&address, port))
        .await
        .map_err(|error| format!("同步任务异常：{error}"));
    traced(&tag, result.and_then(std::convert::identity))
}
