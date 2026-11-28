import { siteBase, toRoute } from "./links";
import { rootOf } from "./search-context";

/**
 * The queue of the space an addition went to: this site's own page when it is the space of the page, else that space's site (beside this one under the
 * server's root, a full page load as for a hit in another space). Browser side only (it reads where the site is mounted).
 */
export const queueHref = (destination: string, current: string): string => (!destination || destination === current ? toRoute("/queue") : `${rootOf(siteBase())}/s/${destination}/queue/`);
