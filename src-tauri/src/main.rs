// HackCell desktop binary entry point.
// All app logic lives in the library (src/lib.rs) so the same code also
// builds as a cdylib for the Android app (Tauri mobile needs a lib target).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    hackcell_lib::run();
}
