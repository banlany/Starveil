// 运行日志。命令名是前后端契约，移动文件不改名字。
use crate::*;

/// 前端初始化完成后调用，便于确认页面真的跑起来了。
#[tauri::command]
pub(crate) fn frontend_log(level: Option<String>, module: Option<String>, message: String) {
    let module = module.unwrap_or_else(|| "web".to_string());
    match level.as_deref().unwrap_or("info") {
        "debug" => logging::debug(&module, &message),
        "warn" => logging::warn(&module, &message),
        "error" => logging::error(&module, &message),
        _ => logging::info(&module, &message),
    }
}

/// 读最近的日志行给设置页展示。
#[tauri::command]
pub(crate) async fn read_log(lines: Option<usize>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || logging::read_tail(lines.unwrap_or(300)))
        .await
        .map_err(|error| format!("读取日志任务失败：{error}"))?
}

/// 清空当前日志与轮转出来的 `.1`。
#[tauri::command]
pub(crate) async fn clear_log() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(logging::clear)
        .await
        .map_err(|error| format!("清空日志任务失败：{error}"))?
}

/// 当前日志文件路径，供设置页显示。
#[tauri::command]
pub(crate) fn log_path() -> Option<String> {
    logging::path().map(|path| path.to_string_lossy().into_owned())
}

/// 当前日志级别（`debug` / `info` / `warn` / `error`）。
#[tauri::command]
pub(crate) fn log_level() -> String {
    logging::level_name().to_string()
}

/// 调整日志级别，只对本次运行生效，重启回到 info（或 `STARVEIL_LOG`）。
#[tauri::command]
pub(crate) fn set_log_level(level: String) -> Result<String, String> {
    let parsed = logging::Level::parse(&level).ok_or_else(|| format!("未知日志级别：{level}"))?;
    logging::set_level(parsed);
    logging::info("app", format!("日志级别调整为 {}", logging::level_name()));
    Ok(logging::level_name().to_string())
}

/// 是否记录日志。关闭后不落盘、不写标准输出，已有内容保留可读。
#[tauri::command]
pub(crate) fn log_enabled() -> bool {
    logging::enabled()
}

/// 开关日志记录，立即生效并保留到下次启动。
#[tauri::command]
pub(crate) fn set_log_enabled(enabled: bool) -> bool {
    if enabled {
        logging::set_enabled(true);
        logging::info("app", "开始记录日志");
    } else {
        // 先记一条再关，日志文件末尾能看到关闭时间。
        logging::info("app", "停止记录日志");
        logging::set_enabled(false);
    }
    logging::enabled()
}

/// 安卓分享一段文本（日志面板的「分享」）；桌面端由前端复制到剪贴板。
#[tauri::command]
pub(crate) fn share_log_text(app: AppHandle, text: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let shared = run_on_main_activity(&app, move || call_activity_static_text("shareText", &text))?;
        if shared.is_empty() {
            Ok(())
        } else {
            Err(format!("分享日志失败：{shared}"))
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (&app, text);
        Err("当前平台不支持分享文本".to_string())
    }
}

/// 打开运行日志：Windows 打开目录，Android 通过系统分享导出文件。
#[tauri::command]
pub(crate) fn open_log_dir(app: AppHandle) -> Result<String, String> {
    let file = logging::path().ok_or_else(|| "当前平台没有日志目录".to_string())?;
    let dir = file
        .parent()
        .ok_or_else(|| "日志目录异常".to_string())?
        .to_path_buf();
    let _ = std::fs::create_dir_all(&dir);
    // 文件还不存在时先写一行：否则安卓分享拿到空文件，桌面打开的是空文件夹。
    if !file.exists() {
        // 记录关闭时不会再生成日志，也没有可分享的内容。
        if !logging::enabled() {
            return Err("日志记录已关闭，没有可分享的内容".to_string());
        }
        logging::info("app", "打开日志");
    }

    #[cfg(target_os = "android")]
    {
        let path = file.to_string_lossy().to_string();
        // 闭包要 move 一份进去（返回值里还要用 path），这里先克隆。
        let argument = path.clone();
        let reason = run_on_main_activity(&app, move || {
            call_activity_static_text("shareLog", &argument)
        })?;
        if reason.is_empty() {
            Ok(path)
        } else {
            Err(format!("分享日志失败：{reason}"))
        }
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = &app;
        #[cfg(windows)]
        {
            win32::open_folder(&dir.to_string_lossy())?;
            Ok(dir.to_string_lossy().to_string())
        }
        #[cfg(not(windows))]
        {
            Err("当前平台暂不支持打开目录".to_string())
        }
    }
}
