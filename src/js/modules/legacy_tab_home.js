/*!
	Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT
	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
 */
module.exports = {
	template: `
		<div class="tab" id="legacy-tab-home">
			<div id="home-changes">
				<div v-html="$core.view.whatsNewHTML"></div>
				<a @click="navigate('tab_changelog')">View full changelog &raquo;</a>
			</div>
			<div id="home-help-buttons">
				<div data-external="::ISSUE_TRACKER">
					<b>Stuck? Need Help?</b>
					<span>Ask a question or report a problem on GitHub!</span>
				</div>
				<div data-external="::GITHUB">
					<b>Gnomish Heritage?</b>
					<span>WowExport-Blender is open-source, tinkerers are welcome!</span>
				</div>
			</div>
		</div>
	`,

	methods: {
		navigate(module_name) {
			this.$modules[module_name].setActive();
		}
	}
};
