import type { PlayerItemView } from "./types";

export function formatDuration(milliseconds: number | null | undefined): string {
  const safeValue = Number.isFinite(milliseconds) ? Math.max(0, milliseconds ?? 0) : 0;
  const totalSeconds = Math.floor(safeValue / 1_000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function itemArtist(item: PlayerItemView | null | undefined): string {
  return item?.subtitle || "未知艺人";
}

export function itemAlbum(item: PlayerItemView | null | undefined): string {
  return item?.album ?? (item?.type === "episode" ? item.subtitle : "");
}

export function itemArtwork(item: PlayerItemView | null | undefined): string | undefined {
  return item?.imageUrl ?? undefined;
}
