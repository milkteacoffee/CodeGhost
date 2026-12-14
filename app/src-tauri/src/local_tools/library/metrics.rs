use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TreeSample {
    pub sampled_at: u64, pub root_pid: u32, pub process_count: usize, pub measured_count: usize,
    pub working_set_bytes: u64, pub private_bytes: u64, pub complete: bool,
}

#[cfg(windows)]
pub fn sample() -> TreeSample {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
    use windows_sys::Win32::System::ProcessStatus::{GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_INFORMATION, PROCESS_VM_READ};
    let mut sample = TreeSample { sampled_at: super::types::now(), root_pid: std::process::id(), ..Default::default() };
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == INVALID_HANDLE_VALUE { return sample; }
    let mut entry = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default() };
    let mut processes = Vec::new();
    let mut found = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
    while found {
        processes.push((entry.th32ProcessID, entry.th32ParentProcessID));
        found = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
    }
    let enumerated = unsafe { GetLastError() } == ERROR_NO_MORE_FILES
        && processes.iter().any(|(pid, _)| *pid == sample.root_pid);
    unsafe { CloseHandle(snapshot); }
    let mut tree = std::collections::HashSet::from([sample.root_pid]);
    loop {
        let before = tree.len();
        for (pid, parent) in &processes { if tree.contains(parent) { tree.insert(*pid); } }
        if tree.len() == before { break; }
    }
    sample.process_count = tree.len();
    for pid in tree {
        let handle = unsafe { OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, 0, pid) };
        if handle.is_null() { continue; }
        let mut counters = PROCESS_MEMORY_COUNTERS_EX::default();
        let size = std::mem::size_of_val(&counters) as u32;
        counters.cb = size;
        let measured = unsafe { GetProcessMemoryInfo(handle, &mut counters as *mut _ as _, size) } != 0;
        unsafe { CloseHandle(handle); }
        if measured {
            sample.measured_count += 1;
            sample.working_set_bytes += counters.WorkingSetSize as u64;
            sample.private_bytes += counters.PrivateUsage as u64;
        }
    }
    sample.complete = enumerated && sample.measured_count == sample.process_count;
    sample
}

#[cfg(not(windows))]
pub fn sample() -> TreeSample {
    TreeSample { sampled_at: super::types::now(), root_pid: std::process::id(), ..Default::default() }
}
