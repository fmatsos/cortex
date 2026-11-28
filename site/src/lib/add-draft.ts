import { storageKey } from "./storage";

/**
 * The drafts of the Add page, kept in this browser per kind (a note, a resource) and per destination space: `cortex:add-note@pro`, `cortex:add-resource@pro`
 * (`cortex:add-note` where the site has no spaces). Pure, the storage is passed in, and nothing throws: a browser that refuses storage keeps no draft.
 */
export type Kind = "note" | "resource";
export type Fields = Record<string, string>;
export const BLANK = { note: { title: "", body: "", why: "" }, resource: { url: "", why: "" } } as const;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const here = (): Store | undefined => { try { return globalThis.localStorage; } catch { return undefined; } };

export const draftKey = (kind: Kind, destination: string, storage: Store | undefined = here()): string => `${storageKey(`add-${kind}`, storage)}${destination ? `@${destination}` : ""}`;
export const isBlank = (f: Fields): boolean => Object.values(f).every((v) => !v);
export const sameFields = (a: Fields, b: Fields): boolean => Object.keys({ ...a, ...b }).every((k) => (a[k] ?? "") === (b[k] ?? ""));

/** The draft kept for this kind and destination: only strings of the kind's fields count; nothing (or only blanks) is no draft. */
export function readDraft(kind: Kind, destination: string, storage: Store | undefined = here()): Fields | undefined {
	try {
		const raw = JSON.parse(storage?.getItem(draftKey(kind, destination, storage)) ?? "null") as Record<string, unknown> | null;
		if (!raw || typeof raw !== "object") return undefined;
		const out: Fields = {};
		for (const k of Object.keys(BLANK[kind])) out[k] = typeof raw[k] === "string" ? (raw[k] as string) : "";
		return isBlank(out) ? undefined : out;
	} catch { return undefined; }
}

/**
 * Keeps these fields as the draft of this kind and destination (blank fields remove it). False when there was something to keep and the browser
 * refused it: the page then says the draft is not kept on this device.
 */
export function writeDraft(kind: Kind, destination: string, fields: Fields, storage: Store | undefined = here()): boolean {
	try {
		const key = draftKey(kind, destination, storage);
		if (isBlank(fields)) { storage?.removeItem(key); return true; }
		if (!storage) return false;
		storage.setItem(key, JSON.stringify(fields));
		return true;
	} catch { return isBlank(fields); }
}

/**
 * What changing the destination does to the draft on screen (`current`), once the target's own draft is known:
 * - `empty`: nothing on screen and nothing kept for the target; `load`: nothing on screen, the target's draft is shown;
 * - `move`: the text on screen goes to the target (it had no draft of its own, or the very same text); `conflict`: both have text, the visitor chooses.
 * Nothing is written or removed here: the old destination's draft stays until the visitor's choice says otherwise.
 */
export function switchPlan(kind: Kind, to: string, current: Fields, storage: Store | undefined = here()): { how: "empty" | "load" | "move" | "conflict"; theirs?: Fields } {
	const theirs = readDraft(kind, to, storage);
	if (isBlank(current)) return theirs ? { how: "load", theirs } : { how: "empty" };
	if (!theirs || sameFields(theirs, current)) return { how: "move" };
	return { how: "conflict", theirs };
}
