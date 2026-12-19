'use strict';
'require baseclass';
'require observatory.icons as icons';
'require observatory.styles as styles';

var _uidCounter = 0;

function nextUid(prefix) {
	_uidCounter += 1;
	return 'obs-' + (prefix || 'id') + '-' + _uidCounter;
}

function appendContent(parent, content) {
	if (!parent || content == null || content === false) return;
	if (Array.isArray(content)) {
		for (var i = 0; i < content.length; i++) {
			appendContent(parent, content[i]);
		}
		return;
	}
	if (typeof Node !== 'undefined' && content instanceof Node) {
		parent.appendChild(content);
		return;
	}
	parent.appendChild(document.createTextNode(String(content)));
}

function hasTruthyNodes(val) {
	if (val == null || val === false) return false;
	if (Array.isArray(val)) {
		for (var i = 0; i < val.length; i++) {
			if (hasTruthyNodes(val[i])) return true;
		}
		return false;
	}
	return true;
}

function elMatches(el, selector) {
	if (!el || el.nodeType !== 1) return false;
	var fn = el.matches || el.webkitMatchesSelector || el.msMatchesSelector;
	if (typeof fn === 'function') return fn.call(el, selector);
	return false;
}

function findFirstFormControl(node) {
	var selector = 'input:not([type="hidden"]), select, textarea, [role="switch"]';
	if (!node) return null;
	if (Array.isArray(node)) {
		for (var i = 0; i < node.length; i++) {
			var found = findFirstFormControl(node[i]);
			if (found) return found;
		}
		return null;
	}
	if (node.nodeType !== 1) return null;
	if (elMatches(node, selector)) return node;
	if (typeof node.querySelector === 'function') {
		return node.querySelector(selector);
	}
	return null;
}

function safeFocus(el) {
	if (!el || typeof el.focus !== 'function') return false;
	try {
		el.focus({ preventScroll: true });
		return true;
	} catch (_) {
		try {
			el.focus();
			return true;
		} catch (__) {
			return false;
		}
	}
}

function supportsClosedBy() {
	return typeof HTMLDialogElement !== 'undefined' &&
		HTMLDialogElement.prototype &&
		('closedBy' in HTMLDialogElement.prototype);
}

/* =========================================================================
 * 1. Native Modal <dialog>
 * ========================================================================= */

function openDialog(opts) {
	opts = opts || {};
	var dismissible = opts.dismissible !== false;
	var titleId = nextUid('dlg-title');
	var previousFocus = (typeof document !== 'undefined') ? document.activeElement : null;

	var classes = ['obs-dialog'];
	if (opts.wide || opts.catalog) classes.push('wide');
	if (opts.catalog) classes.push('catalog');
	if (opts.className) {
		var extra = String(opts.className).trim();
		if (extra) classes.push(extra);
	}

	var dialogAttrs = {
		'class': classes.join(' '),
		'aria-labelledby': titleId
	};
	if (dismissible) {
		dialogAttrs['closedby'] = 'any';
	}

	var dialog = E('dialog', dialogAttrs);
	var body = E('div', { 'class': 'obs-dialog-body' });
	var foot = E('div', { 'class': 'obs-dialog-foot' });
	var closed = false;
	var fallbackKeyHandler = null;
	var usedShowModal = false;

	function finalizeClose() {
		if (closed) return;
		closed = true;
		if (fallbackKeyHandler && typeof document !== 'undefined') {
			document.removeEventListener('keydown', fallbackKeyHandler);
			fallbackKeyHandler = null;
		}
		try {
			dialog.returnValue = '';
		} catch (_) {}
		if (dialog.parentNode) {
			dialog.parentNode.removeChild(dialog);
		}
		if (!usedShowModal && previousFocus && previousFocus.isConnected) {
			safeFocus(previousFocus);
		}
		if (typeof opts.onClose === 'function') {
			opts.onClose();
		}
	}

	function close(returnValue) {
		if (closed) return;
		if (usedShowModal && dialog.open && typeof dialog.close === 'function') {
			try {
				dialog.close(returnValue !== undefined ? String(returnValue) : '');
				return;
			} catch (_) {}
		}
		dialog.removeAttribute('open');
		finalizeClose();
	}

	var closeBtn = E('button', {
		'type': 'button',
		'class': 'xui-icon-btn obs-dialog-close',
		'aria-label': 'Закрыть',
		'click': function() {
			close('close');
		}
	}, icons.svg('close', { size: 15 }));

	var head = E('div', { 'class': 'obs-dialog-head' }, [
		E('h1', { 'class': 'obs-dialog-title', 'id': titleId }, opts.title != null ? opts.title : ''),
		closeBtn
	]);

	appendContent(body, opts.content);

	var surfaceChildren = [head, body];
	if (hasTruthyNodes(opts.footer)) {
		appendContent(foot, opts.footer);
		surfaceChildren.push(foot);
	}

	var surface = E('div', { 'class': 'obs-dialog-surface' }, surfaceChildren);
	dialog.appendChild(surface);

	dialog.addEventListener('close', finalizeClose);

	if (!dismissible) {
		dialog.addEventListener('cancel', function(ev) {
			if (ev.cancelable) ev.preventDefault();
		});
	} else if (!supportsClosedBy()) {
		var pointerDownOutside = false;

		function isOutsideSurface(ev) {
			if (!ev || surface.contains(ev.target)) return false;
			var rect = surface.getBoundingClientRect();
			return (
				ev.clientX < rect.left ||
				ev.clientX > rect.right ||
				ev.clientY < rect.top ||
				ev.clientY > rect.bottom
			);
		}

		dialog.addEventListener('pointerdown', function(ev) {
			pointerDownOutside = (ev.button === 0) && isOutsideSurface(ev);
		});

		dialog.addEventListener('pointerup', function(ev) {
			var shouldClose = pointerDownOutside && isOutsideSurface(ev);
			pointerDownOutside = false;
			if (shouldClose) close('dismiss');
		});

		dialog.addEventListener('pointercancel', function() {
			pointerDownOutside = false;
		});
	}

	var mountHost = (typeof document !== 'undefined' && typeof document.querySelector === 'function')
		? document.querySelector('.sm-wrap')
		: null;
	if (styles && typeof styles.copyUiAttrs === 'function') styles.copyUiAttrs(dialog);
	if (mountHost) {
		mountHost.appendChild(dialog);
	} else if (typeof document !== 'undefined' && document.body) {
		document.body.appendChild(dialog);
	}

	if (typeof dialog.showModal === 'function') {
		try {
			dialog.showModal();
			usedShowModal = true;
		} catch (_) {
			usedShowModal = false;
		}
	}

	if (!usedShowModal) {
		dialog.setAttribute('open', '');
		dialog.classList.add('obs-dialog-fallback-backdrop');
		dialog.setAttribute('role', 'dialog');
		dialog.setAttribute('aria-modal', 'true');
		fallbackKeyHandler = function(ev) {
			if (ev.defaultPrevented || (ev.key !== 'Escape' && ev.key !== 'Tab')) return;
			var stack = document.querySelectorAll('dialog.obs-dialog[open]');
			if (stack[stack.length - 1] !== dialog) return;
			if (ev.key === 'Escape') {
				if (!dismissible) return;
				ev.preventDefault();
				close('escape');
				return;
			}
			var fields = Array.prototype.filter.call(dialog.querySelectorAll(
				'button, input, select, textarea, a[href], [tabindex]'
			), function(el) {
				return !el.disabled && el.tabIndex >= 0 && el.getClientRects().length;
			});
			var index = fields.indexOf(document.activeElement);
			if (index < 0 || index === (ev.shiftKey ? 0 : fields.length - 1)) {
				ev.preventDefault();
				safeFocus(fields[ev.shiftKey ? fields.length - 1 : 0]);
			}
		};
		document.addEventListener('keydown', fallbackKeyHandler);
	}

	function applyInitialFocus() {
		if (closed || !dialog.isConnected) return;

		if (opts.initialFocus) {
			var explicitTarget = null;
			if (typeof opts.initialFocus === 'string') {
				explicitTarget = body.querySelector(opts.initialFocus) ||
					foot.querySelector(opts.initialFocus) ||
					surface.querySelector(opts.initialFocus);
			} else if (typeof opts.initialFocus.focus === 'function') {
				explicitTarget = opts.initialFocus;
			}
			if (explicitTarget && safeFocus(explicitTarget)) return;
		}

		var autoEl = surface.querySelector('[autofocus]');
		if (autoEl) {
			if (!usedShowModal || document.activeElement !== autoEl) {
				safeFocus(autoEl);
			}
			return;
		}

		var firstField = body.querySelector(
			'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])'
		);
		if (firstField && safeFocus(firstField)) return;

		safeFocus(closeBtn);
	}

	if (opts.initialFocus || surface.querySelector('[autofocus]') || body.childNodes.length > 0) {
		applyInitialFocus();
	} else {
		// Allow callers that populate handle.body immediately after openDialog() to receive input focus
		setTimeout(applyInitialFocus, 0);
	}

	return {
		dialog: dialog,
		backdrop: dialog,
		modal: surface,
		body: body,
		foot: foot,
		close: close
	};
}

/* =========================================================================
 * 2. Confirmation Dialog
 * ========================================================================= */

function openConfirm(opts) {
	opts = opts || {};
	var isDanger = opts.danger !== false;
	var confirmed = false;
	var handle = null;

	var cancelBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn ghost',
		'autofocus': 'autofocus',
		'click': function() {
			if (handle) handle.close('cancel');
		}
	}, opts.cancelLabel || 'Отмена');

	var confirmBtn = E('button', {
		'type': 'button',
		'class': 'xui-btn ' + (isDanger ? 'danger' : 'primary'),
		'click': function() {
			confirmed = true;
			if (handle) handle.close('confirm');
			if (typeof opts.onConfirm === 'function') opts.onConfirm();
		}
	}, opts.confirmLabel || 'Подтвердить');

	var msgContent;
	if (opts.message != null && ((typeof Node !== 'undefined' && opts.message instanceof Node) || Array.isArray(opts.message))) {
		msgContent = opts.message;
	} else {
		msgContent = E('div', { 'class': 'xui-alert ' + (isDanger ? 'warn' : 'info') }, opts.message || 'Подтвердите действие.');
	}

	handle = openDialog({
		title: opts.title || 'Подтверждение',
		content: msgContent,
		footer: [cancelBtn, confirmBtn],
		dismissible: opts.dismissible,
		className: opts.className,
		onClose: function() {
			if (!confirmed && typeof opts.onCancel === 'function') {
				opts.onCancel();
			}
		}
	});

	return handle;
}

/* Shared non-modal panels. Native popovers use the top layer. The fallback
 * moves the panel out of clipping tables but stays within the active dialog. */
var activePopover = null;

function hasOpenPopover(scope) {
	return !!(activePopover && (!scope || scope.contains(activePopover.trigger)));
}

function panelControls(panel) {
	return Array.prototype.filter.call(panel.querySelectorAll(
		'button, input, select, textarea, a[href], [tabindex]'
	), function(el) {
		return !el.disabled && el.tabIndex >= 0 && el.getClientRects().length;
	});
}

// Keep the same section and action when a preset reorders its rows.
function beforePopoverRender(scope) {
	var active = document.activeElement;
	var current = hasOpenPopover(scope) ? activePopover : null;
	var trigger = current ? current.trigger : active;
	if (!trigger || !trigger._obsPopover || !scope.contains(trigger)) return null;
	var id = trigger.id;
	var key = active.getAttribute('data-focus-key');
	var row = active.closest('[data-popover-row]');
	var rowKey = row && row.getAttribute('data-popover-row');
	var index = current ? panelControls(row || current.panel).indexOf(active) : -1;
	var scroll = current ? current.panel.scrollTop : 0;
	if (current) current.close(false);
	return function() {
		var next = id && document.getElementById(id);
		if (!next || !scope.contains(next) || !next._obsPopover) return;
		if (!current) return safeFocus(next);
		var menu = next._obsPopover;
		menu.open();
		var group = menu.panel;
		if (rowKey) {
			Array.prototype.forEach.call(group.querySelectorAll('[data-popover-row]'), function(el) {
				if (el.getAttribute('data-popover-row') === rowKey) group = el;
			});
		}
		menu.panel.scrollTop = scroll;
		var controls = panelControls(group);
		var target = key ? controls.filter(function(el) {
			return el.getAttribute('data-focus-key') === key;
		})[0] || controls[0] : controls[index];
		if (target) menu.focus(target);
	};
}

function bindPopover(trigger, panel, opts) {
	opts = opts || {};
	var native = 'popover' in panel && typeof panel.showPopover === 'function' && typeof panel.hidePopover === 'function';
	var parent, sibling, observer, frame;
	var handle = { trigger: trigger, panel: panel, open: open, close: close, position: position, focus: focus };
	trigger._obsPopover = handle;
	if (!panel.id) panel.id = nextUid('pop');
	panel.hidden = true;
	panel.tabIndex = -1;
	if (opts.label) panel.setAttribute('aria-label', opts.label);
	if (!panel.hasAttribute('role')) panel.setAttribute('role', 'group');
	trigger.setAttribute('aria-controls', panel.id);
	trigger.setAttribute('aria-expanded', 'false');

	function position() {
		if (activePopover !== handle) return;
		if (!trigger.isConnected || !panel.isConnected) return close(false);
		var rect = trigger.getBoundingClientRect();
		var view = window.visualViewport;
		var x = view ? view.offsetLeft : 0;
		var y = view ? view.offsetTop : 0;
		var width = view ? view.width : document.documentElement.clientWidth;
		var height = view ? view.height : window.innerHeight;
		var pad = 8, gap = 6;
		var style = panel.style;
		style.maxWidth = style.maxHeight = '';
		style.left = style.top = '0px';
		var origin = panel.getBoundingClientRect();
		if (origin.width > width - 2 * pad) style.maxWidth = Math.floor(width - 2 * pad) + 'px';
		var size = panel.getBoundingClientRect();
		var above = rect.top - gap - y - pad;
		var below = y + height - pad - rect.bottom - gap;
		var up = size.height > below && above > below;
		var available = Math.min(height - 2 * pad, Math.max(above, below));
		// On very short screens allow overlap so at least one action fits.
		if (available < 96) available = height - 2 * pad;
		if (size.height > available) style.maxHeight = Math.floor(available) + 'px';
		var left = opts.right ? rect.right - size.width : rect.left;
		var h = panel.offsetHeight;
		var top = up ? rect.top - gap - h : rect.bottom + gap;
		left = Math.max(x + pad, Math.min(left, x + width - pad - size.width));
		top = Math.max(y + pad, Math.min(top, y + height - pad - h));
		// Fixed descendants of transformed dialogs have a non-zero origin.
		style.left = Math.round(left - origin.left) + 'px';
		style.top = Math.round(top - origin.top) + 'px';
	}

	function focus(el) {
		safeFocus(el);
		if (el === panel) return;
		var box = panel.getBoundingClientRect(), item = el.getBoundingClientRect();
		if (item.top < box.top + 4) panel.scrollTop += item.top - box.top - 4;
		else if (item.bottom > box.bottom - 4) panel.scrollTop += item.bottom - box.bottom + 4;
	}

	function onKey(ev) {
		if (ev.key === 'Escape') {
			ev.preventDefault();
			ev.stopPropagation();
			close();
			return;
		}
		if (!panel.contains(ev.target)) return;
		if (ev.key !== 'Tab' && !opts.arrows) return;
		var controls = panelControls(panel);
		var i = controls.indexOf(ev.target);
		if (ev.key === 'Tab') {
			if (ev.shiftKey && i <= 0) {
				ev.preventDefault();
				close();
			} else if (!ev.shiftKey && i === controls.length - 1) {
				// Resume normal tab order at the invoker, even for a portalled panel.
				close();
			}
			return;
		}
		if (!controls.length || ev.altKey || ev.ctrlKey || ev.metaKey) return;
		if (ev.key === 'Home') i = 0;
		else if (ev.key === 'End') i = controls.length - 1;
		else if (ev.key === 'ArrowDown') i = (i + 1) % controls.length;
		else if (ev.key === 'ArrowUp') i = (i + controls.length - 1) % controls.length;
		else return;
		ev.preventDefault();
		focus(controls[i]);
	}

	function outside(ev) {
		if (!trigger.contains(ev.target) && !panel.contains(ev.target)) close(false);
	}

	function schedule(ev) {
		if (frame || (ev.type === 'scroll' && ev.target instanceof Node && panel.contains(ev.target))) return;
		frame = requestAnimationFrame(function() {
			frame = null;
			position();
		});
	}

	function listen(method) {
		document[method]('keydown', onKey, true);
		document[method]('pointerdown', outside, true);
		document[method]('focusin', outside, true);
		document[method]('fullscreenchange', schedule);
		window[method]('scroll', schedule, true);
		window[method]('resize', schedule);
		if (window.visualViewport) {
			window.visualViewport[method]('resize', schedule);
			window.visualViewport[method]('scroll', schedule);
		}
	}

	function open() {
		if (!trigger.isConnected || activePopover === handle) return;
		if (activePopover) activePopover.close(false);
		if (opts.transient) (trigger.closest('.sm-wrap') || document.body).appendChild(panel);
		parent = panel.parentNode;
		sibling = panel.nextSibling;
		panel.hidden = false;
		panel.classList.add('obs-floating-panel');
		if (panel.classList.contains('obs-popover')) styles.copyUiAttrs(panel);
		if (native) {
			panel.setAttribute('popover', 'manual');
			try { panel.showPopover(); }
			catch (_) { panel.removeAttribute('popover'); native = false; }
		}
		if (!native) {
			var host = trigger.closest('dialog.obs-dialog') || document.fullscreenElement || trigger.closest('.sm-wrap') || document.body;
			host.appendChild(panel);
		}
		activePopover = handle;
		trigger.setAttribute('aria-expanded', 'true');
		if (opts.onToggle) opts.onToggle(true);
		position();
		panel.scrollTop = 0;
		focus(panelControls(panel)[0] || panel);
		listen('addEventListener');
		observer = new MutationObserver(function() {
			if (!trigger.isConnected || !panel.isConnected) close(false);
		});
		// Only removals on these paths can detach the trigger or the panel.
		[trigger, panel].forEach(function(el) {
			for (var parentEl = el.parentNode; parentEl; parentEl = parentEl.parentNode)
				observer.observe(parentEl, { childList: true });
		});
	}

	function close(restore) {
		if (activePopover !== handle) return;
		activePopover = null;
		observer.disconnect();
		listen('removeEventListener');
		if (frame) cancelAnimationFrame(frame);
		frame = null;
		if (native) {
			if (panel.isConnected) panel.hidePopover();
			panel.removeAttribute('popover');
		} else if (parent) {
			parent.insertBefore(panel, sibling && sibling.parentNode === parent ? sibling : null);
		}
		panel.hidden = true;
		panel.classList.remove('obs-floating-panel');
		panel.style.left = panel.style.top = panel.style.maxHeight = panel.style.maxWidth = '';
		trigger.setAttribute('aria-expanded', 'false');
		if (opts.transient) {
			panel.remove();
			trigger.removeAttribute('aria-controls');
			delete trigger._obsPopover;
		}
		if (opts.onToggle) opts.onToggle(false);
		if (restore !== false && trigger.isConnected) safeFocus(trigger);
	}

	if (!opts.transient) trigger.addEventListener('click', function(ev) {
		ev.stopPropagation();
		if (activePopover === handle) close();
		else open();
	});
	return handle;
}

function buildPopoverMenu(trigger, items, opts) {
	opts = typeof opts === 'boolean' ? { right: opts } : (opts || {});
	if (trigger.tagName === 'BUTTON' && !trigger.getAttribute('type')) trigger.type = 'button';
	var panel = E('div', { 'class': 'obs-popover' + (opts.className ? ' ' + opts.className : '') });
	var handle = bindPopover(trigger, panel, {
		right: opts.right, arrows: true, label: opts.label || trigger.getAttribute('aria-label')
	});
	var open = handle.open, close = handle.close;
	panel.addEventListener('click', function(ev) { ev.stopPropagation(); });

	function setItems(list) {
		panel.textContent = '';
		var arr = Array.isArray(list) ? list : [];
		for (var i = 0; i < arr.length; i++) {
			var item = arr[i];
			if (!item) continue;

			if (item.render !== undefined && item.render !== null) {
				var rendered = (typeof item.render === 'function')
					? item.render({ close: close, open: open, panel: panel, trigger: trigger })
					: item.render;
				appendContent(panel, rendered);
				continue;
			}

			if (item.sep) {
				panel.appendChild(E('div', { 'class': 'xui-dropdown-sep', 'role': 'separator' }));
				continue;
			}

			(function(entry) {
				var iconNode = null;
				if (entry.icon) {
					iconNode = (typeof Node !== 'undefined' && entry.icon instanceof Node)
						? entry.icon
						: icons.svg(entry.icon, { size: 14, class: 'obs-inline-icon' });
				}
				var btn = E('button', {
					'type': 'button',
					'class': 'xui-dropdown-item' + (entry.danger ? ' danger' : '') + (entry.className ? (' ' + String(entry.className).trim()) : ''),
					'disabled': entry.disabled ? 'disabled' : null,
					'title': entry.title || null,
					'click': function(ev) {
						ev.stopPropagation();
						if (entry.disabled) return;
						if (entry.keepOpen !== true) close();
						if (typeof entry.onClick === 'function') {
							entry.onClick(ev, { close: close, open: open, panel: panel, trigger: trigger });
						}
					}
				});
				appendContent(btn, iconNode);
				if (entry.label != null) btn.appendChild(E('span', {}, String(entry.label)));
				panel.appendChild(btn);
			})(item);
		}
	}

	setItems(items);

	var wrap = E('div', { 'class': 'xui-dropdown' });
	if (trigger && trigger.parentNode) {
		trigger.parentNode.insertBefore(wrap, trigger);
	}
	if (trigger) wrap.appendChild(trigger);
	wrap.appendChild(panel);

	return {
		wrap: wrap,
		trigger: trigger,
		panel: panel,
		open: open,
		close: close,
		setItems: setItems
	};
}

/* =========================================================================
 * 4. Accessible Unified Switch
 * ========================================================================= */

function setSwitchState(btn, checked, opts, legacyOffLabel) {
	if (!btn) return;
	var on = !!checked;
	var o = (opts && typeof opts === 'object') ? opts : {};
	if (typeof opts === 'string') o.onLabel = opts;
	if (typeof legacyOffLabel === 'string') o.offLabel = legacyOffLabel;

	var meta = btn._obsSwitchMeta || {};
	if (o.label != null) meta.label = o.label;
	if (o.title != null) {
		meta.title = o.title;
		btn.setAttribute('title', String(o.title));
	}
	if (o.onLabel != null) meta.onLabel = o.onLabel;
	if (o.offLabel != null) meta.offLabel = o.offLabel;
	if (o.disabled !== undefined) {
		btn.disabled = !!o.disabled;
		if (o.disabled) btn.setAttribute('disabled', 'disabled');
		else btn.removeAttribute('disabled');
	}

	btn._obsSwitchMeta = meta;
	btn._smChecked = on;
	btn._smOnLabel = meta.onLabel || 'Включено';
	btn._smOffLabel = meta.offLabel || 'Отключено';

	btn.setAttribute('aria-checked', on ? 'true' : 'false');

	var ariaLabel;
	if (meta.label != null && String(meta.label).trim() !== '') {
		ariaLabel = String(meta.label);
	} else if (meta.title != null && String(meta.title).trim() !== '') {
		ariaLabel = String(meta.title);
	} else {
		ariaLabel = on ? btn._smOnLabel : btn._smOffLabel;
	}
	btn.setAttribute('aria-label', ariaLabel);
}

function makeSwitch(opts) {
	opts = opts || {};
	var btnAttrs = {
		'type': 'button',
		'role': 'switch',
		'class': 'obs-switch' + (opts.className ? (' ' + String(opts.className).trim()) : ''),
		'disabled': opts.disabled ? 'disabled' : null
	};
	if (opts.id) btnAttrs['id'] = String(opts.id);
	if (opts.title) btnAttrs['title'] = String(opts.title);

	var btn = E('button', btnAttrs);
	btn._obsSwitchMeta = {
		label: opts.label != null ? String(opts.label) : null,
		title: opts.title != null ? String(opts.title) : null,
		onLabel: opts.onLabel != null ? String(opts.onLabel) : 'Включено',
		offLabel: opts.offLabel != null ? String(opts.offLabel) : 'Отключено'
	};

	setSwitchState(btn, !!opts.checked);

	btn.addEventListener('click', function(ev) {
		if (opts.stopPropagation) ev.stopPropagation();
		if (btn.disabled) return;
		var next = !btn._smChecked;
		if (opts.markDirty === true) {
			btn._smDirty = true;
		} else if (typeof opts.markDirty === 'function') {
			opts.markDirty(next, btn);
		}
		// Rules that require confirmation keep their current state until the server responds.
		if (!opts.deferChange) setSwitchState(btn, next);
		if (typeof opts.onChange === 'function') {
			opts.onChange(next, btn);
		}
	});

	return btn;
}

/* =========================================================================
 * 5. Accessible Form Row
 * ========================================================================= */

function formRow(labelText, controlEl, hintText, opts) {
	opts = opts || {};
	var targetControl = findFirstFormControl(controlEl);
	var labelAttrs = { 'class': 'xui-form-label' };
	var ctrlAttrs = { 'class': 'xui-form-ctrl' };

	if (targetControl) {
		if (!targetControl.id) {
			targetControl.id = nextUid('field');
		}
		labelAttrs['for'] = targetControl.id;
		if (targetControl.getAttribute('role') === 'switch') {
			// Keep the visible option name stable when its checked state changes.
			labelAttrs.id = nextUid('label');
			targetControl.setAttribute('aria-labelledby', labelAttrs.id);
		}
	} else {
		labelAttrs.id = nextUid('group');
		ctrlAttrs.role = 'group';
		ctrlAttrs['aria-labelledby'] = labelAttrs.id;
	}

	var hintEl = null;
	if (hintText != null && hintText !== '' && hintText !== false) {
		var hintId = nextUid('hint');
		hintEl = E('span', { 'id': hintId, 'class': opts.hintClass || 'obs-px-field-hint' }, hintText);
		if (targetControl) {
			var existingDesc = (targetControl.getAttribute('aria-describedby') || '').split(/\s+/).filter(function(id) {
				return id && id !== targetControl._obsHintId;
			}).join(' ');
			targetControl._obsHintId = hintId;
			targetControl.setAttribute('aria-describedby', existingDesc ? (existingDesc + ' ' + hintId) : hintId);
		} else {
			ctrlAttrs['aria-describedby'] = hintId;
		}
	}

	var ctrlChildren = [];
	if (Array.isArray(controlEl)) {
		for (var i = 0; i < controlEl.length; i++) {
			if (controlEl[i] != null && controlEl[i] !== false) ctrlChildren.push(controlEl[i]);
		}
	} else if (controlEl != null && controlEl !== false) {
		ctrlChildren.push(controlEl);
	}
	if (hintEl) ctrlChildren.push(hintEl);

	var rowClasses = ['xui-form-row'];
	if (opts.alignTop) rowClasses.push('align-top');
	if (opts.className) {
		var extraCls = String(opts.className).trim();
		if (extraCls) rowClasses.push(extraCls);
	}

	var rowAttrs = { 'class': rowClasses.join(' ') };
	if (opts.settingKey) {
		rowAttrs['data-setting-key'] = String(opts.settingKey);
	}

	return E('div', rowAttrs, [
		E(targetControl ? 'label' : 'span', labelAttrs, labelText != null ? labelText : ''),
		E('div', ctrlAttrs, ctrlChildren)
	]);
}

/* =========================================================================
 * 6. Semantic Heading Helper
 * ========================================================================= */

function makeHeading(level, text, attrs) {
	var lvl = Math.max(2, Math.min(4, Math.floor(Number(level) || 2)));
	var merged = {};
	if (attrs && typeof attrs === 'object') {
		Object.keys(attrs).forEach(function(key) {
			merged[key] = attrs[key];
		});
	}
	merged['class'] = merged['class']
		? ('obs-heading ' + String(merged['class']).trim())
		: 'obs-heading';
	return E('h' + lvl, merged, text != null ? text : '');
}

/* =========================================================================
 * 7. Horizontal Scroll Fade Fallback (for browsers without scroll() timeline)
 * ========================================================================= */

function attachScrollFadeFallback(scrollerEl) {
	if (!scrollerEl || scrollerEl.nodeType !== 1) {
		return function() {};
	}

	scrollerEl.classList.add('obs-scroll-fade-x');

	if (scrollerEl._obsFadeObs) {
		try { scrollerEl._obsFadeObs.disconnect(); } catch (_) {}
		scrollerEl._obsFadeObs = null;
	}

	var hasScrollTimeline = typeof CSS !== 'undefined' &&
		typeof CSS.supports === 'function' &&
		CSS.supports('animation-timeline', 'scroll()');

	if (hasScrollTimeline || typeof IntersectionObserver !== 'function') {
		return function() {};
	}

	var first = scrollerEl.firstElementChild;
	var last = scrollerEl.lastElementChild;
	if (!first || !last) {
		scrollerEl.classList.remove('more-start', 'more-end');
		return function() {};
	}

	var obs = new IntersectionObserver(function(entries) {
		for (var i = 0; i < entries.length; i++) {
			var entry = entries[i];
			if (entry.target === first) {
				scrollerEl.classList.toggle('more-start', !entry.isIntersecting);
			}
			if (entry.target === last) {
				scrollerEl.classList.toggle('more-end', !entry.isIntersecting);
			}
		}
	}, {
		root: scrollerEl,
		threshold: 1,
		rootMargin: '1px'
	});

	obs.observe(first);
	if (last !== first) {
		obs.observe(last);
	}

	scrollerEl._obsFadeObs = obs;

	return function disconnect() {
		try { obs.disconnect(); } catch (_) {}
		if (scrollerEl._obsFadeObs === obs) {
			scrollerEl._obsFadeObs = null;
		}
		scrollerEl.classList.remove('more-start', 'more-end');
	};
}

function setStatus(el, tone, text) {
	if (el.getAttribute('data-status') !== tone) el.setAttribute('data-status', tone);
	var first = el.firstElementChild;
	var label = first && first.classList.contains('obs-status-label') ? first : el;
	if (label.textContent !== text) label.textContent = text;
}

function makeStatus(tone, text, attrs) {
	var options = Object.assign({}, attrs);
	options['class'] = 'obs-status' + (options['class'] ? ' ' + options['class'] : '');
	var el = E('span', options, E('span', { 'class': 'obs-status-label' }));
	setStatus(el, tone, text);
	return el;
}

return baseclass.extend({
	openDialog: openDialog,
	openConfirm: openConfirm,
	bindPopover: bindPopover,
	hasOpenPopover: hasOpenPopover,
	beforePopoverRender: beforePopoverRender,
	buildPopoverMenu: buildPopoverMenu,
	makeSwitch: makeSwitch,
	setSwitchState: setSwitchState,
	makeStatus: makeStatus,
	setStatus: setStatus,
	formRow: formRow,
	makeHeading: makeHeading,
	attachScrollFadeFallback: attachScrollFadeFallback
});
