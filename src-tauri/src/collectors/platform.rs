use std::{
    ffi::OsString,
    fs::{self, File, OpenOptions},
    io,
    os::windows::{
        ffi::OsStringExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::{Path, PathBuf},
    ptr,
};

use windows_sys::Win32::{
    Foundation::{ERROR_IO_INCOMPLETE, ERROR_IO_PENDING, HANDLE},
    Storage::FileSystem::{
        GetFileInformationByHandle, GetFinalPathNameByHandleW, ReadDirectoryChangesW,
        BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAG_OVERLAPPED, FILE_NOTIFY_CHANGE_DIR_NAME,
        FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    },
    System::{
        Threading::{CreateEventW, ResetEvent},
        IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED},
    },
};

pub fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

pub fn plain_path(path: &Path) -> io::Result<()> {
    if !path.is_absolute() {
        return Err(invalid("absolute path required"));
    }
    for ancestor in path
        .ancestors()
        .filter(|entry| !entry.as_os_str().is_empty())
    {
        let metadata = fs::symlink_metadata(ancestor)?;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(invalid("reparse point"));
        }
    }
    Ok(())
}

pub fn canonical_root(path: &Path) -> io::Result<PathBuf> {
    plain_path(path)?;
    let file = open_checked(path, true, 0)?;
    final_path(&file)
}

pub fn open_read(path: &Path) -> io::Result<File> {
    open_checked(path, false, 0)
}

fn path_eq(first: &Path, second: &Path) -> bool {
    first
        .as_os_str()
        .to_string_lossy()
        .eq_ignore_ascii_case(&second.as_os_str().to_string_lossy())
}

fn open_checked(path: &Path, directory: bool, flags: u32) -> io::Result<File> {
    plain_path(path)?;
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(
            FILE_FLAG_OPEN_REPARSE_POINT
                | if directory {
                    FILE_FLAG_BACKUP_SEMANTICS
                } else {
                    0
                }
                | flags,
        )
        .open(path)?;
    let metadata = file.metadata()?;
    if metadata.is_dir() != directory
        || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || !path_eq(path, &final_path(&file)?)
    {
        return Err(invalid("handle path mismatch"));
    }
    Ok(file)
}

pub fn final_path(file: &File) -> io::Result<PathBuf> {
    let handle = file.as_raw_handle() as HANDLE;
    let length = unsafe { GetFinalPathNameByHandleW(handle, ptr::null_mut(), 0, 0) };
    if length == 0 {
        return Err(io::Error::last_os_error());
    }
    let mut value = vec![0u16; length as usize];
    let actual = unsafe { GetFinalPathNameByHandleW(handle, value.as_mut_ptr(), length, 0) };
    if actual == 0 || actual >= length {
        return Err(invalid("unable to resolve file handle"));
    }
    let prefix = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    let value = &value[..actual as usize];
    let value = value
        .strip_prefix(&prefix)
        .ok_or_else(|| invalid("unknown path namespace"))?;
    if value.get(1) != Some(&(b':' as u16)) || value.get(2) != Some(&(b'\\' as u16)) {
        return Err(invalid("local drive required"));
    }
    Ok(PathBuf::from(OsString::from_wide(value)))
}

pub fn file_key(file: &File) -> io::Result<(u32, u64)> {
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle() as HANDLE, &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((
        info.dwVolumeSerialNumber,
        u64::from(info.nFileIndexHigh) << 32 | u64::from(info.nFileIndexLow),
    ))
}

pub struct Watch {
    dir: File,
    event: OwnedHandle,
    request: Box<OVERLAPPED>,
    buffer: Box<[u32]>,
    pending: bool,
}

pub struct WatchNotice {
    pub overflow: bool,
    pub paths: Vec<PathBuf>,
}

// The address of the request and its buffer remains fixed until completion or
// cancellation. Only the collector's sole owner may submit or inspect it.
unsafe impl Send for Watch {}

impl Watch {
    pub fn open(path: &Path) -> io::Result<Self> {
        let dir = open_checked(path, true, FILE_FLAG_OVERLAPPED)?;
        let event = unsafe { CreateEventW(ptr::null(), 1, 0, ptr::null()) };
        if event.is_null() {
            return Err(io::Error::last_os_error());
        }
        let mut watch = Self {
            dir,
            event: unsafe { OwnedHandle::from_raw_handle(event) },
            request: Box::new(unsafe { std::mem::zeroed() }),
            buffer: vec![0u32; 16_384].into_boxed_slice(),
            pending: false,
        };
        watch.arm()?;
        Ok(watch)
    }

    fn arm(&mut self) -> io::Result<()> {
        let event = self.event.as_raw_handle();
        if unsafe { ResetEvent(event) } == 0 {
            return Err(io::Error::last_os_error());
        }
        *self.request = unsafe { std::mem::zeroed() };
        self.request.hEvent = event;
        let status = unsafe {
            ReadDirectoryChangesW(
                self.dir.as_raw_handle(),
                self.buffer.as_mut_ptr().cast(),
                (self.buffer.len() * size_of::<u32>()) as u32,
                1,
                FILE_NOTIFY_CHANGE_FILE_NAME
                    | FILE_NOTIFY_CHANGE_DIR_NAME
                    | FILE_NOTIFY_CHANGE_LAST_WRITE
                    | FILE_NOTIFY_CHANGE_SIZE,
                ptr::null_mut(),
                &mut *self.request,
                None,
            )
        };
        if status == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                return Err(error);
            }
        }
        self.pending = true;
        Ok(())
    }

    pub fn changed(&mut self) -> io::Result<Option<WatchNotice>> {
        let mut bytes = 0;
        let status =
            unsafe { GetOverlappedResult(self.dir.as_raw_handle(), &*self.request, &mut bytes, 0) };
        if status == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_IO_INCOMPLETE as i32) {
                return Ok(None);
            }
            self.pending = false;
            return Err(error);
        }
        self.pending = false;
        let paths = self.notification_paths(bytes as usize);
        let notice = WatchNotice {
            overflow: paths.is_none(),
            paths: paths.unwrap_or_default(),
        };
        self.arm()?;
        Ok(Some(notice))
    }

    fn notification_paths(&self, length: usize) -> Option<Vec<PathBuf>> {
        if length == 0 || length > self.buffer.len() * size_of::<u32>() {
            return None;
        }
        // The OS has signalled completion. Take owned names before rearming.
        let mut record =
            unsafe { std::slice::from_raw_parts(self.buffer.as_ptr().cast::<u8>(), length) };
        let mut paths = Vec::new();
        loop {
            let next = u32::from_le_bytes(record.get(0..4)?.try_into().ok()?) as usize;
            let size = u32::from_le_bytes(record.get(8..12)?.try_into().ok()?) as usize;
            if size == 0 || size % 2 != 0 {
                return None;
            }
            let end = 12usize.checked_add(size)?;
            let name: Vec<u16> = record
                .get(12..end)?
                .chunks_exact(2)
                .map(|unit| u16::from_le_bytes([unit[0], unit[1]]))
                .collect();
            paths.push(PathBuf::from(OsString::from_wide(&name)));
            if next == 0 {
                break;
            }
            if next < end || next % 4 != 0 {
                return None;
            }
            record = record.get(next..)?;
        }
        Some(paths)
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        if self.pending {
            let mut bytes = 0;
            unsafe {
                CancelIoEx(self.dir.as_raw_handle(), &*self.request);
                GetOverlappedResult(self.dir.as_raw_handle(), &*self.request, &mut bytes, 1);
            }
        }
    }
}
