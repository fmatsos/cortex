/**
 * Before a modal dialog opens (`showModal()`): the layers of our own interface that would end up under it or beside it are closed, so that
 * one modal is on screen at a time. An auto popover (menu, table of contents, citation) is hidden; another modal dialog is closed, unless it
 * holds this one or says `data-stays` (the assistant's drawer: its own dialogs, the name of a conversation, the confirmations, open over it). The manual popovers (the build
 * notice, the offline toast) are not layers of the visitor's own making: they stay.
 */
export function clearLayers(el: HTMLElement): void {
	try {
		for (const p of document.querySelectorAll<HTMLElement>(":popover-open")) if (p.popover === "auto" && !p.contains(el)) p.hidePopover();
	} catch { /* no popover API: nothing to close */ }
	for (const d of document.querySelectorAll<HTMLDialogElement>("dialog:modal")) if (d !== el && !d.contains(el) && !d.hasAttribute("data-stays")) d.close();
}
