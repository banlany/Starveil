//! 安卓原生桥接：通过 JNI 调用 MainActivity 的静态方法（屏幕方向、系统栏、沉浸、小窗、导出等）。
use tauri::AppHandle;

#[cfg(target_os = "android")]
use std::path::PathBuf;
#[cfg(target_os = "android")]
use std::time::Duration;

#[cfg(target_os = "android")]
pub(crate) fn apply_screen_orientation(app: &AppHandle, mode: &str) -> Result<(), String> {
    // ActivityInfo 常量：LANDSCAPE = 0、PORTRAIT = 1、SENSOR_LANDSCAPE = 6、UNSPECIFIED = -1。
    // SENSOR_LANDSCAPE 按重力选正向或反向横屏，不受系统方向锁定限制。
    let requested = match mode {
        "landscape" => 0i32,
        "portrait" => 1i32,
        "sensor_landscape" => 6i32,
        _ => -1i32,
    };
    run_on_main_activity(app, move || call_activity_static("setOrientation", &[requested]).map(|_| ()))
}

/// 在主线程执行 Android 调用并等待结果，带超时兜底。
#[cfg(target_os = "android")]
pub(crate) fn run_on_main_activity<T, F>(app: &AppHandle, task: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    let (sender, receiver) = std::sync::mpsc::channel();
    app.clone()
        .run_on_main_thread(move || {
            // JNI 出错时 jni crate 里会 panic，跨 FFI 的 panic 会直接把进程 abort，
            // 所以这里必须自己接住，转成普通错误交给前端。
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(task))
                .unwrap_or_else(|_| Err("调用 Android 接口时发生内部错误".to_string()));
            let _ = sender.send(result);
        })
        .map_err(|error| format!("投递到主线程失败：{error}"))?;
    receiver
        .recv_timeout(Duration::from_secs(4))
        .map_err(|_| "等待主线程执行超时".to_string())?
}

/// 在主线程调用 `MainActivity` 的静态桥接方法。
/// 方法名与签名须与 MainActivity.kt 一致，改一处必须改另一处。
#[cfg(target_os = "android")]
pub(crate) fn call_activity_static(name: &str, args: &[i32]) -> Result<bool, String> {
    with_jvm(|env| {
        let class = activity_class(env)?;
        let values: Vec<jni::objects::JValue> = args
            .iter()
            .map(|value| jni::objects::JValue::Int(*value))
            .collect();
        let signature = format!("({})Z", "I".repeat(args.len()));
        env.call_static_method(class, name, &signature, &values)
            .map_err(|error| format!("调用 MainActivity.{name} 失败：{error}"))?
            .z()
            .map_err(|error| format!("MainActivity.{name} 返回值异常：{error}"))
    })
}

/// 同上，但参数是一个 Java String（打开链接、写剪贴板这类需要文本的桥接）。
#[cfg(target_os = "android")]
pub(crate) fn call_activity_static_str(name: &str, value: &str) -> Result<bool, String> {
    with_jvm(|env| {
        let class = activity_class(env)?;
        let argument = env
            .new_string(value)
            .map_err(|error| format!("构造字符串参数失败：{error}"))?;
        env.call_static_method(
            class,
            name,
            "(Ljava/lang/String;)Z",
            &[jni::objects::JValue::Object(&argument)],
        )
        .map_err(|error| format!("调用 MainActivity.{name} 失败：{error}"))?
        .z()
        .map_err(|error| format!("MainActivity.{name} 返回值异常：{error}"))
    })
}

/// 调用参数与返回值都是字符串的静态桥接方法：成功返回空串，失败返回原因。
/// 分享类方法拿不到失败细节时调用方只能看到「失败」两个字，这里把原因带出来。
#[cfg(target_os = "android")]
pub(crate) fn call_activity_static_text(name: &str, value: &str) -> Result<String, String> {
    with_jvm(|env| {
        let class = activity_class(env)?;
        let argument = env
            .new_string(value)
            .map_err(|error| format!("构造字符串参数失败：{error}"))?;
        let result = env
            .call_static_method(
                class,
                name,
                "(Ljava/lang/String;)Ljava/lang/String;",
                &[jni::objects::JValue::Object(&argument)],
            )
            .map_err(|error| format!("调用 MainActivity.{name} 失败：{error}"))?
            .l()
            .map_err(|error| format!("MainActivity.{name} 返回值异常：{error}"))?;
        if result.is_null() {
            return Ok(String::new());
        }
        // 同 `call_activity_static_string`：JString 必须先绑成变量再借用。
        let text_ref = jni::objects::JString::from(result);
        let text = env
            .get_string(&text_ref)
            .map_err(|error| format!("读取 MainActivity.{name} 返回的字符串失败：{error}"))?;
        Ok(String::from(text))
    })
}

/// 同上，但参数与返回值都是字符串（导出文件要同时带文件名与正文）。
#[cfg(target_os = "android")]
pub(crate) fn call_activity_static_text2(name: &str, first: &str, second: &str) -> Result<String, String> {
    with_jvm(|env| {
        let class = activity_class(env)?;
        let a = env
            .new_string(first)
            .map_err(|error| format!("构造字符串参数失败：{error}"))?;
        let b = env
            .new_string(second)
            .map_err(|error| format!("构造字符串参数失败：{error}"))?;
        let result = env
            .call_static_method(
                class,
                name,
                "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;",
                &[
                    jni::objects::JValue::Object(&a),
                    jni::objects::JValue::Object(&b),
                ],
            )
            .map_err(|error| format!("调用 MainActivity.{name} 失败：{error}"))?
            .l()
            .map_err(|error| format!("MainActivity.{name} 返回值异常：{error}"))?;
        if result.is_null() {
            return Ok(String::new());
        }
        let text_ref = jni::objects::JString::from(result);
        let text = env
            .get_string(&text_ref)
            .map_err(|error| format!("读取 MainActivity.{name} 返回的字符串失败：{error}"))?;
        Ok(String::from(text))
    })
}

/// 调用返回 Java String 的静态桥接方法（目前只有取设备机型用）。
/// 拿不到就返回 `None`，调用方自己给一个兜底名字。
#[cfg(target_os = "android")]
pub(crate) fn call_activity_static_string(name: &str) -> Option<String> {
    with_jvm(|env| {
        let class = activity_class(env)?;
        let value = env
            .call_static_method(class, name, "()Ljava/lang/String;", &[])
            .map_err(|error| format!("调用 MainActivity.{name} 失败：{error}"))?
            .l()
            .map_err(|error| format!("MainActivity.{name} 返回值异常：{error}"))?;
        if value.is_null() {
            return Ok(String::new());
        }
        // 先绑成变量：`get_string` 借的是 JString 的局部引用，
        // 直接内联写 `&JString::from(value)` 会在语句结束就把临时值释放掉（E0716）。
        let text_ref = jni::objects::JString::from(value);
        let text = env
            .get_string(&text_ref)
            .map_err(|error| format!("读取 MainActivity.{name} 返回的字符串失败：{error}"))?;
        Ok(String::from(text))
    })
    .ok()
}

/// 附加到当前线程的 JVM 并执行一段 JNI 操作，返回后自动 detach。
#[cfg(target_os = "android")]
fn with_jvm<T>(
    task: impl FnOnce(&mut jni::JNIEnv<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let context = ndk_context::android_context();
    // SAFETY: `vm()` 由 JNI_OnLoad 阶段写入，进程存活期间一直有效。
    let vm = unsafe { jni::JavaVM::from_raw(context.vm().cast()) }
        .map_err(|error| format!("获取 JavaVM 失败：{error}"))?;
    let mut env = vm
        .attach_current_thread()
        .map_err(|error| format!("附加到 JVM 失败：{error}"))?;
    task(&mut env)
}

#[cfg(target_os = "android")]
fn activity_class<'local>(
    env: &mut jni::JNIEnv<'local>,
) -> Result<jni::objects::JClass<'local>, String> {
    let context = ndk_context::android_context();
    // SAFETY: `context()` 由 JNI_OnLoad 阶段写入，进程存活期间一直有效。
    let app = unsafe { jni::objects::JObject::from_raw(context.context().cast()) };
    let loader = env
        .call_method(&app, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])
        .map_err(|error| format!("获取 ClassLoader 失败：{error}"))?
        .l()
        .map_err(|error| format!("ClassLoader 不是对象：{error}"))?;
    let class_name = env
        .new_string("com.banlany.starveil.MainActivity")
        .map_err(|error| format!("构造类名失败：{error}"))?;
    let class = env
        .call_method(
            &loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[jni::objects::JValue::Object(&class_name)],
        )
        .map_err(|error| format!("加载 MainActivity 失败：{error}"))?
        .l()
        .map_err(|error| format!("MainActivity 不是类：{error}"))?;
    Ok(jni::objects::JClass::from(class))
}

#[cfg(not(target_os = "android"))]
pub(crate) fn apply_screen_orientation(_app: &AppHandle, _mode: &str) -> Result<(), String> {
    // 桌面窗口没有「竖屏/横屏」的概念（窗口尺寸由用户拖动决定），静默忽略，
    // 这样同一份前端代码在两端都能调，不必到处判断平台。
    Ok(())
}

/// `#RRGGBB` / `#AARRGGBB` → Android 的 ARGB int（按 i32 传给 JNI）。
#[cfg(target_os = "android")]
pub(crate) fn parse_argb(value: &str) -> Result<i32, String> {
    let hex = value.trim().trim_start_matches('#');
    let (alpha, rgb) = match hex.len() {
        6 => (0xFFu32, hex),
        8 => (
            u32::from_str_radix(&hex[..2], 16).map_err(|_| format!("颜色格式不对：{value}"))?,
            &hex[2..],
        ),
        _ => return Err(format!("颜色格式不对：{value}")),
    };
    let rgb = u32::from_str_radix(rgb, 16).map_err(|_| format!("颜色格式不对：{value}"))?;
    Ok(((alpha << 24) | rgb) as i32)
}

/// 应用私有的 `files/` 目录，日志要落在这里才能走 FileProvider 分享。
#[cfg(target_os = "android")]
pub(crate) fn files_dir() -> Option<PathBuf> {
    with_jvm(|env| {
        // ndk-context 里存的是 Activity 的全局引用，直接用，不要自己释放。
        let context = unsafe {
            jni::objects::JObject::from_raw(ndk_context::android_context().context().cast())
        };
        let dir = env
            .call_method(&context, "getFilesDir", "()Ljava/io/File;", &[])
            .map_err(|error| format!("取 files 目录失败：{error}"))?
            .l()
            .map_err(|error| format!("取 files 目录失败：{error}"))?;
        let path = env
            .call_method(&dir, "getAbsolutePath", "()Ljava/lang/String;", &[])
            .map_err(|error| format!("取 files 路径失败：{error}"))?
            .l()
            .map_err(|error| format!("取 files 路径失败：{error}"))?;
        // 先绑成变量：`get_string` 借的是 JString 的局部引用，
        // 直接内联写 `&JString::from(path)` 会在语句结束就把临时值释放掉（E0716）。
        let text_ref = jni::objects::JString::from(path);
        let text = env
            .get_string(&text_ref)
            .map_err(|error| format!("读取 files 路径失败：{error}"))?;
        Ok(PathBuf::from(String::from(text)))
    })
    .ok()
}
