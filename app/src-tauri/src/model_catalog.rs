use serde::Serialize;
use serde_json::{Map, Value};

#[derive(Serialize)]
pub struct ModelCatalogEntry {
    pub id: String,
    pub capabilities: Map<String, Value>,
}

fn capabilities(item: &Value) -> Map<String, Value> {
    let mut result = Map::new();
    let sources = [item.get("capabilities").unwrap_or(&Value::Null), item, &item["model_info"]];
    for (field, aliases) in [
        ("vision", &["vision", "supports_vision"][..]),
        ("tools", &["tools", "supports_tools", "supports_function_calling"][..]),
    ] {
        if let Some(value) = sources.iter().find_map(|source| aliases.iter().find_map(|alias| source.get(alias)?.as_bool())) {
            result.insert(field.into(), Value::Bool(value));
        }
    }
    if let Some(flags) = item.get("capabilities").and_then(Value::as_array) {
        for field in ["tools", "vision"] {
            if flags.iter().any(|value| value.as_str() == Some(field)) {
                result.entry(field.to_owned()).or_insert(Value::Bool(true));
            }
        }
    }
    let context = sources.iter().find_map(|source| {
        ["contextTokens", "context_tokens", "context_length", "context_window"].iter()
            .find_map(|field| source.get(field)?.as_u64().filter(|value| *value > 0 && *value <= 9_007_199_254_740_991))
    });
    if let Some(context) = context {
        result.insert("contextTokens".into(), context.into());
    }
    let output_type = sources.iter().find_map(|source| {
        source.get("outputType").or_else(|| source.get("output_type"))?.as_str()
            .filter(|value| ["text", "image", "video", "audio-speech", "audio-sfx"].contains(value))
    });
    let output_modalities = sources.iter().find_map(|source| {
        source.get("output_modalities").or_else(|| source.get("outputModalities"))?.as_array()
    }).or_else(|| item.get("architecture")?.get("output_modalities")?.as_array());
    let declared_outputs = sources.iter().find_map(|source| {
        source.get("outputTypes").or_else(|| source.get("output_types"))?.as_array()
    });
    if let Some(values) = declared_outputs.or_else(|| if output_type.is_none() { output_modalities } else { None }) {
        let mut outputs = Vec::new();
        for value in values.iter().filter_map(Value::as_str) {
            let output = match value {
                "text" => "text",
                "image" => "image",
                "video" => "video",
                "audio" | "audio-speech" => "audio-speech",
                "audio-sfx" => "audio-sfx",
                _ => continue,
            };
            if !outputs.contains(&output) { outputs.push(output); }
        }
        if !outputs.is_empty() { result.insert("outputTypes".into(), serde_json::json!(outputs)); }
    }
    let inferred_output = output_modalities.and_then(|values| {
        [("image", "image"), ("video", "video"), ("audio", "audio-speech"), ("text", "text")].iter()
            .find_map(|(modality, output)| values.iter().any(|value| value.as_str() == Some(modality)).then_some(*output))
    });
    let image_source = item.get("cockpit_image").and_then(Value::as_bool) == Some(true);
    if let Some(output_type) = output_type.or(inferred_output).or(image_source.then_some("image")) {
        result.insert("outputType".into(), output_type.into());
    }
    let input_modalities = item.get("architecture").and_then(|value| value.get("input_modalities"))
        .or_else(|| item.get("input_modalities")).or_else(|| item["model_info"].get("input_modalities")).and_then(Value::as_array);
    if let Some(input_modalities) = input_modalities {
        for (field, modality) in [("vision", "image"), ("audioInput", "audio")] {
            result.entry(field.to_owned()).or_insert_with(|| Value::Bool(input_modalities.iter().any(|value| value.as_str() == Some(modality))));
        }
    }
    if let Some(value) = sources.iter().find_map(|source| source.get("audioInput").or_else(|| source.get("supports_audio_input"))?.as_bool()) {
        result.insert("audioInput".into(), value.into());
    }
    result
}

pub fn parse_model_catalog(body: &Value) -> Result<Vec<ModelCatalogEntry>, String> {
    let items = body.get("data").and_then(Value::as_array)
        .or_else(|| body.get("models").and_then(Value::as_array))
        .or_else(|| body.as_array())
        .ok_or_else(|| "CATALOG_INVALID: unsupported model directory shape".to_string())?;
    let mut models = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in items {
        let id = item.get("id").and_then(Value::as_str)
            .or_else(|| item.get("name").and_then(Value::as_str)).or_else(|| item.as_str());
        if let Some(id) = id.map(str::trim).filter(|id| !id.is_empty()) {
            if seen.insert(id.to_owned()) {
                models.push(ModelCatalogEntry { id: id.into(), capabilities: capabilities(item) });
            }
        }
    }
    if models.is_empty() { Err("CATALOG_EMPTY: no usable model entries".into()) } else { Ok(models) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn cockpit_catalog_preserves_routed_names_and_separates_image_sources() {
        let models = parse_model_catalog(&json!({"data":[
            {"id":"workbuddy/acp-demo","capabilities":["completion","tools","vision","thinking"],
                "model_info":{"context_length":128000,"input_modalities":["text","image"]}},
            {"id":"custom-source","cockpit_image":true},
            {"id":"workbuddy/acp-demo"},
            {"id":"custom-text","cockpit_image":false}
        ]})).unwrap();
        assert_eq!(models.len(), 3);
        assert_eq!(models[0].id, "workbuddy/acp-demo");
        assert_eq!(models[0].capabilities["contextTokens"], 128000);
        assert_eq!(models[0].capabilities["tools"], true);
        assert_eq!(models[0].capabilities["vision"], true);
        assert_eq!(models[1].capabilities["outputType"], "image");
        assert!(models[2].capabilities.get("outputType").is_none());
    }

    #[test]
    fn native_multimodal_outputs_are_preserved_without_inventing_generation_from_input() {
        let models = parse_model_catalog(&json!({"data": [
            {"id": "mixed", "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text", "image", "audio", "video", "image"]}},
            {"id": "vision", "input_modalities": ["image"], "output_modalities": ["text"]},
            {"id": "declared", "capabilities": {"outputTypes": ["text", "audio-speech"], "outputType": "audio-speech"}},
            {"id": "unknown", "output_modalities": ["unsupported", null, 42]}
        ]})).unwrap();
        assert_eq!(models[0].capabilities["outputTypes"], json!(["text", "image", "audio-speech", "video"]));
        assert_eq!(models[0].capabilities["outputType"], "image");
        assert_eq!(models[1].capabilities["outputTypes"], json!(["text"]));
        assert_eq!(models[2].capabilities["outputTypes"], json!(["text", "audio-speech"]));
        assert!(!models[3].capabilities.contains_key("outputTypes"));
    }

    #[test]
    fn output_modalities_do_not_confuse_vision_with_image_generation() {
        let models = parse_model_catalog(&json!({"data": [
            {"id": "vision-chat", "architecture": {"input_modalities": ["text", "image"], "output_modalities": ["text"]}},
            {"id": "image-alias", "architecture": {"output_modalities": ["text", "image"]}},
            {"id": "video-alias", "capabilities": {"outputType": "video"}},
            {"id": "audio-alias", "output_modalities": ["audio"]},
            {"id": "unknown", "supports_vision": true}
        ]})).unwrap();
        assert_eq!(models[0].capabilities["outputType"], "text");
        assert_eq!(models[0].capabilities["vision"], true);
        assert_eq!(models[1].capabilities["outputType"], "image");
        assert_eq!(models[2].capabilities["outputType"], "video");
        assert_eq!(models[3].capabilities["outputType"], "audio-speech");
        assert!(!models[4].capabilities.contains_key("outputType"));
    }

    #[test]
    fn explicit_capabilities_only_and_legacy_shapes() {
        let models = parse_model_catalog(&json!({"data": [
            {"id": "plain", "capabilities": {"tools": false, "vision": true, "contextTokens": 64000}},
            {"id": "unknown", "supports_vision": "false", "supported_parameters": [], "context_length": -1},
            {"name": "alias", "supports_function_calling": true, "context_window": 128000},
            "legacy", "plain", {"id": " "}
        ]})).unwrap();
        assert_eq!(models.len(), 4);
        assert_eq!(models[0].capabilities["tools"], false);
        assert_eq!(models[0].capabilities["vision"], true);
        assert_eq!(models[0].capabilities["contextTokens"], 64000);
        assert!(models[1].capabilities.is_empty());
        assert_eq!(models[2].capabilities["tools"], true);
        assert_eq!(models[2].capabilities["contextTokens"], 128000);
        assert!(models[3].capabilities.is_empty());
        assert_eq!(parse_model_catalog(&json!({"models": ["a"]})).unwrap()[0].id, "a");
        assert_eq!(parse_model_catalog(&json!(["b"])).unwrap()[0].id, "b");
        assert_eq!(parse_model_catalog(&json!({"data": []})).err().unwrap(), "CATALOG_EMPTY: no usable model entries");
        assert_eq!(parse_model_catalog(&json!({"error": "not a catalog"})).err().unwrap(), "CATALOG_INVALID: unsupported model directory shape");
    }
}
