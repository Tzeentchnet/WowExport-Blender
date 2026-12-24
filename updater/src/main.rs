/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>, Tzeentchnet
	License: MIT
*/

// Started by the app (see src/js/updater.js) with its PID once an update has been downloaded to
// the .update directory. Waits for the app to close, installs the files and starts it again.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::{env, fs, io, thread};

/// Defines the maximum amount of retries to update a file.
const MAX_LOCK_TRIES: u32 = 30;

// path of the application within the install directory, must match build.json
#[cfg(windows)]
const BINARY: &str = "WowExport-Blender.exe";
#[cfg(target_os = "macos")]
const BINARY: &str = "WowExport-Blender.app/Contents/MacOS/WowExport-Blender";
#[cfg(not(any(windows, target_os = "macos")))]
const BINARY: &str = "WowExport-Blender";

struct Log(Vec<String>);

impl Log {
	fn write(&mut self, message: String) {
		use io::Write;

		let time = since_epoch().as_secs() % 86400;
		let line = format!("[{:02}:{:02}:{:02}] {}", time / 3600, time / 60 % 60, time % 60, message);

		// there is usually no console to write to, which println! would panic on.
		let _ = writeln!(io::stdout(), "{line}");
		self.0.push(line);
	}
}

fn since_epoch() -> Duration {
	SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default()
}

#[cfg(windows)]
fn wait_for_process(pid: u32) {
	use std::ffi::c_void;

	#[link(name = "kernel32")]
	extern "system" {
		fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
		fn WaitForSingleObject(handle: *mut c_void, timeout: u32) -> u32;
		fn CloseHandle(handle: *mut c_void) -> i32;
	}

	const SYNCHRONIZE: u32 = 0x0010_0000;
	const INFINITE: u32 = u32::MAX;

	// SAFETY: the handle is only used if it is valid, and closed once.
	unsafe {
		let handle = OpenProcess(SYNCHRONIZE, 0, pid);
		if !handle.is_null() {
			WaitForSingleObject(handle, INFINITE);
			CloseHandle(handle);
		}
	}
}

#[cfg(unix)]
fn wait_for_process(pid: u32) {
	extern "C" {
		fn kill(pid: i32, signal: i32) -> i32;
	}

	// zero and negative values refer to groups of processes.
	let Some(pid) = i32::try_from(pid).ok().filter(|pid| *pid > 0) else { return };

	// Sending 0 as a signal does not kill the process, allowing for existence checking.
	// See: http://man7.org/linux/man-pages/man2/kill.2.html
	// SAFETY: has no effect on this process.
	while unsafe { kill(pid, 0) } == 0 {
		thread::sleep(Duration::from_millis(500));
	}
}

/// Command which terminates everything that remains of the app.
#[cfg(windows)]
fn terminate_command(_install_dir: &Path) -> Command {
	use std::os::windows::process::CommandExt;
	const CREATE_NO_WINDOW: u32 = 0x0800_0000;

	let mut command = Command::new("taskkill");
	command.args(["/f", "/im", BINARY]).creation_flags(CREATE_NO_WINDOW);
	command
}

#[cfg(unix)]
fn terminate_command(install_dir: &Path) -> Command {
	// match the full path of the app, as the install directory (and so the updater) can contain its name.
	let app = install_dir.join(BINARY.split('/').next().unwrap_or(BINARY));
	let mut pattern = String::new();
	for char in app.to_string_lossy().chars() {
		if ".*+?^${}()|[]\\".contains(char) {
			pattern.push('\\');
		}
		pattern.push(char);
	}

	let mut command = Command::new("pkill");
	command.arg("-f").arg(pattern);
	command
}

#[cfg(windows)]
fn detach(command: &mut Command) {
	use std::os::windows::process::CommandExt;
	const DETACHED_PROCESS: u32 = 0x0000_0008;
	const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
	command.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
}

#[cfg(unix)]
fn detach(command: &mut Command) {
	use std::os::unix::process::CommandExt;
	command.process_group(0);
}

fn collect_files(dir: &Path, out: &mut Vec<PathBuf>) -> io::Result<()> {
	for entry in fs::read_dir(dir)? {
		let entry = entry?;
		if entry.file_type()?.is_dir() {
			collect_files(&entry.path(), out)?;
		} else {
			out.push(entry.path());
		}
	}

	Ok(())
}

/// If this error is expected to go away once a program stops using the file.
fn is_locked(error: &io::Error) -> bool {
	const ERROR_SHARING_VIOLATION: i32 = 32;
	const ERROR_LOCK_VIOLATION: i32 = 33;

	error.kind() == io::ErrorKind::PermissionDenied
		|| (cfg!(windows) && matches!(error.raw_os_error(), Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION)))
}

fn install_file(file: &Path, target: &Path) -> io::Result<()> {
	if let Some(parent) = target.parent() {
		fs::create_dir_all(parent)?;
	}

	// both are in the install directory, so the file can be replaced without ever being incomplete.
	let mut tries = 0;
	loop {
		match fs::rename(file, target) {
			Err(error) if is_locked(&error) && tries < MAX_LOCK_TRIES => {
				tries += 1;
				thread::sleep(Duration::from_secs(1));
			}
			result => return result,
		}
	}
}

fn update(log: &mut Log, install_dir: &Path) -> io::Result<()> {
	let update_dir = install_dir.join(".update");
	log.write(format!("Install directory: {}", install_dir.display()));
	log.write(format!("Update directory: {}", update_dir.display()));

	if !update_dir.exists() {
		log.write("WARN: Update directory does not exist. No update to apply.".into());
		return Ok(());
	}

	let previous_files = common::get_previous_files(install_dir);
	let mut files = Vec::new();
	let mut failed = false;
	collect_files(&update_dir, &mut files)?;

	for file in files {
		let target = install_dir.join(file.strip_prefix(&update_dir).unwrap_or(&file));
		log.write(format!("Applying update file {}", target.display()));

		if let Err(error) = install_file(&file, &target) {
			log.write(format!("WARN: Failed to write update file due to system error: {error}"));
			failed = true;
		}
	}

	if let Some(current_files) = common::read_file_list(install_dir) {
		// what remains of the previous version may still be needed if the update is not complete.
		if !failed {
			for file in common::remove_unused_files(install_dir, &previous_files, &current_files) {
				log.write(format!("Removed unused file {}", file.display()));
			}
		}

		if cfg!(windows) {
			log.write("Compressing files...".into());
			common::compress_files(install_dir, &current_files);
		}
	}

	log.write("Removing update files...".into());
	fs::remove_dir_all(&update_dir)
}

fn main() {
	let mut log = Log(Vec::new());
	log.write("Updater has started (times are in UTC).".into());

	let install_dir = match env::current_exe() {
		Ok(path) => path.parent().map(Path::to_path_buf).unwrap_or_default(),
		Err(error) => {
			eprintln!("Unable to find the install directory: {error}");
			return;
		}
	};

	// Ensure we were given a valid PID by whatever spawned us.
	match env::args().nth(1).and_then(|pid| pid.parse().ok()) {
		Some(pid) => {
			log.write(format!("Waiting for parent process {pid} to terminate..."));
			wait_for_process(pid);
			log.write(format!("Parent process {pid} has terminated."));
		}
		None => log.write("WARN: No parent PID was given to the updater.".into()),
	}

	// We can never be 100% sure that the entire process tree terminated.
	// To that end, send an OS specific termination command.
	let mut command = terminate_command(&install_dir);
	log.write(format!("Sending auxiliary termination command {command:?}"));
	if let Err(error) = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status() {
		log.write(format!("WARN: Failed to send termination command: {error}"));
	}

	if let Err(error) = update(&mut log, &install_dir) {
		log.write(format!("WARN: {error}"));
	}

	log.write(format!("Re-launching main process {BINARY}"));
	let mut app = Command::new(install_dir.join(BINARY));
	app.current_dir(&install_dir).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
	detach(&mut app);

	match app.spawn() {
		Ok(_) => log.write("WowExport-Blender has been updated, have fun!".into()),
		Err(error) => log.write(format!("WARN: Failed to launch WowExport-Blender: {error}")),
	}

	let log_dir = install_dir.join("logs");
	let _ = fs::create_dir_all(&log_dir);
	let _ = fs::write(log_dir.join(format!("{}-update.log", since_epoch().as_millis())), log.0.join("\n"));
}
