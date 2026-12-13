use codeghost_csv::{encode, parse, Delimiter};
use std::{
    env,
    fs::File,
    io::{self, Read, Write},
};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let path = args
        .next()
        .ok_or("Usage: codeghost-csv FILE [comma|semicolon|tab]")?;
    let delimiter = match args.next().unwrap_or_else(|| "comma".into()).to_str() {
        Some("comma") => Delimiter::Comma,
        Some("semicolon") => Delimiter::Semicolon,
        Some("tab") => Delimiter::Tab,
        _ => return Err("Unknown delimiter".into()),
    };
    if args.next().is_some() {
        return Err("Too many arguments".into());
    }
    const LIMIT: u64 = 12 * 1024 * 1024;
    let mut bytes = Vec::new();
    File::open(path)?.take(LIMIT + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err("Input exceeds 12 MiB".into());
    }
    let rows = parse(&bytes, delimiter)?;
    if let Some(i) = rows.iter().position(|row| row.len() != rows[0].len()) {
        return Err(format!("Column count differs from header at record {}", i + 1).into());
    }
    io::stdout().lock().write_all(&encode(&rows, delimiter)?)?;
    Ok(())
}
