// The corner notification popover (opened by background.ts, resized by notify.tsx).
import type { Popover } from "@owlbear-rodeo/sdk";

export const NOTIFY_POPOVER_ID = "com.fate-roller/notify";
export interface Size {
  width: number;
  height: number;
}

/** Idle: the popover takes no space at all, so the table stays fully clickable. */
export const EMPTY_SIZE: Size = { width: 0, height: 0 };

/**
 * Popover size = the card's measured size, nothing more: no reserved strip above it, no margins.
 * (A fixed 258×124 used to leave ~64 px of empty popover above a 60 px card.)
 */
export function fitSize(card: { width: number; height: number }): Size {
  return { width: Math.ceil(card.width), height: Math.ceil(card.height) };
}

/** Bottom-right corner, no paper, never auto-closes. Kept off the window edges by marginThreshold. */
export const NOTIFY_POPOVER: Popover = {
  id: NOTIFY_POPOVER_ID,
  url: "/notify.html",
  width: 0,
  height: 0,
  anchorOrigin: { horizontal: "RIGHT", vertical: "BOTTOM" },
  transformOrigin: { horizontal: "RIGHT", vertical: "BOTTOM" },
  disableClickAway: true,
  hidePaper: true,
  // Distance from the window edges, applied by Owlbear to the popover itself: moves the card away from
  // the corner without adding empty popover area around it (which would show as a dark band).
  marginThreshold: 40,
};
