/**
 * Where the palette's panel fits: the room between the field and the edge of the visible screen (virtual keyboard included). The panel never
 * exceeds it, and opens upwards when there is little room below and more above.
 */
const LOW = 120; // below this room under the field, the other side is used when it has more
/** A short panel keeps the room for the options: the filter chips (also on the results page) step aside below this height. */
export const SHORT_PANEL = 240;

export class PanelLayout {
	/** Room for the panel (px); undefined until measured. */
	max = $state<number>();
	/** Little room below the field (low window, virtual keyboard) and more above: the panel opens upwards. */
	above = $state(false);

	measure = (wrap: HTMLElement | null) => {
		if (!wrap) return;
		const vv = window.visualViewport;
		const r = wrap.getBoundingClientRect(), seen = vv ? vv.offsetTop + vv.height : innerHeight;
		const below = seen - r.bottom - 12, over = r.top - (vv?.offsetTop ?? 0) - 12;
		this.above = below < LOW && over > below;
		// no minimum: a floor taller than the visible space (landscape phone, virtual keyboard) would push the options off screen
		this.max = Math.max(0, Math.min(this.above ? over : below, 560));
	};

	/** Measures now and on every change of the visible area; returns the stop (the cleanup of the effect that calls it). */
	track(wrap: () => HTMLElement | null): () => void {
		const run = () => this.measure(wrap());
		const vv = window.visualViewport;
		run();
		vv?.addEventListener("resize", run);
		vv?.addEventListener("scroll", run);
		addEventListener("resize", run);
		addEventListener("scroll", run, { passive: true });
		return () => {
			vv?.removeEventListener("resize", run);
			vv?.removeEventListener("scroll", run);
			removeEventListener("resize", run);
			removeEventListener("scroll", run);
		};
	}
}
