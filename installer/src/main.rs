/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>, Tzeentchnet
	License: MIT
*/

// Installs the files in data.pak, which is created by publish.js, and adds a shortcut to the app.

use ruzstd::decoding::StreamingDecoder;
use serde_json::Value;
use std::error::Error;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::{env, process};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

// used for the install directory, executable and shortcuts, must match build.json
const APP_NAME: &str = "WowExport-Blender";

fn env_path(name: &str) -> Result<PathBuf> {
	Ok(env::var_os(name).filter(|value| !value.is_empty()).ok_or(format!("{name} is not set"))?.into())
}

fn get_install_path() -> Result<PathBuf> {
	Ok(if cfg!(windows) {
		env_path("LOCALAPPDATA")?.join(APP_NAME)
	} else if cfg!(target_os = "macos") {
		env_path("HOME")?.join("Library/Application Support").join(APP_NAME)
	} else {
		env_path("HOME")?.join(".local/share").join(APP_NAME)
	})
}

#[cfg(windows)]
fn create_shortcut(install_path: &Path) -> Result<String> {
	let quote = |path: &Path| format!("'{}'", path.to_string_lossy().replace('\'', "''"));

	// the desktop is not always in the home directory, such as when it is synced by OneDrive.
	let script = format!(
		"$ErrorActionPreference = 'Stop'
		$path = Join-Path ([Environment]::GetFolderPath('Desktop')) '{APP_NAME}.lnk'
		$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
		$shortcut.TargetPath = {}
		$shortcut.WorkingDirectory = {}
		$shortcut.Description = 'Export Toolkit for World of Warcraft'
		$shortcut.Save()",
		quote(&install_path.join(format!("{APP_NAME}.exe"))),
		quote(install_path)
	);

	let output = process::Command::new("powershell").args(["-NoProfile", "-Command", &script]).output()?;
	if !output.status.success() {
		return Err(String::from_utf8_lossy(&output.stderr).trim().into());
	}

	Ok("Created desktop shortcut".into())
}

#[cfg(target_os = "macos")]
fn create_shortcut(install_path: &Path) -> Result<String> {
	let link = format!("/Applications/{APP_NAME}.app");

	// ignore if it doesn't exist
	let _ = fs::remove_file(&link);
	std::os::unix::fs::symlink(install_path.join(format!("{APP_NAME}.app")), &link)?;
	Ok(format!("Created Applications symlink: {link}"))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn create_shortcut(install_path: &Path) -> Result<String> {
	let applications_dir = env_path("HOME")?.join(".local/share/applications");
	fs::create_dir_all(&applications_dir)?;

	let desktop_file = applications_dir.join(format!("{APP_NAME}.desktop"));
	let content = format!(
		"[Desktop Entry]
Name={APP_NAME}
Comment=Export Toolkit for World of Warcraft
Exec=\"{}\"
Icon={}
Terminal=false
Type=Application
Categories=Utility;Game;
",
		install_path.join(APP_NAME).display(),
		install_path.join("res/icon.png").display()
	);

	fs::write(&desktop_file, content)?;
	set_permissions(&desktop_file, 0o755)?;
	Ok(format!("Created desktop entry: {}", desktop_file.display()))
}

#[cfg(unix)]
fn set_permissions(path: &Path, mode: u32) -> io::Result<()> {
	use std::os::unix::fs::PermissionsExt;
	fs::set_permissions(path, fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn set_permissions(_path: &Path, _mode: u32) -> io::Result<()> {
	Ok(())
}

/// Extract a file from data.pak, which is a zstd frame of `comp_size` bytes at `ofs`.
fn extract_file(data: &mut File, ofs: u64, comp_size: u64, size: u64, target: &Path) -> Result<()> {
	data.seek(SeekFrom::Start(ofs))?;
	let mut decoder = StreamingDecoder::new(BufReader::new(data.take(comp_size)))?;

	// macOS does not start programs which were changed in place, and files can be read-only.
	let _ = fs::remove_file(target);
	let mut out = BufWriter::new(File::create(target)?);
	let written = io::copy(&mut decoder, &mut out)?;
	out.flush()?;

	let decoder = decoder.decoder;
	if written != size || decoder.get_checksum_from_data() != decoder.get_calculated_checksum() {
		return Err("data.pak is damaged, please download it again.".into());
	}

	Ok(())
}

/// Extract all files, returns their names.
fn extract_data_pak(source_dir: &Path, install_path: &Path) -> Result<Vec<String>> {
	let manifest_path = source_dir.join("data.pak.json");
	let data_path = source_dir.join("data.pak");

	if !manifest_path.exists() || !data_path.exists() {
		return Err(format!(
			"Could not find data.pak and data.pak.json next to the installer.\n\n\
			Please extract the entire archive before running the installer.\n\
			Expected location: {}",
			source_dir.display()
		)
		.into());
	}

	println!("Reading installation manifest...");
	let manifest: Value = serde_json::from_slice(&fs::read(manifest_path)?)?;
	let files = manifest["contents"].as_object().ok_or("data.pak.json is not valid")?;
	let mut data = File::open(data_path)?;

	println!("Extracting {} files...", files.len());
	fs::create_dir_all(install_path)?;
	common::replace_mcp_server(install_path)?;

	for (index, (name, entry)) in files.iter().enumerate() {
		let relative = Path::new(name);
		if !common::is_relative(relative) {
			return Err(format!("data.pak.json contains an invalid path: {name}").into());
		}

		let field = |key: &str| entry[key].as_u64().ok_or(format!("data.pak.json has no {key} for {name}"));
		let target = install_path.join(relative);
		if let Some(parent) = target.parent() {
			fs::create_dir_all(parent)?;
		}

		extract_file(&mut data, field("ofs")?, field("compSize")?, field("size")?, &target)
			.map_err(|error| format!("{name}: {error}"))?;

		set_permissions(&target, field("permissions")? as u32 & 0o7777)?;
		println!("  [{}/{}] {name}", index + 1, files.len());
	}

	println!("Extracted {} files successfully", files.len());

	// set executable permissions on unix platforms, as they are lost if it was built on Windows.
	let binary = if cfg!(target_os = "macos") {
		format!("{APP_NAME}.app/Contents/MacOS/{APP_NAME}")
	} else {
		APP_NAME.into()
	};

	if cfg!(unix) {
		set_permissions(&install_path.join(binary), 0o755)?;
		set_permissions(&install_path.join("updater"), 0o755)?;
		set_permissions(&install_path.join(common::MCP_SERVER), 0o755)?;
	}

	Ok(files.keys().cloned().collect())
}

fn install() -> Result<()> {
	println!("\n{APP_NAME}\n");

	let installer = env::current_exe()?;
	let install_path = get_install_path()?;
	println!("Install location: {}\n", install_path.display());

	let previous_files = common::get_previous_files(&install_path);
	let files = extract_data_pak(installer.parent().ok_or("Unable to find the installer")?, &install_path)?;

	// also has the links, which are not in data.pak.
	let files = common::read_file_list(&install_path).unwrap_or(files);

	let removed = common::remove_unused_files(&install_path, &previous_files, &files);
	if !removed.is_empty() {
		println!("Removed {} files of the previous version", removed.len());
	}

	common::create_links(&install_path)?;

	if cfg!(windows) {
		println!("\nCompressing files to save disk space, this takes a few seconds...");
		common::compress_files(&install_path, &files);
	}

	println!("\nCreating shortcuts...");
	match create_shortcut(&install_path) {
		Ok(message) => println!("{message}"),
		Err(error) => println!("WARN: Failed to create shortcut: {error}"),
	}

	println!("\n===========================================");
	println!("  Installation complete!");
	println!("===========================================\n");
	println!("You can now launch {APP_NAME} from {}.\n", if cfg!(windows) { "your desktop" } else { "your applications" });
	Ok(())
}

fn main() {
	let result = install();
	if let Err(error) = &result {
		eprintln!("\nInstallation failed: {error}\n");
	}

	print!("Press ENTER to exit...");
	let _ = io::stdout().flush();
	let _ = io::stdin().read_line(&mut String::new());

	if result.is_err() {
		process::exit(1);
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use ruzstd::encoding::{compress_to_vec, CompressionLevel};

	#[test]
	fn replaces_files_which_are_read_only() {
		let dir = env::temp_dir().join(format!("wowexport-installer-{}", process::id()));
		let (pak, target) = (dir.join("data.pak"), dir.join("shaders.bin"));
		let content = b"new ".repeat(20000);
		let data = compress_to_vec(content.as_slice(), CompressionLevel::Fastest);

		fs::create_dir_all(&dir).unwrap();
		fs::write(&pak, &data).unwrap();
		fs::write(&target, "previous version").unwrap();
		set_permissions(&target, 0o400).unwrap();

		extract_file(&mut File::open(&pak).unwrap(), 0, data.len() as u64, content.len() as u64, &target).unwrap();
		assert!(fs::read(&target).unwrap() == content);
		fs::remove_dir_all(dir).unwrap();
	}
}
