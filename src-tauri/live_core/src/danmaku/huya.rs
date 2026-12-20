use super::*;

// ---------------------------------------------------------------- 虎牙

fn huya_join_packet(ayyuid: u64, top_sid: u64) -> Vec<u8> {
    // 原版 HuyaDanmaku.getJoinData 的 Tars 结构：
    // {0: ayyuid, 1: true, 2:"", 3:"", 4: topSid, 5: sid, 6:0, 7:0}
    let mut args = Writer::new();
    args.int(ayyuid as i64, 0);
    args.int(1, 1);
    args.string("", 2);
    args.string("", 3);
    args.int(top_sid as i64, 4);
    args.int(top_sid as i64, 5);
    args.int(0, 6);
    args.int(0, 7);

    let mut packet = Writer::new();
    packet.int(1, 0);
    packet.bytes(&args.buf, 1);
    packet.buf
}

fn huya_read_sender(reader: &mut Reader<'_>) -> String {
    let mut nickname = String::new();
    while !reader.eof() {
        let Ok((ty, tag)) = reader.head() else {
            break;
        };
        if ty == 11 {
            break;
        }
        match tag {
            2 => nickname = reader.string_with_type(ty).unwrap_or_default(),
            _ => {
                let _ = reader.skip(ty);
            }
        }
    }
    nickname
}

fn huya_read_bullet_color(reader: &mut Reader<'_>) -> u32 {
    let mut color = 0;
    while !reader.eof() {
        let Ok((ty, tag)) = reader.head() else {
            break;
        };
        if ty == 11 {
            break;
        }
        match tag {
            0 => color = reader.int_with_type(ty).unwrap_or(0).max(0) as u32,
            _ => {
                let _ = reader.skip(ty);
            }
        }
    }
    color
}

fn huya_parse_message(data: &[u8], tx: &Sender<DanmakuMessage>) {
    let mut reader = Reader::new(data);
    let mut user = String::new();
    let mut text = String::new();
    let mut color = 0;
    while !reader.eof() {
        let Ok((ty, tag)) = reader.head() else {
            break;
        };
        match tag {
            0 if ty == 10 => user = huya_read_sender(&mut reader),
            3 => text = reader.string_with_type(ty).unwrap_or_default(),
            6 if ty == 10 => color = huya_read_bullet_color(&mut reader),
            _ => {
                let _ = reader.skip(ty);
            }
        }
    }
    if text.is_empty() {
        return;
    }
    // 虎牙默认弹幕色是纯蓝 0x0000FF，不能把整个直播间都染蓝；
    // 白色/无颜色也交给主题文字色。
    let color = if color == 0 || color == 0x00FF_FFFF || color == 0x0000_00FF {
        None
    } else {
        Some(color & 0x00FF_FFFF)
    };
    let _ = tx.send(DanmakuMessage {
        user,
        text,
        color,
        system: false,
        position: 0,
        sc: None,
        guard: None,
        emoticons: None,
        stats: None,
    });
}

fn huya_handle(data: &[u8], tx: &Sender<DanmakuMessage>) {
    let mut outer = Reader::new(data);
    let Ok((ty, _)) = outer.head() else {
        return;
    };
    if outer.int_with_type(ty).unwrap_or(0) != 7 {
        return;
    }
    let Ok((ty, _)) = outer.head() else {
        return;
    };
    if ty != 13 {
        return;
    }
    let Ok(push_bytes) = outer.bytes_after_head() else {
        return;
    };
    let mut push = Reader::new(&push_bytes);
    let mut uri = 0;
    let mut message = Vec::new();
    while !push.eof() {
        let Ok((ty, tag)) = push.head() else {
            break;
        };
        match tag {
            1 => uri = push.int_with_type(ty).unwrap_or(0),
            2 => message = push.bytes_after_head().unwrap_or_default(),
            _ => {
                let _ = push.skip(ty);
            }
        }
    }
    if uri == 1400 && !message.is_empty() {
        huya_parse_message(&message, tx);
    }
}

pub(super) fn run_huya(extra: &RoomExtra, tx: &Sender<DanmakuMessage>, status: &StatusSink, stop: &AtomicBool) {
    ensure_crypto_provider();
    let RoomExtra::Huya {
        presenter_uid,
        yyid,
        ..
    } = extra
    else {
        return;
    };
    if *presenter_uid == 0 {
        status.unsupported("虎牙弹幕参数缺失");
        return;
    }
    let top_sid = *presenter_uid;
    let ayyuid = if *yyid > 0 { *yyid } else { top_sid };
    let heartbeat = base64::engine::general_purpose::STANDARD
        .decode("ABQdAAwsNgBM")
        .unwrap_or_default();
    let url = "wss://cdnws.api.huya.com";
    let mut backoff = RECONNECT_MIN;
    let mut failures = 0u32;
    status.connecting("正在连接虎牙弹幕服务器…");
    while !stop.load(Ordering::Relaxed) {
        match tungstenite::connect(url) {
            Ok((mut socket, _)) => {
                backoff = RECONNECT_MIN;
                failures = 0;
                set_read_timeout(&mut socket);
                status.connected("虎牙弹幕已连接");
                // 进房包发不出去说明这条连接已经废了：照常进读取循环，
                // 第一次 read 就会报错退出，交给外层统一退避。
                // （这里不能用 continue —— 会跳过下面的 sleep，变成紧循环狂连。）
                let _ = socket.send(tungstenite::Message::Binary(
                    huya_join_packet(ayyuid, top_sid).into(),
                ));
                let mut last_heartbeat = std::time::Instant::now();
                loop {
                    if stop.load(Ordering::Relaxed) {
                        let _ = socket.close(None);
                        return;
                    }
                    if last_heartbeat.elapsed() >= Duration::from_secs(60) {
                        let _ = socket.send(tungstenite::Message::Binary(
                            heartbeat.clone().into(),
                        ));
                        last_heartbeat = std::time::Instant::now();
                    }
                    match socket.read() {
                        Ok(tungstenite::Message::Binary(data)) => huya_handle(&data, tx),
                        Ok(tungstenite::Message::Close(_)) => break,
                        Ok(_) => {}
                        Err(tungstenite::Error::Io(error))
                            if matches!(
                                error.kind(),
                                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                            ) => {}
                        Err(_) => break,
                    }
                }
                failures += 1;
                if !stop.load(Ordering::Relaxed) && failures == 1 {
                    status.connecting("虎牙弹幕已断开，正在重连…");
                }
            }
            Err(error) => {
                failures += 1;
                if should_report(failures) {
                    status.failed(format!("虎牙弹幕连接失败：{error}"));
                }
            }
        }
        if !sleep_while(stop, backoff) {
            return;
        }
        backoff = next_backoff(backoff);
    }
}

