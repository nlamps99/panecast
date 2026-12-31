// Adapted from Native/OptChat/optchat-chief/src/remember.rs (cmux 2.0.0).
// GPL-3.0-or-later. See vendor/optchat-core/UPSTREAM.md.
pub const REMEMBER_MAX: usize = 400;
/// Words of `s`, lowercased, without punctuation at their ends: how two
/// preferences compare.
pub fn words(s: &str) -> String {
    s.split_whitespace()
        .map(|w| {
            w.trim_matches(|c: char| !c.is_alphanumeric())
                .to_lowercase()
        })
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
}

/// The text `remember` keeps, or why it refuses it.
pub fn clean(text: &str) -> Result<String, String> {
    let text = text.trim().trim_start_matches(['-', '*', ' ']).trim();
    if text.is_empty() {
        return Err("remember: `text` must be a non-empty preference".into());
    }
    if text.chars().count() > REMEMBER_MAX {
        return Err(format!(
            "remember: keep it to one short line ({REMEMBER_MAX} characters at most)"
        ));
    }
    if text.chars().any(char::is_control) {
        return Err("remember: one line only, with no control characters".into());
    }
    if super::secret(text) {
        return Err(
            "remember: refused, the text looks like a credential; never keep one in the profile"
                .into(),
        );
    }
    Ok(text.to_owned())
}
