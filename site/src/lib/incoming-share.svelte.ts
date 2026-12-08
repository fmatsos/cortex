import { consumeShare, hasContent, parseIncoming, type Incoming, type RawShare } from "./incoming-share";

/**
 * The share received from another app, waiting for the visitor to send it or ignore it. Its own state, never a draft (add-draft.svelte.ts): what the visitor
 * saved in the forms is left as it is. It stays here until it is sent or ignored, so that a visitor who must sign in first finds it after.
 */
class IncomingShare {
	current = $state<Incoming>();
	/** Takes a share from the plugin; false when it is the one already held, or one without content. */
	receive(raw: RawShare): boolean {
		const next = parseIncoming(raw);
		if (!hasContent(next) || (this.current && raw.id !== undefined && raw.id === this.current.id)) return false;
		this.current = next;
		return true;
	}
	/** Sent: the native side forgets it (its copies of the files are deleted); the panel keeps showing its receipt until the visitor closes it (`done`). */
	settle() { void consumeShare(); }
	/** Sent and closed, or ignored: gone here and on the native side. */
	done() {
		this.current = undefined;
		void consumeShare();
	}
}
export const incomingShare = new IncomingShare();
