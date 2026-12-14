use super::{OutputFormat, RunOptions, SecretArgument};
use std::collections::BTreeSet;

fn canonical_flag(value: &str) -> Result<&'static str, String> {
    match value {
        "-p" | "--prompt" => Ok("--prompt"),
        "-w" | "--workspace" => Ok("--workspace"),
        "-o" | "--output-format" => Ok("--output-format"),
        "-m" | "--model" => Ok("--model"),
        "--max-rounds" => Ok("--max-rounds"),
        "--allow-write" => Ok("--allow-write"),
        "--api-key" => Ok("--api-key"),
        _ => Err("未知参数；选项使用空格分隔，任务中的连字符文字请放在 -- 后".into()),
    }
}

fn option_value<'a>(args: &'a [String], cursor: &mut usize, flag: &str) -> Result<&'a str, String> {
    *cursor += 1;
    let value = args.get(*cursor).ok_or_else(|| format!("{flag} 需要一个参数"))?;
    if value.starts_with('-') {
        return Err(format!("{flag} 缺少有效参数；以连字符开头的任务文字请放在 -- 后"));
    }
    if value.trim().is_empty() {
        let label = match flag {
            "--prompt" => "任务内容",
            "--workspace" => "工作目录",
            "--model" => "模型",
            _ => "参数",
        };
        return Err(format!("{flag} 的{label}不能为空"));
    }
    Ok(value)
}

fn apply_value(options: &mut RunOptions, flag: &str, value: &str) -> Result<(), String> {
    match flag {
        "--prompt" => options.prompt = value.to_owned(),
        "--workspace" => options.workspace = Some(value.to_owned()),
        "--model" => options.model = Some(value.to_owned()),
        "--output-format" => options.output_format = OutputFormat::parse(value)?,
        "--api-key" => options.api_key = Some(SecretArgument(value.to_owned())),
        "--max-rounds" => {
            let rounds: u32 = value.parse().map_err(|_| "--max-rounds 需要正整数".to_string())?;
            if rounds == 0 {
                return Err("--max-rounds 必须大于 0".into());
            }
            options.max_rounds = Some(rounds);
        }
        _ => return Err("不支持的任务参数".into()),
    }
    Ok(())
}

fn append_prompt(options: &mut RunOptions, word: &str) {
    if !options.prompt.is_empty() {
        options.prompt.push(' ');
    }
    options.prompt.push_str(word);
}

pub(super) fn parse(args: &[String]) -> Result<Option<RunOptions>, String> {
    let mut options = RunOptions { prompt: String::new(), workspace: None, output_format: OutputFormat::default(),
        allow_write: false, model: None, max_rounds: None, api_key: None };
    let mut seen = BTreeSet::new();
    let mut cursor = 0;
    while let Some(raw) = args.get(cursor) {
        if raw == "--help" || raw == "-h" {
            return Ok(None);
        }
        if raw == "--" {
            for word in &args[cursor + 1..] {
                append_prompt(&mut options, word);
            }
            break;
        }
        if !raw.starts_with('-') {
            append_prompt(&mut options, raw);
            cursor += 1;
            continue;
        }
        let flag = canonical_flag(raw)?;
        if !seen.insert(flag) {
            return Err(format!("参数重复：{flag}"));
        }
        if flag == "--api-key" && !cfg!(feature = "native-cli-runtime") {
            return Err("--api-key 仅支持原生 CLI 构建".into());
        }
        if flag == "--allow-write" {
            options.allow_write = true;
        } else {
            apply_value(&mut options, flag, option_value(args, &mut cursor, flag)?)?;
        }
        cursor += 1;
    }
    if options.prompt.trim().is_empty() {
        return Err("缺少任务内容或任务内容不能为空；请用 --prompt <文本> 或在命令后直接写任务".into());
    }
    Ok(Some(options))
}
