use crate::KEY_BYTES;
use serde_json::{Map, Value};

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(value)) => *value,
        Some(Value::Number(value)) => value.as_f64().is_some_and(|value| value != 0.0),
        Some(Value::String(value)) => !value.is_empty(),
        _ => true,
    }
}

fn retained<'a>(object: &'a Map<String, Value>, key: &str) -> Option<&'a Value> {
    if key.starts_with('_')
        || matches!(
            key,
            "updatedAt" | "createdAt" | "renderRevision" | "historyUndoId" | "encrypted" | "locked"
        )
    {
        return None;
    }
    let pm_json = truthy(object.get("pmJson"));
    if (pm_json || truthy(object.get("ast"))) && matches!(key, "summary" | "body")
        || pm_json && key == "ast"
    {
        return None;
    }
    object.get(key)
}

fn same(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Object(left), Value::Object(right)) => {
            left.keys().all(|key| {
                retained(left, key).is_none_or(|value| {
                    retained(right, key).is_some_and(|other| same(value, other))
                })
            }) && right
                .keys()
                .all(|key| retained(right, key).is_none() || retained(left, key).is_some())
        }
        (Value::Array(left), Value::Array(right)) => {
            left.len() == right.len()
                && left
                    .iter()
                    .zip(right)
                    .all(|(left, right)| same(left, right))
        }
        (Value::Number(left), Value::Number(right)) => left.as_f64() == right.as_f64(),
        _ => left == right,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn backup_equal(left_length: usize, total: usize) -> i32 {
    KEY_BYTES.with_borrow(|bytes| {
        let (left, right) = bytes[..total].split_at(left_length);
        if left == right {
            return 1;
        }
        let (Ok(left), Ok(right)) = (serde_json::from_slice(left), serde_json::from_slice(right))
        else {
            return -1;
        };
        i32::from(same(&left, &right))
    })
}

#[cfg(test)]
mod tests {
    use super::same;
    use serde_json::json;

    #[test]
    fn ignores_transient_fields_but_keeps_markdown_body_without_an_ast() {
        assert!(same(
            &json!({"pmJson":{"text":"a"},"ast":{"text":"b"},"updatedAt":1}),
            &json!({"pmJson":{"text":"a"},"ast":{"text":"c"},"updatedAt":2})
        ));
        assert!(!same(&json!({"body":"a"}), &json!({"body":"b"})));
    }
}
