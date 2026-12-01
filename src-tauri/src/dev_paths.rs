use std::{env, fs, io, os::windows::fs::MetadataExt, path::{Component, Path, PathBuf}};
use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

pub(crate) fn absolute_directory(path: &Path) -> bool {
    path.is_absolute() && path.parent().is_some()
        && !path.components().any(|part| part == Component::ParentDir)
}

fn inside(path: &Path, parent: &Path) -> bool {
    let mut children = path.components();
    parent.components().all(|part| {
        children.next().is_some_and(|child| child.as_os_str().eq_ignore_ascii_case(part.as_os_str()))
    })
}

pub(crate) fn outside_user_store(path: &Path) -> bool {
    env::var_os("USERPROFILE").is_none_or(|home| !inside(path, &PathBuf::from(home).join(".codex")))
}

pub(crate) fn development_runtime_root() -> io::Result<PathBuf> {
    let root = env::var_os("CCV_RUN_ROOT").map(PathBuf::from).unwrap_or_else(|| {
        env::var_os("LOCALAPPDATA").map_or_else(env::temp_dir, PathBuf::from)
            .join("CodexContextViewer-Dev")
    });
    if !absolute_directory(&root) || !outside_user_store(&root) {
        return Err(io::Error::other("invalid-viewer-runtime-root"));
    }
    Ok(root)
}

pub(crate) fn fixture_storage_root(runtime: &Path) -> io::Result<Option<PathBuf>> {
    let Some(value) = env::var_os("CCV_TEST_CODEX_HOME") else { return Ok(None) };
    let root = PathBuf::from(value);
    if !absolute_directory(&root) || !outside_user_store(&root) || root == runtime || !root.starts_with(runtime) {
        return Err(io::Error::other("synthetic-store-must-be-below-viewer-runtime-root"));
    }
    Ok(Some(root))
}

pub(crate) fn no_reparse(path: &Path) -> io::Result<()> {
    for ancestor in path.ancestors() {
        if ancestor.as_os_str().is_empty() { continue; }
        match fs::symlink_metadata(ancestor) {
            Ok(info) if info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 =>
                return Err(io::Error::other("reparse-point-in-viewer-path")),
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}
