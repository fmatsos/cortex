// Theme: follows the system by default; the command palette can force light or dark (remembered in localStorage).
import { storageKey } from "./storage";
import { t } from "./i18n/index";

const KEY = storageKey("theme");
const MODES = ["system", "dark", "light"] as const;
export type Mode =(typeof MODES)[number];
let mode = $state<Mode>("system");

/** In the Android app the status bar draws over the page: its icons follow the chosen theme (a forced one differs from the system's, which is what "DEFAULT" follows). A no-op on the web. */
const bars = () => {
	try { void Promise.resolve((window as { Capacitor?: { Plugins?: { SystemBars?: { setStyle(o: { style: string }): unknown } } } }).Capacitor?.Plugins?.SystemBars?.setStyle({ style: { system: "DEFAULT", dark: "DARK", light: "LIGHT" }[mode] })).catch(() => {}); } catch { /* not the app */ }
};

const apply = () => {
	if (mode === "system") document.documentElement.removeAttribute("data-theme");
	else document.documentElement.setAttribute("data-theme", mode);
	bars();
	window.dispatchEvent(new Event("themechange")); // the graph re-reads its colors
};

export const theme = {
	get mode() { return mode; },
	get label() { return { system: t("theme.system"), dark: t("theme.dark"), light: t("theme.light") }[mode]; },
	init() { try { const v = localStorage.getItem(KEY); if (v === "dark" || v === "light") { mode = v; bars(); } } catch { /* ignored */ } },
	cycle() { this.set(MODES[(MODES.indexOf(mode) + 1) % MODES.length]); },
	/** Explicit choice (header selector); "system" removes `data-theme` and follows the system. */
	set(m: Mode) {
		mode = m;
		try { mode === "system" ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, mode); } catch { /* ignored */ }
		apply();
	},
};
