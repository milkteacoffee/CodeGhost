//! Windows CLI 非阻塞输入。借用标准输入句柄，无后台线程；控制台模式在 Drop 恢复。
use std::io::Write;
use windows_sys::Win32::{Foundation::HANDLE, System::{Console::*, Pipes::PeekNamedPipe}, Storage::FileSystem::ReadFile};

const MAX_LINE: usize = 64 * 1024;
#[derive(Debug)]
pub(super) enum Input { Pending, Line(String), End }
pub(super) struct Reader {
    handle: HANDLE,
    mode: Option<u32>,
    bytes: Vec<u8>,
    wide: Vec<u16>,
    ended: bool,
}
// 标准输入句柄在进程生命周期内有效，Reader 不关闭它；跨线程使用必须由 Mutex 串行化。
unsafe impl Send for Reader {}
impl Reader {
    pub fn clear_partial(&mut self) { self.bytes.clear(); self.wide.clear(); }
    pub fn stdin() -> Result<Self, String> {
        let handle = unsafe { GetStdHandle(STD_INPUT_HANDLE) };
        Self::from_handle(handle)
    }
    fn from_handle(handle: HANDLE) -> Result<Self, String> {
        if handle.is_null() || handle == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
            return Err("标准输入不可用".into());
        }
        let mut mode=0;
        let console=unsafe {GetConsoleMode(handle,&mut mode)} != 0;
        if console && unsafe {SetConsoleMode(handle, mode & !(ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT))} == 0 {
            return Err("无法设置交互终端输入模式".into());
        }
        Ok(Self {handle,mode:console.then_some(mode),bytes:Vec::new(),wide:Vec::new(),ended:false})
    }
    pub fn poll(&mut self) -> Result<Input, String> {
        if self.ended {return Ok(Input::End);}
        if self.mode.is_some() {return self.console();}
        // 每次最多读取一行，不预读下一次审批的答案。
        for _ in 0..4096 {
            let mut available=0;
            if unsafe {PeekNamedPipe(self.handle,std::ptr::null_mut(),0,std::ptr::null_mut(),&mut available,std::ptr::null_mut())} == 0 {
                if std::io::Error::last_os_error().raw_os_error()==Some(109) {
                    self.ended=true;
                    if self.bytes.is_empty() {return Ok(Input::End);}
                    return self.finish_line();
                }
                return Err("交互输入必须来自控制台或管道".into());
            }
            if available==0 {return Ok(Input::Pending);}
            let mut byte=0u8;let mut count=0;
            if unsafe {ReadFile(self.handle,&mut byte,1,&mut count,std::ptr::null_mut())}==0 || count!=1 {
                return Err("读取终端输入失败".into());
            }
            if byte==b'\n' {return self.finish_line();}
            if self.bytes.len()>=MAX_LINE {self.ended=true;return Err("终端输入超过 64 KiB 上限".into());}
            self.bytes.push(byte);
        }
        Ok(Input::Pending)
    }
    fn finish_line(&mut self)->Result<Input,String> {
        if self.bytes.last()==Some(&b'\r') {self.bytes.pop();}
        String::from_utf8(std::mem::take(&mut self.bytes)).map(Input::Line).map_err(|_|"终端输入不是有效 UTF-8".into())
    }
    fn console(&mut self)->Result<Input,String> {
        for _ in 0..128 {
            let mut count=0;
            if unsafe {GetNumberOfConsoleInputEvents(self.handle,&mut count)}==0 {return Err("无法读取控制台事件".into());}
            if count==0 {return Ok(Input::Pending);}
            let mut record:INPUT_RECORD=unsafe {std::mem::zeroed()};
            if unsafe {ReadConsoleInputW(self.handle,&mut record,1,&mut count)}==0 {return Err("读取控制台事件失败".into());}
            if record.EventType!=KEY_EVENT as u16 {continue;}
            let key=unsafe {record.Event.KeyEvent};
            if key.bKeyDown==0 {continue;}
            let ch=unsafe {key.uChar.UnicodeChar};
            if ch==13 {
                Self::echo("\n")?;
                return String::from_utf16(&std::mem::take(&mut self.wide)).map(Input::Line).map_err(|_|"终端输入包含不完整 Unicode 字符".into());
            }
            if ch==4 && self.wide.is_empty() {self.ended=true;return Ok(Input::End);}
            if ch==8 {
                if let Some(last)=self.wide.pop() {
                    if (0xDC00..=0xDFFF).contains(&last) {self.wide.pop();}
                    Self::echo("\u{8} \u{8}")?;
                }
                continue;
            }
            if ch<32 {continue;}
            for _ in 0..key.wRepeatCount.max(1) {
                // UTF-16 单元最多产生三个 UTF-8 字节，保守限制输入内存。
                if self.wide.len()>=MAX_LINE/3 {self.ended=true;return Err("终端输入超过大小上限".into());}
                self.wide.push(ch);
                if !(0xD800..=0xDBFF).contains(&ch) {
                    let start=if (0xDC00..=0xDFFF).contains(&ch) {self.wide.len().saturating_sub(2)} else {self.wide.len()-1};
                    Self::echo(&String::from_utf16_lossy(&self.wide[start..]))?;
                }
            }
        }
        Ok(Input::Pending)
    }
    fn echo(text:&str)->Result<(),String> {
        let mut out=std::io::stdout().lock();
        out.write_all(text.as_bytes()).and_then(|_|out.flush()).map_err(|_|"终端输出不可用".into())
    }
}
impl Drop for Reader {
    fn drop(&mut self) {if let Some(mode)=self.mode {unsafe {SetConsoleMode(self.handle,mode);}}}
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::windows::io::{FromRawHandle,AsRawHandle,OwnedHandle};
    #[test]
    fn pipe_input_is_nonblocking_unicode_and_does_not_consume_next_line() {
        let(mut read,mut write)=(std::ptr::null_mut(),std::ptr::null_mut());
        assert_ne!(unsafe {windows_sys::Win32::System::Pipes::CreatePipe(&mut read,&mut write,std::ptr::null(),0)},0);
        let read=unsafe {OwnedHandle::from_raw_handle(read)};
        let mut write=std::fs::File::from(unsafe {OwnedHandle::from_raw_handle(write)});
        let mut reader=Reader::from_handle(read.as_raw_handle()).unwrap();
        assert!(matches!(reader.poll().unwrap(),Input::Pending));
        write.write_all("中文\r\ny\n".as_bytes()).unwrap();
        assert!(matches!(reader.poll().unwrap(),Input::Line(s) if s=="中文"));
        assert!(matches!(reader.poll().unwrap(),Input::Line(s) if s=="y"));
        assert!(matches!(reader.poll().unwrap(),Input::Pending));
        write.write_all(&[0xff,b'\n',b'n',b'\n']).unwrap();
        assert!(reader.poll().unwrap_err().contains("UTF-8"));
        assert!(matches!(reader.poll().unwrap(),Input::Line(s) if s=="n"));
        write.write_all("最后一行".as_bytes()).unwrap();
        assert!(matches!(reader.poll().unwrap(),Input::Pending));
        drop(write);
        assert!(matches!(reader.poll().unwrap(),Input::Line(s) if s=="最后一行"));
        assert!(matches!(reader.poll().unwrap(),Input::End));
    }
}
