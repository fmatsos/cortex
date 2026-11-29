import type { Item } from "./palette-items";

/**
 * The keyboard of the palette (the field's `keydown`, the focus leaving the group, Escape from the panel). It holds no state: everything it
 * reads or changes is the component's, through `KeyEnv`.
 */
export type KeyEnv = {
	open: boolean;
	setOpen(open: boolean): void;
	items: Item[];
	/** The active option (-1: none), always an index of `items`. */
	act: number;
	cur: Item | undefined;
	setActive(i: number): void;
	/** Scrolls the active option into view once the list is drawn. */
	reveal(): void;
	value: string;
	canAsk: boolean;
	askNow(): void;
	submit(): void;
	toggleFav(id: string): void;
	copy(d: NonNullable<Item["doc"]>): void;
	setValue(v: string): void;
	field(): HTMLInputElement | null;
	wrap(): HTMLElement | null;
};

/** `env` is read at each event: pass a function that builds it from the current state. */
export function paletteKeys(env: () => KeyEnv) {
	function onkeydown(e: KeyboardEvent) {
		const k = env();
		// Ctrl/Cmd+Enter takes the raw typed text to the assistant, even over a highlighted suggestion
		if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.isComposing && k.canAsk && k.value.trim()) { e.preventDefault(); k.askNow(); return; }
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			if (!k.items.length) return;
			e.preventDefault();
			k.setOpen(true);
			const n = k.items.length, d = e.key === "ArrowDown" ? 1 : -1;
			k.setActive(k.act < 0 ? (d > 0 ? 0 : n - 1) : (k.act + d + n) % n);
			k.reveal();
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (k.open && k.cur) k.cur.run(e.ctrlKey || e.metaKey);
			else k.submit();
		} else if (e.key === "Escape") {
			// ours alone: a search field also clears itself on Escape (native), which would reopen the panel just closed
			e.preventDefault();
			if (k.open && k.items.length) k.setOpen(false);
			else k.setValue("");
			k.setActive(-1);
		} else if (e.altKey && k.cur?.doc) {
			// actions on the selected result (key code: Alt+letter produces another character on macOS)
			if (e.code === "KeyF") { e.preventDefault(); k.toggleFav(k.cur.doc.id); }
			else if (e.code === "KeyC") { e.preventDefault(); k.copy(k.cur.doc); }
		}
	}
	// the panel closes when focus leaves the field + panel group (Tab to the chips does not close it)
	const onfocusout = (e: FocusEvent) => {
		const k = env();
		if (!k.wrap()?.contains(e.relatedTarget as Node | null)) { k.setOpen(false); k.setActive(-1); }
	};
	const wrapKeys = (e: KeyboardEvent) => {
		const k = env();
		if (e.key === "Escape" && e.target !== k.field()) { k.field()?.focus(); k.setOpen(false); k.setActive(-1); } // focus first: the field opens the panel when it takes the focus
	};
	return { onkeydown, onfocusout, wrapKeys };
}
