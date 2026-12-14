pub mod archive;
pub mod cache;
pub mod guard;
pub mod model;
pub mod platform;
pub mod startup;
pub mod update;

#[cfg(windows)]
mod progress;

#[cfg(test)]
mod test_support;

pub type Result<Value> = std::result::Result<Value, String>;

pub fn embedded() -> Result<model::Payload<'static>> {
    model::Payload::parse(
        include_bytes!(concat!(env!("OUT_DIR"), "/payload.zip")),
        include_bytes!(concat!(env!("OUT_DIR"), "/payload.json")),
    )
}
