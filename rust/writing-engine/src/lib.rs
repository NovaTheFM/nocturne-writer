mod commands;
#[cfg(target_arch = "wasm32")]
mod history;
mod inline;
mod input;
mod layout;
mod mapping;
#[path = "../../page-layout.rs"]
mod page_layout;
#[cfg(target_arch = "wasm32")]
mod state;
#[cfg(any(test, target_arch = "wasm32"))]
mod wrapping;

use prosemirror::{
    binding::{model::BNode, transform::BStep},
    dynamic::{DynamicNode, types::Dyn},
    editor::get_or_create_schema,
    model::Node,
};
use serde_json::{Value, json};
use std::cell::RefCell;

#[derive(Default)]
struct Engine {
    doc: Option<BNode>,
    input: Vec<u8>,
    output: Vec<u8>,
}

impl Engine {
    fn apply(&mut self) -> Option<()> {
        let request: Value = serde_json::from_slice(&self.input).ok()?;
        let source;
        let before = if let Some(schema) = request["schema"].as_str() {
            source = BNode::from_json(&get_or_create_schema(schema).ok()?, &request["doc"]).ok()?;
            &source
        } else {
            self.doc.as_ref()?
        };
        if let Some(command) = request.get("transform") {
            let planned = commands::plan(before, command)?;
            self.output.clear();
            serde_json::to_writer(&mut self.output, &planned).ok()?;
            return Some(());
        }
        let step = BStep::from_json(&before.schema, request["step"].clone()).ok()?;
        let after = step.apply(before).ok()?;
        let patch = before
            .schema
            .with_types(|| document_patch(&before.inner, &after.inner));
        self.output.clear();
        serde_json::to_writer(&mut self.output, &patch).ok()?;
        self.doc = Some(after);
        Some(())
    }
}

fn document_patch(before: &DynamicNode, after: &DynamicNode) -> Value {
    let old = before
        .content()
        .map_or(&[][..], |fragment| fragment.children());
    let new = after
        .content()
        .map_or(&[][..], |fragment| fragment.children());
    let prefix = old
        .iter()
        .zip(new)
        .take_while(|(left, right)| left == right)
        .count();
    let suffix = old[prefix..]
        .iter()
        .rev()
        .zip(new[prefix..].iter().rev())
        .take_while(|(left, right)| left == right)
        .count();

    let mut patch = vec![
        json!(prefix),
        json!(old.len() - suffix),
        json!(&new[prefix..new.len() - suffix]),
    ];
    if !<DynamicNode as Node<Dyn>>::same_markup(before, after) {
        let root = after.to_json(false);
        patch.push(json!([root["attrs"], root["marks"]]));
    }
    Value::Array(patch)
}

thread_local! {
    static ENGINE: RefCell<Engine> = RefCell::new(Engine::default());
}

#[unsafe(no_mangle)]
extern "C" fn prepare(length: usize) -> *mut u8 {
    ENGINE.with_borrow_mut(|engine| {
        engine.input.resize(length, 0);
        engine.input.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
extern "C" fn apply_step() -> i32 {
    ENGINE.with_borrow_mut(|engine| engine.apply().map_or(-1, |()| engine.output.len() as i32))
}

#[unsafe(no_mangle)]
extern "C" fn result() -> *const u8 {
    ENGINE.with_borrow(|engine| engine.output.as_ptr())
}

#[unsafe(no_mangle)]
extern "C" fn reset() {
    ENGINE.with_borrow_mut(|engine| *engine = Engine::default());
    inline::reset();
    layout::reset();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_changed_children_and_keeps_the_document_between_steps() {
        let schema = json!({"nodes": {
            "doc": {"content": "paragraph+"},
            "paragraph": {"content": "text*"},
            "text": {}
        }});
        let mut engine = Engine {
            input: serde_json::to_vec(&json!({
                "schema": schema.to_string(),
                "doc": {"type":"doc", "content":[
                    {"type":"paragraph", "content":[{"type":"text", "text":"One"}]},
                    {"type":"paragraph", "content":[{"type":"text", "text":"Two"}]}
                ]},
                "step": {"stepType":"replace", "from":6, "to":7,
                    "slice":{"content":[{"type":"text", "text":"N"}]}}
            }))
            .unwrap(),
            ..Engine::default()
        };
        assert!(engine.apply().is_some());
        let patch: Value = serde_json::from_slice(&engine.output).unwrap();
        assert_eq!(
            patch,
            json!([1, 2, [{"type":"paragraph", "content":[{"type":"text", "text":"Nwo"}]}]])
        );

        engine.input = br#"{"step":{"stepType":"replace","from":6,"to":7}}"#.to_vec();
        assert!(engine.apply().is_some());
        let patch: Value = serde_json::from_slice(&engine.output).unwrap();
        assert_eq!(patch[2][0]["content"][0]["text"], "wo");

        engine.input = br#"{"step":{"stepType":"replace","from":500,"to":500}}"#.to_vec();
        assert!(engine.apply().is_none());
        assert_eq!(
            engine.doc.as_ref().unwrap().to_json(false)["content"][1]["content"][0]["text"],
            "wo"
        );
    }
}
