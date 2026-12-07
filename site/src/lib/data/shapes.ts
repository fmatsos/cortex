import type { Change } from "../changes.js";
import type { MaintenanceData, PathData } from "../paths.js";
import type { ReviewItem } from "../review-queue.js";
import type { LogEntryData } from "../types.js";
import { logSearch } from "./log-search.js";

// What the list routes read, from the body of the endpoint (the live one or the mirror: the same shape, the lists whole). One mapping for both sources.
export type TagCount = { tag: string; slug: string; count: number };
export type PathSummary = { slug: string; title: string; goal: string; steps: number };
type Body = Record<string, any>;

export const tagsOf = (b: Body): TagCount[] => b.items;
export const logOf = (b: Body): LogEntryData[] => b.items.map((e: Omit<LogEntryData, "search">) => ({ ...e, search: logSearch(e) }));
export const changesOf = (b: Body): Change[] => b.items;
export const reviewOf = (b: Body): { enabled: boolean; items: ReviewItem[] } => ({ enabled: b.enabled, items: b.items });
export const maintenanceOf = (b: Body): MaintenanceData => ({ orphans: b.orphans.items, broken: b.broken.items, stale: b.stale.items, raw: b.raw, staleDays: b.staleDays, review: b.review });
export const pathsOf = (b: Body): PathSummary[] => b.items.map((p: Body) => ({ slug: p.slug, title: p.title, goal: p.goal, steps: p.stepCount }));
export const pathOf = (b: Body): PathData => b.path;
