// 剪贴板与外部链接。命令名是前后端契约，移动文件不改名字。
use crate::*;

/// 复制文本到系统剪贴板（Win32 API，见 `win32` 模块）。
#[tauri::command]
pub(crate) fn copy_text(app: AppHandle, text: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let copied = run_on_main_activity(&app, move || call_activity_static_str("copyText", &text))?;
        if copied {
            Ok(())
        } else {
            Err("写入剪贴板失败".to_string())
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        win32::copy_to_clipboard(&text)
    }
}

/// 用系统默认浏览器打开链接；安卓转由 MainActivity 处理。
#[tauri::command]
pub(crate) fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    let url = url.trim().to_string();
    if url.is_empty() {
        return Err("链接为空".to_string());
    }
    // 只放行 http/https。这个命令 WebView 可以直接调，不校验的话
    // `file:///...exe`、UNC 路径都会被当成可执行目标。
    let lower = url.get(..8).map(str::to_ascii_lowercase).unwrap_or_default();
    let is_http = lower.starts_with("https://") || lower.starts_with("http://");
    if !is_http {
        return Err("只支持打开 http/https 链接".to_string());
    }
    #[cfg(target_os = "android")]
    {
        let opened = run_on_main_activity(&app, move || call_activity_static_str("openUrl", &url))?;
        if opened {
            Ok(())
        } else {
            Err("没有可以打开链接的浏览器".to_string())
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        win32::open_in_browser(&url)
    }
}
