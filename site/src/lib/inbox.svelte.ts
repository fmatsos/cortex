import { api, ApiError } from "./api";
import { t } from "./i18n/index";
import { spaceApi } from "./space";

/** One entry stuck in the space's `inbox/`, as `GET /api/inbox` of `cortex serve` (src/serve.ts) tells: a share whose source could not be added. */
export type InboxItem = { name: string; kind?: "url" | "file"; url?: string; reason?: string; since: string };

const asItems = (v: unknown): InboxItem[] | undefined => {
	const items = (v as { items?: unknown } | null)?.items;
	if (!Array.isArray(items)) return;
	return items.filter((i): i is InboxItem => !!i && typeof i.name === "string" && typeof i.since === "string");
};

/** The additions that failed and wait in the inbox ("Ajouts en échec" of the queue page). 401, 403 and 404 mean no section: it stays hidden. */
class InboxState {
	items = $state<InboxItem[]>([]);
	/** The text of the polite live region: what a removal did. */
	announce = $state("");
	private probed = false;

	async probe() {
		if (this.probed) return;
		this.probed = true;
		try { this.items = asItems(await api(spaceApi("/api/inbox"))) ?? []; }
		catch (e) { this.items = []; this.probed = !(e instanceof ApiError && e.status === 0); } // a network failure is asked again at the next page view
	}

	async remove(item: InboxItem) {
		try {
			this.items = asItems(await api(spaceApi(`/api/inbox?name=${encodeURIComponent(item.name)}`), { method: "DELETE" })) ?? this.items;
			this.announce = t("inbox.removed", { item: item.url ?? item.name });
		} catch (e) { this.announce = e instanceof ApiError && e.detail ? e.detail : t("inbox.removeFailed"); }
	}
}

export const inbox = new InboxState();
