//! macOS Quick Look for a file of the file tree or of a path clicked in the
//! terminal: Word, Excel, PDF, Keynote and other documents a web page cannot
//! show. The panel is AppKit's own, as Finder's Space bar shows it.
//!
//! QLPreviewPanel takes its items from a controller it finds in the key
//! window's responder chain; the app's window gets one (`Controller`) right
//! after its own responders, as Apple's QLPreviewPanel.h asks.

#[cfg(target_os = "macos")]
pub use mac::show;

#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, NSObjectProtocol};
    use objc2::{define_class, msg_send, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSResponder, NSWindow};
    use objc2_foundation::{NSString, NSURL};
    use std::cell::RefCell;
    use std::path::Path;

    #[link(name = "Quartz", kind = "framework")]
    extern "C" {}

    pub struct Ivars {
        item: RefCell<Option<Retained<NSURL>>>,
    }

    define_class!(
        #[unsafe(super(NSResponder))]
        #[thread_kind = MainThreadOnly]
        #[name = "PanecastQuickLookController"]
        #[ivars = Ivars]
        struct Controller;

        unsafe impl NSObjectProtocol for Controller {}

        impl Controller {
            #[unsafe(method(acceptsPreviewPanelControl:))]
            fn accepts(&self, _panel: &AnyObject) -> bool {
                self.ivars().item.borrow().is_some()
            }

            #[unsafe(method(beginPreviewPanelControl:))]
            fn begin(&self, panel: &AnyObject) {
                unsafe {
                    let _: () = msg_send![panel, setDataSource: self];
                    let _: () = msg_send![panel, reloadData];
                }
            }

            #[unsafe(method(endPreviewPanelControl:))]
            fn end(&self, panel: &AnyObject) {
                unsafe {
                    let _: () = msg_send![panel, setDataSource: std::ptr::null::<AnyObject>()];
                }
            }

            #[unsafe(method(numberOfPreviewItemsInPreviewPanel:))]
            fn count(&self, _panel: &AnyObject) -> isize {
                isize::from(self.ivars().item.borrow().is_some())
            }

            // NSURL is a QLPreviewItem (Quartz's category); the URL stays alive in the ivar.
            #[unsafe(method(previewPanel:previewItemAtIndex:))]
            fn item(&self, _panel: &AnyObject, _index: isize) -> *mut AnyObject {
                self.ivars()
                    .item
                    .borrow()
                    .as_ref()
                    .map_or(std::ptr::null_mut(), |url| Retained::as_ptr(url) as *mut AnyObject)
            }
        }
    );

    impl Controller {
        fn new(mtm: MainThreadMarker) -> Retained<Self> {
            let this = Self::alloc(mtm).set_ivars(Ivars {
                item: RefCell::new(None),
            });
            unsafe { msg_send![super(this), init] }
        }
    }

    thread_local! {
        static CONTROLLER: RefCell<Option<Retained<Controller>>> = const { RefCell::new(None) };
    }

    /// Shows `path` in the Quick Look panel, or switches the open panel to it. Main thread only.
    pub fn show(ns_window: *mut std::ffi::c_void, path: &Path) -> Result<(), String> {
        let mtm = MainThreadMarker::new().ok_or("无法快速查看")?;
        if ns_window.is_null() {
            return Err("无法快速查看".into());
        }
        // SAFETY: Tauri's handle to the window's NSWindow, used on the main thread while the window exists.
        let window: &NSWindow = unsafe { &*(ns_window as *const NSWindow) };
        let controller = CONTROLLER.with(|slot| {
            slot.borrow_mut()
                .get_or_insert_with(|| Controller::new(mtm))
                .clone()
        });
        // After the window's own responders, once.
        unsafe {
            let next = window.nextResponder();
            if next.as_deref().map(|n| n as *const NSResponder)
                != Some(&**controller as *const NSResponder)
            {
                controller.setNextResponder(next.as_deref());
                window.setNextResponder(Some(&controller));
            }
        }
        *controller.ivars().item.borrow_mut() = Some(NSURL::fileURLWithPath(&NSString::from_str(
            &path.to_string_lossy(),
        )));
        let class = AnyClass::get(c"QLPreviewPanel").ok_or("这台 Mac 没有快速查看")?;
        unsafe {
            let panel: Option<Retained<AnyObject>> = msg_send![class, sharedPreviewPanel];
            let panel = panel.ok_or("无法快速查看")?;
            let visible: bool = msg_send![&*panel, isVisible];
            if visible {
                // The panel may be another controller's (none here): take it over, then show the new file.
                let _: () = msg_send![&*panel, updateController];
                let _: () = msg_send![&*panel, reloadData];
            } else {
                let _: () = msg_send![&*panel, makeKeyAndOrderFront: std::ptr::null::<AnyObject>()];
            }
        }
        Ok(())
    }
}
