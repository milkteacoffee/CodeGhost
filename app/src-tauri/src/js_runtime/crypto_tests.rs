use super::*;
use sha2::{Digest, Sha256};

#[test]
fn native_sha256_preserves_subarray_dataview_empty_and_unicode_contracts() {
    let directory = tempfile::tempdir().unwrap();
    let expected = format!("{:x}", Sha256::digest("中文🚲".as_bytes()));
    let source = format!(r#"(async()=>{{
      const hex=value=>Array.from(new Uint8Array(value),x=>x.toString(16).padStart(2,'0')).join('');
      const data=new Uint8Array([0,97,98,99,255]);
      const sub=hex(await crypto.subtle.digest('SHA-256',data.subarray(1,4)));
      const view=hex(await crypto.subtle.digest({{name:'sha-256'}},new DataView(data.buffer,1,3)));
      const empty=hex(await crypto.subtle.digest('SHA-256',new ArrayBuffer(0)));
      const unicode=hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('中文🚲')));
      const synchronous=__codeghostSha256Text('中文🚲');
      const surrogate=__codeghostSha256Text('\uD800a\uDC00');
      const mutated=data.slice();const pending=crypto.subtle.digest('SHA-256',mutated.subarray(1,4));mutated.fill(7);const captured=hex(await pending);
      let unsupported=false,invalid=false;
      try{{await crypto.subtle.digest('SHA-1',data);}}catch(error){{unsupported=error.name==='NotSupportedError';}}
      try{{await crypto.subtle.digest('SHA-256',[97,98,99]);}}catch(error){{invalid=error instanceof TypeError;}}
      const descriptor=Object.getOwnPropertyDescriptor(globalThis,'__codeghostSha256Text');
      let protectedHook=false;try{{Object.defineProperty(globalThis,'__codeghostSha256Text',{{value:()=>''}});}}catch{{protectedHook=true;}}
      return JSON.stringify({{sub,view,empty,unicode,synchronous,surrogate,captured,unsupported,invalid,protectedHook,
        immutable:descriptor.writable===false&&descriptor.configurable===false}});
    }})()"#);
    let result = tauri::async_runtime::block_on(evaluate(&source,directory.path())).unwrap();
    let abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
    for key in ["sub","view","captured"] { assert_eq!(result[key],abc); }
    assert_eq!(result["empty"], "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert_eq!(result["unicode"],expected); assert_eq!(result["synchronous"],expected);
    assert_eq!(result["surrogate"],format!("{:x}",Sha256::digest("�a�".as_bytes())));
    assert_eq!(result["unsupported"],true); assert_eq!(result["invalid"],true);
    assert_eq!(result["protectedHook"],true);assert_eq!(result["immutable"],true);
}

#[test]
fn native_sha256_large_buffer_matches_rust_without_per_byte_js_array() {
    let directory = tempfile::tempdir().unwrap(); let bytes: Vec<u8> = (0..512*1024).map(|n| (n%251) as u8).collect();
    let expected=format!("{:x}",Sha256::digest(&bytes));
    let source=r#"(async()=>{const bytes=new Uint8Array(512*1024);for(let i=0;i<bytes.length;i++)bytes[i]=i%251;
      const started=performance.now();const output=await crypto.subtle.digest('SHA-256',bytes);const ms=performance.now()-started;
      return JSON.stringify({sha:Array.from(new Uint8Array(output),x=>x.toString(16).padStart(2,'0')).join(''),ms});})()"#;
    let result=tauri::async_runtime::block_on(evaluate(source,directory.path())).unwrap();
    assert_eq!(result["sha"],expected);eprintln!("SHA256_TYPED_BUFFER_OBSERVATION {}",result["ms"]);
}
