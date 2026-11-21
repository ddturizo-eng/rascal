// Sin consola extra en Windows para builds de release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    rascal_app_lib::run()
}
