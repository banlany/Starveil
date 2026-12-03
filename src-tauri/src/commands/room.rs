// 直播间与取流。命令名是前后端契约，移动文件不改名字。
use crate::*;

#[tauri::command]
pub(crate) async fn open_room(
    state: State<'_, AppState>,
    platform: String,
    room_id: String,
) -> Result<RoomPayload, String> {
    let tag = format!("open_room {platform} {room_id}");
    let result = open_room_task(state, platform, room_id).await;
    if let Ok(payload) = &result {
        logging::info(
            "room",
            format!(
                "进入 {} {}：{}（{} 个清晰度）",
                payload.detail.platform.id(),
                payload.detail.room_id,
                payload.detail.title,
                payload.qualities.len()
            ),
        );
    }
    traced(&tag, result)
}

#[tauri::command]
pub(crate) async fn probe_rooms(
    state: State<'_, AppState>,
    rooms: Vec<ProbeTarget>,
    threads: Option<usize>,
) -> Result<Vec<LiveRoomDetail>, String> {
    let mut jobs = Vec::with_capacity(rooms.len());
    for room in rooms {
        let Ok(platform) = parse_platform(&room.platform) else {
            continue;
        };
        jobs.push((state.core(platform), platform, room.room_id));
    }
    if jobs.is_empty() {
        return Ok(Vec::new());
    }
    let limit = threads.unwrap_or(4).clamp(1, 8);
    tauri::async_runtime::spawn_blocking(move || {
        let cursor = AtomicUsize::new(0);
        let results: Mutex<Vec<LiveRoomDetail>> = Mutex::new(Vec::new());
        std::thread::scope(|scope| {
            for _ in 0..limit.min(jobs.len()) {
                scope.spawn(|| loop {
                    let index = cursor.fetch_add(1, Ordering::Relaxed);
                    let Some((core, platform, room_id)) = jobs.get(index) else {
                        break;
                    };
                    // 单个房间失败不影响其他主播：失败的条目前端保留原状态。
                    if let Ok(detail) = core.detail(*platform, room_id.as_str()) {
                        if let Ok(mut results) = results.lock() {
                            results.push(detail);
                        }
                    }
                });
            }
        });
        results.into_inner().unwrap_or_default()
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))
}

#[tauri::command]
pub(crate) async fn douyu_qualities(
    state: State<'_, AppState>,
    key: String,
    signed_args: String,
) -> Result<Vec<String>, String> {
    let (room_id, did) = {
        let sessions = state
            .sessions
            .lock()
            .map_err(|_| "会话锁失效".to_string())?;
        let session = sessions
            .get(&key)
            .ok_or_else(|| "房间会话已失效，请重新进房".to_string())?;
        (
            session.detail.room_id.clone(),
            session
                .douyu_did
                .clone()
                .ok_or_else(|| "斗鱼会话缺少设备号".to_string())?,
        )
    };
    let login_cookie = state.cookie("douyu");

    let (names, qualities) = tauri::async_runtime::spawn_blocking(move || {
        let body = format!(
            "{signed_args}&cdn=&rate=-1&ver=Douyu_223061205&iar=1&ive=1&hevc=0&fa=0"
        );
        let value = douyu_post(&room_id, &did, &login_cookie, &body)?;
        check_douyu(&value)?;
        let data = value
            .get("data")
            .ok_or_else(|| "斗鱼返回了无效的播放质量".to_string())?;
        let mut cdns = data
            .get("cdnsWithName")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.get("cdn").and_then(Value::as_str))
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        cdns.sort_by_key(|cdn| cdn.starts_with("scdn"));
        let rates = data
            .get("multirates")
            .and_then(Value::as_array)
            .ok_or_else(|| "斗鱼返回了无效的清晰度列表".to_string())?;
        if rates.is_empty() {
            return Err("斗鱼没有可用的清晰度".to_string());
        }
        let mut qualities = Vec::with_capacity(rates.len());
        for item in rates {
            let name = item
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("清晰度")
                .to_string();
            let rate = item.get("rate").and_then(Value::as_u64).unwrap_or(0) as u32;
            qualities.push(PlayQuality {
                name,
                data: QualityData::Douyu {
                    rate,
                    cdns: cdns.clone(),
                },
            });
        }
        let names = qualities.iter().map(|quality| quality.name.clone()).collect();
        Ok::<_, String>((names, qualities))
    })
    .await
    .map_err(|error| format!("任务执行失败：{error}"))??;

    if let Ok(mut sessions) = state.sessions.lock()
        && let Some(session) = sessions.get_mut(&key)
    {
        session.qualities = qualities;
    }
    Ok(names)
}

#[tauri::command]
pub(crate) async fn douyu_play(
    state: State<'_, AppState>,
    key: String,
    index: usize,
    signed_args: String,
    audio_only: Option<bool>,
    force_https: Option<bool>,
) -> Result<PlayPayload, String> {
    let tag = format!("douyu_play {key} #{index}");
    traced(
        &tag,
        douyu_play_task(state, key, index, signed_args, audio_only, force_https).await,
    )
}

#[tauri::command]
pub(crate) async fn play(
    state: State<'_, AppState>,
    key: String,
    index: usize,
    audio_only: Option<bool>,
    force_https: Option<bool>,
) -> Result<PlayPayload, String> {
    let tag = format!("play {key} #{index}");
    traced(&tag, play_task(state, key, index, audio_only, force_https).await)
}

/// 资源计数：核对进出直播间与退出应用后线程、会话、连接是否归零。
#[tauri::command]
pub(crate) fn debug_stats(state: State<'_, AppState>) -> DebugStats {
    DebugStats {
        cores: state.cores.lock().map(|map| map.len()).unwrap_or(0),
        sessions: state.sessions.lock().map(|map| map.len()).unwrap_or(0),
        proxy_targets: state.proxy_targets.lock().map(|map| map.len()).unwrap_or(0),
        proxy_connections: state.proxy.sockets.lock().map(|map| map.len()).unwrap_or(0),
        danmaku_running: state.danmaku.lock().map(|slot| slot.is_some()).unwrap_or(false),
        lan_running: state.lan.is_running(),
    }
}
