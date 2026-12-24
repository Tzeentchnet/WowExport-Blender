/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
*/

// Talks to the server the way assistants do. The app is not part of these tests, as there is none
// in the directory that this is compiled to, see tests/mcp.test.js for those.

use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

struct Client {
	process: Child,
	input: Option<ChildStdin>,
	output: BufReader<ChildStdout>,
}

impl Client {
	fn new() -> Self {
		let mut process = Command::new(env!("CARGO_BIN_EXE_mcp")).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
		Self { input: process.stdin.take(), output: BufReader::new(process.stdout.take().unwrap()), process }
	}

	fn write(&mut self, line: &str) {
		writeln!(self.input.as_ref().unwrap(), "{line}").unwrap();
	}

	fn read(&mut self) -> Value {
		let mut line = String::new();
		self.output.read_line(&mut line).unwrap();
		let message: Value = serde_json::from_str(&line).unwrap();
		assert_eq!(message["jsonrpc"], "2.0");
		message
	}

	fn request(&mut self, method: &str, params: Value) -> Value {
		self.write(&json!({ "jsonrpc": "2.0", "id": method, "method": method, "params": params }).to_string());
		let response = self.read();
		assert_eq!(response["id"], method);
		response
	}

	/// Send a request for the current version of the protocol.
	fn request_current(&mut self, method: &str, mut params: Value) -> Value {
		params["_meta"] = json!({
			"io.modelcontextprotocol/protocolVersion": "2026-07-28",
			"io.modelcontextprotocol/clientCapabilities": {}
		});
		self.request(method, params)
	}
}

impl Drop for Client {
	fn drop(&mut self) {
		let _ = self.process.kill();
	}
}

#[test]
fn current_version_needs_no_handshake() {
	let mut client = Client::new();

	let result = client.request_current("tools/list", json!({}))["result"].take();
	assert_eq!(result["resultType"], "complete");
	assert_eq!(result["cacheScope"], "public");
	assert!(result["ttlMs"].is_u64());
	assert_eq!(result["_meta"]["io.modelcontextprotocol/serverInfo"]["name"], "wowexport-blender");
	assert!(result["tools"].as_array().unwrap().iter().any(|tool| tool["name"] == "export_models"));

	let result = client.request_current("server/discover", json!({}))["result"].take();
	assert_eq!(result["supportedVersions"], json!(["2026-07-28"]));
	assert_eq!(result["capabilities"], json!({ "tools": {} }));
	assert!(result["instructions"].as_str().unwrap().contains("open_game"));

	// these are only part of previous versions.
	for method in ["initialize", "ping"] {
		assert_eq!(client.request_current(method, json!({}))["error"]["code"], -32601);
	}
}

#[test]
fn requests_for_other_versions_are_refused() {
	let mut client = Client::new();

	let meta = json!({ "io.modelcontextprotocol/protocolVersion": "2030-01-01", "io.modelcontextprotocol/clientCapabilities": {} });
	let error = client.request("tools/list", json!({ "_meta": meta }))["error"].take();
	assert_eq!(error["code"], -32022);
	assert_eq!(error["data"], json!({ "supported": ["2026-07-28"], "requested": "2030-01-01" }));

	let meta = json!({ "io.modelcontextprotocol/protocolVersion": "2026-07-28" });
	assert_eq!(client.request("tools/list", json!({ "_meta": meta }))["error"]["code"], -32602);
	assert_eq!(client.request("server/discover", json!({}))["error"]["code"], -32602);
}

#[test]
fn previous_versions_have_a_handshake() {
	for (requested, expected) in [("2025-06-18", "2025-06-18"), ("2024-11-05", "2024-11-05"), ("2020-01-01", "2025-11-25")] {
		let mut client = Client::new();
		let result = client.request("initialize", json!({ "protocolVersion": requested, "capabilities": {} }))["result"].take();
		assert_eq!(result["protocolVersion"], expected);
		assert_eq!(result["serverInfo"]["name"], "wowexport-blender");
		assert!(result.get("resultType").is_none());

		client.write(r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#);
		assert_eq!(client.request("ping", json!({}))["result"], json!({}));

		let result = client.request("tools/list", json!({}))["result"].take();
		assert_eq!(result.as_object().unwrap().len(), 1);
		assert!(!result["tools"].as_array().unwrap().is_empty());
	}
}

#[test]
fn subscriptions_are_accepted_without_any_events() {
	let mut client = Client::new();
	let meta = json!({ "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} });
	let params = json!({ "_meta": meta, "notifications": { "toolsListChanged": true } });
	client.write(&json!({ "jsonrpc": "2.0", "id": 7, "method": "subscriptions/listen", "params": params }).to_string());

	let message = client.read();
	assert_eq!(message["method"], "notifications/subscriptions/acknowledged");
	assert_eq!(message["params"], json!({ "_meta": { "io.modelcontextprotocol/subscriptionId": 7 }, "notifications": {} }));
}

#[test]
fn invalid_messages_do_not_stop_the_server() {
	let mut client = Client::new();
	for (line, code) in [("{", -32700), ("\u{1}", -32700), ("[]", -32600), ("{}", -32600), (r#"{"id":null,"method":"ping"}"#, -32600)] {
		client.write(line);
		let message = client.read();
		assert_eq!(message["error"]["code"], code, "{line}");
		assert!(message.get("id").is_none());
	}

	// nothing of this is answered.
	client.write("");
	client.write(r#"{"jsonrpc":"2.0","id":1,"result":{}}"#);
	client.write(r#"{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}"#);
	client.write(r#"{"jsonrpc":"2.0","method":"unknown"}"#);

	assert_eq!(client.request("resources/list", json!({}))["error"]["code"], -32601);
	assert_eq!(client.request("tools/call", json!({ "name": "unknown" }))["error"]["code"], -32602);
	assert_eq!(client.request("tools/call", json!([]))["error"]["code"], -32602);
}

#[test]
fn tools_explain_that_the_app_is_missing() {
	let mut client = Client::new();
	let result = client.request_current("tools/call", json!({ "name": "get_status", "arguments": {} }))["result"].take();
	assert_eq!(result["isError"], true);

	let error: Value = serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
	assert_eq!(error["code"], "FAILED");
	assert!(error["message"].as_str().unwrap().contains("could not be started"));
}

#[test]
fn ends_along_with_the_assistant() {
	let mut client = Client::new();
	client.request("ping", json!({}));

	client.input = None;
	assert!(client.process.wait().unwrap().success());
}
