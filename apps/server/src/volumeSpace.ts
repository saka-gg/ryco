import { statfs } from "node:fs/promises";

/**
 * Space on the volume holding a directory, from one `statfs`. Free counts only what this user may
 * still write (`bavail`), not blocks reserved for root.
 *
 * @module volumeSpace
 */
export interface VolumeSpace {
  readonly freeBytes: number;
  readonly totalBytes: number;
}

export async function readVolumeSpace(directory: string): Promise<VolumeSpace> {
  const info = await statfs(directory);
  const blockSize = Number(info.bsize);
  return {
    freeBytes: Number(info.bavail) * blockSize,
    totalBytes: Number(info.blocks) * blockSize,
  };
}

/** Bytes this user may still write on the volume holding `directory`. */
export async function freeBytesOnVolume(directory: string): Promise<number> {
  return (await readVolumeSpace(directory)).freeBytes;
}
