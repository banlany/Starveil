//! 本机数据目录与日志目录解析（Windows 便携版/系统目录、安卓私有目录）。
use std::path::PathBuf;
#[cfg(windows)]
use std::path::Path;
#[cfg(windows)]
use std::sync::OnceLock;

/// 便携版标记：与 exe 同级的 `portable.dat`。存在时数据写在 exe 同级的 `data` 目录。
#[cfg(windows)]
const PORTABLE_MARKER: &str = "portable.dat";

/// 数据根目录（设置与登录态所在的 WebView2 目录、日志、GPU 标记都在其下），进程内只判定一次。
#[cfg(windows)]
pub(crate) fn data_root() -> &'static Path {
    static ROOT: OnceLock<PathBuf> = OnceLock::new();
    ROOT.get_or_init(resolve_data_root)
}

/// 优先用 exe 同级的 `data`；目录不可写（Program Files、只读盘）时回到系统目录。
#[cfg(windows)]
fn resolve_data_root() -> PathBuf {
    let portable = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .and_then(|dir| portable_data_dir_in(&dir));
    match portable {
        Some(dir) if writable(&dir) => dir,
        _ => system_data_dir(),
    }
}

/// 目录能建出来且能写入。
#[cfg(windows)]
fn writable(dir: &Path) -> bool {
    if std::fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".write-test");
    let ok = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

/// `dir` 下存在便携标记时返回 `<dir>\data`。
#[cfg(windows)]
fn portable_data_dir_in(dir: &Path) -> Option<PathBuf> {
    dir.join(PORTABLE_MARKER).is_file().then(|| dir.join("data"))
}

#[cfg(windows)]
pub(crate) fn system_data_dir() -> PathBuf {
    match std::env::var("LOCALAPPDATA") {
        Ok(local) => Path::new(&local).join("Starveil"),
        // 读不到时用临时目录，至少能起来并留下日志。
        Err(_) => std::env::temp_dir().join("starveil"),
    }
}

/// WebView2 用户数据目录：`<数据根>\WebView2`。
#[cfg(windows)]
pub(crate) fn webview_data_dir() -> PathBuf {
    data_root().join("WebView2")
}

/// 运行时日志目录。Windows 用数据根目录；安卓用私有目录下的
/// `files/logs`，落在 FileProvider 的 files-path 里，分享不需要额外声明路径。
pub(crate) fn log_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        Some(data_root().to_path_buf())
    }
    #[cfg(target_os = "android")]
    {
        crate::android::files_dir().map(|dir| dir.join("logs"))
    }
    #[cfg(not(any(windows, target_os = "android")))]
    {
        None
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn portable_marker_points_data_next_to_exe() {
        let dir = std::env::temp_dir().join("starveil-portable-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("建临时目录");
        assert_eq!(portable_data_dir_in(&dir), None);
        std::fs::write(dir.join(PORTABLE_MARKER), b"").expect("写标记");
        assert_eq!(portable_data_dir_in(&dir), Some(dir.join("data")));
        // 便携目录建不出来时不算可用。
        let blocked = dir.join("blocked");
        std::fs::write(&blocked, b"").expect("占位文件");
        assert!(!writable(&blocked));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
