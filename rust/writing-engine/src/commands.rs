use crate::document_patch;
use prosemirror::{
    binding::model::BNode,
    dynamic::{DynamicSchema, types::Dyn},
    model::{Fragment, Node, NodeType, Slice},
    transform::{
        ReplaceStep, Span, Step, Transform,
        structure::{NodeRange, Wrapper},
    },
};
use serde_json::{Value, json};

fn number(value: &Value) -> Option<usize> {
    value.as_u64()?.try_into().ok()
}

fn split(
    transform: &mut Transform<Dyn>,
    schema: &DynamicSchema,
    pos: usize,
    depth: usize,
    types: &[Value],
) -> Option<()> {
    let resolved = transform.doc.resolve(pos).ok()?;
    let first = resolved.depth.checked_sub(depth)?;
    let mut before = Fragment::new();
    let mut after = Fragment::new();
    for index in (0..depth).rev() {
        let level = first + index + 1;
        let original = resolved.node(level);
        before = Fragment::from(vec![original.copy(|_| before)]);
        let next = types
            .get(index)
            .and_then(|spec| spec["type"].as_str().map(|name| (name, &spec["attrs"])));
        let node = match next {
            Some((name, attrs)) => {
                schema
                    .node_type(name)?
                    .create(attrs.clone(), Some(&after), None)
            }
            None => original.copy(|_| after),
        };
        after = Fragment::from(vec![node]);
    }
    transform
        .step(Step::Replace(ReplaceStep {
            span: Span { from: pos, to: pos },
            slice: Slice::new(before.append(after), depth, depth),
            structure: true,
        }))
        .ok()?;
    Some(())
}

pub(super) fn plan(before: &BNode, request: &Value) -> Option<Value> {
    let schema = &before.schema;
    schema.with_types(|| {
        let mut transform = Transform::new(before.inner.clone());
        let from = number(&request["from"])?;
        let to = number(&request["to"]).unwrap_or(from);
        let args = &request["args"];
        match request["name"].as_str()? {
            "split" => {
                let types = args["types"]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                split(&mut transform, schema, from, number(&args["depth"])?, types)?;
            }
            "join" => {
                transform.join(from, Some(number(&args["depth"])?));
            }
            "replace" | "replaceRange" => {
                let slice: Slice<Dyn> = if args.is_null() {
                    Slice::default()
                } else {
                    serde_json::from_value(args.clone()).ok()?
                };
                if request["name"] == "replace" {
                    transform.replace(from, Some(to), Some(slice));
                } else {
                    transform.replace_range(from, to, slice);
                }
            }
            "replaceRangeWith" => {
                transform.replace_range_with(from, to, schema.node_from_json(args).ok()?);
            }
            "deleteRange" => {
                transform.delete_range(from, to);
            }
            "addMark" => {
                transform.add_mark(from, to, schema.mark_from_json(args).ok()?);
            }
            "removeMark" => {
                use prosemirror::transform::MarkOrType;
                let mark = if let Some(name) = args.as_str() {
                    Some(MarkOrType::MarkType(schema.mark_type(name)?))
                } else if args.is_null() {
                    None
                } else {
                    Some(MarkOrType::Mark(schema.mark_from_json(args).ok()?))
                };
                transform.remove_mark(from, to, mark);
            }
            "setBlockType" => {
                transform.set_block_type(
                    from,
                    to,
                    schema.node_type(args["type"].as_str()?)?,
                    Some(args["attrs"].clone()),
                );
            }
            "setNodeMarkup" => {
                let node_type = args["type"]
                    .as_str()
                    .and_then(|name| schema.node_type(name));
                let marks = if args["marks"].is_null() {
                    None
                } else {
                    Some(serde_json::from_value(args["marks"].clone()).ok()?)
                };
                transform.set_node_markup(from, node_type, Some(args["attrs"].clone()), marks);
            }
            "lift" | "wrap" => {
                let range = NodeRange::new(
                    before.inner.resolve(from).ok()?,
                    before.inner.resolve(to).ok()?,
                    number(&args["depth"])?,
                );
                if request["name"] == "lift" {
                    transform.lift(&range, number(&args["target"])?);
                } else {
                    let wrappers: Vec<_> = args["wrappers"]
                        .as_array()?
                        .iter()
                        .map(|item| {
                            Some(Wrapper {
                                node_type: schema.node_type(item["type"].as_str()?)?,
                                attrs: item["attrs"].clone(),
                            })
                        })
                        .collect::<Option<_>>()?;
                    transform.wrap(&range, &wrappers);
                }
            }
            _ => return None,
        }
        let after_each = transform
            .docs
            .iter()
            .skip(1)
            .chain(std::iter::once(&transform.doc));
        let patches: Vec<_> = transform
            .steps
            .iter()
            .zip(transform.docs.iter().zip(after_each))
            .map(|(step, (old, new))| json!([step, document_patch(old, new)]))
            .collect();
        Some(Value::Array(patches))
    })
}
