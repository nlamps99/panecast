# optchat-core

Source is the cmux 2.0.0 upstream snapshot at `Native/OptChat/optchat-core`, imported as `d6b6009e10ce9fa312018f731dbb919fddef7205` in the DR2 cmux repository. The Rust sources and tests are unmodified. The manifest omits the upstream workspace pointer so the helper builds from a standalone source archive. See LICENSE for the upstream GPL-3.0-or-later terms. Keep this notice, the source and the license with distributions.

## OptChat Chief memory modules

DR2 Chief 0.5 also includes `Native/OptChat/optchat-chief/src/check_in.rs` from the same snapshot in `src/memory/`, plus adapted portions of `dream.rs`, `memory_files.rs` (as `files.rs`) and `remember.rs`. The translations into the DR2 host, per-project SQLite transactions, review cursors, model interface and scheduling live in the adjacent modules. The same GPL-3.0-or-later terms apply. The original core library remains unchanged.

The wake cost adapter uses the same snapshot's `turn_price.rs` with a local Usage type and the bundled `cmux-tui/crates/acpmux/src/pricing/prices.json`. Unknown prices are not inferred from other models.
