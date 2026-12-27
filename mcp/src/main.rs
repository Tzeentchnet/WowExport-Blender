/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
*/

// MCP server which lets AI assistants use the app. Assistants start this program themselves, and
// exchange lines of JSON with it using its standard input and output.
//
// Everything is done by the app, but the app is only started once a tool is used. Assistants start
// this program and ask for its tools every time they are opened, whether they need them or not.
//
// This supports the current version of the protocol, where each request has everything that is needed
// to answer it, and the versions before that, which begin with a handshake:
// https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning

mod app;

use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use std::{process, thread};

const VERSION: &str = "2026-07-28";

/// Versions which begin with a handshake, newest first.
const PREVIOUS_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const PARSE_ERROR: i32 = -32700;
const INVALID_REQUEST: i32 = -32600;
const METHOD_NOT_FOUND: i32 = -32601;
const INVALID_PARAMS: i32 = -32602;
const UNSUPPORTED_VERSION: i32 = -32022;

const VERSION_KEY: &str = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_KEY: &str = "io.modelcontextprotocol/clientCapabilities";
const SERVER_KEY: &str = "io.modelcontextprotocol/serverInfo";
const SUBSCRIPTION_KEY: &str = "io.modelcontextprotocol/subscriptionId";

/// Tools and instructions for assistants. This is created from the API of the app, by
/// `npm run update-mcp`.
const DESCRIPTION: &str = include_str!("../server.json");

/// How long assistants can use the list of tools for, which only changes with updates.
const CACHE_TIME_MS: u32 = 60 * 60 * 1000;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(500);

struct RpcError {
	code: i32,
	message: String,
	data: Option<Value>,
}

impl RpcError {
	fn new(code: i32, message: impl Into<String>) -> Self {
		Self { code, message: message.into(), data: None }
	}
}

struct Server {
	instructions: String,
	tools: Value,

	/// Calls which are running, by the ID of the request. The value is what the app knows them as.
	calls: Mutex<HashMap<String, String>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
	mutex.lock().unwrap_or_else(|error| error.into_inner())
}

fn send(message: &Value) {
	let mut output = io::stdout().lock();

	// this is only possible if the assistant is not there any more.
	if writeln!(output, "{message}").and_then(|()| output.flush()).is_err() {
		process::exit(0);
	}
}

fn send_error(id: Option<&Value>, error: RpcError) {
	let mut content = json!({ "code": error.code, "message": error.message });
	if let Some(data) = error.data {
		content["data"] = data;
	}

	let mut message = json!({ "jsonrpc": "2.0" });
	if let Some(id) = id {
		message["id"] = id.clone();
	}

	message["error"] = content;
	send(&message);
}

fn get_server_info() -> Value {
	json!({ "name": "wowexport-blender", "title": "WowExport-Blender", "version": option_env!("APP_VERSION").unwrap_or("0.0.0") })
}

/// Send the result of a request. Previous versions of the protocol do not have further details.
fn send_result(id: &Value, mut result: Value, is_current: bool) {
	if is_current {
		result["resultType"] = "complete".into();
		result["_meta"] = json!({ SERVER_KEY: get_server_info() });
	}

	send(&json!({ "jsonrpc": "2.0", "id": id, "result": result }));
}

/// Check which version of the protocol a request is for, returns if it is the current one.
fn check_version(params: &Value) -> Result<bool, RpcError> {
	let Some(version) = params["_meta"].get(VERSION_KEY) else { return Ok(false) };

	if version != VERSION {
		let data = json!({ "supported": [VERSION], "requested": version });
		return Err(RpcError { data: Some(data), ..RpcError::new(UNSUPPORTED_VERSION, "Unsupported protocol version") });
	}

	if !params["_meta"][CAPABILITIES_KEY].is_object() {
		return Err(RpcError::new(INVALID_PARAMS, format!("_meta has no {CAPABILITIES_KEY}")));
	}

	Ok(true)
}

/// Get the version to use for an assistant which asks for one of those with a handshake.
fn get_previous_version(params: &Value) -> &'static str {
	PREVIOUS_VERSIONS.into_iter().find(|version| params["protocolVersion"] == *version).unwrap_or(PREVIOUS_VERSIONS[0])
}

/// Get the content of a result for assistants. Pictures are for looking at, so they are not part of
/// the text.
fn get_content(mut result: Value) -> Value {
	let image = result.as_object_mut().and_then(|result| result.remove("image"));
	let mut content = vec![json!({ "type": "text", "text": result.to_string() })];

	if let Some(image) = image {
		content.push(json!({ "type": "image", "data": image["data"], "mimeType": image["type"] }));
	}

	Value::Array(content)
}

impl Server {
	fn new() -> Self {
		let mut description: Value = serde_json::from_str(DESCRIPTION).expect("server.json is valid");
		Self {
			instructions: description["instructions"].as_str().unwrap_or_default().into(),
			tools: description["tools"].take(),
			calls: Mutex::default(),
		}
	}

	fn receive(self: &Arc<Self>, line: &[u8]) {
		let mut message = match serde_json::from_slice(line) {
			Ok(Value::Object(message)) => message,
			Ok(_) => return send_error(None, RpcError::new(INVALID_REQUEST, "Requests have to be objects")),
			Err(error) => return send_error(None, RpcError::new(PARSE_ERROR, error.to_string())),
		};

		let params = message.remove("params").unwrap_or_default();
		let id = message.get("id");
		let Some(method) = message.get("method").and_then(Value::as_str) else {
			// responses have no method, but there is nothing which this asks for.
			let is_response = message.contains_key("result") || message.contains_key("error");
			return if !is_response { send_error(None, RpcError::new(INVALID_REQUEST, "The request has no method")) };
		};

		match id {
			None => self.notify(method, &params),
			Some(id @ (Value::String(_) | Value::Number(_))) => {
				if let Err(error) = self.request(id, method, params) {
					send_error(Some(id), error);
				}
			}
			Some(_) => send_error(None, RpcError::new(INVALID_REQUEST, "The ID has to be text or a number")),
		}
	}

	fn notify(&self, method: &str, params: &Value) {
		if method != "notifications/cancelled" {
			return;
		}

		let call = lock(&self.calls).remove(&params["requestId"].to_string());
		if let Some(call) = call {
			thread::spawn(move || app::cancel(&call));
		}
	}

	fn request(self: &Arc<Self>, id: &Value, method: &str, params: Value) -> Result<(), RpcError> {
		let is_current = check_version(&params)?;
		let capabilities = json!({ "tools": {} });

		let result = match method {
			"initialize" if !is_current => json!({
				"protocolVersion": get_previous_version(&params),
				"capabilities": capabilities,
				"serverInfo": get_server_info(),
				"instructions": self.instructions
			}),

			"ping" if !is_current => json!({}),

			"server/discover" if is_current => json!({
				"supportedVersions": [VERSION],
				"capabilities": capabilities,
				"instructions": self.instructions,
				"ttlMs": CACHE_TIME_MS,
				"cacheScope": "public"
			}),

			"server/discover" => return Err(RpcError::new(INVALID_PARAMS, format!("_meta has no {VERSION_KEY}"))),

			"tools/list" if is_current => json!({ "tools": self.tools, "ttlMs": CACHE_TIME_MS, "cacheScope": "public" }),
			"tools/list" => json!({ "tools": self.tools }),
			"tools/call" => return self.call_tool(id, params, is_current),

			"subscriptions/listen" if is_current => {
				// nothing here changes while this is running, so there is nothing to subscribe to.
				send(&json!({
					"jsonrpc": "2.0",
					"method": "notifications/subscriptions/acknowledged",
					"params": { "_meta": { SUBSCRIPTION_KEY: id }, "notifications": {} }
				}));
				return Ok(());
			}

			_ => return Err(RpcError::new(METHOD_NOT_FOUND, format!("Method not found: {method}"))),
		};

		send_result(id, result, is_current);
		Ok(())
	}

	/// Use a tool, without having other requests wait for it.
	fn call_tool(self: &Arc<Self>, id: &Value, mut params: Value, is_current: bool) -> Result<(), RpcError> {
		let name = params["name"].as_str().unwrap_or_default().to_string();
		if !self.tools.as_array().is_some_and(|tools| tools.iter().any(|tool| tool["name"] == name)) {
			return Err(RpcError::new(INVALID_PARAMS, format!("Unknown tool: {name}")));
		}

		let arguments = match params["arguments"].take() {
			Value::Null => Value::Object(Map::new()),
			arguments => arguments,
		};

		let id = id.clone();
		let key = id.to_string();
		let progress_token = params["_meta"]["progressToken"].take();
		let server = Arc::clone(self);

		// there can be several of these programs, which have requests with the same ID.
		let call = format!("{}-{key}", process::id());
		lock(&self.calls).insert(key.clone(), call.clone());

		thread::spawn(move || {
			let is_active = || lock(&server.calls).get(&key) == Some(&call);
			let progress = Mutex::new((0, None::<Instant>));

			let on_progress = |message: &str| {
				let (count, last_time) = &mut *lock(&progress);
				if progress_token.is_null() || last_time.is_some_and(|time| time.elapsed() < PROGRESS_INTERVAL) || !is_active() {
					return;
				}

				// it is not known how much there is left to do, but this has to increase.
				*count += 1;
				*last_time = Some(Instant::now());
				send(&json!({
					"jsonrpc": "2.0",
					"method": "notifications/progress",
					"params": { "progressToken": progress_token, "progress": *count, "message": message }
				}));
			};

			let result = app::call(&name, &arguments, &call, &is_active, &on_progress);

			// requests which were cancelled must not be answered.
			if lock(&server.calls).remove(&key).is_none() {
				return;
			}

			let is_error = result.is_err();
			let content = get_content(result.unwrap_or_else(|error| error));
			send_result(&id, json!({ "content": content, "isError": is_error }), is_current);
		});

		Ok(())
	}
}

fn main() {
	common::remove_replaced_files(&app::get_install_dir());

	let server = Arc::new(Server::new());
	for line in io::stdin().lock().split(b'\n') {
		let Ok(line) = line else { break };
		if !line.trim_ascii().is_empty() {
			server.receive(&line);
		}
	}

	// the assistant has been closed. This also cancels whatever the app is still doing for it.
	process::exit(0);
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn pictures_are_not_part_of_the_text() {
		let result = json!({ "failed": 0, "image": { "type": "image/jpeg", "data": "AAAA" } });
		assert_eq!(
			get_content(result),
			json!([{ "type": "text", "text": r#"{"failed":0}"# }, { "type": "image", "data": "AAAA", "mimeType": "image/jpeg" }])
		);

		for (result, text) in [(json!({ "a": 1 }), r#"{"a":1}"#), (json!([1]), "[1]"), (Value::Null, "null")] {
			assert_eq!(get_content(result), json!([{ "type": "text", "text": text }]));
		}
	}
}
