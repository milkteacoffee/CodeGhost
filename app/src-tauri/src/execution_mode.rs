use serde::{Deserialize, Deserializer};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ExecutionMode {
    Plan,
    #[default]
    Autoedit,
    Fullauto,
    Authorized { key: [u8; 32], read_only: bool },
}

impl<'de> Deserialize<'de> for ExecutionMode {
    fn deserialize<D: Deserializer<'de>>(input: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Input { Mode(String), Grant { grant: String, #[serde(default, rename = "readOnly")] read_only: bool } }
        match Input::deserialize(input)? {
            Input::Mode(value) => match value.as_str() {
                "plan" => Ok(Self::Plan), "autoedit" => Ok(Self::Autoedit), "fullauto" => Ok(Self::Fullauto),
                _ => Err(serde::de::Error::custom("执行模式无效")),
            },
            Input::Grant { grant, read_only } => {
                let key = crate::run_access::parse_key(&grant).map_err(serde::de::Error::custom)?;
                Ok(Self::Authorized { key, read_only })
            }
        }
    }
}

impl ExecutionMode {
    pub fn read_only(self) -> bool { matches!(self, Self::Plan | Self::Authorized { read_only: true, .. }) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modes_bind_native_access_without_changing_global_configuration() {
        assert!(ExecutionMode::Plan.read_only());
        assert!(!ExecutionMode::Autoedit.read_only());
        assert!(!ExecutionMode::Fullauto.read_only());
        assert!(!ExecutionMode::default().read_only());
        assert!(serde_json::from_str::<ExecutionMode>("\"root\"").is_err());
    }
}
