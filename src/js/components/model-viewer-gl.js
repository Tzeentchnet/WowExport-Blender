/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 Tzeentchnet
*/

const core = require('../core');
const GLContext = require('../3D/gl/GLContext');
const CameraControlsGL = require('../3D/camera/CameraControlsGL');
const CharacterCameraControlsGL = require('../3D/camera/CharacterCameraControlsGL');
const PerspectiveCamera = require('../3D/camera/PerspectiveCamera');
const { fit_camera_to_bounding_box, fit_camera_for_character } = require('../3D/camera/camera-fit');
const GridRenderer = require('../3D/renderers/GridRenderer');
const ShadowPlaneRenderer = require('../3D/renderers/ShadowPlaneRenderer');
const FrameState = require('../3D/renderers/FrameState');
const { update_hand_grip, render_worn_models } = require('../3D/renderers/worn-models');

const parse_hex_color = (hex) => {
	const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
	if (!result)
		return [0, 0, 0];

	return [
		parseInt(result[1], 16) / 255,
		parseInt(result[2], 16) / 255,
		parseInt(result[3], 16) / 255
	];
};

// 90 degrees clockwise, faces characters towards the camera
const CHARACTER_DEFAULT_ROTATION = -Math.PI / 2;

const ORTHO_MIN_SIZE = 0.001;

module.exports = {
	props: ['context'],

	methods: {
		render: function() {
			if (!this.isRendering)
				return;

			const currentTime = performance.now() * 0.001;
			if (this.lastTime === undefined)
				this.lastTime = currentTime;

			const deltaTime = currentTime - this.lastTime;
			this.lastTime = currentTime;

			// update animation
			const activeRenderer = this.context.getActiveRenderer?.();
			if (activeRenderer && activeRenderer.updateAnimation) {
				activeRenderer.updateAnimation(deltaTime);

				// update frame counter in view (throttled to ~15fps for UI updates)
				if (activeRenderer.get_animation_frame && !activeRenderer.animation_paused) {
					this.frameUpdateCounter = (this.frameUpdateCounter || 0) + 1;
					if (this.frameUpdateCounter >= 4) {
						this.frameUpdateCounter = 0;
						const frame_key = this.context.useCharacterControls ? 'chrModelViewerAnimFrame' : 'modelViewerAnimFrame';
						core.view[frame_key] = activeRenderer.get_animation_frame();
					}
				}
			}

			// apply model rotation if speed is non-zero (non-character mode)
			const rotation_speed = core.view.modelViewerRotationSpeed;
			if (rotation_speed !== 0 && activeRenderer && activeRenderer.setTransform && !this.use_character_controls) {
				this.model_rotation_y += rotation_speed * deltaTime;
				activeRenderer.setTransform(
					[0, 0, 0],
					[0, this.model_rotation_y, 0],
					[1, 1, 1]
				);
			}

			// update controls
			this.controls.update();

			// derive orthographic extent from zoom distance so dolly behaves like perspective
			if (this.camera.orthographic) {
				const tx = this.controls.target;
				const px = this.camera.position;
				const dx = px[0] - tx[0], dy = px[1] - tx[1], dz = px[2] - tx[2];
				const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
				const half_fov = this.camera.fov * 0.5 * Math.PI / 180;

				this.camera.ortho_size = Math.max(ORTHO_MIN_SIZE, distance * Math.tan(half_fov) * core.view.config.modelViewerOrthoScale);
				this.camera.update_projection();
			}

			// what a character wears only moves while the character does
			const is_still = activeRenderer?.current_animation === null || activeRenderer?.animation_paused;
			const worn_delta = is_still ? 0 : deltaTime;

			const worn_models = {
				equipment: this.context.getEquipmentRenderers?.(),
				collections: this.context.getCollectionRenderers?.(),
				skinned: this.context.getSkinnedRenderers?.()
			};

			if (activeRenderer && worn_models.equipment)
				update_hand_grip(activeRenderer, worn_models.equipment);

			// what is on the canvas stays there until something else is drawn
			if (this.has_frame_changed(activeRenderer, worn_models, is_still))
				this.draw_frame(activeRenderer, worn_models, worn_delta);

			this.frame_request = requestAnimationFrame(() => this.render());
		},

		/**
		 * Get the background of the preview.
		 * @returns {string|null} color, or null if it is transparent
		 */
		get_background: function() {
			const { config } = core.view;
			if (this.context.useCharacterControls)
				return config.chrShowBackground ? config.chrBackgroundColor : null;

			return config.modelViewerShowBackground ? config.modelViewerBackgroundColor : null;
		},

		is_grid_visible: function() {
			return core.view.config.modelViewerShowGrid && !this.context.useCharacterControls;
		},

		/**
		 * Find out if draw_frame() would draw something else than the last time. Anything new that
		 * it depends on has to be added here, or the preview would not show changes of it.
		 * @param {object} [activeRenderer]
		 * @param {object} worn_models
		 * @param {boolean} is_still
		 * @returns {boolean}
		 */
		has_frame_changed: function(activeRenderer, worn_models, is_still) {
			const state = this.frame_state;

			state.add(this.get_background());
			state.add(this.is_grid_visible());
			state.add(this.shadow_renderer?.visible);
			state.add(core.config.modelViewerWireframe);
			state.add_all(this.camera.view_matrix);
			state.add_all(this.camera.projection_matrix);
			state.add_renderer(activeRenderer);

			// their glows and textures only move along when they are drawn
			const is_wearing = Object.values(worn_models).some(models => models?.size > 0);
			state.add(is_wearing && !is_still ? this.lastTime : null);
			state.add_worn_models(worn_models);

			return state.finish();
		},

		/**
		 * @param {object} [activeRenderer]
		 * @param {object} worn_models
		 * @param {number} worn_delta - how far to move worn models along, in seconds
		 */
		draw_frame: function(activeRenderer, worn_models, worn_delta) {
			// clear with appropriate background
			const bg_color = this.get_background();
			if (bg_color !== null) {
				const [r, g, b] = parse_hex_color(bg_color);
				this.gl_context.set_clear_color(r, g, b, 1);
			} else {
				this.gl_context.set_clear_color(0, 0, 0, 0);
			}
			this.gl_context.clear(true, true);

			// render shadow plane (before model, for character mode)
			if (this.shadow_renderer && this.shadow_renderer.visible)
				this.shadow_renderer.render(this.camera.view_matrix, this.camera.projection_matrix);

			// render grid (not in character mode)
			if (this.is_grid_visible() && this.grid_renderer)
				this.grid_renderer.render(this.camera.view_matrix, this.camera.projection_matrix);

			// render model
			if (activeRenderer && activeRenderer.render)
				activeRenderer.render(this.camera.view_matrix, this.camera.projection_matrix);

			if (activeRenderer)
				render_worn_models(activeRenderer, worn_models, worn_delta, this.camera.view_matrix, this.camera.projection_matrix);
		},

		/**
		 * Start drawing, unless nobody would see it. Can be called at any time.
		 */
		start_rendering: function() {
			if (this.isRendering || core.view.isMinimized || !this.$el.isConnected)
				return;

			// animations would otherwise skip ahead by the time it was not drawing.
			this.lastTime = undefined;
			this.frame_state.reset();
			this.isRendering = true;
			this.render();
		},

		stop_rendering: function() {
			this.isRendering = false;
			cancelAnimationFrame(this.frame_request);

			// this would keep models which were closed since
			this.frame_state.reset();
		},

		recreate_controls: function() {
			if (this.controls) {
				this.controls.dispose();
				this.controls = null;
			}

			const use_3d_camera = this.context.useCharacterControls ? core.view.config.chrUse3DCamera : true;

			if (this.context.useCharacterControls && !use_3d_camera) {
				this.controls = new CharacterCameraControlsGL(this.camera, this.canvas);
				this.controls.on_model_rotate = (rotation_y) => {
					const active_renderer = this.context.getActiveRenderer?.();
					if (active_renderer && active_renderer.setTransform)
						active_renderer.setTransform([0, 0, 0], [0, rotation_y, 0], [1, 1, 1]);
				};

				this.controls.model_rotation_y = CHARACTER_DEFAULT_ROTATION;
				this.controls.on_model_rotate(this.controls.model_rotation_y);

				this.use_character_controls = true;
			} else {
				this.controls = new CameraControlsGL(this.camera, this.canvas);
				this.use_character_controls = false;

				if (this.context.useCharacterControls)
					this.model_rotation_y = CHARACTER_DEFAULT_ROTATION;
			}

			this.context.controls = this.controls;

			// new controls target the origin (the feet of a character), so restore the default view
			if (this.context.useCharacterControls)
				this.fit_camera();
		},

		update_shadow_visibility: function() {
			if (!this.shadow_renderer)
				return;

			const should_show = this.context.useCharacterControls &&
				core.view.config.chrRenderShadow &&
				!core.view.chrModelLoading;

			this.shadow_renderer.visible = should_show;
		},

		fit_camera: function() {
			const active_renderer = this.context.getActiveRenderer?.();
			if (!active_renderer || !active_renderer.getBoundingBox)
				return;

			const bounding_box = active_renderer.getBoundingBox();
			if (!bounding_box)
				return;

			if (this.context.useCharacterControls) {
				const orbit = !this.use_character_controls;
				fit_camera_for_character(this.camera, this.controls, orbit);

				// 3D camera controls do not rotate the model, so face it towards the camera here
				if (orbit && active_renderer.setTransform)
					active_renderer.setTransform([0, 0, 0], [0, this.model_rotation_y, 0], [1, 1, 1]);
			} else {
				fit_camera_to_bounding_box(bounding_box, this.camera, this.controls);
			}
		}
	},

	mounted: function() {
		const container = this.$el;

		// create canvas
		const canvas = document.createElement('canvas');
		canvas.className = 'gl-canvas';
		container.appendChild(canvas);
		this.canvas = canvas;

		// create GL context
		this.gl_context = new GLContext(canvas, {
			antialias: true,
			alpha: true,
			preserveDrawingBuffer: true
		});

		this.frame_state = new FrameState();

		// store context for renderers
		this.context.gl_context = this.gl_context;

		// create camera
		this.camera = new PerspectiveCamera(70, 1, core.view.config.modelViewerNearClip, core.view.config.modelViewerFarClip);
		this.camera.orthographic = core.view.config.modelViewerOrthographic;

		// model rotation
		this.model_rotation_y = 0;
		this.use_character_controls = false;

		// create controls
		this.recreate_controls();

		// expose fit_camera on context
		this.context.fitCamera = () => this.fit_camera();

		// create grid renderer
		this.grid_renderer = new GridRenderer(this.gl_context, 100, 100);

		// create shadow renderer (for character mode)
		this.shadow_renderer = new ShadowPlaneRenderer(this.gl_context, 2);
		this.shadow_renderer.visible = false;
		this.update_shadow_visibility();

		// watchers for character mode
		this.watchers = [];

		const apply_clip = () => {
			this.camera.near = core.view.config.modelViewerNearClip;
			this.camera.far = core.view.config.modelViewerFarClip;
			this.camera.update_projection();
		};

		this.watchers.push(
			core.view.$watch('config.modelViewerNearClip', apply_clip),
			core.view.$watch('config.modelViewerFarClip', apply_clip),
			core.view.$watch('config.modelViewerOrthographic', () => {
				this.camera.orthographic = core.view.config.modelViewerOrthographic;
				this.camera.update_projection();
			}),
			core.view.$watch('isMinimized', is_minimized => is_minimized ? this.stop_rendering() : this.start_rendering())
		);

		if (this.context.useCharacterControls) {
			this.watchers.push(
				core.view.$watch('config.chrUse3DCamera', () => this.recreate_controls()),
				core.view.$watch('config.chrRenderShadow', () => this.update_shadow_visibility()),
				core.view.$watch('chrModelLoading', () => this.update_shadow_visibility())
			);
		}

		// resize handler
		this.onResize = () => {
			const rect = container.getBoundingClientRect();
			const width = rect.width;
			const height = rect.height;

			// tabs have no size while another one is open, see activated().
			if (width === 0 || height === 0)
				return;

			canvas.width = width * window.devicePixelRatio;
			canvas.height = height * window.devicePixelRatio;
			canvas.style.width = width + 'px';
			canvas.style.height = height + 'px';

			this.gl_context.set_viewport(canvas.width, canvas.height);

			// setting the size of a canvas also clears it
			this.frame_state.reset();

			this.camera.aspect = width / height;
			this.camera.update_projection();
		};

		this.onResize();
		window.addEventListener('resize', this.onResize);

		this.start_rendering();
	},

	/**
	 * Invoked when the tab is opened again (keep-alive).
	 */
	activated: function() {
		this.onResize();
		this.start_rendering();
	},

	/**
	 * Invoked when another tab is opened (keep-alive).
	 */
	deactivated: function() {
		this.stop_rendering();
	},

	beforeUnmount: function() {
		this.stop_rendering();
		this.controls.dispose();
		this.grid_renderer.dispose();
		this.shadow_renderer?.dispose();
		this.gl_context.dispose();
		window.removeEventListener('resize', this.onResize);

		for (const watcher of this.watchers)
			watcher();

		this.watchers = [];
	},

	template: `<div class="image ui-model-viewer"></div>`
};
