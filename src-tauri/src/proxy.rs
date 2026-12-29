//! 本机流代理：给 FLV/HLS 直链补 Referer/UA 并处理跨域，支持断流续签与纯音频过滤。
use std::borrow::Cow;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::Duration;

use crate::flv::{AudioOnlyFilter, FlvSplicer, HevcNormalizer};
use crate::{logging, AppState, DESKTOP_UA};

/// 本机流代理的停止开关与活跃下游连接。
pub(crate) struct ProxyRuntime {
    stop: Arc<AtomicBool>,
    handle: Mutex<Option<JoinHandle<()>>>,
    sockets: Arc<Mutex<HashMap<usize, TcpStream>>>,
}

static PROXY_SOCKET_ID: AtomicUsize = AtomicUsize::new(0);

#[derive(Clone)]
pub(crate) struct ProxyTarget {
    url: String,
    referer: String,
    user_agent: String,
    /// 上游需要的 Cookie（目前只有虎牙登录态会员清晰度会用到）。
    cookie: Option<String>,
    /// 只往下游送音频 tag。同屏播放时 A 那一路上台的是 B 的画面，
    /// A 只贡献声音，没必要再传一遍视频（也省掉一次解码）。
    audio_only: bool,
    /// 上游是虎牙 H.265 的 Annex-B FLV，边转发边转成标准 hvcC/AVCC FLV。
    normalize_hevc: bool,
}

/// 代理出错时打印的 URL 片段。完整直链带签名且很长，日志里只留主机与路径开头。
fn preview(url: &str) -> String {
    let cut = url.find(['?', '#']).unwrap_or(url.len());
    let base = &url[..cut];
    // 按字符截断：直链里出现中文时按字节切会落在多字节中间直接 panic。
    if base.chars().count() > 90 {
        format!("{}…", base.chars().take(90).collect::<String>())
    } else {
        base.to_string()
    }
}

/// 代理并发上限。每条连接一个线程，卡死的连接会一直占着线程不放，
/// 这里加个闸：超了直接 503，让播放器立刻走换线，别把进程拖垮。
const PROXY_MAX_CONNECTIONS: usize = 64;

/// 上游客户端只建一次。
///
/// 不设 `read_timeout` 或 `.timeout()`：前者这个版本的 blocking 客户端不提供，
/// 后者会把直播长连接按总时长掐断。上游挂起时靠并发上限兜底（超了立刻 503，前端换线）。
fn upstream_client() -> Option<reqwest::blocking::Client> {
    static CLIENT: OnceLock<Option<reqwest::blocking::Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::blocking::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .build()
                .ok()
        })
        .clone()
}

pub(crate) fn start_proxy() -> (u16, Arc<Mutex<HashMap<String, ProxyTarget>>>, ProxyRuntime) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("启动本地流代理失败");
    let port = listener.local_addr().expect("读取代理端口失败").port();
    // 与上面的 bind/local_addr 一致：失败直接中止，不能静默让 accept 永久阻塞。
    listener.set_nonblocking(true).expect("设置代理监听非阻塞失败");
    let targets = Arc::new(Mutex::new(HashMap::new()));
    let sockets = Arc::new(Mutex::new(HashMap::new()));
    let stop = Arc::new(AtomicBool::new(false));
    let shared = targets.clone();
    let active = Arc::new(AtomicUsize::new(0));
    let accept_sockets = sockets.clone();
    let accept_stop = stop.clone();
    let handle = std::thread::spawn(move || {
        while !accept_stop.load(Ordering::Relaxed) {
            // accept 错误写日志并退避。
            let stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(50));
                    continue;
                }
                Err(error) => {
                    logging::error("proxy", format!("accept 失败：{error}"));
                    std::thread::sleep(Duration::from_millis(200));
                    continue;
                }
            };
            if active.load(Ordering::Relaxed) >= PROXY_MAX_CONNECTIONS {
                let mut socket = stream;
                let _ = write!(
                    socket,
                    "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
                );
                continue;
            }
            let targets = shared.clone();
            let active = active.clone();
            let sockets = accept_sockets.clone();
            active.fetch_add(1, Ordering::Relaxed);
            std::thread::spawn(move || {
                proxy_connection(stream, targets, sockets);
                active.fetch_sub(1, Ordering::Relaxed);
            });
        }
    });
    (
        port,
        targets,
        ProxyRuntime {
            stop,
            handle: Mutex::new(Some(handle)),
            sockets,
        },
    )
}

/// 登记下游连接，退出应用时可以主动断开，让转发线程立即结束。
fn proxy_connection(
    stream: TcpStream,
    targets: Arc<Mutex<HashMap<String, ProxyTarget>>>,
    sockets: Arc<Mutex<HashMap<usize, TcpStream>>>,
) {
    let id = PROXY_SOCKET_ID.fetch_add(1, Ordering::Relaxed);
    if let Ok(clone) = stream.try_clone()
        && let Ok(mut map) = sockets.lock()
    {
        map.insert(id, clone);
    }
    proxy_connection_inner(stream, targets);
    if let Ok(mut map) = sockets.lock() {
        map.remove(&id);
    }
}

fn proxy_connection_inner(stream: TcpStream, targets: Arc<Mutex<HashMap<String, ProxyTarget>>>) {
    let _ = stream.set_nodelay(true);
    // 半开连接（浏览器崩溃、睡眠唤醒、预连接）会让读请求头永久阻塞。
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    // 浏览器不再读数据时（切线路、关房间、MSE 卡死），写方向也要能退出来。
    let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
    let Ok(clone) = stream.try_clone() else { return };
    let mut reader = BufReader::new(clone);
    let mut line = String::new();
    if reader.read_line(&mut line).is_err() {
        return;
    }
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");
    loop {
        let mut header = String::new();
        match reader.read_line(&mut header) {
            Ok(0) => break,
            Ok(_) if header.trim().is_empty() => break,
            Ok(_) => {}
            Err(_) => break,
        }
    }

    let mut socket = stream;
    let cors = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\n";
    if method == "OPTIONS" {
        let _ = write!(
            socket,
            "HTTP/1.1 204 No Content\r\n{cors}Access-Control-Max-Age: 86400\r\nConnection: close\r\n\r\n"
        );
        return;
    }
    let token = path
        .strip_prefix("/stream/")
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("");
    let target = targets
        .lock()
        .ok()
        .and_then(|map| map.get(token).cloned());
    let Some(target) = target else {
        logging::warn("proxy", format!("未知 token：{}", preview(path)));
        let _ = write!(
            socket,
            "HTTP/1.1 404 Not Found\r\n{cors}Connection: close\r\nContent-Length: 0\r\n\r\n"
        );
        return;
    };

    logging::debug(
        "proxy",
        format!(
            "连接 token={} ← {} 纯音频={}",
            token,
            preview(&target.url),
            target.audio_only
        ),
    );

    let Some(client) = upstream_client() else {
        let _ = write!(
            socket,
            "HTTP/1.1 502 Bad Gateway\r\n{cors}Connection: close\r\nContent-Length: 0\r\n\r\n"
        );
        return;
    };
    let fetch = || {
        let mut request = client
            .get(&target.url)
            .header("referer", &target.referer)
            .header("user-agent", &target.user_agent);
        if let Some(cookie) = &target.cookie {
            request = request.header("cookie", cookie);
        }
        request.send()
    };
    // 抖音/快手 CDN 偶发 403：签名刚下发、同一路流被并发拉取时都会这样，
    // 停 300ms 再要一次多半就正常了。只重试一次，别把「真的拉不到」拖成卡顿。
    let mut response = fetch();
    if !matches!(&response, Ok(response) if response.status().is_success()) {
        std::thread::sleep(Duration::from_millis(300));
        response = fetch();
    }
    let mut response = match response {
        Ok(response) if response.status().is_success() => response,
        Ok(response) => {
            logging::warn(
                "proxy",
                format!(
                    "上游 HTTP {} ← {}\nreferer {}",
                    response.status().as_u16(),
                    preview(&target.url),
                    preview(&target.referer)
                ),
            );
            let _ = write!(
                socket,
                "HTTP/1.1 502 Bad Gateway\r\n{cors}Connection: close\r\nContent-Length: 0\r\n\r\n"
            );
            return;
        }
        Err(error) => {
            logging::warn(
                "proxy",
                format!("上游请求失败 ← {}：{error}", preview(&target.url)),
            );
            let _ = write!(
                socket,
                "HTTP/1.1 502 Bad Gateway\r\n{cors}Connection: close\r\nContent-Length: 0\r\n\r\n"
            );
            return;
        }
    };

    if write!(
        socket,
        "HTTP/1.1 200 OK\r\n{cors}Content-Type: video/x-flv\r\nCache-Control: no-cache, no-store\r\nConnection: close\r\n\r\n"
    )
    .is_err()
    {
        return;
    }
    // 响应头已经发完，后面只写不读，读超时没有意义。
    let _ = socket.set_read_timeout(None);
    // 手动拷贝而非 io::copy：写失败立即退出，避免线程与上游连接堆积。
    let mut buffer = vec![0u8; 32 * 1024];
    let mut current = target.clone();
    // 连续「连上就断、一个字节都没读到」的次数。读到过数据就清零：
    // 正常续签一次能连播 5 分钟，不该被历史上限卡死。
    let mut reconnects = 0u32;
    // 换过地址之后的字节要过一遍重组：新一路是从 FLV 头开始的完整流，
    // 直接写进同一个响应体会让播放器把第二个 FLV 头当成非法 tag。
    let mut splicer = FlvSplicer::new();
    let mut spliced = false;
    // 同屏播放时 A 那一路只要声音：视频 tag 在这里就丢掉，下游是纯音频 FLV。
    let mut audio_filter = target.audio_only.then(AudioOnlyFilter::new);
    // 虎牙 H.265 的 Annex-B FLV 转成播放器认的标准格式。
    let mut hevc_normalizer = target.normalize_hevc.then(HevcNormalizer::new);
    // 整条响应体收到的字节数：为 0 说明上游给了 200 却什么都没发（抖音限流就是这样）。
    let mut total = 0u64;
    'stream: loop {
        let mut received = 0u64;
        loop {
            match response.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    received += count as u64;
                    let chunk = &buffer[..count];
                    // 先续接（换过地址的字节要重排），再规范化 HEVC，最后按需筛掉视频。
                    let staged: Cow<[u8]> = if spliced {
                        Cow::Owned(splicer.translate(chunk))
                    } else {
                        splicer.observe(chunk);
                        Cow::Borrowed(chunk)
                    };
                    let normalized: Cow<[u8]> = match hevc_normalizer.as_mut() {
                        Some(normalizer) => Cow::Owned(normalizer.translate(staged.as_ref())),
                        None => staged,
                    };
                    let out: Cow<[u8]> = match audio_filter.as_mut() {
                        Some(filter) => Cow::Owned(filter.translate(normalized.as_ref())),
                        None => normalized,
                    };
                    if !out.is_empty() && socket.write_all(&out).is_err() {
                        return;
                    }
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        if received > 0 {
            reconnects = 0;
        }
        total += received;
        // 上游断开且地址已更新时原地重连，播放器侧的 HTTP 流不中断。
        if reconnects >= 3 {
            break;
        }
        let Some(next) = targets.lock().ok().and_then(|map| map.get(token).cloned()) else {
            break;
        };
        if next.url == current.url {
            break;
        }
        reconnects += 1;
        // 让新签名的 CDN 缓存稍微缓一下，紧接着连多半会 403。
        std::thread::sleep(Duration::from_millis(200));
        let Some(client) = upstream_client() else { break };
        let mut request = client
            .get(&next.url)
            .header("referer", &next.referer)
            .header("user-agent", &next.user_agent);
        if let Some(cookie) = &next.cookie {
            request = request.header("cookie", cookie);
        }
        let fetched = request.send();
        match fetched {
            Ok(next_response) if next_response.status().is_success() => {
                logging::info("proxy", format!("地址已续签，静默接上第 {reconnects} 次"));
                current = next;
                splicer.begin_segment();
                if let Some(normalizer) = hevc_normalizer.as_mut() {
                    normalizer.discard_pending();
                }
                spliced = true;
                // 必须换掉外层的 response：不然下一轮读的还是那条已经 EOF 的旧连接。
                response = next_response;
                continue 'stream;
            }
            Ok(next_response) => {
                logging::warn(
                    "proxy",
                    format!("续签地址 HTTP {}", next_response.status().as_u16()),
                );
                break;
            }
            Err(error) => {
                logging::warn("proxy", format!("续签地址请求失败：{error}"));
                break;
            }
        }
    }
    if total == 0 {
        logging::warn(
            "proxy",
            format!("上游断开且一个字节都没给 ← {}", preview(&current.url)),
        );
    }
    if spliced {
        logging::info(
            "proxy",
            format!(
                "续接结束，共接上 {} 个 tag（关键帧{}）",
                splicer.emitted(),
                if splicer.has_base() { "已找到" } else { "没等到" }
            ),
        );
    }
    if let Some(filter) = audio_filter.as_ref() {
        logging::info("proxy", format!("纯音频输出 {} 个音频 tag", filter.emitted()));
    }
    if let Some(normalizer) = hevc_normalizer.as_ref() {
        logging::info("proxy", format!("HEVC 规范化 {} 个视频 tag", normalizer.converted()));
    }
    let _ = socket.flush();
}

/// 所有平台的 FLV 都走本机代理：B 站/虎牙部分 CDN 不返回 CORS 头，
/// 浏览器直连会在预检或 Referer 上失败，表现为“只有某一条线路能播”。
pub(crate) fn proxy_play_urls(
    state: &AppState,
    key: &str,
    index: usize,
    stream: usize,
    urls: Vec<String>,
    referer: String,
    audio_only: bool,
    cookie: Option<String>,
    normalize_hevc: bool,
) -> Vec<String> {
    let mut proxied = Vec::with_capacity(urls.len());
    // 锁中毒时继续取内部值，避免静默返回空地址列表。
    let mut targets = match state.proxy_targets.lock() {
        Ok(guard) => guard,
        Err(poisoned) => poisoned.into_inner(),
    };
    // 同一房间同一路换档/换线路后旧 token 不会再被访问，先清掉同前缀的条目，
    // 否则切台越多这张表越大。前缀带画面序号，多路窗口与主画面互不清理。
    let prefix = format!("{}-s{}-", key.replace(':', "_"), stream);
    targets.retain(|token, _| !token.starts_with(&prefix));
    {
        for (line, url) in urls.into_iter().enumerate() {
            // 纯音频是同一个清晰度的另一种取法，token 必须区分开，
            // 否则两个播放器会抢同一个条目（后写的把先写的地址换掉）。
            let token = if audio_only {
                format!("{}-s{}-{}-{line}-a", key.replace(':', "_"), stream, index)
            } else {
                format!("{}-s{}-{}-{line}", key.replace(':', "_"), stream, index)
            };
            targets.insert(
                token.clone(),
                ProxyTarget {
                    url,
                    referer: referer.clone(),
                    user_agent: DESKTOP_UA.to_string(),
                    cookie: cookie.clone(),
                    audio_only,
                    normalize_hevc,
                },
            );
            proxied.push(format!(
                "http://127.0.0.1:{}/stream/{token}",
                state.proxy_port
            ));
        }
    }
    proxied
}

pub(crate) fn shutdown_proxy(state: &AppState) {
    state.proxy.stop.store(true, Ordering::Relaxed);
    if let Ok(mut map) = state.proxy.sockets.lock() {
        for socket in map.values() {
            let _ = socket.shutdown(std::net::Shutdown::Both);
        }
        map.clear();
    }
    if let Ok(mut slot) = state.proxy.handle.lock()
        && let Some(handle) = slot.take()
    {
        let _ = handle.join();
    }
    if let Ok(mut map) = state.proxy_targets.lock() {
        map.clear();
    }
}
