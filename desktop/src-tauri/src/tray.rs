//! The Mac menu bar's status item: Panecast's icon with counts beside it
//! (running turns, new results, questions) and a menu listing those
//! terminals. The page decides what it says (client ui/menuBar.ts) and sends
//! the whole model whenever it changes; choosing a terminal brings the
//! window back and hands its id to the page as the `panecast-tray` event.

use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub struct TrayItem {
    pub id: String,
    pub text: String,
}

#[derive(Debug, Deserialize)]
pub struct TraySection {
    pub label: String,
    pub items: Vec<TrayItem>,
    /// 「还有 3 个…」 under a section cut short.
    pub more: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TrayModel {
    /// Beside the icon, e.g. 「▶2 ●1」; empty for the icon alone.
    pub title: String,
    pub sections: Vec<TraySection>,
    /// Said when no section has anything.
    pub empty: Option<String>,
}

/// The menu's own items: open the window, and a terminal (`tray:<id>`).
pub const OPEN_ID: &str = "tray-open";
pub const ITEM_PREFIX: &str = "tray:";

/// A terminal window with a prompt, 36×36 black with alpha (scripts/tray-icon.py).
#[cfg(target_os = "macos")]
static ICON: &[u8] = include_bytes!("tray-template.rgba");
#[cfg(target_os = "macos")]
const TRAY_ID: &str = "panecast-status";

/// Shows the status item with this model, or removes it (`None`). Main thread.
#[cfg(target_os = "macos")]
pub fn set(app: &tauri::AppHandle, model: Option<TrayModel>) -> tauri::Result<()> {
    use tauri::image::Image;
    use tauri::tray::TrayIconBuilder;
    let Some(model) = model else {
        app.remove_tray_by_id(TRAY_ID);
        return Ok(());
    };
    let menu = menu(app, &model)?;
    let title = (!model.title.is_empty()).then_some(model.title.as_str());
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_menu(Some(menu))?;
        tray.set_title(title)?;
        return Ok(());
    }
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(Image::new(ICON, 36, 36))
        .icon_as_template(true)
        .tooltip("Panecast")
        .menu(&menu)
        .show_menu_on_left_click(true);
    if let Some(title) = title {
        builder = builder.title(title);
    }
    builder.build(app)?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn menu(app: &tauri::AppHandle, model: &TrayModel) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    let menu = Menu::new(app)?;
    let label = |text: &str| MenuItem::new(app, text, false, None::<&str>);
    let mut listed = false;
    for section in model
        .sections
        .iter()
        .filter(|section| !section.items.is_empty())
    {
        listed = true;
        menu.append(&label(&section.label)?)?;
        for item in &section.items {
            menu.append(&MenuItem::with_id(
                app,
                format!("{ITEM_PREFIX}{}", item.id),
                &item.text,
                true,
                None::<&str>,
            )?)?;
        }
        if let Some(more) = &section.more {
            menu.append(&label(more)?)?;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    if !listed {
        menu.append(&label(
            model
                .empty
                .as_deref()
                .unwrap_or("没有正在运行或等你处理的终端"),
        )?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(
        app,
        OPEN_ID,
        "打开 Panecast",
        true,
        None::<&str>,
    )?)?;
    menu.append(&PredefinedMenuItem::quit(app, Some("退出 Panecast"))?)?;
    Ok(menu)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_page_model() {
        let model: TrayModel = serde_json::from_str(
            r#"{"title":"▶1 ●2","sections":[{"label":"有新结果（2）","items":[{"id":"t0","text":"项目 · 终端"}],"more":null}],"empty":null}"#,
        )
        .unwrap();
        assert_eq!(model.title, "▶1 ●2");
        assert_eq!(model.sections[0].items[0].id, "t0");
        assert!(model.empty.is_none());
    }

    #[test]
    fn the_icon_is_a_36_point_template() {
        let icon = include_bytes!("tray-template.rgba");
        assert_eq!(icon.len(), 36 * 36 * 4);
        // Template images are black; only alpha draws.
        assert!(icon
            .chunks(4)
            .all(|px| px[0] == 0 && px[1] == 0 && px[2] == 0));
        assert!(icon.chunks(4).any(|px| px[3] == 255));
    }
}
