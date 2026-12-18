//! WebView2 数据目录与 GPU 模式/沙箱启动参数（仅 Windows 生效，其余平台为空实现）。
#[cfg(windows)]
use std::path::PathBuf;
#[cfg(windows)]
use crate::logging;
#[cfg(windows)]
use crate::paths::{data_root, webview_data_dir};

/// 准备 WebView2 数据目录，并经 `WEBVIEW2_USER_DATA_FOLDER` 交给 WebView2。
#[cfg(windows)]
pub(crate) fn prepare_webview_data() {
    let data_dir = webview_data_dir();
    let _ = std::fs::create_dir_all(&data_dir);

    if std::env::var("STARVEIL_NO_DATADIR").is_err() {
        // WebView2 在没有显式 user data folder 时会读这个变量。
        unsafe { std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &data_dir) };
    }
}

/// 移动端与其它平台不需要指定 WebView 数据目录（由系统按包名分配）。
#[cfg(not(windows))]
pub(crate) fn prepare_webview_data() {}

/// GPU 沙箱不可用的标记文件路径。
#[cfg(windows)]
fn gpu_sandbox_broken_marker() -> PathBuf {
    data_root().join("gpu-sandbox-broken.flag")
}

/// 当前进程是否位于 Job Object 中（`IsProcessInJob(NULL, ...)`）。
#[cfg(windows)]
fn current_process_in_job() -> Option<bool> {
    use std::ffi::c_void;

    #[repr(C)]
    struct Bool {
        value: i32,
    }

    unsafe extern "system" {
        fn GetCurrentProcess() -> *mut c_void;
        fn IsProcessInJob(
            process: *mut c_void,
            job: *mut c_void,
            result: *mut Bool,
        ) -> i32;
    }

    unsafe {
        let mut in_job = Bool { value: 0 };
        // 第二个参数传 NULL 表示「进程所属的任意 Job」。
        let ok = IsProcessInJob(GetCurrentProcess(), std::ptr::null_mut(), &mut in_job);
        if ok == 0 {
            return None;
        }
        Some(in_job.value != 0)
    }
}

/// 按需追加 `--disable-gpu-sandbox`。
#[cfg(windows)]
pub(crate) fn apply_gpu_sandbox_workaround() {
    // 用户显式要求保留沙箱时不动。
    if std::env::var("STARVEIL_FORCE_GPU_SANDBOX").is_ok() {
        logging::info("gpu", "沙箱：按环境变量要求保持开启");
        return;
    }
    // 用户显式要求关闭时直接关。
    if std::env::var("STARVEIL_DISABLE_GPU_SANDBOX").is_ok() {
        append_browser_args("--disable-gpu-sandbox");
        logging::info("gpu", "沙箱：按环境变量要求关闭");
        return;
    }

    let marker = gpu_sandbox_broken_marker();
    if marker.exists() {
        // 之前已经判定为不可用，直接沿用结论。
        append_browser_args("--disable-gpu-sandbox");
        logging::info("gpu", "沙箱：沿用上次的结论（已禁用）");
        return;
    }

    match current_process_in_job() {
        Some(true) => {
            // 在 Job 里 → GPU 沙箱起不来，直接关掉。
            let _ = std::fs::create_dir_all(data_root());
            let _ = std::fs::write(&marker, b"1");
            append_browser_args("--disable-gpu-sandbox");
            logging::warn("gpu", "沙箱：进程处于 Job Object 中，GPU 沙箱无法启动，已关闭");
        }
        Some(false) => {
            logging::info("gpu", "沙箱：未处于 Job Object 中，保持开启");
        }
        None => {
            logging::warn("gpu", "沙箱：无法判定 Job 状态，先按正常启动");
        }
    }
}

/// WebView2 的 GPU 沙箱问题不存在于移动端。
#[cfg(not(windows))]
pub(crate) fn apply_gpu_sandbox_workaround() {}

/// GPU 模式文件：内容为 `auto` / `low` / `high` / `off`。
#[cfg(windows)]
pub(crate) fn gpu_mode_path() -> PathBuf {
    data_root().join("gpu-mode")
}

/// 0.7.5 之前的布尔标记，只在读取时迁移。
#[cfg(windows)]
pub(crate) fn legacy_gpu_marker() -> PathBuf {
    data_root().join("high-performance-gpu.flag")
}

/// 读取 GPU 模式，缺省为 `auto`。
#[cfg(windows)]
pub(crate) fn read_gpu_mode() -> String {
    if let Ok(text) = std::fs::read_to_string(gpu_mode_path()) {
        let mode = text.trim();
        if matches!(mode, "auto" | "low" | "high" | "off") {
            return mode.to_string();
        }
    }
    if legacy_gpu_marker().exists() {
        return "high".to_string();
    }
    "auto".to_string()
}

/// 按模式追加 WebView2 启动参数：`low` 走核显，`high` 走独显，`off` 关掉 GPU 进程。
#[cfg(windows)]
pub(crate) fn apply_gpu_mode() {
    // 参数导致无法启动时的逃生门。
    if std::env::var("STARVEIL_DEFAULT_GPU").is_ok() {
        logging::info("gpu", "按环境变量要求使用系统默认选择");
        return;
    }
    let mode = read_gpu_mode();
    match mode.as_str() {
        "off" => append_browser_args("--disable-gpu"),
        "low" => append_browser_args("--force_low_power_gpu"),
        "high" => append_browser_args("--force_high_performance_gpu"),
        _ => return,
    }
    logging::info("gpu", format!("按设置使用 {mode}"));
}

/// GPU 选择只对 Windows 的 WebView2 有效。
#[cfg(not(windows))]
pub(crate) fn apply_gpu_mode() {}

/// 往 WebView2 浏览器参数末尾追加内容（环境变量为追加语义，不覆盖配置）。
/// 配置里显式写 `additionalBrowserArgs` 会使 wry 的默认参数整份失效，须自行写全。
#[cfg(windows)]
fn append_browser_args(extra: &str) {
    let key = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
    let current = std::env::var(key).unwrap_or_default();
    if current.split_whitespace().any(|a| a == extra) {
        return;
    }
    let merged = if current.trim().is_empty() {
        extra.to_string()
    } else {
        format!("{current} {extra}")
    };
    unsafe { std::env::set_var(key, merged) };
}
