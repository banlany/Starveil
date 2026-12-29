//! FLV 流续接：上游换地址时下游 HTTP 响应不断。
//! 丢弃续接流的 FLV 头与脚本 tag，从第一个视频关键帧开始输出，并重排时间戳。

/// tag 头 11 字节 + 数据 + PreviousTagSize 4 字节。
const TAG_HEADER: usize = 11;
const TAG_TRAILER: usize = 4;
const TAG_VIDEO: u8 = 9;
/// 音频 tag。续接时用不到，纯音频过滤（AudioOnlyFilter）靠它挑数据。
const TAG_AUDIO: u8 = 8;
/// 续接时第一帧与上一路最后一帧之间留的空隙。
const SPLICE_GAP_MS: u32 = 20;
/// 视频 tag 负载第一个字节的高 4 位是帧类型，1 表示关键帧。
const FRAME_KEY: u8 = 1;
/// 等待关键帧期间最多缓存这么多字节。单个 tag 最大也就几百 KB，超过说明流不对。
const MAX_PENDING: usize = 4 * 1024 * 1024;

fn tag_at(bytes: &[u8]) -> Option<(u8, u32, &[u8], usize)> {
    if bytes.len() < TAG_HEADER {
        return None;
    }
    let size = ((bytes[1] as usize) << 16) | ((bytes[2] as usize) << 8) | bytes[3] as usize;
    let total = TAG_HEADER + size + TAG_TRAILER;
    if bytes.len() < total {
        return None;
    }
    let ts = ((bytes[4] as u32) << 16)
        | ((bytes[5] as u32) << 8)
        | (bytes[6] as u32)
        | ((bytes[7] as u32) << 24);
    Some((bytes[0], ts, &bytes[TAG_HEADER..TAG_HEADER + size], total))
}

/// 是否为可直接解码的画面帧：AVC/HEVC 需 `AVCPacketType == 1`（排除序列头）。
fn is_keyframe(kind: u8, payload: &[u8]) -> bool {
    if kind != TAG_VIDEO || payload.len() < 2 || payload[0] >> 4 != FRAME_KEY {
        return false;
    }
    let codec = payload[0] & 0x0f;
    if codec == 7 || codec == 12 {
        return payload[1] == 1;
    }
    true
}

/// FLV 头的长度（含紧跟其后的 PreviousTagSize0）。不是头、或者还没收全就返回 None。
fn flv_header_len(bytes: &[u8]) -> Option<usize> {
    if !bytes.starts_with(b"FLV") || bytes.len() < 9 {
        return None;
    }
    let data_offset = u32::from_be_bytes(bytes[5..9].try_into().ok()?) as usize;
    let total = data_offset.max(9) + 4;
    (bytes.len() >= total).then_some(total)
}

/// 把 tag 头里的时间戳换成 `ts`。
fn rewrite_timestamp(tag: &mut [u8], ts: u32) {
    tag[4] = (ts >> 16) as u8;
    tag[5] = (ts >> 8) as u8;
    tag[6] = ts as u8;
    tag[7] = (ts >> 24) as u8;
}

#[derive(Default)]
pub struct FlvSplicer {
    /// 一个 tag 被拆在两次 read 之间时剩下的半截。
    pending: Vec<u8>,
    /// 已输出过的最后一个时间戳。
    last_ts: Option<u32>,
    /// 本段流第一个关键帧的原始时间戳；None 表示还没找到可输出的起点。
    base_ts: Option<u32>,
    /// 本段流第一个关键帧要写出去的时间戳（上一路的末尾 + 空隙）。
    origin_ts: Option<u32>,
    /// 输出过的 tag 数，仅用于日志。
    emitted: u64,
}

impl FlvSplicer {
    pub fn new() -> Self {
        Self::default()
    }

    /// 第一段流：原样透传，只顺手记下时间戳。
    pub fn observe(&mut self, chunk: &[u8]) {
        self.pending.extend_from_slice(chunk);
        // 不是 FLV（或 tag 结构对不上）时永远解析不出完整 tag，别让它一直涨。
        if self.pending.len() > MAX_PENDING {
            self.pending.clear();
            return;
        }
        let mut offset = 0;
        if self.pending.starts_with(b"FLV") {
            // 头还没收全就先攒着，别把半截头当成 tag 去解析。
            let Some(skip) = flv_header_len(&self.pending) else {
                return;
            };
            offset = skip;
        }
        while let Some((_, ts, _, total)) = tag_at(&self.pending[offset..]) {
            self.last_ts = Some(ts);
            offset += total;
        }
        self.pending.drain(..offset);
    }

    /// 换了一条上游地址：清掉残留，重新找关键帧。
    pub fn begin_segment(&mut self) {
        self.pending.clear();
        self.base_ts = None;
        self.origin_ts = None;
    }

    /// 续接的流：去掉 FLV 头与脚本 tag，时间戳接着上一路排。
    pub fn translate(&mut self, chunk: &[u8]) -> Vec<u8> {
        self.pending.extend_from_slice(chunk);
        // 一直等不到关键帧（上游发来的不是可解码的流）时别把内存吃满。
        if self.base_ts.is_none() && self.pending.len() > MAX_PENDING {
            self.pending.clear();
        }
        let mut out = Vec::with_capacity(self.pending.len());
        let mut offset = 0;
        while offset < self.pending.len() {
            if self.base_ts.is_none() && offset == 0 && self.pending.starts_with(b"FLV") {
                // 新一段流的 FLV 头，直接丢；按文件头里的数据偏移跳更稳。
                let Some(skip) = flv_header_len(&self.pending) else {
                    break;
                };
                offset = skip;
                continue;
            }
            let Some((kind, ts, payload, total)) = tag_at(&self.pending[offset..]) else {
                break;
            };
            let start = self.base_ts;
            let base = match start {
                Some(base) => base,
                None => {
                    // 脚本 tag 和音频/视频配置帧都跳过，从一个关键帧开始，
                    // 否则解码器会先收到一堆没有参考帧的 P 帧。
                    if !is_keyframe(kind, payload) {
                        offset += total;
                        continue;
                    }
                    self.base_ts = Some(ts);
                    // 接缝处只加一次空隙，后面按原始间隔走，不能每个 tag 都加。
                    self.origin_ts = Some(
                        self.last_ts
                            .map(|last| last.saturating_add(SPLICE_GAP_MS))
                            .unwrap_or(ts),
                    );
                    ts
                }
            };
            let origin = self.origin_ts.unwrap_or(base);
            let next = origin.saturating_add(ts.saturating_sub(base));
            let mut tag = self.pending[offset..offset + total].to_vec();
            rewrite_timestamp(&mut tag, next);
            out.extend_from_slice(&tag);
            self.last_ts = Some(next);
            self.emitted += 1;
            offset += total;
        }
        self.pending.drain(..offset);
        out
    }

    /// 已经接上的 tag 数。代理用它判断「续接真的起效了」还是「一直没等到关键帧」。
    pub fn emitted(&self) -> u64 {
        self.emitted
    }

    pub fn has_base(&self) -> bool {
        self.base_ts.is_some()
    }
}

/// 只保留音频的过滤器（同屏播放时 A 路使用），丢弃视频 tag。
#[derive(Default)]
pub struct AudioOnlyFilter {
    pending: Vec<u8>,
    /// FLV 头是否已经写出（只写一次）。非 FLV 数据时置位并原样透传。
    started: bool,
    emitted: u64,
}

impl AudioOnlyFilter {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn translate(&mut self, chunk: &[u8]) -> Vec<u8> {
        self.pending.extend_from_slice(chunk);
        if self.pending.len() > MAX_PENDING {
            self.pending.clear();
            return Vec::new();
        }
        let mut out = Vec::with_capacity(self.pending.len());
        let mut offset = 0;
        if !self.started {
            let Some(skip) = flv_header_len(&self.pending) else {
                // 头还没收全。但如果不是 FLV（某些 CDN 返回的是裸 HLS/其它封装），
                // 不要在这里一直攒着，原样放过去，让播放器自己处理。
                if self.pending.len() >= 9 && !self.pending.starts_with(b"FLV") {
                    self.started = true;
                    out.extend_from_slice(&self.pending);
                    self.pending.clear();
                }
                return out;
            };
            let mut header = self.pending[..skip].to_vec();
            // 清掉 flags 里的 hasVideo 位，下游看到的是一条纯音频流。
            if header.len() > 4 {
                header[4] &= !0x01;
            }
            out.extend_from_slice(&header);
            offset = skip;
            self.started = true;
        }
        while let Some((kind, _, _, total)) = tag_at(&self.pending[offset..]) {
            if kind == TAG_AUDIO {
                out.extend_from_slice(&self.pending[offset..offset + total]);
                self.emitted += 1;
            }
            offset += total;
        }
        self.pending.drain(..offset);
        out
    }

    /// 已经放过去的音频 tag 数，仅用于日志。
    pub fn emitted(&self) -> u64 {
        self.emitted
    }
}

/// 虎牙 H.265 的 FLV 把 NALU 按 Annex-B（起始码分隔）下发、序列头直接是 VPS/SPS/PPS，
/// 而 FLV/HEVC 规范与 mpegts.js 认的是 hvcC + 4 字节长度前缀，不解封装会直接报 FormatError。
/// 代理层把视频 tag 转成规范格式，其余 tag 原样透传。
#[derive(Default)]
pub struct HevcNormalizer {
    pending: Vec<u8>,
    started: bool,
    converted: u64,
}

impl HevcNormalizer {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn translate(&mut self, chunk: &[u8]) -> Vec<u8> {
        self.pending.extend_from_slice(chunk);
        if self.pending.len() > MAX_PENDING {
            self.pending.clear();
            return Vec::new();
        }
        let mut out = Vec::with_capacity(self.pending.len());
        let mut offset = 0;
        if !self.started {
            if let Some(skip) = flv_header_len(&self.pending) {
                out.extend_from_slice(&self.pending[..skip]);
                offset = skip;
                self.started = true;
            } else if self.pending.len() >= 11 && !self.pending.starts_with(b"FLV") {
                // 续接时上游给的是不带 FLV 头的 tag 流，直接按 tag 解析。
                self.started = true;
            } else {
                return out;
            }
        }
        while let Some((kind, ts, payload, total)) = tag_at(&self.pending[offset..]) {
            let rewritten = if kind == TAG_VIDEO {
                convert_video_payload(payload)
            } else {
                None
            };
            match rewritten {
                Some(payload) => {
                    out.extend_from_slice(&encode_tag(kind, ts, &payload));
                    self.converted += 1;
                }
                None => out.extend_from_slice(&self.pending[offset..offset + total]),
            }
            offset += total;
        }
        self.pending.drain(..offset);
        out
    }

    /// 上游续签换流：旧流没收全的半截 tag 丢掉。
    pub fn discard_pending(&mut self) {
        self.pending.clear();
    }

    pub fn converted(&self) -> u64 {
        self.converted
    }
}

/// 把 H.265 FLV 视频 tag 的负载转成规范格式；不是 Annex-B 或非 H.265 时返回 None（原样透传）。
fn convert_video_payload(payload: &[u8]) -> Option<Vec<u8>> {
    if payload.len() < 8 || payload[0] & 0x0f != 12 {
        return None;
    }
    let data = &payload[5..];
    if !(data.starts_with(&[0, 0, 1]) || data.starts_with(&[0, 0, 0, 1])) {
        return None;
    }
    let nals = split_annexb(data);
    if nals.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(payload.len() + 128);
    out.extend_from_slice(&payload[..5]);
    match payload[1] {
        0 => out.extend_from_slice(&build_hvcc(&nals)?),
        1 => {
            for nal in nals {
                out.extend_from_slice(&(nal.len() as u32).to_be_bytes());
                out.extend_from_slice(nal);
            }
        }
        _ => return None,
    }
    Some(out)
}

/// 按 Annex-B 起始码拆出 NALU，顺带剪掉下一个起始码前的补零。
fn split_annexb(data: &[u8]) -> Vec<&[u8]> {
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(start) = find_start_code(data, pos) {
        let mut end = find_start_code(data, start).map(|next| next - 3).unwrap_or(data.len());
        // 三字节起始码后面紧跟的 0 不属于 NALU（四字节起始码的前导零）。
        while end > start && data[end - 1] == 0 {
            end -= 1;
        }
        if end > start {
            out.push(&data[start..end]);
        }
        pos = end.max(start);
    }
    out
}

/// 从 `from` 起找 `00 00 01`，返回 NALU 起始位置（跳过起始码）。
fn find_start_code(data: &[u8], from: usize) -> Option<usize> {
    let mut i = from;
    while i + 2 < data.len() {
        if data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 {
            return Some(i + 3);
        }
        i += 1;
    }
    None
}

/// 去掉 RBSP 里的防竞争字节 `00 00 03`。
fn unescape_rbsp(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    let mut zeros = 0u8;
    for &byte in data {
        if zeros >= 2 && byte == 3 {
            zeros = 0;
            continue;
        }
        out.push(byte);
        zeros = if byte == 0 { zeros.saturating_add(1) } else { 0 };
    }
    out
}

/// 用 VPS/SPS/PPS 拼出 HEVCDecoderConfigurationRecord；SPS 不够长或缺少参数集时返回 None。
fn build_hvcc(nals: &[&[u8]]) -> Option<Vec<u8>> {
    let mut vps = None;
    let mut sps = None;
    let mut pps = None;
    for nal in nals {
        if nal.len() < 2 {
            continue;
        }
        match (nal[0] >> 1) & 0x3f {
            32 if vps.is_none() => vps = Some(*nal),
            33 if sps.is_none() => sps = Some(*nal),
            34 if pps.is_none() => pps = Some(*nal),
            _ => {}
        }
    }
    let (vps, sps, pps) = (vps?, sps?, pps?);
    let rbsp = unescape_rbsp(sps.get(2..)?);
    // rbsp[0] 是 SPS 头，紧随其后是 12 字节的 profile_tier_level。
    if rbsp.len() < 13 {
        return None;
    }
    let mut out = Vec::with_capacity(64 + vps.len() + sps.len() + pps.len());
    out.push(1);
    out.extend_from_slice(&rbsp[1..13]);
    out.extend_from_slice(&[0xF0, 0x00, 0xFC, 0xFD, 0xF8, 0xF8, 0x00, 0x00, 0x0F, 3]);
    for (kind, nal) in [(32u8, vps), (33, sps), (34, pps)] {
        out.push(0x80 | kind);
        out.extend_from_slice(&1u16.to_be_bytes());
        out.extend_from_slice(&(nal.len() as u16).to_be_bytes());
        out.extend_from_slice(nal);
    }
    Some(out)
}

/// 拼一个完整 FLV tag（11 字节头 + 负载 + 4 字节 PreviousTagSize）。
fn encode_tag(kind: u8, ts: u32, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(TAG_HEADER + payload.len() + TAG_TRAILER);
    out.push(kind);
    let size = payload.len();
    out.push((size >> 16) as u8);
    out.push((size >> 8) as u8);
    out.push(size as u8);
    out.push((ts >> 16) as u8);
    out.push((ts >> 8) as u8);
    out.push(ts as u8);
    out.push((ts >> 24) as u8);
    out.extend_from_slice(&[0, 0, 0]);
    out.extend_from_slice(payload);
    out.extend_from_slice(&(TAG_HEADER as u32 + size as u32 + TAG_TRAILER as u32).to_be_bytes());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 只保留音频tag() {
        let mut filter = AudioOnlyFilter::new();
        let out = filter.translate(&stream(&[
            tag(18, 0, b"onMetaData"),
            audio(100),
            video(1, 120),
            video(2, 160),
            audio(140),
        ]));
        // 头部保留，但 hasVideo 位被清掉。
        assert!(out.starts_with(b"FLV"));
        assert_eq!(out[4] & 0x01, 0);
        let mut offset = 13;
        let mut kinds = Vec::new();
        while let Some((kind, _, _, total)) = tag_at(&out[offset..]) {
            kinds.push(kind);
            offset += total;
        }
        assert_eq!(kinds, vec![TAG_AUDIO, TAG_AUDIO]);
        assert_eq!(filter.emitted(), 2);
    }

    #[test]
    fn 音频过滤也能拼上被拆开的tag() {
        let mut filter = AudioOnlyFilter::new();
        let data = stream(&[audio(100), video(1, 120), audio(160)]);
        let mut out = Vec::new();
        for byte in &data {
            out.extend_from_slice(&filter.translate(std::slice::from_ref(byte)));
        }
        assert_eq!(filter.emitted(), 2);
        assert_eq!(out.len(), 13 + 2 * (TAG_HEADER + 6 + TAG_TRAILER));
    }

    fn tag(kind: u8, ts: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(TAG_HEADER + payload.len() + TAG_TRAILER);
        out.push(kind);
        let size = payload.len();
        out.push((size >> 16) as u8);
        out.push((size >> 8) as u8);
        out.push(size as u8);
        out.push((ts >> 16) as u8);
        out.push((ts >> 8) as u8);
        out.push(ts as u8);
        out.push((ts >> 24) as u8);
        out.extend_from_slice(&[0, 0, 0]);
        out.extend_from_slice(payload);
        out.extend_from_slice(&(TAG_HEADER as u32 + size as u32 + TAG_TRAILER as u32).to_be_bytes());
        out
    }

    /// frameType 1 = 关键帧，2 = 普通帧；第二个字节是编码 id。
    fn video(frame: u8, ts: u32) -> Vec<u8> {
        let mut payload = vec![(frame << 4) | 7, 1];
        payload.extend_from_slice(&[0u8; 16]);
        tag(TAG_VIDEO, ts, &payload)
    }

    fn audio(ts: u32) -> Vec<u8> {
        let mut payload = vec![0xaf, 1];
        payload.extend_from_slice(&[0u8; 4]);
        tag(TAG_AUDIO, ts, &payload)
    }

    fn stream(tags: &[Vec<u8>]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"FLV\x01\x05\0\0\0\x09\0\0\0\0");
        for item in tags {
            out.extend_from_slice(item);
        }
        out
    }

    #[test]
    fn 第一段原样透传只记时间戳() {
        let mut splicer = FlvSplicer::new();
        let data = stream(&[audio(100), video(2, 140), video(2, 180)]);
        splicer.observe(&data);
        assert_eq!(splicer.last_ts, Some(180));
        assert!(splicer.translate(&[]).is_empty());
    }

    #[test]
    fn 续接丢掉头与脚本并从关键帧开始() {
        let mut splicer = FlvSplicer::new();
        splicer.observe(&stream(&[audio(100), video(2, 140), video(2, 300)]));
        assert_eq!(splicer.last_ts, Some(300));

        splicer.begin_segment();
        // 新一段：脚本 tag + 配置帧 + 关键帧 + 普通帧，时间戳从头开始。
        let script = tag(18, 0, b"onMetaData");
        let fresh = stream(&[script, audio(5), video(1, 20), video(2, 60)]);
        let out = splicer.translate(&fresh);

        // 输出里不该再有 FLV 头，也不该有脚本 tag。
        assert!(!out.starts_with(b"FLV"));
        let mut offset = 0;
        let mut stamps = Vec::new();
        while let Some((kind, ts, _, total)) = tag_at(&out[offset..]) {
            assert_eq!(kind, TAG_VIDEO);
            stamps.push(ts);
            offset += total;
        }
        assert_eq!(stamps, vec![320, 360]);
        assert_eq!(splicer.last_ts, Some(360));
        assert_eq!(splicer.emitted(), 2);
    }

    #[test]
    fn 时间戳归零也能接着上次往下排() {
        let mut splicer = FlvSplicer::new();
        splicer.observe(&stream(&[video(1, 9_000), video(2, 9_040)]));
        splicer.last_ts = Some(9_040);
        splicer.begin_segment();
        // 主播重推流：时间戳从 0 开始。
        let out = splicer.translate(&stream(&[video(1, 0), video(2, 40)]));
        let mut offset = 0;
        let mut stamps = Vec::new();
        while let Some((_, ts, _, total)) = tag_at(&out[offset..]) {
            stamps.push(ts);
            offset += total;
        }
        assert_eq!(stamps, vec![9_060, 9_100]);
    }

    #[test]
    fn 序列头不会被当成起点() {
        let mut splicer = FlvSplicer::new();
        splicer.observe(&stream(&[video(1, 1_000), video(2, 1_040)]));
        splicer.begin_segment();
        // 真实直链开头：AVC 序列头（frameType 也是 1）+ 真正的关键帧。
        let mut sequence = vec![(1u8 << 4) | 7, 0];
        sequence.extend_from_slice(&[0u8; 48]);
        let fresh = stream(&[
            tag(TAG_VIDEO, 5, &sequence),
            video(1, 25_812_467),
            video(2, 25_812_500),
        ]);
        let out = splicer.translate(&fresh);
        let (_, ts, _, _) = tag_at(&out).expect("应当输出关键帧");
        // up to 上一路末尾 1040 + 空隙 20。
        assert_eq!(ts, 1_060);
    }

    #[test]
    fn tag被拆在两次读取之间也能拼上() {
        let mut splicer = FlvSplicer::new();
        splicer.observe(&stream(&[video(1, 1_000)]));
        splicer.begin_segment();
        let fresh = stream(&[video(1, 50), video(2, 90)]);
        // 逐字节喂进去，模拟 TCP 分片。
        let mut out = Vec::new();
        for byte in &fresh {
            out.extend_from_slice(&splicer.translate(std::slice::from_ref(byte)));
        }
        let mut offset = 0;
        let mut count = 0;
        while let Some((_, _, _, total)) = tag_at(&out[offset..]) {
            count += 1;
            offset += total;
        }
        assert_eq!(count, 2);
        assert_eq!(offset, out.len());
    }

    /// 真实虎牙 H.265 序列头的 VPS/SPS/PPS（Annex-B）。
    const HEVC_VPS: [u8; 6] = [0x40, 0x01, 0x0c, 0x01, 0xff, 0xff];
    const HEVC_SPS: [u8; 20] = [
        0x42, 0x01, 0x01, 0x01, 0x60, 0x00, 0x00, 0x03, 0x00, 0x90, 0x00, 0x00, 0x03, 0x00, 0x00,
        0x03, 0x00, 0x78, 0x98, 0x82,
    ];
    const HEVC_PPS: [u8; 4] = [0x44, 0x01, 0xc0, 0xf2];

    fn hevc_sequence_tag(ts: u32) -> Vec<u8> {
        let mut payload = vec![0x1c, 0, 0, 0, 0];
        for nal in [&HEVC_VPS[..], &HEVC_SPS, &HEVC_PPS] {
            payload.extend_from_slice(&[0, 0, 0, 1]);
            payload.extend_from_slice(nal);
        }
        tag(TAG_VIDEO, ts, &payload)
    }

    fn hevc_frame_tag(ts: u32) -> Vec<u8> {
        let mut payload = vec![0x1c, 1, 0, 0, 0];
        payload.extend_from_slice(&[0, 0, 0, 1, 0x26, 0x01, 0xaf, 0x09]);
        payload.extend_from_slice(&[0, 0, 1, 0x02, 0x01, 0xaa]);
        tag(TAG_VIDEO, ts, &payload)
    }

    #[test]
    fn 虎牙h265序列头转成hvcc() {
        let mut normalizer = HevcNormalizer::new();
        let out = normalizer.translate(&stream(&[hevc_sequence_tag(100)]));
        assert_eq!(normalizer.converted(), 1);
        let mut offset = 13;
        let (kind, ts, payload, total) = tag_at(&out[offset..]).expect("输出 tag");
        offset += total;
        assert_eq!(kind, TAG_VIDEO);
        assert_eq!(ts, 100);
        assert_eq!(offset, out.len());
        // 视频头保留，负载变成 hvcC。
        assert_eq!(&payload[..5], &[0x1c, 0, 0, 0, 0]);
        let hvcc = &payload[5..];
        assert_eq!(hvcc[0], 1);
        assert_eq!(
            &hvcc[1..13],
            &[0x01, 0x60, 0x00, 0x00, 0x00, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00, 0x78]
        );
        assert_eq!(
            &hvcc[13..23],
            &[0xF0, 0x00, 0xFC, 0xFD, 0xF8, 0xF8, 0x00, 0x00, 0x0F, 0x03]
        );
        assert_eq!(hvcc[23], 0x80 | 32);
        assert!(hvcc.ends_with(&[0x44, 0x01, 0xc0, 0xf2]));
        assert!(!hvcc.windows(3).any(|w| w == [0, 0, 1]), "不应残留起始码");
    }

    #[test]
    fn 虎牙h265帧转成四字节长度前缀() {
        let mut normalizer = HevcNormalizer::new();
        let out = normalizer.translate(&stream(&[hevc_frame_tag(140)]));
        assert_eq!(normalizer.converted(), 1);
        let (_, _, payload, _) = tag_at(&out[13..]).expect("输出 tag");
        let expected = [
            0x1c, 1, 0, 0, 0, // 头
            0, 0, 0, 4, 0x26, 0x01, 0xaf, 0x09, // 首个 NALU
            0, 0, 0, 3, 0x02, 0x01, 0xaa, // 第二个 NALU
        ];
        assert_eq!(payload, expected);
    }

    #[test]
    fn h265规范化跨分片且原样透传其他tag() {
        let mut normalizer = HevcNormalizer::new();
        let script = tag(18, 0, b"onMetaData");
        let input = stream(&[script.clone(), hevc_sequence_tag(100), hevc_frame_tag(140), audio(160)]);
        let mut out = Vec::new();
        for chunk in input.chunks(5) {
            out.extend_from_slice(&normalizer.translate(chunk));
        }
        assert_eq!(normalizer.converted(), 2);
        assert!(out.starts_with(b"FLV\x01\x05\0\0\0\x09\0\0\0\0"));
        let mut offset = 13;
        let (kind, _, payload, total) = tag_at(&out[offset..]).unwrap();
        assert_eq!(kind, 18);
        assert_eq!(payload, b"onMetaData");
        offset += total;
        for _ in 0..2 {
            let (kind, _, _, total) = tag_at(&out[offset..]).unwrap();
            assert_eq!(kind, TAG_VIDEO);
            offset += total;
        }
        let (kind, _, _, total) = tag_at(&out[offset..]).unwrap();
        assert_eq!(kind, TAG_AUDIO);
        offset += total;
        assert_eq!(offset, out.len());
    }
}
