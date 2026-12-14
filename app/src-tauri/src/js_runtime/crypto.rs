//! 原生命令行的最小 Web Crypto 宿主；由独立原型先验收，再接入正式引擎。
use rquickjs::{Ctx, Function};
use sha2::{Digest, Sha256};

pub fn install<'js>(ctx: &Ctx<'js>) -> rquickjs::Result<()> {
    let random = Function::new(ctx.clone(), |ctx: Ctx<'_>, length: usize| {
        if length > 65_536 {
            return Err(rquickjs::Exception::throw_range(
                &ctx,
                "随机数请求超过 65536 字节",
            ));
        }
        let mut bytes = vec![0; length];
        getrandom::fill(&mut bytes)
            .map_err(|_| rquickjs::Exception::throw_message(&ctx, "系统安全随机数不可用"))?;
        Ok(bytes)
    })?;
    let digest = Function::new(ctx.clone(), |ctx: Ctx<'js>, input: rquickjs::TypedArray<'js, u8>| {
        let bytes = input.as_bytes().ok_or_else(|| rquickjs::Exception::throw_type(&ctx, "摘要输入缓冲区已分离"))?;
        rquickjs::TypedArray::new(ctx, Sha256::digest(bytes).to_vec())
    })?;
    let digest_hex = Function::new(ctx.clone(), |text: String| format!("{:x}", Sha256::digest(text.as_bytes())))?;
    ctx.globals().set("__codeghostSha256Text", digest_hex)?;
    ctx.eval::<(), _>(r#"{
        const native=globalThis.__codeghostSha256Text;
        Object.defineProperty(globalThis,'__codeghostSha256Text',{value:(text)=>{
            if(typeof text!=='string')throw new TypeError('SHA-256输入必须是字符串');
            return native(text.replace(/[\uD800-\uDFFF]/gu,'\uFFFD'));
        },writable:false,configurable:false,enumerable:false});
    }"#)?;
    let factory: Function = ctx.eval(include_str!("crypto.js"))?;
    let crypto: rquickjs::Object = factory.call((random, digest))?;
    ctx.globals().set("crypto", crypto)
}
