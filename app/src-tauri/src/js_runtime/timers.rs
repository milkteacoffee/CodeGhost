//! 定时等待使用 Tokio；clear 会释放原生等待，不创建系统命令行或轮询线程。
use rquickjs::{Ctx, Function, Promise};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::oneshot;

type Timers = Arc<Mutex<HashMap<u32, oneshot::Sender<()>>>>;
struct Guard(Timers, u32);
impl Drop for Guard {
    fn drop(&mut self) {
        if let Ok(mut timers) = self.0.lock() {
            timers.remove(&self.1);
        }
    }
}

pub fn install<'js>(ctx: &Ctx<'js>, report: Function<'js>) -> rquickjs::Result<()> {
    let timers: Timers = Arc::new(Mutex::new(HashMap::new()));
    let waiting = timers.clone();
    let wait = Function::new(ctx.clone(), move |ctx: Ctx<'js>, id: u32, delay: u32| {
        let (sender, receiver) = oneshot::channel();
        {
            let mut timers = waiting
                .lock()
                .map_err(|_| rquickjs::Exception::throw_message(&ctx, "定时器状态不可用"))?;
            if timers.len() >= 4096 || timers.contains_key(&id) {
                return Err(rquickjs::Exception::throw_range(
                    &ctx,
                    "定时器数量超限或 ID 重复",
                ));
            }
            timers.insert(id, sender);
        }
        let guard = Guard(waiting.clone(), id);
        Promise::wrap_future(&ctx, async move {
            let _guard = guard;
            tokio::select! {
                biased;
                _ = receiver => false,
                _ = tokio::time::sleep(Duration::from_millis(u64::from(delay))) => true,
            }
        })
    })?;
    let clear = Function::new(ctx.clone(), move |id: u32| {
        if let Ok(mut timers) = timers.lock() {
            if let Some(sender) = timers.remove(&id) {
                let _ = sender.send(());
            }
        }
    })?;
    let factory: Function = ctx.eval(include_str!("timers.js"))?;
    factory.call::<_, ()>((wait, clear, report))
}
