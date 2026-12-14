//! 有界 stdio 帧读取。这里只限制内存与完整性，不提供阻塞管道超时。
use std::io::BufRead;

pub(crate) const MAX_FRAME_BYTES: usize = 4 * 1024 * 1024;

pub(crate) fn read_frame(reader: &mut impl BufRead, limit: usize) -> Result<String, String> {
    let mut bytes = Vec::new();
    loop {
        let available = reader.fill_buf().map_err(|error| {
            if error.kind() == std::io::ErrorKind::TimedOut { "MCP 响应超时" }
            else if error.kind() == std::io::ErrorKind::Interrupted { "MCP 调用已取消" }
            else { "读取 MCP 响应失败" }.to_string()
        })?;
        if available.is_empty() {
            return Err(if bytes.is_empty() { "MCP Server 在响应前退出" } else { "MCP 响应未以换行结束，连接已关闭" }.to_string());
        }
        let end = available.iter().position(|byte| *byte == b'\n');
        let count = end.map_or(available.len(), |index| index + 1);
        if count > limit.saturating_sub(bytes.len()) {
            return Err(format!("MCP 单条响应超过 {limit} 字节上限，已拒绝，未使用截断内容"));
        }
        bytes.extend_from_slice(&available[..count]);
        reader.consume(count);
        if end.is_some() {
            return String::from_utf8(bytes).map_err(|_| "MCP 响应不是有效 UTF-8".to_string());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::read_frame;
    use std::io::{BufReader, Cursor};

    #[test]
    fn bounded_frames_preserve_unicode_crlf_and_next_frame() {
        let mut input = BufReader::with_capacity(1, Cursor::new("鹈鹕\r\nnext\n"));
        assert_eq!(read_frame(&mut input, 8).unwrap(), "鹈鹕\r\n");
        assert_eq!(read_frame(&mut input, 5).unwrap(), "next\n");
        assert!(read_frame(&mut input, 5).unwrap_err().contains("响应前退出"));
    }

    #[test]
    fn rejects_oversize_including_delimiter_without_draining() {
        let mut input = Cursor::new(b"123456789\nnext\n");
        assert!(read_frame(&mut input, 9).unwrap_err().contains("未使用截断内容"));
        assert_eq!(input.position(), 0);
        let mut chunked = BufReader::with_capacity(2, Cursor::new(b"12345"));
        assert!(read_frame(&mut chunked, 4).unwrap_err().contains("超过"));
    }

    #[test]
    fn rejects_incomplete_and_non_utf8_frames() {
        assert!(read_frame(&mut Cursor::new(b"{}"), 10).unwrap_err().contains("未以换行结束"));
        assert!(read_frame(&mut Cursor::new(b"\xff\n"), 10).unwrap_err().contains("UTF-8"));
    }
}
