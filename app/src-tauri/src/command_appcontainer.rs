use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE},
    Security::{EqualSid, GetTokenInformation, TokenAppContainerSid, TokenCapabilities, TOKEN_QUERY,
        TOKEN_APPCONTAINER_INFORMATION, TOKEN_GROUPS},
    System::Threading::OpenProcessToken,
};

#[link(name = "userenv")]
unsafe extern "system" {
    fn CreateAppContainerProfile(name: *const u16, display: *const u16, description: *const u16,
        capabilities: *const std::ffi::c_void, count: u32, sid: *mut *mut std::ffi::c_void) -> i32;
    fn DeleteAppContainerProfile(name: *const u16) -> i32;
}

pub(super) type Package = [u32; 10];
pub(super) struct Profile {
    name: Vec<u16>,
    pub sid: Package,
}
impl Drop for Profile {
    fn drop(&mut self) {
        if unsafe { DeleteAppContainerProfile(self.name.as_ptr()) } < 0 {
            eprintln!("CodeGhost 隔离配置清理失败，不会复用该身份");
        }
    }
}

pub(super) fn package() -> Result<Profile, String> {
    use windows_sys::Win32::Security::{FreeSid, GetLengthSid};
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "无法创建隔离身份")?;
    let name: Vec<u16> = format!("CodeGhost.{:032x}",u128::from_le_bytes(bytes))
        .encode_utf16().chain(Some(0)).collect();
    let mut raw = std::ptr::null_mut();
    let result = unsafe { CreateAppContainerProfile(name.as_ptr(), name.as_ptr(), name.as_ptr(),
        std::ptr::null(), 0, &mut raw) };
    if result < 0 || raw.is_null() { return Err(format!("无法创建 AppContainer：{result:#x}")); }
    let mut profile = Profile { name, sid: [0;10] };
    let valid = unsafe {
        let valid = GetLengthSid(raw) as usize == size_of::<Package>();
        if valid { std::ptr::copy_nonoverlapping(raw.cast(), profile.sid.as_mut_ptr(), profile.sid.len()); }
        FreeSid(raw);
        valid
    };
    if !valid { return Err("AppContainer 身份长度无效".into()); }
    Ok(profile)
}

pub(super) fn verify(process: HANDLE, sid: &Package) -> Result<(), String> {
    let mut token = std::ptr::null_mut();
    if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
        return Err("无法读取隔离进程令牌".into());
    }
    let mut storage = [0usize; 128];
    let mut size = 0;
    let valid = unsafe {
        let valid = GetTokenInformation(token, TokenAppContainerSid, storage.as_mut_ptr().cast(),
            size_of_val(&storage) as u32, &mut size) != 0
            && !(*(storage.as_ptr() as *const TOKEN_APPCONTAINER_INFORMATION)).TokenAppContainer.is_null()
            && EqualSid((*(storage.as_ptr() as *const TOKEN_APPCONTAINER_INFORMATION)).TokenAppContainer,
                sid.as_ptr() as _) != 0
            && GetTokenInformation(token, TokenCapabilities, storage.as_mut_ptr().cast(),
                size_of_val(&storage) as u32, &mut size) != 0
            && (*(storage.as_ptr() as *const TOKEN_GROUPS)).GroupCount == 0;
        CloseHandle(token);
        valid
    };
    if !valid { return Err("AppContainer 身份或网络能力不匹配，已拒绝运行".into()); }
    Ok(())
}
