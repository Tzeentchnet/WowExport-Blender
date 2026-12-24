/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
*/

// Uses the API of the app, which is started if it is not open yet. See src/js/api/server.js for
// the messages, which are lines of JSON.

use serde_json::{json, Value};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use std::{env, fs, thread};

const APP_NAME: &str = "WowExport-Blender";

/// How long the app can take to start, which includes the first start after turning on the computer.
const START_TIMEOUT: Duration = Duration::from_secs(60);

/// Only one call at a time starts the app, the others wait for it.
static STARTING: Mutex<()> = Mutex::new(());

trait Connection: Read + Write {}
impl<T: Read + Write> Connection for T {}

/// The directory that the app is installed in, along with this program.
pub fn get_install_dir() -> PathBuf {
	env::current_exe().ok().and_then(|path| path.parent().map(Path::to_path_buf)).unwrap_or_default()
}

/// Get the path of a directory the way that Node.js has it.
fn get_real_path(directory: &Path) -> String {
	let path = fs::canonicalize(directory).unwrap_or_else(|_| directory.to_path_buf()).to_string_lossy().into_owned();

	if !cfg!(windows) {
		path
	} else if let Some(share) = path.strip_prefix(r"\\?\UNC\") {
		format!(r"\\{share}")
	} else {
		path.strip_prefix(r"\\?\").unwrap_or(&path).to_string()
	}
}

/// 64-bit FNV-1a
fn get_hash(text: &str) -> u64 {
	text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3))
}

/// Get the address of the app in a directory, must match get_address() of src/js/api/server.js
fn get_address(directory: &Path) -> PathBuf {
	let hash = get_hash(&get_real_path(directory));

	if cfg!(windows) {
		format!(r"\\.\pipe\wowexport-blender-{hash:016x}").into()
	} else {
		// this is one of the few variables that programs are always started with.
		PathBuf::from(env::var_os("HOME").unwrap_or_default()).join(format!(".wowexport-blender/{hash:016x}.sock"))
	}
}

#[cfg(windows)]
fn open(address: &Path) -> io::Result<Box<dyn Connection>> {
	const ERROR_PIPE_BUSY: i32 = 231;

	let mut tries = 0;
	loop {
		match fs::OpenOptions::new().read(true).write(true).open(address) {
			Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY) && tries < 40 => {
				tries += 1;
				thread::sleep(Duration::from_millis(50));
			}
			result => return Ok(Box::new(result?)),
		}
	}
}

#[cfg(unix)]
fn open(address: &Path) -> io::Result<Box<dyn Connection>> {
	Ok(Box::new(std::os::unix::net::UnixStream::connect(address)?))
}

/// Start the app without bringing it to the front. An update would take longer than assistants
/// are willing to wait, so these are left for when the user starts it.
fn start(install_dir: &Path) -> io::Result<()> {
	const ARGS: [&str; 2] = ["--disable-auto-update", "--minimized"];

	let binary = install_dir.join(common::BINARY);
	if !binary.exists() {
		return Err(io::Error::new(io::ErrorKind::NotFound, format!("{} does not exist", binary.display())));
	}

	let mut command;
	if cfg!(target_os = "macos") {
		// this gives it the environment of the user, which assistants only pass on in part.
		command = Command::new("open");
		command.arg("-g").arg("-a").arg(install_dir.join(format!("{APP_NAME}.app"))).arg("--args");
	} else {
		command = Command::new(binary);
	}

	command.args(ARGS).current_dir(install_dir).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
	common::spawn_detached(&mut command).map(|_| ())
}

fn create_error(message: String) -> Value {
	json!({ "code": "FAILED", "message": message })
}

fn connect(on_progress: &dyn Fn(&str)) -> Result<Box<dyn Connection>, Value> {
	let install_dir = get_install_dir();
	let address = get_address(&install_dir);
	if let Ok(connection) = open(&address) {
		return Ok(connection);
	}

	// nothing is protected by this, so it does not matter if another call has failed.
	let _guard = STARTING.lock().unwrap_or_else(|error| error.into_inner());
	if let Ok(connection) = open(&address) {
		return Ok(connection);
	}

	on_progress(&format!("Starting {APP_NAME}"));
	start(&install_dir).map_err(|error| create_error(format!("{APP_NAME} could not be started: {error}")))?;

	let start = Instant::now();
	while start.elapsed() < START_TIMEOUT {
		thread::sleep(Duration::from_millis(200));
		if let Ok(connection) = open(&address) {
			return Ok(connection);
		}
	}

	Err(create_error(format!(
		"{APP_NAME} was started but does not answer. Ask the user to check its window, and to restart it if there is a problem."
	)))
}

/// Describe the progress of a call, which has the number of items for exports.
fn format_progress(progress: &Value) -> String {
	let message = progress["message"].as_str().unwrap_or_default();
	match (progress["current"].as_u64(), progress["total"].as_u64()) {
		(Some(current), Some(total)) => format!("{current} / {total}: {message}"),
		_ => message.to_string(),
	}
}

/// Run an operation of the API.
/// - `id` can be used to cancel it.
/// - `is_active` is false if this was cancelled before the app knows about it.
///
/// Returns the result or an error, which both are as the app describes them.
pub fn call(
	operation: &str,
	params: &Value,
	id: &str,
	is_active: &dyn Fn() -> bool,
	on_progress: &dyn Fn(&str),
) -> Result<Value, Value> {
	let mut connection = connect(on_progress)?;
	let request = json!({ "call": operation, "params": params, "id": id });
	let closed = || create_error(format!("{APP_NAME} was closed before this was done."));

	writeln!(connection, "{request}").map_err(|_| closed())?;
	if !is_active() {
		return Err(create_error("This was cancelled before it started.".into()));
	}

	for line in BufReader::new(connection).lines() {
		let line = line.map_err(|_| closed())?;
		let mut message: Value = serde_json::from_str(&line).map_err(|error| create_error(error.to_string()))?;

		if let Some(progress) = message.get("progress") {
			on_progress(&format_progress(progress));
		} else if let Some(error) = message.get_mut("error") {
			return Err(error.take());
		} else {
			return Ok(message["result"].take());
		}
	}

	Err(closed())
}

/// Cancel a call. This needs another connection, as the other is waiting for a response.
pub fn cancel(id: &str) {
	if let Ok(mut connection) = open(&get_address(&get_install_dir())) {
		let _ = writeln!(connection, "{}", json!({ "cancel": id }));
		let _ = io::copy(&mut connection, &mut io::sink());
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn addresses_match_the_app() {
		// reference values of FNV-1a.
		assert_eq!(get_hash(""), 0xcbf2_9ce4_8422_2325);
		assert_eq!(get_hash("foobar"), 0x8594_4171_f739_67e8);

		let directory = env::temp_dir();
		assert_eq!(get_address(&directory), get_address(&directory.join(".")));
		assert!(!get_real_path(&directory).starts_with(r"\\?\"));
	}

	#[test]
	fn progress_includes_the_number_of_items() {
		assert_eq!(format_progress(&json!({ "message": "Loading" })), "Loading");
		assert_eq!(format_progress(&json!({ "message": "Hogger", "current": 2, "total": 3 })), "2 / 3: Hogger");
	}
}
