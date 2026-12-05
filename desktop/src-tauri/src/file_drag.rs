//! Dragging a file from the file tree out of the window, to Finder, Mail or a
//! chat app (Mac). The page starts it once the pointer leaves the window with
//! the mouse button still down. The file must already be on this Mac: in the
//! computer's own folder (the app beside its own gateway), or a copy fetched
//! from a download link into the app's cache (another computer, a shared
//! window).

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Fetched copies older than this go when the next one is fetched.
const KEEP: Duration = Duration::from_secs(24 * 3600);

/// Where fetched copies wait to be dragged.
pub fn cache_root(cache_dir: &Path) -> PathBuf {
    cache_dir.join("drag-files")
}

/// A new folder for one fetched file, so the file keeps its own name. Old folders are removed first.
pub fn fresh_folder(root: &Path) -> PathBuf {
    sweep(root, SystemTime::now());
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut random = [0u8; 6];
    let _ = getrandom::fill(&mut random);
    let suffix: String = random.iter().map(|b| format!("{b:02x}")).collect();
    root.join(format!("{millis}-{suffix}"))
}

fn sweep(root: &Path, now: SystemTime) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|modified| now.duration_since(modified).ok())
            .is_some_and(|age| age > KEEP);
        if old && entry.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// The file or folder a drag carries: an absolute path that exists, links resolved.
pub fn draggable(path: &str) -> Result<PathBuf, String> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("文件路径无效".into());
    }
    let resolved = std::fs::canonicalize(path).map_err(|_| "这台电脑上没有这个文件".to_string())?;
    let kind = std::fs::metadata(&resolved).map_err(|_| "这台电脑上没有这个文件".to_string())?;
    if !kind.is_file() && !kind.is_dir() {
        return Err("只能拖动普通文件和文件夹".into());
    }
    Ok(resolved)
}

#[cfg(target_os = "macos")]
pub use mac::start;

#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{
        define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly,
    };
    use objc2_app_kit::{
        NSApp, NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession,
        NSDraggingSource, NSEvent, NSEventModifierFlags, NSEventType, NSWindow, NSWorkspace,
    };
    use objc2_foundation::{NSArray, NSPoint, NSRect, NSSize, NSString, NSURL};
    use std::cell::RefCell;
    use std::path::Path;

    pub struct Ivars {
        ended: Box<dyn Fn(bool)>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "PanecastFileDragSource"]
        #[ivars = Ivars]
        struct Source;

        unsafe impl NSObjectProtocol for Source {}

        unsafe impl NSDraggingSource for Source {
            #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
            fn operation_mask(
                &self,
                _session: &NSDraggingSession,
                context: NSDraggingContext,
            ) -> NSDragOperation {
                // Back over the window the page handles the pointer itself; a
                // file dropped there would only be uploaded to where it came from.
                if context == NSDraggingContext::WithinApplication {
                    NSDragOperation::None
                } else {
                    NSDragOperation::Copy
                }
            }

            #[unsafe(method(draggingSession:endedAtPoint:operation:))]
            fn ended(
                &self,
                _session: &NSDraggingSession,
                _point: NSPoint,
                operation: NSDragOperation,
            ) {
                (self.ivars().ended)(operation != NSDragOperation::None);
            }
        }
    );

    impl Source {
        fn new(mtm: MainThreadMarker, ended: Box<dyn Fn(bool)>) -> Retained<Self> {
            let this = Self::alloc(mtm).set_ivars(Ivars { ended });
            unsafe { msg_send![super(this), init] }
        }
    }

    thread_local! {
        /// The running drag's source, kept until the next drag starts.
        static CURRENT: RefCell<Option<Retained<Source>>> = const { RefCell::new(None) };
    }

    const ICON: f64 = 48.0;

    /// Starts dragging `path` from the window under the pointer. Main thread
    /// only. False when the mouse button is up already: the user let go
    /// before the file was ready, so nothing is dragged.
    pub fn start(
        ns_window: *mut std::ffi::c_void,
        path: &Path,
        ended: Box<dyn Fn(bool)>,
    ) -> Result<bool, String> {
        let mtm = MainThreadMarker::new().ok_or("无法拖动文件")?;
        if NSEvent::pressedMouseButtons() & 1 == 0 {
            return Ok(false);
        }
        if ns_window.is_null() {
            return Err("无法拖动文件".into());
        }
        // SAFETY: Tauri's handle to the window's NSWindow, used on the main thread while the window exists.
        let window: &NSWindow = unsafe { &*(ns_window as *const NSWindow) };
        let view = window.contentView().ok_or("无法拖动文件")?;
        let location = window.mouseLocationOutsideOfEventStream();
        let name = NSString::from_str(&path.to_string_lossy());
        let url = NSURL::fileURLWithPath(&name);
        let icon = NSWorkspace::sharedWorkspace().iconForFile(&name);
        icon.setSize(NSSize::new(ICON, ICON));
        let frame = NSRect::new(
            NSPoint::new(location.x - ICON / 2.0, location.y - ICON / 2.0),
            NSSize::new(ICON, ICON),
        );
        let item = NSDraggingItem::initWithPasteboardWriter(
            NSDraggingItem::alloc(),
            ProtocolObject::from_ref(&*url),
        );
        let contents: &AnyObject = &icon;
        // SAFETY: an NSImage is what the dragging frame's contents take.
        unsafe { item.setDraggingFrame_contents(frame, Some(contents)) };
        let timestamp = NSApp(mtm)
            .currentEvent()
            .map(|event| event.timestamp())
            .unwrap_or(0.0);
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            NSEventType::LeftMouseDragged,
            location,
            NSEventModifierFlags::empty(),
            timestamp,
            window.windowNumber(),
            None,
            0,
            1,
            1.0,
        )
        .ok_or("无法拖动文件")?;
        let source = Source::new(mtm, ended);
        let items = NSArray::from_retained_slice(&[item]);
        let session = view.beginDraggingSessionWithItems_event_source(
            &items,
            &event,
            ProtocolObject::from_ref(&*source),
        );
        session.setAnimatesToStartingPositionsOnCancelOrFail(true);
        CURRENT.with(|current| *current.borrow_mut() = Some(source));
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_existing_absolute_paths_are_dragged() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("论文.docx");
        std::fs::write(&file, "x").unwrap();
        assert_eq!(
            draggable(file.to_str().unwrap()).unwrap(),
            std::fs::canonicalize(&file).unwrap()
        );
        assert!(
            draggable(folder.path().to_str().unwrap()).is_ok(),
            "a folder of this Mac drags too"
        );
        assert!(
            draggable("论文.docx").is_err(),
            "relative paths are refused"
        );
        assert!(draggable(folder.path().join("missing").to_str().unwrap()).is_err());
    }

    #[test]
    fn fetched_copies_older_than_a_day_are_removed() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join("old");
        std::fs::create_dir(&old).unwrap();
        std::fs::create_dir(root.path().join("new")).unwrap();
        sweep(
            root.path(),
            SystemTime::now() + Duration::from_secs(12 * 3600),
        );
        assert!(old.exists() && root.path().join("new").exists());
        sweep(
            root.path(),
            SystemTime::now() + Duration::from_secs(25 * 3600),
        );
        assert!(!old.exists());
        let fresh = fresh_folder(root.path());
        assert!(fresh.starts_with(root.path()) && fresh != fresh_folder(root.path()));
    }
}
