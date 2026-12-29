// Both the view-only computer preview and interactive devices use these overlays.
export const reveal =
  "opacity-0 transition-opacity group-hover/player:opacity-100 group-has-[:focus-visible]/player:opacity-100 [@media(hover:none)]:opacity-100";
export const control =
  "pointer-events-auto grid size-7 shrink-0 place-items-center rounded-full bg-black/55 text-white shadow-md backdrop-blur-md hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-white";
