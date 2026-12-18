// 平台信息与窗口/屏幕方向。
use crate::*;

use serde::Serialize;

/// 前端要知道自己跑在哪：桌面用自绘标题栏与可拖拽窗口，移动端没有这些概念。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlatformInfo {
    /// `windows` / `macos` / `linux` / `android` / `ios`
    os: &'static str,
    mobile: bool,
}

#[tauri::command]
pub(crate) fn quit_app(app: AppHandle) {
    shutdown_all(&app);
    app.exit(0);
}

#[tauri::command]
pub(crate) fn app_platform() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        mobile: cfg!(any(target_os = "android", target_os = "ios")),
    }
}

/// 已安装的字体家族；非 Windows 返回空表，前端据此隐藏字体选项。
#[tauri::command]
pub(crate) async fn list_fonts() -> Vec<fonts::FontEntry> {
    tauri::async_runtime::spawn_blocking(fonts::list)
        .await
        .unwrap_or_default()
}

/// 屏幕方向：auto / portrait / landscape / sensor_landscape，通过 `Activity.setRequestedOrientation` 设置。
#[tauri::command]
pub(crate) fn set_screen_orientation(app: AppHandle, mode: String) -> Result<(), String> {
    let mode = mode.trim().to_ascii_lowercase();
    if !matches!(mode.as_str(), "auto" | "portrait" | "landscape" | "sensor_landscape") {
        return Err(format!("未知的屏幕方向：{mode}"));
    }
    apply_screen_orientation(&app, &mode)
}

/// 安卓小窗：Activity 级 PiP。
#[tauri::command]
pub(crate) fn enter_picture_in_picture(app: AppHandle) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        run_on_main_activity(&app, || call_activity_static("enterPip", &[]))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        Ok(false)
    }
}

/// 查询是否正在小窗里。前端靠它判断什么时候收起「小窗专用布局」——
/// 退出小窗后端不会再给一次通知，只能问系统。
#[tauri::command]
pub(crate) fn in_picture_in_picture(app: AppHandle) -> bool {
    #[cfg(target_os = "android")]
    {
        run_on_main_activity(&app, || call_activity_static("isInPip", &[])).unwrap_or(false)
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        false
    }
}

/// 系统栏配色与图标明暗（安卓），由前端在切主题、进出直播间时推送。
/// `light` 管导航栏，`status_light` 单独管状态栏。
#[tauri::command]
pub(crate) fn set_system_bar(
    app: AppHandle,
    color: String,
    light: bool,
    status_light: bool,
) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let argb = parse_argb(&color)?;
        let light = i32::from(light);
        let status_light = i32::from(status_light);
        run_on_main_activity(&app, move || {
            call_activity_static("setSystemBar", &[argb, light, status_light])
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, color, light, status_light);
        Ok(false)
    }
}

/// 沉浸式全屏（安卓）：CSS 铺满画面，系统栏由这里隐藏。
#[tauri::command]
pub(crate) fn set_immersive(app: AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(target_os = "android")]
    {
        let enabled = i32::from(enabled);
        run_on_main_activity(&app, move || call_activity_static("setImmersive", &[enabled]))
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, enabled);
        Ok(false)
    }
}

/// 安卓上正常结束应用（`finishAffinity`），比 `app.exit(0)` 干净：
/// 后者直接结束进程，任务栈里会留一个空任务。
#[tauri::command]
pub(crate) fn exit_app(app: AppHandle) -> Result<bool, String> {
    shutdown_all(&app);
    #[cfg(target_os = "android")]
    {
        run_on_main_activity(&app, || call_activity_static("finishApp", &[]))
    }
    #[cfg(not(target_os = "android"))]
    {
        app.exit(0);
        Ok(true)
    }
}

/// 当前 GPU 模式。非 Windows 恒为 `auto`。
#[tauri::command]
pub(crate) fn gpu_mode() -> String {
    #[cfg(windows)]
    {
        read_gpu_mode()
    }
    #[cfg(not(windows))]
    {
        "auto".to_string()
    }
}

/// 写入 GPU 模式，重启后生效。
#[tauri::command]
pub(crate) fn set_gpu_mode(mode: String) -> Result<String, String> {
    #[cfg(windows)]
    {
        if !matches!(mode.as_str(), "auto" | "low" | "high" | "off") {
            return Err(format!("未知的 GPU 模式：{mode}"));
        }
        std::fs::create_dir_all(data_root())
            .map_err(|e| format!("创建数据目录失败：{e}"))?;
        std::fs::write(gpu_mode_path(), mode.as_bytes())
            .map_err(|e| format!("写入设置失败：{e}"))?;
        // 旧标记会让 auto/low 失效，一并清掉。
        if legacy_gpu_marker().exists() {
            let _ = std::fs::remove_file(legacy_gpu_marker());
        }
        logging::info("gpu", format!("切换为 {mode}，重启生效"));
        Ok(mode)
    }
    #[cfg(not(windows))]
    {
        let _ = mode;
        Ok("auto".to_string())
    }
}
