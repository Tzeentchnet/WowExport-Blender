/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');

const ROOT = path.join(__dirname, '..');

test('updates are published with the name that builds look for', () => {
	const { builds } = JSON.parse(fs.readFileSync(path.join(ROOT, 'build.json'), 'utf8'));
	const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8');

	const guide = fs.readFileSync(path.join(ROOT, 'CONTRIBUTING.md'), 'utf8');

	// those for macOS are added to releases by hand.
	const published = [...workflow.matchAll(/- platform: (\S+)/g), ...guide.matchAll(/^mv update\.json update-(\S+)\.json/gm)].map(([, name]) => name);
	const wanted = builds.filter(build => build.updateBundle).map(build => build.updateBundle.name ?? build.name);
	assert.deepEqual(published, wanted);

	// copies of up to 0.3.4 look for this, but macOS blocks what they download and they never start again.
	assert.ok(!published.includes('osx-arm64'));
});

test('release builds have everything that workers need, as these are not in the bundle', () => {
	const get_files = (file, files = new Set()) => {
		if (!files.has(file)) {
			files.add(file);
			for (const [, name] of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/require\('(\.[^']+)'\)/g))
				get_files(path.posix.join(path.posix.dirname(file), name.replace(/(\.js)?$/, '.js')), files);
		}

		return files;
	};

	const files = fs.readdirSync(path.join(ROOT, 'src/js/workers')).flatMap(name => [...get_files('src/js/workers/' + name)]);
	assert.ok(files.includes('src/js/3D/loaders/ADTLoader.js'));

	const builds = JSON.parse(fs.readFileSync(path.join(ROOT, 'build.json'), 'utf8')).builds.filter(build => build.sourceMethod === 'BUNDLE');
	assert.equal(builds.length, 3);

	for (const { name, include, sourceTarget } of builds) {
		for (const file of files)
			assert.equal(path.posix.normalize(include[file] ?? 'missing'), path.posix.join(sourceTarget, '..', file), name + ' has ' + file);
	}

	// nothing replaces these outside of the bundle.
	for (const file of files)
		assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), 'utf8'), /BUILD_RELEASE|\bnw\./, file);
});

test('property lists only lose what is removed from them', async () => {
	const { remove_plist_keys, set_plist_string } = await import('../build/plist.js');
	const get_entry = (key, value) => `\t<key>${key}</key>\n${value.split('\n').map(line => '\t' + line).join('\n')}\n`;

	const nested = '<array>\n\t<dict>\n\t\t<key>Types</key>\n\t\t<array>\n\t\t\t<string>public.html</string>\n\t\t</array>\n\t</dict>\n</array>';
	const kept = get_entry('Name', '<string>Test</string>') + get_entry('Types', nested) + get_entry('Version', '<string>141.0</string>');
	const removed = get_entry('Flag', '<true/>') + get_entry('Documents', nested) + get_entry('Text', '<string>Test</string>') + get_entry('Empty', '<array/>');

	const keys = ['Flag', 'Documents', 'Text', 'Empty', 'Missing'];
	assert.equal(remove_plist_keys(removed + kept, keys), kept);
	assert.equal(remove_plist_keys(kept + removed, keys), kept);

	// builds have to fail instead of leaving something in.
	assert.throws(() => remove_plist_keys('<key>Flag</key><true/>', ['Flag']), /Flag/);

	assert.equal(set_plist_string(kept, 'Version', '0.3.4'), kept.replace('141.0', '0.3.4'));
	assert.throws(() => set_plist_string(kept, 'Missing', ''), /Missing/);
});

test('links of builds are not packaged as files', { skip: process.platform === 'win32' }, async () => {
	const { is_zip_link, write_link_list } = await import('../build/links.js');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wowexport-links-'));

	try {
		const zip = new AdmZip();
		zip.addFile('file', Buffer.from('text'), '', 0o755);
		zip.addFile('link', Buffer.from('file'));
		zip.getEntry('link').attr = (0o120755 << 16) >>> 0;
		assert.deepEqual(new AdmZip(zip.toBuffer()).getEntries().map(entry => [entry.entryName, is_zip_link(entry)]), [['file', false], ['link', true]]);

		const add = name => path.join(dir, name);
		fs.mkdirSync(add('app/Versions/1'), { recursive: true });
		fs.writeFileSync(add('app/Versions/1/file'), 'text');
		assert.equal((await write_link_list(dir, [add('app/Versions/1/file')])).size, 0);
		assert.deepEqual(fs.readdirSync(dir), ['app']);

		// one leads to a directory, and the other to a file by using the first one.
		fs.symlinkSync('1', add('app/Versions/Current'));
		fs.symlinkSync('Versions/Current/file', add('app/file'));
		const links = await write_link_list(dir, [add('app/Versions/1/file'), add('app/Versions/Current'), add('app/file')]);
		assert.deepEqual([...links], [add('app/Versions/Current'), add('app/file')]);
		assert.equal(fs.readFileSync(add('links.txt'), 'utf8'), 'app/Versions/Current\t1\napp/file\tVersions/Current/file\n');
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test('builds do not have the name of who made them', async () => {
	const { check_private_paths, get_cargo_args, get_tar_args } = await import('../build/private-paths.js');
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wowexport-private-'));

	try {
		const file = path.join(dir, 'file');
		const windows = 'C:\\Users\\Some Name';
		const check = async (data, dirs) => {
			fs.writeFileSync(file, data);
			await check_private_paths(file, dirs);
		};

		await check('at /home/other/file.rs', ['/home/name']);
		await assert.rejects(check('at /home/name/file.rs', ['/other', '/home/name']), /includes the path \/home\/name/);
		await assert.rejects(check('c:\\users\\some name\\file.pdb', [windows]), /includes/);
		await assert.rejects(check(JSON.stringify(windows + '\\file.js'), [windows]), /includes/);
		await assert.rejects(check(Buffer.from('\0' + windows, 'utf16le'), [windows]), /includes/);

		// the folder of the build is often inside of the one of the user, and has to come last to be used.
		const [, flags] = get_cargo_args('some-target', ['/home/name', '/home/name/app']);
		assert.equal(flags, 'target.some-target.rustflags=["--remap-path-prefix=/home/name=~","--remap-path-prefix=/home/name/app=."]');

		// tar archives have blocks of 512 bytes, and the owner of each file is at a fixed position of the first one.
		const archive = path.join(dir, 'archive.tar');
		const tar = args => execFileSync('tar', args, { cwd: dir, encoding: 'utf8' });
		tar([...get_tar_args(tar(['--version'])), '-cf', 'archive.tar', 'file']);
		const headers = fs.readFileSync(archive, 'latin1').match(/[^]{512}/g).filter(block => block.slice(257, 262) === 'ustar');
		assert.ok(headers.length > 0);

		for (const header of headers) {
			assert.match(header.slice(108, 124), /^[0 \0]+$/);
			assert.match(header.slice(265, 329), /^\0+$/);
		}
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
