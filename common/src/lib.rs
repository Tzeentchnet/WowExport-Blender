/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>, Tzeentchnet
	License: MIT
*/

// Shared by the installer, updater and MCP server.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::process::{Child, Command};
use std::{fs, io};

// path of the application within the install directory, must match build.json
#[cfg(windows)]
pub const BINARY: &str = "WowExport-Blender.exe";
#[cfg(target_os = "macos")]
pub const BINARY: &str = "WowExport-Blender.app/Contents/MacOS/WowExport-Blender";
#[cfg(not(any(windows, target_os = "macos")))]
pub const BINARY: &str = "WowExport-Blender";

/// Path of the MCP server within the install directory, must match build.json
pub const MCP_SERVER: &str = if cfg!(windows) { "mcp.exe" } else { "mcp" };

/// Lists the files of a build, relative to the install directory. Created by build.js
const FILE_LIST: &str = "files.txt";

/// Lists the links of a build and the path that each leads to, separated by a tab. Packages can only
/// have files, so they are not part of them. Created by build.js, but only for builds with links.
#[cfg(unix)]
const LINK_LIST: &str = "links.txt";

/// Files of 0.3.0 which were removed since. It is the only release without a list of its files.
const REMOVED_FILES: &str = include_str!("removed-files.txt");

fn parse_list(list: &str) -> Vec<String> {
	list.lines().filter(|line| !line.is_empty()).map(String::from).collect()
}

/// Get the files of the build in the install directory, or None if it does not have a list of them.
pub fn read_file_list(install_dir: &Path) -> Option<Vec<String>> {
	fs::read_to_string(install_dir.join(FILE_LIST)).ok().map(|list| parse_list(&list))
}

/// Get the files which may need to be removed after installing another build. Needs to be called
/// before that, as it replaces the list.
pub fn get_previous_files(install_dir: &Path) -> Vec<String> {
	read_file_list(install_dir).unwrap_or_else(|| parse_list(REMOVED_FILES))
}

/// If a path can only refer to something in the directory it is relative to.
pub fn is_relative(path: &Path) -> bool {
	path.components().next().is_some() && path.components().all(|part| matches!(part, Component::Normal(_)))
}

/// Remove files of the previous build which are not part of the current one. The install directory can
/// also contain settings and exports, so files that are not from a build are never removed.
pub fn remove_unused_files(install_dir: &Path, previous: &[String], current: &[String]) -> Vec<PathBuf> {
	let mut removed = Vec::new();

	// would remove everything if the list is damaged.
	if current.is_empty() {
		return removed;
	}

	// some systems ignore case, where a renamed file could otherwise be removed.
	let current: HashSet<String> = current.iter().map(|name| name.to_lowercase()).collect();

	for name in previous {
		let relative = Path::new(name);
		if current.contains(&name.to_lowercase()) || !is_relative(relative) {
			continue;
		}

		let file = install_dir.join(relative);
		if fs::remove_file(&file).is_err() {
			continue; // most likely does not exist.
		}

		// fails for the first directory that is not empty.
		for dir in file.ancestors().skip(1).take_while(|dir| *dir != install_dir) {
			if fs::remove_dir(dir).is_err() {
				break;
			}
		}

		removed.push(file);
	}

	removed
}

/// Create the links of the build in the install directory, once all of its files are there. macOS does
/// not accept the signature of the app without them. Up to 0.3.6 there were files in their place.
#[cfg(unix)]
pub fn create_links(install_dir: &Path) -> io::Result<()> {
	let list = match fs::read_to_string(install_dir.join(LINK_LIST)) {
		Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
		result => result?,
	};

	for line in list.lines().filter(|line| !line.is_empty()) {
		let (name, target) = line
			.split_once('\t')
			.filter(|(name, target)| is_relative(Path::new(name)) && is_relative(Path::new(target)))
			.ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, format!("{LINK_LIST} is not valid: {line}")))?;

		let link = install_dir.join(name);
		if fs::read_link(&link).is_ok_and(|current| current == Path::new(target)) {
			continue;
		}

		if let Some(parent) = link.parent() {
			fs::create_dir_all(parent)?;
		}

		// ignore if it doesn't exist
		let _ = fs::remove_file(&link);
		std::os::unix::fs::symlink(target, &link)?;
	}

	Ok(())
}

#[cfg(not(unix))]
pub fn create_links(_install_dir: &Path) -> io::Result<()> {
	Ok(())
}

/// Start a program which keeps running after this one has ended.
#[cfg(windows)]
pub fn spawn_detached(command: &mut Command) -> io::Result<Child> {
	use std::ffi::c_void;
	use std::os::windows::process::CommandExt;

	#[link(name = "kernel32")]
	extern "system" {
		fn GetStdHandle(name: u32) -> *mut c_void;
		fn SetHandleInformation(handle: *mut c_void, mask: u32, flags: u32) -> i32;
	}

	const DETACHED_PROCESS: u32 = 0x0000_0008;
	const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
	const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
	const STD_HANDLES: [u32; 3] = [-10i32 as u32, -11i32 as u32, -12i32 as u32];
	const HANDLE_FLAG_INHERIT: u32 = 1;

	// whoever started this program would otherwise wait for the other one to close these.
	for name in STD_HANDLES {
		// SAFETY: has no effect on handles which are not valid.
		unsafe { SetHandleInformation(GetStdHandle(name), HANDLE_FLAG_INHERIT, 0) };
	}

	// programs can have everything they started closed along with them, but not all allow to avoid this.
	let flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP;
	command.creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB).spawn().or_else(|_| command.creation_flags(flags).spawn())
}

#[cfg(unix)]
pub fn spawn_detached(command: &mut Command) -> io::Result<Child> {
	use std::os::unix::process::CommandExt;
	command.process_group(0).spawn()
}

/// Make way for a new version of the MCP server. Assistants keep it running for as long as they are
/// open, during which Windows does not allow it to be replaced, but it can be renamed.
pub fn replace_mcp_server(install_dir: &Path) -> io::Result<()> {
	let file = install_dir.join(MCP_SERVER);
	if !file.exists() || fs::remove_file(&file).is_ok() {
		return Ok(());
	}

	// there can be several which are still running.
	let target = (1..).map(|index| install_dir.join(format!("{MCP_SERVER}.{index}.old"))).find(|path| !path.exists());
	fs::rename(&file, target.unwrap_or_default())
}

/// Remove what is left from replace_mcp_server(), except for what is still running.
pub fn remove_replaced_files(install_dir: &Path) {
	for entry in fs::read_dir(install_dir).into_iter().flatten().flatten() {
		let name = entry.file_name();
		let name = name.to_string_lossy();
		if name.strip_prefix(MCP_SERVER).is_some_and(|rest| rest.starts_with('.') && rest.ends_with(".old")) {
			let _ = fs::remove_file(entry.path());
		}
	}
}

/// Compress files using a feature of Windows, which has no effect on programs that read them.
/// Files that can't be compressed are left as they are, such as when the drive does not support it.
#[cfg(windows)]
pub fn compress_files(install_dir: &Path, files: &[String]) {
	use std::ffi::c_void;
	use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
	use std::ptr::{null, null_mut};

	#[link(name = "kernel32")]
	extern "system" {
		fn DeviceIoControl(
			handle: *mut c_void,
			code: u32,
			input: *const c_void,
			input_size: u32,
			output: *mut c_void,
			output_size: u32,
			returned: *mut u32,
			overlapped: *mut c_void,
		) -> i32;
	}

	const FSCTL_SET_EXTERNAL_BACKING: u32 = 0x9030C;
	const FSCTL_GET_EXTERNAL_BACKING: u32 = 0x90310;
	const FILE_SHARE_READ: u32 = 1;

	// WOF_EXTERNAL_INFO { version, provider: file } and
	// FILE_PROVIDER_EXTERNAL_INFO_V1 { version, algorithm: LZX, flags }
	const BACKING: [u32; 5] = [1, 2, 1, 1, 0];
	const BACKING_SIZE: u32 = size_of_val(&BACKING) as u32;

	for name in files {
		let path = install_dir.join(name);
		let Ok(file) = fs::OpenOptions::new().read(true).share_mode(FILE_SHARE_READ).open(path) else { continue };

		let handle = file.as_raw_handle();
		let mut current = [0u32; 5];
		let mut returned = 0;

		// SAFETY: the handle is valid until the file is dropped, and the sizes match the arrays.
		unsafe {
			let output = current.as_mut_ptr().cast();
			let is_compressed =
				DeviceIoControl(handle, FSCTL_GET_EXTERNAL_BACKING, null(), 0, output, BACKING_SIZE, &mut returned, null_mut()) != 0;

			if !is_compressed {
				let input = BACKING.as_ptr().cast();
				DeviceIoControl(handle, FSCTL_SET_EXTERNAL_BACKING, input, BACKING_SIZE, null_mut(), 0, &mut returned, null_mut());
			}
		}
	}
}

#[cfg(not(windows))]
pub fn compress_files(_install_dir: &Path, _files: &[String]) {}

#[cfg(test)]
mod tests {
	use super::*;
	use std::io::Read;
	use std::process::Stdio;

	fn list(names: &[&str]) -> Vec<String> {
		names.iter().map(|name| name.to_string()).collect()
	}

	fn create_dir(test: &str, files: &[&str]) -> PathBuf {
		let dir = std::env::temp_dir().join(format!("wowexport-{test}-{}", std::process::id()));
		for name in files {
			let file = dir.join(name);
			fs::create_dir_all(file.parent().unwrap()).unwrap();
			fs::write(file, "text ".repeat(20000)).unwrap();
		}
		dir
	}

	#[test]
	fn removes_only_unused_files() {
		let dir = create_dir("unused", &["app/a.js", "app/old/b.js", "app/Case.js", "app/old/mine.txt", "gone/c/d.js", "config.json"]);
		let outside = dir.with_extension("outside");
		fs::write(&outside, "").unwrap();

		let outside_name = format!("../{}", outside.file_name().unwrap().to_str().unwrap());
		let previous = list(&["app/a.js", "app/old/b.js", "app/Case.js", "gone/c/d.js", "missing.js", &outside_name, outside.to_str().unwrap(), ""]);
		let removed = remove_unused_files(&dir, &previous, &list(&["app/a.js", "app/case.js"]));

		assert_eq!(removed, [dir.join("app/old/b.js"), dir.join("gone/c/d.js")]);
		assert!(!dir.join("gone").exists());
		for name in ["app/a.js", "app/Case.js", "app/old/mine.txt", "config.json"] {
			assert!(dir.join(name).exists(), "{name} was removed");
		}
		assert!(outside.exists());

		fs::remove_file(outside).unwrap();
		fs::remove_dir_all(dir).unwrap();
	}

	#[test]
	fn keeps_everything_without_a_list() {
		let dir = create_dir("empty", &["a.js"]);
		assert!(remove_unused_files(&dir, &list(&["a.js"]), &[]).is_empty());
		assert!(dir.join("a.js").exists());
		fs::remove_dir_all(dir).unwrap();
	}

	#[test]
	fn uses_the_list_of_the_build() {
		let dir = create_dir("list", &["src/a.js"]);
		assert!(get_previous_files(&dir).contains(&"src/images/loading.gif".to_string()));

		fs::write(dir.join(FILE_LIST), "src/a.js\r\nfiles.txt\n").unwrap();
		assert_eq!(get_previous_files(&dir), ["src/a.js", "files.txt"]);
		fs::remove_dir_all(dir).unwrap();
	}

	#[cfg(unix)]
	#[test]
	fn creates_links_in_place_of_files() {
		let dir = create_dir("links", &["app/Versions/2/lib", "app/Current", "app/lib"]);
		create_links(&dir).unwrap(); // does nothing without a list.
		assert!(fs::symlink_metadata(dir.join("app/lib")).unwrap().is_file());

		// one is a file, one leads to the previous version and one does not exist.
		fs::remove_file(dir.join("app/Current")).unwrap();
		std::os::unix::fs::symlink("Versions/1", dir.join("app/Current")).unwrap();
		fs::write(dir.join(LINK_LIST), "app/lib\tCurrent/lib\napp/Current\tVersions/2\nnew/link\tfile\n").unwrap();

		for _ in 0..2 {
			create_links(&dir).unwrap();
			assert_eq!(fs::read_link(dir.join("app/lib")).unwrap(), Path::new("Current/lib"));
			assert_eq!(fs::read_link(dir.join("app/Current")).unwrap(), Path::new("Versions/2"));
			assert_eq!(fs::read_link(dir.join("new/link")).unwrap(), Path::new("file"));
		}

		// what links lead to is left alone.
		assert_eq!(fs::read(dir.join("app/lib")).unwrap(), fs::read(dir.join("app/Versions/2/lib")).unwrap());

		for line in ["../link\tfile", "link\t../file", "link\t/file", "link"] {
			fs::write(dir.join(LINK_LIST), line).unwrap();
			assert!(create_links(&dir).is_err(), "{line} was accepted");
		}

		fs::remove_dir_all(dir).unwrap();
	}

	#[test]
	fn replaces_the_mcp_server_while_it_is_running() {
		// the copies of this program, which are started below, only run until their input is closed.
		const IS_COPY: &str = "WOWEXPORT_TEST_IS_COPY";
		if std::env::var_os(IS_COPY).is_some() {
			io::copy(&mut io::stdin(), &mut io::sink()).unwrap();
			return;
		}

		let dir = create_dir("mcp", &["a.txt"]);
		let file = dir.join(MCP_SERVER);

		// does nothing if there is none yet.
		replace_mcp_server(&dir).unwrap();

		// programs of the system can't be used, as macOS does not let copies of them run.
		let program = std::env::current_exe().unwrap();
		let mut children = Vec::<Child>::new();
		for _ in 0..2 {
			fs::copy(&program, &file).unwrap();
			let mut command = Command::new(&file);
			command.args(["--exact", "tests::replaces_the_mcp_server_while_it_is_running"]).env(IS_COPY, "1");
			let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();

			// macOS stops programs which lose their file while they start, so wait for any output.
			child.stdout.as_mut().unwrap().read_exact(&mut [0]).unwrap();
			children.push(child);

			replace_mcp_server(&dir).unwrap();
			assert!(!file.exists());
		}

		for mut child in children {
			assert!(child.try_wait().unwrap().is_none());
			drop(child.stdin.take());
			assert!(child.wait().unwrap().success());
		}

		remove_replaced_files(&dir);
		let files: Vec<_> = fs::read_dir(&dir).unwrap().map(|entry| entry.unwrap().file_name()).collect();
		assert_eq!(files, ["a.txt"]);
		fs::remove_dir_all(dir).unwrap();
	}

	#[test]
	fn compressed_files_are_unchanged() {
		let dir = create_dir("compress", &["a.txt"]);
		let content = fs::read(dir.join("a.txt")).unwrap();
		let files = list(&["a.txt", "missing.txt"]);
		compress_files(&dir, &files);
		compress_files(&dir, &files);
		assert!(fs::read(dir.join("a.txt")).unwrap() == content);
		fs::remove_dir_all(dir).unwrap();
	}
}
