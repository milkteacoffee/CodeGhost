use codeghost_csv::{encode, parse, project, Delimiter};
use std::{
    env,
    fs::File,
    io::{self, Read, Write},
};
type Error = Box<dyn std::error::Error>;
fn read(
    path: &std::ffi::OsStr,
    delimiter: Delimiter,
    limit: u64,
) -> Result<Vec<Vec<String>>, Error> {
    let mut bytes = Vec::new();
    File::open(path)?.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(format!("File exceeds {limit} bytes").into());
    }
    Ok(parse(&bytes, delimiter)?)
}

fn main() -> Result<(), Error> {
    let mut args = env::args_os().skip(1).peekable();
    let path = args.next().ok_or(
        "Usage: codeghost-csv FILE [comma|semicolon|tab] [--columns RULE] [--expect EXPECTED]",
    )?;
    let delimiter = match args
        .next_if(|a| !a.to_string_lossy().starts_with("--"))
        .unwrap_or_else(|| "comma".into())
        .to_str()
    {
        Some("comma") => Delimiter::Comma,
        Some("semicolon") => Delimiter::Semicolon,
        Some("tab") => Delimiter::Tab,
        _ => return Err("Unknown delimiter".into()),
    };
    let mut rule = None;
    let mut expected = None;
    while let Some(flag) = args.next() {
        let slot = match flag.to_str() {
            Some("--columns") if rule.is_none() => &mut rule,
            Some("--expect") if expected.is_none() => &mut expected,
            _ => return Err("Unknown or repeated option".into()),
        };
        *slot = Some(args.next().ok_or("Missing file argument")?);
    }
    const LIMIT: u64 = 12 * 1024 * 1024;
    let mut rows = read(&path, delimiter, LIMIT)?;
    if let Some(i) = rows.iter().position(|row| row.len() != rows[0].len()) {
        return Err(format!("Column count differs from header at record {}", i + 1).into());
    }
    if let Some(file) = rule {
        rows = project(rows, &read(&file, delimiter, 65536)?)?;
    }
    let bytes = encode(&rows, delimiter)?;
    if let Some(file) = expected {
        let reference = read(&file, delimiter, LIMIT)?;
        if rows != reference {
            let index = rows
                .iter()
                .zip(&reference)
                .position(|(a, b)| a != b)
                .unwrap_or(rows.len().min(reference.len()));
            return Err(format!("Expected output differs at record {}", index + 1).into());
        }
        eprintln!("Verified {} data records", rows.len() - 1);
    } else {
        io::stdout().lock().write_all(&bytes)?;
    }
    Ok(())
}
