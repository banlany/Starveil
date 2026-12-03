// 导出文件到本机。
use crate::*;

/// 把文本存成文件，返回给用户看的位置。
///
/// 安卓 WebView 不处理 `a[download]`，导出改由原生写到「下载/Starveil」；
/// 桌面端由前端的另存对话框负责，走到这里说明调用方判断错了平台。
#[tauri::command]
pub(crate) async fn save_export_file(
    app: AppHandle,
    filename: String,
    content: String,
) -> Result<String, String> {
    #[cfg(target_os = "android")]
    {
        // 约定：ok:位置 / err:原因。
        let result =
            run_on_main_activity(&app, move || {
                call_activity_static_text2("saveToDownloads", &filename, &content)
            })?;
        return match result.strip_prefix("ok:") {
            Some(location) => Ok(location.to_string()),
            None => Err(result
                .strip_prefix("err:")
                .unwrap_or("没有拿到保存位置")
                .to_string()),
        };
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, filename, content);
        Err("桌面端由另存对话框保存".to_string())
    }
}
