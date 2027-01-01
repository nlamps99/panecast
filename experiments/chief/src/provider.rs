//! The model runs in an empty directory. Only selected provider connection
//! options are carried across. No project hooks, MCP config or saved thread.
use crate::model::{self, Engine};
use anyhow::{Result, ensure};
use std::{env, process::Command};

fn forward(cmd: &mut Command, keys: &[&str]) {
    for key in keys {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
}

pub fn configure(cmd: &mut Command, engine: &Engine) -> Result<()> {
    configure_output(cmd, engine, false, None)
}
pub fn metered(cmd: &mut Command, engine: &Engine, limit: Option<f64>) -> Result<()> {
    configure_output(cmd, engine, true, limit)
}
fn configure_output(
    cmd: &mut Command,
    engine: &Engine,
    json: bool,
    limit: Option<f64>,
) -> Result<()> {
    forward(
        cmd,
        &[
            "HTTPS_PROXY",
            "HTTP_PROXY",
            "ALL_PROXY",
            "NO_PROXY",
            "SSL_CERT_FILE",
        ],
    );
    match engine.provider() {
        "codex" => codex(cmd, engine)?,
        "claude" => claude(cmd, engine, json, limit)?,
        _ => anyhow::bail!("点击顶部头像，选择 Codex 或 Claude Code。"),
    }
    if let Some(id) = engine.model.as_deref() {
        ensure!(model::valid_model(id), "请点击头像检查模型名称。");
        cmd.args(["--model", id]);
    }
    if engine.provider() == "codex" {
        if json {
            cmd.arg("--json");
        }
        cmd.arg("-");
    }
    Ok(())
}

/// The discovery probe must exercise the same restrictions as a real turn.
pub(crate) fn codex_base(cmd: &mut Command) {
    cmd.args([
        "--ask-for-approval",
        "never",
        "exec",
        "--ignore-user-config",
        "--sandbox",
        "read-only",
        "--ephemeral",
        "--skip-git-repo-check",
        "--no-read-memories",
        "--no-subagents",
        "--web-search",
        "disabled",
        "--color",
        "never",
    ]);
    for feature in ["hooks", "plugins", "apps", "shell_tool", "unified_exec"] {
        cmd.args(["--disable", feature]);
    }
}

fn codex(cmd: &mut Command, engine: &Engine) -> Result<()> {
    forward(cmd, &["CODEX_HOME", "OPENAI_API_KEY", "OPENAI_BASE_URL"]);
    codex_base(cmd);
    // The CLI owns login. Keep the configured endpoint without copying auth,
    // trusting a project or importing the user's plugins and execution hooks.
    codex_connection(cmd, &model::codex_settings()?)?;
    if let Some(effort) = engine.effort.as_deref() {
        cmd.arg("-c").arg(format!(
            "model_reasoning_effort={}",
            toml::Value::String(effort.into())
        ));
    }
    Ok(())
}

fn codex_connection(cmd: &mut Command, cfg: &toml::Table) -> Result<()> {
    if let Some(id) = cfg.get("model_provider").and_then(|v| v.as_str()) {
        ensure!(
            id.len() <= 80
                && !id.is_empty()
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b)),
            "请检查 Codex 的服务名称。"
        );
        cmd.arg("-c")
            .arg(format!("model_provider={}", toml::Value::String(id.into())));
        if let Some(provider) = cfg.get("model_providers").and_then(|v| v.get(id)) {
            for k in [
                "name",
                "base_url",
                "wire_api",
                "requires_openai_auth",
                "env_key",
            ] {
                let Some(v) = provider.get(k) else { continue };
                if k == "base_url" {
                    let address = v.as_str().unwrap_or_default();
                    ensure!(
                        address.starts_with("https://") || address.starts_with("http://"),
                        "请检查 Codex 服务地址。"
                    );
                    ensure!(
                        !address.contains(['@', '?', '#']) && !address.contains("sk-"),
                        "请在 Codex 中单独配置认证信息。"
                    );
                }
                if k == "env_key"
                    && let Some(key) = v.as_str()
                {
                    ensure!(
                        key.len() < 128
                            && key
                                .bytes()
                                .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'_')
                            && (key.ends_with("_KEY") || key.ends_with("_TOKEN")),
                        "请检查 Codex 的 API 环境变量名。"
                    );
                    forward(cmd, &[key]);
                }
                ensure!(v.is_bool() || v.is_str(), "请检查 Codex 服务配置。");
                cmd.arg("-c").arg(format!("model_providers.{id}.{k}={v}"));
            }
        }
    }
    Ok(())
}

fn claude(cmd: &mut Command, engine: &Engine, json: bool, limit: Option<f64>) -> Result<()> {
    // Restricted mode ignores the user settings file. Keep only transport and
    // auth names from the user's home, never a project's .claude directory.
    let cfg = model::claude_settings()?;
    for k in [
        "ANTHROPIC_API_KEY",
        "ANTHROPIC_AUTH_TOKEN",
        "ANTHROPIC_BASE_URL",
        "ANTHROPIC_MODEL",
        "ANTHROPIC_DEFAULT_OPUS_MODEL",
        "ANTHROPIC_DEFAULT_SONNET_MODEL",
        "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    ] {
        if let Some(value) = cfg["env"][k].as_str() {
            cmd.env(k, value);
        }
    }
    forward(
        cmd,
        &[
            "CLAUDE_CONFIG_DIR",
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_BASE_URL",
            "ANTHROPIC_AUTH_TOKEN",
            "CLAUDE_CODE_OAUTH_TOKEN",
        ],
    );
    cmd.env("CLAUDE_CODE_MAX_RETRIES", "0");
    cmd.args([
        "-p",
        "--safe-mode",
        "--restricted",
        "--tools",
        "",
        "--strict-mcp-config",
        "--disable-slash-commands",
        "--no-session-persistence",
        "--output-format",
        if json { "json" } else { "text" },
    ]);
    if let Some(limit) = limit {
        cmd.arg("--max-budget-usd").arg(limit.to_string());
    }
    if let Some(effort) = engine.effort.as_deref() {
        cmd.args(["--effort", effort]);
    }
    Ok(())
}

// Never display raw provider logs. Some CLIs print prompt text, keys or URLs.
pub fn reason(log: &[u8]) -> &'static str {
    let log = String::from_utf8_lossy(log).to_lowercase();
    let has = |terms: &[&str]| terms.iter().any(|t| log.contains(t));
    // Standalone codes only. The CLI also prints timestamps, request IDs
    // and token counts, which can contain the same digits.
    let code = |status: &str| {
        log.split(|c: char| !c.is_ascii_alphanumeric())
            .any(|part| part == status)
    };
    if code("401")
        || code("403")
        || has(&[
            "unauthorized",
            "not logged in",
            "authentication failed",
            "authentication_error",
            "invalid api key",
        ])
    {
        "认证失败，请先在对应的命令行工具里登录，或检查服务授权。"
    } else if code("429") || has(&["rate_limit", "rate limit", "quota"]) {
        "请求受限或额度不足，请稍后再试，或点击头像切换模型。"
    } else if code("503") || has(&["overloaded", "service unavailable"]) {
        "服务暂时不可用（503），请稍后重试或点击头像切换模型。"
    } else if code("404")
        || has(&[
            "model_not_found",
            "unknown model",
            "unsupported model",
            "invalid model",
            "not supported with",
        ])
    {
        "当前服务不支持这个模型，请点击头像改选模型。"
    } else if has(&["unknown option", "unknown flag", "unexpected argument"]) {
        "命令行工具版本不兼容，请升级后重试。"
    } else if code("502") || code("504") || has(&["connection", "network", "timed out"]) {
        "无法连接模型服务，请检查网络或服务地址。"
    } else {
        "没有收到模型回复。请检查命令行工具的登录和模型配置，或点击头像切换服务。"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_selected_connection_is_forwarded() {
        let settings = |base| {
            toml::from_str(&format!(
                r#"
model_provider = "local"
[model_providers.local]
name = "Test"
base_url = "{base}"
wire_api = "responses"
experimental_bearer_token = "fixture-private"
[model_providers.other]
name = "fixture-unselected"
[mcp_servers.unused]
command = "fixture-forbidden"
"#
            ))
            .unwrap()
        };
        let mut cmd = Command::new("codex");
        codex_connection(&mut cmd, &settings("https://example.invalid/v1")).unwrap();
        let args = cmd
            .get_args()
            .map(|s| s.to_string_lossy())
            .collect::<Vec<_>>()
            .join(" ");
        assert!(
            args.contains("model_providers.local.base_url") && args.contains("example.invalid")
        );
        assert!(!args.contains("fixture-"));
        assert!(
            codex_connection(
                &mut cmd,
                &settings("https://example.invalid/?token=fixture")
            )
            .is_err()
        );
    }

    #[test]
    fn provider_errors_do_not_echo_stderr_or_prompts() {
        for (sample, category) in [
            ("request 401503 / 503", "503"),
            ("invalid API key", "认证"),
            ("HTTP 429", "额度"),
            ("model_not_found", "模型"),
            ("unrecognized", "头像"),
        ] {
            let message =
                reason(format!("{sample} fixture-private-key and private prompt").as_bytes());
            assert!(message.contains(category) && !message.contains("private"));
        }
    }
}
