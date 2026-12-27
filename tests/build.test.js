/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 Tzeentchnet
	License: MIT
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

test('updates are published with the name that builds look for', () => {
	const { builds } = JSON.parse(fs.readFileSync(path.join(ROOT, 'build.json'), 'utf8'));
	const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8');

	const published = [...workflow.matchAll(/- platform: (\S+)\s+(?:update: (\S+))?/g)].map(([, platform, update]) => [platform, update ?? platform]);
	const wanted = builds.filter(build => build.updateBundle).map(build => [build.name, build.updateBundle.name ?? build.name]);
	assert.deepEqual(published, wanted);

	// copies of up to 0.3.4 look for this, but macOS blocks what they download and they never start again.
	assert.ok(!published.some(([, update]) => update === 'osx-arm64'));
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
