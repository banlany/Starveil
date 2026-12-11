# live_core

星幕直播的 Rust 协议层 crate：哔哩哔哩 / 斗鱼 / 虎牙 / 抖音 / 快手的房间信息、取流与弹幕。
由 `src-tauri` 以 path 依赖引入。

- 许可：MIT，见同目录 `LICENSE`（simple_live contributors）。
- 斗鱼签名由 WebView 执行，crate 内不引入 JS 引擎。
- `http.rs` 为虎牙首页的 gzip 响应做兜底解压。
