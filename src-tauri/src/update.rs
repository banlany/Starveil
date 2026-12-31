//! 检查更新：查询 GitHub 最新 Release，返回版本对比与下载页地址；不在应用内下载。
use std::time::Duration;

use reqwest::blocking::Client;
use serde::Serialize;
use serde_json::Value;

const RELEASES_LATEST: &str = "https://api.github.com/repos/banlany/Starveil/releases/latest";
const RELEASES_PAGE: &str = "https://github.com/banlany/Starveil/releases/latest";
const CURRENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Serialize)]
pub struct UpdateInfo {
    current: String,
    latest: String,
    has_update: bool,
    url: String,
    notes: String,
    published_at: String,
}

fn version_parts(value: &str) -> Vec<u64> {
    value
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['.', '-', '+'])
        .map(|part| part.parse::<u64>().unwrap_or(0))
        .collect()
}

/// 最新版本号是否高于当前版本：逐段比较数字，缺的段按 0。
fn is_newer(latest: &str, current: &str) -> bool {
    let next = version_parts(latest);
    let now = version_parts(current);
    for index in 0..next.len().max(now.len()) {
        let left = next.get(index).copied().unwrap_or(0);
        let right = now.get(index).copied().unwrap_or(0);
        if left != right {
            return left > right;
        }
    }
    false
}

pub fn check() -> Result<UpdateInfo, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(8))
        .user_agent(format!("Starveil/{CURRENT_VERSION}"))
        .build()
        .map_err(|error| format!("创建 HTTP 客户端失败：{error}"))?;
    let response = client
        .get(RELEASES_LATEST)
        .header("Accept", "application/vnd.github+json")
        .send()
        .map_err(|error| {
            if error.is_timeout() {
                "检查更新超时，请检查网络后重试".to_string()
            } else {
                format!("检查更新失败：{error}")
            }
        })?;
    let status = response.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err("仓库还没有发布 Release".to_string());
    }
    if !status.is_success() {
        return Err(format!("GitHub 返回 {status}，稍后再试"));
    }
    let value: Value = response
        .json()
        .map_err(|error| format!("解析更新信息失败：{error}"))?;
    let latest = value
        .get("tag_name")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    if latest.is_empty() {
        return Err("更新信息缺少版本号".to_string());
    }
    let url = value
        .get("html_url")
        .and_then(Value::as_str)
        .filter(|url| !url.is_empty())
        .unwrap_or(RELEASES_PAGE)
        .to_string();
    let notes = value
        .get("body")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .trim()
        .to_string();
    let published_at = value
        .get("published_at")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    Ok(UpdateInfo {
        current: CURRENT_VERSION.to_string(),
        has_update: is_newer(&latest, CURRENT_VERSION),
        latest,
        url,
        notes,
        published_at,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 版本号逐段比较() {
        assert!(is_newer("0.14.1", "0.14.0"));
        assert!(is_newer("v0.15.0", "0.14.9"));
        assert!(is_newer("1.0", "0.99.99"));
        assert!(!is_newer("0.14.0", "0.14.0"));
        assert!(!is_newer("0.14.0", "0.14.1"));
        assert!(!is_newer("0.14.0-beta", "0.14.0"));
    }
}
