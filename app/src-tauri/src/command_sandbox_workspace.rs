use std::{fs::{File, OpenOptions}, os::windows::{fs::OpenOptionsExt, io::AsRawHandle}, path::Path};
use windows_sys::Win32::{
    Foundation::{CloseHandle, LocalFree, HANDLE, HLOCAL},
    Security::{
        AddAccessAllowedAceEx, AddAce, AddMandatoryAce, CreateWellKnownSid, EqualSid, GetAce,
        GetLengthSid, GetTokenInformation, InitializeAcl, TokenUser, TOKEN_QUERY, TOKEN_USER,
        ACL, ACE_HEADER, ACCESS_ALLOWED_ACE, ACL_REVISION, DACL_SECURITY_INFORMATION,
        LABEL_SECURITY_INFORMATION, WinLowLabelSid,
        GetSecurityDescriptorControl, InitializeSecurityDescriptor, SECURITY_DESCRIPTOR,
        SetKernelObjectSecurity, SetSecurityDescriptorControl, SetSecurityDescriptorDacl, SetSecurityDescriptorSacl,
        Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
    },
    Storage::FileSystem::{
        GetFileInformationByHandle, GetFinalPathNameByHandleW, BY_HANDLE_FILE_INFORMATION,
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        READ_CONTROL, WRITE_DAC, WRITE_OWNER,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

const INHERITED_ACE: u8 = 0x10;
const ACCESS_ALLOWED_TYPE: u8 = 0;
const SECURITY_BUFFER_WORDS: usize = 64;
const DACL_AUTO_INHERIT_REQUEST: u16 = 0x0100;
const DACL_AUTO_INHERITED: u16 = 0x0400;
const DACL_PROTECTED: u16 = 0x1000;

pub(super) struct LabelEntry {
    target: std::path::PathBuf,
    root: std::path::PathBuf,
    pub relative: std::path::PathBuf,
    original: Option<Vec<u32>>,
    pub identity: (u32, u32, u32),
}

struct Descriptor(*mut core::ffi::c_void);
impl Drop for Descriptor {
    fn drop(&mut self) { unsafe { LocalFree(self.0 as HLOCAL); } }
}

fn native_error(action: &str) -> String {
    format!("{action}：{}", std::io::Error::last_os_error())
}

fn open_entry(path: &Path) -> Result<File, String> {
    let mut last_error = None;
    for access in [READ_CONTROL | WRITE_DAC | WRITE_OWNER, READ_CONTROL | WRITE_OWNER,
        READ_CONTROL | WRITE_DAC, READ_CONTROL] {
        match OpenOptions::new().access_mode(access)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).open(path) {
            Ok(file) => return Ok(file),
            Err(error) if error.raw_os_error() == Some(5) => last_error = Some(error),
            Err(error) => return Err(format!("无法打开项目授权对象 {}：{error}", path.display())),
        }
    }
    Err(format!("无法打开项目授权对象 {}：{}", path.display(), last_error.expect("存在权限尝试")))
}

fn current_user_sid() -> Result<Vec<u32>, String> {
    let mut token = std::ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return Err(native_error("无法读取项目所有者标识"));
    }
    let mut size = 0;
    unsafe { GetTokenInformation(token, TokenUser, std::ptr::null_mut(), 0, &mut size); }
    let mut storage = vec![0u64; (size as usize).div_ceil(size_of::<u64>())];
    let result = unsafe { GetTokenInformation(token, TokenUser, storage.as_mut_ptr() as _, size, &mut size) };
    unsafe { CloseHandle(token); }
    if result == 0 { return Err(native_error("无法读取项目所有者标识")); }
    let user = unsafe { &*(storage.as_ptr() as *const TOKEN_USER) };
    let length = unsafe { GetLengthSid(user.User.Sid) } as usize;
    let mut sid = vec![0u32; length.div_ceil(size_of::<u32>())];
    unsafe { std::ptr::copy_nonoverlapping(user.User.Sid as *const u8, sid.as_mut_ptr() as *mut u8, length); }
    Ok(sid)
}

fn security_acl(file: &File, information: u32) -> Result<(Descriptor, *mut ACL), String> {
    let mut descriptor = std::ptr::null_mut();
    let mut acl = std::ptr::null_mut();
    let mut unused = std::ptr::null_mut();
    let (dacl, sacl) = if information == DACL_SECURITY_INFORMATION { (&mut acl, &mut unused) }
        else { (&mut unused, &mut acl) };
    let result = unsafe { GetSecurityInfo(file.as_raw_handle() as HANDLE, SE_FILE_OBJECT, information,
        std::ptr::null_mut(), std::ptr::null_mut(), dacl, sacl, &mut descriptor) };
    if result != 0 { return Err(format!("无法读取项目安全描述符：错误码 {result}")); }
    Ok((Descriptor(descriptor), acl))
}

fn set_acl(file: &File, information: u32, acl: *const ACL) -> Result<(), String> {
    let (original, _) = security_acl(file, information)?;
    let mut control = 0;
    let mut revision = 0;
    if unsafe { GetSecurityDescriptorControl(original.0, &mut control, &mut revision) } == 0 {
        return Err(native_error("无法读取项目权限控制标志"));
    }
    let mut descriptor = SECURITY_DESCRIPTOR::default();
    let target = &mut descriptor as *mut _ as *mut core::ffi::c_void;
    if unsafe { InitializeSecurityDescriptor(target, 1) } == 0 {
        return Err(native_error("无法初始化项目权限描述符"));
    }
    let initialized = unsafe {
        if information == DACL_SECURITY_INFORMATION { SetSecurityDescriptorDacl(target, 1, acl, 0) }
        else { SetSecurityDescriptorSacl(target, !acl.is_null() as i32, acl, 0) }
    };
    let interest = if information == DACL_SECURITY_INFORMATION { 0x1500 } else { 0x2a00 };
    // 已自动继承的非保护 DACL 需要携带继承请求，否则内核写回会清掉 AUTO_INHERITED 标志。
    let control = if information == DACL_SECURITY_INFORMATION && control & DACL_AUTO_INHERITED != 0 && control & DACL_PROTECTED == 0 {
        control | DACL_AUTO_INHERIT_REQUEST
    } else { control };
    if initialized == 0 || unsafe { SetSecurityDescriptorControl(target, interest, control & interest) } == 0 {
        return Err(native_error("无法保留项目权限控制标志"));
    }
    if unsafe { SetKernelObjectSecurity(file.as_raw_handle() as HANDLE, information, target) } == 0 {
        let error = std::io::Error::last_os_error();
        return Err(format!("无法调整项目安全描述符：错误码 {}（{error}）", error.raw_os_error().unwrap_or(0)));
    }
    Ok(())
}

fn acl_entries(acl: *mut ACL) -> Result<Vec<Vec<u8>>, String> {
    if acl.is_null() { return Err("不修改无访问控制列表的对象".into()); }
    let mut entries = Vec::new();
    for index in 0..unsafe { (*acl).AceCount } {
        let mut pointer = std::ptr::null_mut();
        if unsafe { GetAce(acl, u32::from(index), &mut pointer) } == 0 {
            return Err(native_error("无法读取项目访问规则"));
        }
        let header = unsafe { &*(pointer as *const ACE_HEADER) };
        entries.push(unsafe { std::slice::from_raw_parts(pointer as *const u8, header.AceSize as usize) }.to_vec());
    }
    Ok(entries)
}

fn owner_entry(entry: &[u8], sid: &[u32]) -> bool {
    if entry[0] != ACCESS_ALLOWED_TYPE || entry[1] != 0 { return false; }
    let header = unsafe { std::ptr::read_unaligned(entry.as_ptr() as *const ACCESS_ALLOWED_ACE) };
    let offset = std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart);
    header.Mask == WRITE_OWNER && unsafe { EqualSid(entry.as_ptr().add(offset) as _, sid.as_ptr() as _) != 0 }
}

fn edit_owner_access(file: &File, sid: &[u32], grant: bool) -> Result<(), String> {
    edit_access(file, sid, grant, WRITE_OWNER)
}

fn edit_access(file: &File, sid: &[u32], grant: bool, mask: u32) -> Result<(), String> {
    let (_descriptor, acl) = security_acl(file, DACL_SECURITY_INFORMATION)?;
    let mut entries = acl_entries(acl)?;
    let matches = |entry: &Vec<u8>| {
        if mask == WRITE_OWNER { return owner_entry(entry, sid); }
        let offset = std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart);
        entry[0] == ACCESS_ALLOWED_TYPE && entry.len() >= offset + size_of_val(sid)
            && unsafe { EqualSid(entry.as_ptr().add(offset) as _, sid.as_ptr() as _) != 0 }
    };
    if grant && entries.iter().any(matches) {
        return Err("原访问规则已限制标签权限，拒绝覆盖现有规则".into());
    }
    if !grant {
        let Some(index) = entries.iter().position(matches) else {
            if mask != WRITE_OWNER { return Ok(()); }
            return Err("项目临时标签权限规则已变化，无法确认撤销".into());
        };
        entries.remove(index);
    }
    let capacity = size_of::<ACL>() + entries.iter().map(|entry| entry.len()).sum::<usize>()
        + size_of::<ACCESS_ALLOWED_ACE>() + unsafe { GetLengthSid(sid.as_ptr() as _) } as usize;
    let mut buffer = vec![0u32; capacity.div_ceil(size_of::<u32>())];
    let replacement = buffer.as_mut_ptr() as *mut ACL;
    let revision = u32::from(unsafe { (*acl).AclRevision }).max(ACL_REVISION);
    if unsafe { InitializeAcl(replacement, (buffer.len() * size_of::<u32>()) as u32, revision) } == 0 {
        return Err(native_error("无法构造临时项目标签权限"));
    }
    let insertion = entries.iter().position(|entry| entry[1] & INHERITED_ACE != 0).unwrap_or(entries.len());
    for (index, entry) in entries.iter().enumerate() {
        if grant && index == insertion { add_access(replacement, revision, sid, mask)?; }
        if unsafe { AddAce(replacement, revision, u32::MAX, entry.as_ptr() as _, entry.len() as u32) } == 0 {
            return Err(native_error("无法保留项目原有访问规则"));
        }
    }
    if grant && insertion == entries.len() { add_access(replacement, revision, sid, mask)?; }
    set_acl(file, DACL_SECURITY_INFORMATION, replacement)
}

fn add_access(acl: *mut ACL, revision: u32, sid: &[u32], mask: u32) -> Result<(), String> {
    if unsafe { AddAccessAllowedAceEx(acl, revision, 0, mask, sid.as_ptr() as _) } == 0 {
        return Err(native_error("无法添加临时项目标签权限"));
    }
    Ok(())
}

fn label_handle(path: &Path, root: &Path) -> Result<File, String> {
    let initial = open_entry(path)?;
    information(&initial, root)?;
    let test = OpenOptions::new().access_mode(WRITE_OWNER)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT).open(path);
    if test.is_ok() { return Ok(initial); }
    let sid = current_user_sid()?;
    edit_owner_access(&initial, &sid, true)?;
    let acquired = open_entry(path);
    let restore = edit_owner_access(&initial, &sid, false);
    if let Err(error) = restore {
        return Err(format!("SANDBOX_WORKSPACE_RESTORE_FAILED: 临时标签权限撤销失败：{error}"));
    }
    acquired
}

fn information(file: &File, root: &Path) -> Result<BY_HANDLE_FILE_INFORMATION, String> {
    let mut result = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle() as HANDLE, &mut result) } == 0 {
        return Err(native_error("无法核验项目文件身份"));
    }
    if result.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err("SANDBOX_LINK_SKIPPED: 链接文件不增加写权限".into());
    }
    let mut buffer = vec![0u16; 32768];
    let length = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle() as HANDLE,
        buffer.as_mut_ptr(), buffer.len() as u32, 0) } as usize;
    if length == 0 || length >= buffer.len() { return Err(native_error("无法读取项目文件最终路径")); }
    let resolved = std::path::PathBuf::from(String::from_utf16_lossy(&buffer[..length]));
    if !resolved.starts_with(root) { return Err("授权对象已移出当前项目".into()); }
    Ok(result)
}

impl LabelEntry {
    pub fn package_access(&self, sid: &[u32], grant: bool) -> Result<(), String> {
        let file = open_entry(&self.target)?;
        let info = information(&file, &self.root)?;
        if (info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow) != self.identity
            || info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0 && info.nNumberOfLinks != 1 {
            return Err("项目对象身份变化，已拒绝授予隔离权限".into());
        }
        edit_access(&file, sid, grant, if self.relative.as_os_str().is_empty() { 0x1201bf } else { 0x1301bf })
    }

    pub fn grant(path: &Path, root: &Path) -> Result<Self, String> {
        let initial = open_entry(path)?;
        let metadata = information(&initial, root)?;
        if metadata.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0 && metadata.nNumberOfLinks > 1 {
            return Err("SANDBOX_LINK_SKIPPED: 多硬链接文件不增加写权限".into());
        }
        let file = label_handle(path, root)?;
        let metadata = information(&file, root)?;
        if metadata.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0 && metadata.nNumberOfLinks > 1 {
            return Err("SANDBOX_LINK_SKIPPED: 多硬链接文件不增加写权限".into());
        }
        let (_descriptor, original) = security_acl(&file, LABEL_SECURITY_INFORMATION)?;
        if !original.is_null() {
            let entries = acl_entries(original)?;
            for entry in entries {
                if entry[0] != 0x11 { continue; }
                let sid = &entry[std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart)..];
                let subauthorities = sid[1] as usize;
                let offset = 8 + subauthorities.saturating_sub(1) * size_of::<u32>();
                let level = sid.get(offset..offset + size_of::<u32>())
                    .map(|value| u32::from_le_bytes(value.try_into().unwrap())).unwrap_or(u32::MAX);
                if level > 0x2000 { return Err("SANDBOX_PROTECTED_LABEL_SKIPPED: 不降低已有高完整性标签".into()); }
            }
        }
        let original = if original.is_null() { None } else {
            let length = unsafe { (*original).AclSize } as usize;
            let mut copy = vec![0u32; length.div_ceil(size_of::<u32>())];
            unsafe { std::ptr::copy_nonoverlapping(original as *const u8, copy.as_mut_ptr() as *mut u8, length); }
            Some(copy)
        };
        let entry = Self { target: path.into(), root: root.into(),
            relative: path.strip_prefix(root).map_err(|_| "项目路径不匹配")?.to_path_buf(), original,
            identity: (metadata.dwVolumeSerialNumber, metadata.nFileIndexHigh, metadata.nFileIndexLow) };
        let mut buffer = [0u32; SECURITY_BUFFER_WORDS];
        let acl = buffer.as_mut_ptr() as *mut ACL;
        let mut sid = [0u32; SECURITY_BUFFER_WORDS];
        let mut sid_length = size_of_val(&sid) as u32;
        if unsafe { CreateWellKnownSid(WinLowLabelSid, std::ptr::null_mut(), sid.as_mut_ptr() as _, &mut sid_length) } == 0
            || unsafe { InitializeAcl(acl, size_of_val(&buffer) as u32, ACL_REVISION) } == 0
            || unsafe { AddMandatoryAce(acl, ACL_REVISION, 0, 1, sid.as_mut_ptr() as _) } == 0 {
            return Err(native_error("无法构造项目完整性标签"));
        }
        // 只标记当前对象，不将临时Low标签继承给准备期间其他程序创建的文件。
        // 受限进程创建的对象仍由其Low令牌赋予标签，进程执行后的恢复继续核对新对象。
        set_acl(&file, LABEL_SECURITY_INFORMATION, acl)?;
        Ok(entry)
    }

    pub fn restore(&self) -> Result<(), String> {
        match std::fs::symlink_metadata(&self.target) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(format!("无法核验待恢复项目对象：{error}")),
            Ok(metadata) if metadata.file_type().is_symlink() => return Ok(()),
            Ok(_) => (),
        }
        match Self::identity_at(&self.target, &self.root) {
            Ok(identity) if identity != self.identity => return Ok(()),
            Err(error) if error.starts_with("SANDBOX_LINK_SKIPPED") => return Ok(()),
            Err(error) => return Err(error),
            Ok(_) => (),
        }
        self.restore_at(&self.target, &self.root)
    }

    pub fn revoke_at(path: &Path, root: &Path, sid: &[u32]) -> Result<(), String> {
        let file = open_entry(path)?;
        information(&file, root)?;
        edit_access(&file, sid, false, 0x1301bf)
    }

    pub fn restore_at(&self, path: &Path, root: &Path) -> Result<(), String> {
        let file = label_handle(path, root)?;
        information(&file, root)?;
        set_acl(&file, LABEL_SECURITY_INFORMATION, self.original.as_ref()
            .map_or(std::ptr::null(), |value| value.as_ptr() as *const ACL))
    }

    pub fn matches(&self, path: &Path, root: &Path) -> bool {
        Self::identity_at(path, root).is_ok_and(|identity| self.identity == identity)
    }

    pub fn identity_at(path: &Path, root: &Path) -> Result<(u32, u32, u32), String> {
        open_entry(path).and_then(|file| information(&file, root))
            .map(|metadata| (metadata.dwVolumeSerialNumber, metadata.nFileIndexHigh, metadata.nFileIndexLow))
    }

    pub fn restore_new(path: &Path, root: &Path, parent: &LabelEntry) -> Result<(), String> {
        let initial = open_entry(path)?;
        let metadata = information(&initial, root)?;
        let (_descriptor, label) = security_acl(&initial, LABEL_SECURITY_INFORMATION)?;
        if label.is_null() { return Ok(()); }
        let low_label = acl_entries(label)?.iter().any(|entry| {
            if entry[0] != 0x11 { return false; }
            let sid = &entry[std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart)..];
            let offset = 8 + usize::from(sid[1]).saturating_sub(1) * size_of::<u32>();
            sid.get(offset..offset + size_of::<u32>()).is_some_and(|value|
                u32::from_le_bytes(value.try_into().unwrap()) == 0x1000)
        });
        if !low_label { return Ok(()); }
        if metadata.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY == 0 && metadata.nNumberOfLinks > 1 {
            return Err("新增多硬链接对象无法确认原标签，已暂停后续命令，文件未回滚".into());
        }
        let file = label_handle(path, root)?;
        information(&file, root)?;
        set_acl(&file, LABEL_SECURITY_INFORMATION, parent.original.as_ref()
            .map_or(std::ptr::null(), |value| value.as_ptr() as *const ACL))
    }
}

#[cfg(test)]
pub(super) fn workspace_label_writable(workspace: &Path) -> Result<bool, String> {
    let root = std::fs::canonicalize(workspace).map_err(|error| format!("无法核验项目目录：{error}"))?;
    match label_handle(&root, &root) {
        Ok(_) => Ok(true),
        Err(error) if error.contains("错误码 5") || error.contains("os error 5") => Ok(false),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
pub(super) fn mandatory_label_snapshot(path: &Path) -> Result<Option<Vec<Vec<u8>>>, String> {
    let file = open_entry(path)?;
    let (_descriptor, label) = security_acl(&file, LABEL_SECURITY_INFORMATION)?;
    if label.is_null() { Ok(None) } else { acl_entries(label).map(Some) }
}

#[cfg(test)]
pub(super) fn security_snapshot(path: &Path) -> Result<String, String> {
    use windows_sys::Win32::Security::{OWNER_SECURITY_INFORMATION,
        Authorization::ConvertSecurityDescriptorToStringSecurityDescriptorW};
    let file = open_entry(path)?;
    let information = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
    let mut descriptor = std::ptr::null_mut();
    let result = unsafe { GetSecurityInfo(file.as_raw_handle() as HANDLE, SE_FILE_OBJECT, information,
        std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), &mut descriptor) };
    if result != 0 { return Err(format!("无法读取测试对象规则：错误码 {result}")); }
    let _descriptor = Descriptor(descriptor);
    let mut sddl = std::ptr::null_mut();
    let mut length = 0;
    if unsafe { ConvertSecurityDescriptorToStringSecurityDescriptorW(descriptor, 1, information, &mut sddl, &mut length) } == 0 {
        return Err(native_error("无法导出测试对象规则"));
    }
    let value = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(sddl, length as usize) });
    unsafe { LocalFree(sddl as HLOCAL); }
    Ok(value.trim_end_matches(char::from(0)).into())
}

#[cfg(test)]
pub(super) fn without_label_permission(path: &Path, run: impl FnOnce()) {
    use windows_sys::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW,
        ConvertSidToStringSidW};
    use windows_sys::Win32::Security::GetSecurityDescriptorDacl;
    let file = open_entry(path).unwrap();
    let (_original_descriptor, original) = security_acl(&file, DACL_SECURITY_INFORMATION).unwrap();
    let size = unsafe { (*original).AclSize } as usize;
    let mut backup = vec![0u32; size.div_ceil(size_of::<u32>())];
    unsafe { std::ptr::copy_nonoverlapping(original as *const u8, backup.as_mut_ptr() as *mut u8, size); }
    let sid = current_user_sid().unwrap();
    let mut sid_text = std::ptr::null_mut();
    assert_ne!(unsafe { ConvertSidToStringSidW(sid.as_ptr() as _, &mut sid_text) }, 0);
    let length = (0..).find(|index| unsafe { *sid_text.add(*index) } == 0).unwrap();
    let user = String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(sid_text, length) });
    unsafe { LocalFree(sid_text as HLOCAL); }
    let sddl = format!("D:(A;;RC;;;S-1-3-4)(A;;0x1301bf;;;{user})").encode_utf16().chain(Some(0)).collect::<Vec<_>>();
    let mut raw = std::ptr::null_mut();
    assert_ne!(unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), 1, &mut raw,
        std::ptr::null_mut()) }, 0);
    let _descriptor = Descriptor(raw);
    let mut dacl = std::ptr::null_mut();
    let mut present = 0;
    let mut defaulted = 0;
    assert_ne!(unsafe { GetSecurityDescriptorDacl(raw, &mut present, &mut dacl, &mut defaulted) }, 0);
    set_acl(&file, DACL_SECURITY_INFORMATION, dacl).unwrap();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));
    set_acl(&file, DACL_SECURITY_INFORMATION, backup.as_ptr() as *const ACL).unwrap();
    if let Err(error) = result { std::panic::resume_unwind(error); }
}
