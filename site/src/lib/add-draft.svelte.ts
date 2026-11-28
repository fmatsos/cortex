import { BLANK, isBlank, readDraft, switchPlan, writeDraft, type Fields, type Kind } from "./add-draft";
import { t } from "./i18n/index";

/**
 * The draft of one tab of the Add page (a note, a resource), tied to its destination: the fields, where they are kept (`to`), whether this browser keeps
 * them, and the one decision the destination can ask of the visitor (the target already has a draft). The rules:
 * - the draft on screen is saved under the destination it will be sent to; it is never written or removed anywhere else by an effect;
 * - changing the destination to a space with no draft of its own moves the text there (told: the old destination's draft is removed), to a space with a draft
 *   while the fields are empty shows that draft, and while they are not asks (`conflict`): open the target's draft (yours stays kept for the old
 *   destination) or keep your text (it replaces the target's draft, the old one is removed).
 */
export class AddDraft<T extends Fields> {
	fields = $state() as T;
	to = $state("");
	/** False when the browser refused to keep the draft (storage full, blocked): said on the page. */
	kept = $state(true);
	/** What the last change of destination did, in words (told by the page). */
	notice = $state("");
	/** The destination the visitor asked for while it has a draft of its own and the fields have text: waiting for the choice. */
	conflict = $state<string | undefined>();
	private ready = false;
	private kind: Kind;
	private label: (name: string) => string;

	constructor(kind: Kind, to: string, label: (name: string) => string) {
		this.kind = kind;
		this.label = label;
		this.fields = { ...BLANK[kind] } as unknown as T;
		this.to = to;
	}

	/** Reads the draft of the destination (once the page is in the browser). */
	start() {
		const d = readDraft(this.kind, this.to);
		if (d) this.fields = { ...this.fields, ...d };
		this.ready = true;
	}

	/** Keeps the fields under the destination (an effect calls it with them as dependencies). */
	persist() {
		const copy = { ...this.fields }, to = this.to;
		if (!this.ready) return; // before the stored draft is read, the empty fields would erase it
		this.kept = writeDraft(this.kind, to, copy);
	}

	/** After a send: the draft of the destination is gone, the fields are blank. */
	clear() {
		this.fields = { ...BLANK[this.kind] } as unknown as T;
		this.notice = "";
		writeDraft(this.kind, this.to, this.fields);
	}

	choose(name: string) {
		if (name === this.to) return;
		const plan = switchPlan(this.kind, name, this.fields);
		if (plan.how === "conflict") { this.conflict = name; return; }
		this.apply(name, plan.how === "load" ? "open" : "keep", plan.theirs);
	}

	/** The visitor's answer to a conflict (`open` the target's draft, `keep` their own text), or `undefined` to stay where they were. */
	answer(how: "open" | "keep" | undefined) {
		const name = this.conflict;
		this.conflict = undefined;
		if (!name || !how) return;
		this.apply(name, how, readDraft(this.kind, name));
	}

	private apply(name: string, how: "open" | "keep", theirs: Fields | undefined) {
		const from = this.to;
		if (how === "open" && theirs) {
			this.fields = { ...this.fields, ...theirs };
			this.notice = isBlank(this.fields) ? "" : t("add.destination.loaded", { space: this.label(name), from: this.label(from) });
		} else if (!isBlank(this.fields)) {
			writeDraft(this.kind, from, { ...BLANK[this.kind] }); // moved: the old destination no longer holds it
			this.notice = t("add.destination.moved", { space: this.label(name) });
		} else this.notice = "";
		this.to = name;
		if (!this.ready) return;
		this.kept = writeDraft(this.kind, name, { ...this.fields });
	}
}
