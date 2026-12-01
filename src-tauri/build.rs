fn main() {
    println!("cargo:rerun-if-changed=../m1-view");
    tauri_build::build();
}
