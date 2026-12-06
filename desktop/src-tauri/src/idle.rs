//! How long since the person last touched this computer's keyboard or mouse,
//! in any app, not only Panecast. While it is short the page tells each paired
//! computer's gateway that the person is here (`client.presence`), and the
//! gateway keeps their phone quiet (relay-tmux hub/presence.mjs).

/// Seconds since the last keyboard or mouse input; `None` where it is not known.
#[cfg(target_os = "macos")]
pub fn seconds() -> Option<f64> {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state: i32, event_type: u32) -> f64;
    }
    // kCGEventSourceStateCombinedSessionState, kCGAnyInputEventType.
    let seconds = unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) };
    seconds.is_finite().then_some(seconds.max(0.0))
}

/// Windows: the page falls back to whether its window has focus.
#[cfg(not(target_os = "macos"))]
pub fn seconds() -> Option<f64> {
    None
}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(target_os = "macos")]
    fn reads_a_number() {
        let seconds = super::seconds().expect("CoreGraphics answers");
        assert!(seconds >= 0.0);
    }
}
