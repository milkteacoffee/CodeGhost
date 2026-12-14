//! UTF-8 的宿主实现，使用现有标准解码库保留跨分片状态。
use encoding_rs::{CoderResult, DecoderResult, UTF_8};
use rquickjs::{Ctx, Function, Object};
use std::cell::RefCell;

fn decoder<'js>(ctx: Ctx<'js>, fatal: bool, ignore_bom: bool) -> rquickjs::Result<Function<'js>> {
    let create = move || {
        if ignore_bom {
            UTF_8.new_decoder_without_bom_handling()
        } else {
            UTF_8.new_decoder_with_bom_removal()
        }
    };
    let state = RefCell::new(create());
    Function::new(ctx, move |ctx: Ctx<'js>, bytes: rquickjs::TypedArray<'js, u8>, stream: bool| {
        let bytes = bytes
            .as_bytes()
            .ok_or_else(|| rquickjs::Exception::throw_type(&ctx, "输入缓冲区已分离"))?;
        let mut output = String::with_capacity(bytes.len().saturating_mul(3).saturating_add(16));
        let mut state = state.borrow_mut();
        let valid = if fatal {
            let (result, read) =
                state.decode_to_string_without_replacement(bytes, &mut output, !stream);
            result == DecoderResult::InputEmpty && read == bytes.len()
        } else {
            let (result, read, _) = state.decode_to_string(bytes, &mut output, !stream);
            result == CoderResult::InputEmpty && read == bytes.len()
        };
        if !stream || !valid {
            *state = create();
        }
        if !valid {
            return Err(rquickjs::Exception::throw_type(&ctx, "输入包含无效 UTF-8"));
        }
        Ok(output)
    })
}

pub fn install<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<()> {
    let encode = Function::new(ctx.clone(), |ctx: Ctx<'js>, text: String| {
        rquickjs::TypedArray::new(ctx, text.into_bytes())
    })?;
    let encode_ascii = Function::new(ctx.clone(), |ctx: Ctx<'js>, text: String| {
        if !text.is_ascii() {
            return Err(rquickjs::Exception::throw_type(&ctx, "ASCII 编码路径仅接受 ASCII"));
        }
        rquickjs::TypedArray::new(ctx, text.into_bytes())
    })?;
    let decode = Function::new(ctx.clone(), decoder)?;
    let factory: Function = ctx.eval(include_str!("encoding.js"))?;
    let classes: Object = factory.call((encode, decode, encode_ascii))?;
    ctx.globals()
        .set("TextEncoder", classes.get::<_, Function>("TextEncoder")?)?;
    ctx.globals()
        .set("TextDecoder", classes.get::<_, Function>("TextDecoder")?)
}
