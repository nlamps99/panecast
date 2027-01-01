//! This host is the one writer of optchat/engine.json. A workspace with no
//! override reads the enclosing app's Chief choice again on each turn.
use crate::{save, workspace::Scope};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    env, fs,
    path::{Path, PathBuf},
};

#[derive(Default, Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Engine {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub harness: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
}

impl Engine {
    pub fn provider(&self) -> &str {
        self.harness.as_deref().unwrap_or("codex")
    }
    pub fn label(&self) -> String {
        let mut labels = vec![match self.provider() {
            "claude" => "Claude Code",
            _ => "Codex",
        }];
        if let Some(name) = self.model.as_deref() {
            labels.push(name);
        }
        if let Some(level) = self.effort.as_deref() {
            labels.push(level);
        }
        labels.join(" · ")
    }

    fn normalize(mut self) -> Result<Self> {
        for field in [&mut self.harness, &mut self.model, &mut self.effort] {
            if matches!(field.as_deref(), Some("" | "default" | "auto")) {
                *field = None;
            }
        }
        if self.harness.is_none() && self.model.is_some() {
            self.harness = Some(
                if self
                    .model
                    .as_deref()
                    .is_some_and(|s| s.starts_with("gpt-") || s.contains("codex"))
                {
                    "codex"
                } else {
                    "claude"
                }
                .to_owned(),
            );
        }
        ensure!(
            matches!(self.provider(), "codex" | "claude"),
            "工作区对话支持 Codex 和 Claude Code，请点击头像选择。"
        );
        if let Some(model) = self.model.as_deref() {
            ensure!(
                valid_model(model),
                "请输入有效的模型名称，不要填写 API 密钥或地址。"
            );
        }
        if let Some(effort) = self.effort.as_deref() {
            ensure!(
                valid_effort(effort)
                    && (self.provider() == "codex"
                        || matches!(effort, "low" | "medium" | "high" | "max" | "xhigh")),
                "这个推理强度不可用。"
            );
        }
        Ok(self)
    }
}

fn valid_effort(value: &str) -> bool {
    matches!(
        value,
        "low" | "medium" | "high" | "xhigh" | "minimal" | "max" | "none" | "ultra" | "persistent"
    )
}

pub fn valid_model(model: &str) -> bool {
    !model.is_empty()
        && model.len() <= 128
        && model.as_bytes()[0].is_ascii_alphanumeric()
        && !model.starts_with("sk-")
        && !model.contains("://")
        && !model.contains("..")
        && model
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_./:[]".contains(&b))
}

pub fn tool_home(name: &str, default: &str) -> PathBuf {
    env::var_os(name)
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| PathBuf::from(env::var_os("HOME").unwrap_or_default()).join(default))
}

pub fn codex_settings() -> Result<toml::Table> {
    let file = tool_home("CODEX_HOME", ".codex").join("config.toml");
    if !file.try_exists()? {
        return Ok(toml::Table::new());
    }
    // Never put a TOML parse error (which includes source lines) in a reply.
    toml::from_str(&fs::read_to_string(file)?)
        .map_err(|_| anyhow::anyhow!("无法读取 Codex 的 config.toml，请检查设置。"))
}

pub fn claude_settings() -> Result<Value> {
    let file = tool_home("CLAUDE_CONFIG_DIR", ".claude").join("settings.json");
    if !file.try_exists()? {
        return Ok(json!({}));
    }
    serde_json::from_slice(&fs::read(file)?)
        .map_err(|_| anyhow::anyhow!("无法读取 Claude Code 的 settings.json，请检查设置。"))
}

fn configured(home: &Path) -> Result<Engine> {
    let path = home.join("optchat/engine.json");
    if !path.try_exists()? {
        return Ok(Engine::default());
    }
    let item: Engine = serde_json::from_slice(&fs::read(path)?)
        .context("无法读取已保存的模型配置。请点击头像重新选择服务。")?;
    item.normalize()
}

pub fn for_scope(scope: &Scope) -> Result<Engine> {
    let dir = match &scope.bound_home {
        Some(dir) => dir.clone(),
        None => PathBuf::from(env::var_os("HOME").context("缺少用户目录")?)
            .join(".cmux/dr2-chiefs")
            .join(scope.key()),
    };
    resolve(configured(&dir)?, scope.defaults.as_deref())
}

fn resolve(mut value: Engine, defaults: Option<&Path>) -> Result<Engine> {
    if value.harness.is_none()
        && let Some(parent) = defaults
    {
        value = configured(parent)?;
    }
    if value.harness.is_none() {
        let provider = if crate::workers::program("codex").is_ok() {
            "codex"
        } else {
            "claude"
        };
        value.harness = Some(provider.into());
    }
    if value.provider() == "codex" {
        if let Ok(cfg) = codex_settings() {
            if value.model.is_none() {
                value.model = cfg.get("model").and_then(|v| v.as_str()).map(str::to_owned)
            }
            if value.effort.is_none()
                && value.model.as_deref() == cfg.get("model").and_then(|v| v.as_str())
            {
                value.effort = cfg
                    .get("model_reasoning_effort")
                    .and_then(|v| v.as_str())
                    .map(str::to_owned)
            }
        }
    } else if value.model.is_none()
        && let Ok(cfg) = claude_settings()
    {
        value.model = cfg["model"].as_str().map(str::to_owned);
    }
    value.normalize()
}

fn changed(mut base: Value, request: &Value) -> Result<Value> {
    let fields = request.as_object().context("无效配置")?;
    for key in fields.keys() {
        ensure!(
            matches!(
                key.as_str(),
                "tool" | "action" | "harness" | "model" | "effort" | "speed"
            ),
            "工作区不支持这项设置。"
        );
    }
    if let Some(h) = request.get("harness") {
        let h = h.as_str().context("无效的服务")?;
        if h == "default" {
            return Ok(json!({}));
        }
        ensure!(
            matches!(h, "codex" | "claude"),
            "请选择 Codex 或 Claude Code。"
        );
        if base["harness"] != h {
            for k in ["model", "effort", "speed"] {
                base.as_object_mut().context("无效配置")?.remove(k);
            }
        }
    }
    for key in ["harness", "model", "effort", "speed"] {
        if let Some(v) = request.get(key) {
            let v = v.as_str().context("请先检查模型设置。")?.trim();
            if matches!(v, "" | "default" | "auto") {
                base.as_object_mut().context("无效配置")?.remove(key);
            } else {
                base[key] = json!(v);
            }
        }
    }
    Ok(base)
}

/// A broken saved choice must not lock the person out of the picker. Only
/// the report tolerates it. Calls to a provider always use strict resolution.
fn selection(home: &Path, defaults: Option<&Path>, request: &Value) -> Result<(Engine, Engine)> {
    let path = home.join("optchat/engine.json");
    match request["action"].as_str() {
        Some("show") => {
            let Ok(choice) = configured(home) else {
                return Ok(Default::default());
            };
            let engine = resolve(choice.clone(), defaults).unwrap_or_default();
            Ok((choice, engine))
        }
        Some("set") => {
            let mut current = json!({});
            if path.try_exists()? {
                let data = fs::read(&path)?;
                match serde_json::from_slice::<Value>(&data) {
                    Ok(value) if value.is_object() => current = value,
                    // Only an explicit replacement may repair a broken file.
                    _ if request.get("harness").is_some() => (),
                    _ => bail!("请点击头像重新选择服务。"),
                }
            }
            let next = changed(current, request)?;
            let choice = serde_json::from_value::<Engine>(next.clone())
                .context("请检查已保存的模型设置。")?
                .normalize()?;
            let engine = resolve(choice.clone(), defaults)?;
            save(&path, &next)?;
            Ok((choice, engine))
        }
        _ => bail!("不支持的模型操作。"),
    }
}

pub fn control(home: &Path, request: &Value) -> Result<Value> {
    let defaults = if home.join("workspace.json").try_exists()? {
        Scope::load(home)?.defaults
    } else {
        None
    };
    let (choice, engine) = selection(home, defaults.as_deref(), request)?;
    let inherited = defaults
        .as_deref()
        .and_then(|parent| resolve(Engine::default(), Some(parent)).ok());
    let mut models = vec![];
    let mut add = |provider: &str, id: &str| {
        if valid_model(id)
            && !models
                .iter()
                .any(|v: &Value| v["id"] == id && v["provider"] == provider)
        {
            models.push(json!({"id":id,"name":id,"provider":provider}));
        }
    };
    for item in [Some(&engine), inherited.as_ref()].into_iter().flatten() {
        if let Some(id) = item.model.as_deref() {
            add(item.provider(), id)
        }
    }
    if let Ok(table) = codex_settings()
        && let Some(id) = table.get("model").and_then(|m| m.as_str())
    {
        add("codex", id)
    }
    if let Ok(table) = claude_settings()
        && let Some(id) = table["model"].as_str()
    {
        add("claude", id)
    }
    for id in ["sonnet", "opus", "haiku"] {
        add("claude", id)
    }
    for entry in codex_models() {
        if let Some(existing) = models
            .iter_mut()
            .find(|v| v["provider"] == "codex" && v["id"] == entry["id"])
        {
            *existing = entry.clone();
        } else {
            models.push(entry.clone())
        }
    }
    Ok(
        json!({"choice":choice,"engine":engine,"inherited":inherited,"recent":[],
        "offered":{"models":models,"efforts":["low","medium","high"]}}),
    )
}

fn catalog_models(catalog: &Value) -> Vec<Value> {
    catalog["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["visibility"] == "list")
        .filter_map(|m| {
            let id = m["slug"].as_str()?;
            if !valid_model(id) || id.contains("realtime") || id.contains("audio") {
                return None;
            }
            let mut entry = json!({"id":id, "name":id, "provider":"codex"});
            let levels: Vec<_> = m["supported_reasoning_levels"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v["effort"].as_str())
                .filter(|v| valid_effort(v))
                .collect();
            if !levels.is_empty() {
                entry["efforts"] = json!(levels);
            }
            Some(entry)
        })
        .take(48)
        .collect()
}

// Cache the catalog only after finding a compatible CLI. An installation
// while this host is running must be visible the next time the menu opens.
// Older CLIs still allow typing an id and using the configured model.
fn codex_models() -> &'static [Value] {
    static MODELS: std::sync::OnceLock<Vec<Value>> = std::sync::OnceLock::new();
    if let Some(models) = MODELS.get() {
        return models;
    }
    let Ok(binary) = crate::codex_cli::resolve() else {
        return &[];
    };
    let read = || -> Result<Vec<Value>> {
        let dir = tempfile::tempdir()?;
        let mut cmd = crate::workers::confined(&binary, dir.path());
        let data = crate::workers::command(
            cmd.args(["debug", "models"]),
            "",
            std::time::Duration::from_secs(2),
            None,
        )?;
        Ok(catalog_models(&serde_json::from_slice(&data)?))
    };
    MODELS.get_or_init(|| read().unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home() -> tempfile::TempDir {
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join("optchat")).unwrap();
        folder
    }

    #[test]
    fn local_override_survives_reload_and_reset_follows_parent() {
        let (global, a, b) = (home(), home(), home());
        let parent = Some(global.path());
        let show = json!({"action":"show"});
        let first = json!({"action":"set","harness":"codex","model":"gpt-a","effort":"high"});
        let second = json!({"action":"set","harness":"claude","model":"sonnet","effort":"low"});
        let (_, initial) = selection(global.path(), None, &first).unwrap();
        assert_eq!(
            selection(a.path(), parent, &show).unwrap(),
            (Engine::default(), initial.clone())
        );
        let (_, custom) = selection(a.path(), parent, &second).unwrap();
        assert_eq!(configured(a.path()).unwrap(), custom);
        assert_eq!(selection(a.path(), parent, &show).unwrap().1, custom);
        assert_eq!(selection(b.path(), parent, &show).unwrap().1, initial);
        assert_eq!(configured(global.path()).unwrap(), initial);
        let (_, updated) =
            selection(global.path(), None, &json!({"action":"set","effort":"max"})).unwrap();
        assert_eq!(selection(b.path(), parent, &show).unwrap().1, updated);
        assert_eq!(selection(a.path(), parent, &show).unwrap().1, custom);
        let reset =
            json!({"action":"set","harness":"default","model":"default","effort":"default"});
        assert_eq!(
            selection(a.path(), parent, &reset).unwrap(),
            (Engine::default(), updated)
        );
    }

    #[test]
    fn bad_choices_are_repairable_and_rejected_edits_never_replace_a_working_model() {
        let (global, a) = (home(), home());
        let parent = Some(global.path());
        fs::write(
            global.path().join("optchat/engine.json"),
            r#"{"harness":"legacy"}"#,
        )
        .unwrap();
        assert!(resolve(Engine::default(), parent).is_err());
        assert_eq!(
            selection(a.path(), parent, &json!({"action":"show"}))
                .unwrap()
                .1,
            Engine::default()
        );
        let path = a.path().join("optchat/engine.json");
        fs::write(&path, "not json").unwrap();
        let (_, fixed) = selection(
            a.path(),
            parent,
            &json!({"action":"set","harness":"codex","model":"gpt-a","effort":"high"}),
        )
        .unwrap();
        for request in [
            json!({"action":"set","harness":"default"}),
            json!({"action":"set","model":"--unsafe"}),
            json!({"action":"set","model":"sk-private-fixture"}),
            json!({"action":"set","model":"http://example.invalid"}),
            json!({"action":"set","effort":"unsupported"}),
            json!({"action":"set","credentials":"not-a-choice"}),
        ] {
            assert!(selection(a.path(), parent, &request).is_err());
            assert_eq!(fixed, configured(a.path()).unwrap());
        }
        assert!(valid_model("provider/my-model:latest"));
    }

    #[test]
    fn model_menu_uses_only_available_text_models_and_their_efforts() {
        let result = catalog_models(&json!({"models":[
          {"visibility":"list","slug":"gpt-a","supported_reasoning_levels":[{"effort":"low"},{"effort":"max"},{"effort":"unknown"}]},
          {"visibility":"hide","slug":"hidden"},
          {"visibility":"list","slug":"gpt-audio"},
          {"visibility":"list","slug":"gpt-realtime"}
        ]}));
        assert_eq!(result.len(), 1);
        assert_eq!(result[0]["efforts"], json!(["low", "max"]));
    }
}
