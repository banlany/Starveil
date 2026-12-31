// 命令按域分文件；lib.rs 保留状态、公共辅助函数与 run()。
// 命令名是前后端契约，移动文件不改名字。

mod catalog;
mod cleanup;
mod clipboard;
mod danmaku;
mod files;
mod history;
mod login;
mod logs;
mod player;
mod platform;
mod report;
mod room;
mod stats;
mod sync;
mod update;

pub(crate) use catalog::*;
pub(crate) use cleanup::*;
pub(crate) use clipboard::*;
pub(crate) use danmaku::*;
pub(crate) use files::*;
pub(crate) use history::*;
pub(crate) use login::*;
pub(crate) use logs::*;
pub(crate) use player::*;
pub(crate) use platform::*;
pub(crate) use report::*;
pub(crate) use room::*;
pub(crate) use stats::*;
pub(crate) use sync::*;
pub(crate) use update::*;
