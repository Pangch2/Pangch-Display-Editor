import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Asset index of the client jar main.ts downloads (26.4-snapshot-8); sounds.json and the .ogg files are only there, not in the jar.
const assetIndexUrl = 'https://piston-meta.mojang.com/v1/packages/cfd8fc68af4ec633025523be2214337b2c1aa96f/36.json';
type AssetIndex = { objects: Record<string, { hash: string; size: number }> };

async function download(url: string, sha1: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Sound download failed (${response.status}): ${url}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (createHash('sha1').update(data).digest('hex') !== sha1) throw new Error(`Sound checksum mismatch: ${url}`);
  return data;
}

// Read from the cache, or download, check and write it through a temporary file so a cut-off write is never read back.
async function cached(file: string, url: string, sha1: string): Promise<Buffer> {
  try {
    return await fs.readFile(file);
  } catch {
    const data = await download(url, sha1);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.tmp`, data);
    await fs.rename(`${file}.tmp`, file);
    return data;
  }
}

let index: Promise<AssetIndex> | undefined;
const pending = new Map<string, Promise<Buffer>>();

/** sounds.json or one .ogg of the vanilla sounds, downloaded once into `cacheDir`/sounds by its hash. */
export async function readMinecraftSoundAsset(cacheDir: string, name: unknown): Promise<Buffer> {
  if (typeof name !== 'string' || (name !== 'minecraft/sounds.json' && !/^minecraft\/sounds\/[a-z0-9_./-]+\.ogg$/.test(name))) throw new Error('Invalid sound asset name.');
  const directory = path.join(cacheDir, 'sounds');
  index ??= cached(path.join(directory, 'index.json'), assetIndexUrl, assetIndexUrl.split('/').slice(-2)[0])
    .then(data => JSON.parse(data.toString('utf8')) as AssetIndex)
    .catch(error => { index = undefined; throw error; });
  const entry = (await index).objects[name];
  if (!entry || !/^[0-9a-f]{40}$/.test(entry.hash)) throw new Error(`Unknown sound asset: ${name}`);
  let job = pending.get(entry.hash);
  if (!job) {
    job = cached(path.join(directory, entry.hash), `https://resources.download.minecraft.net/${entry.hash.slice(0, 2)}/${entry.hash}`, entry.hash)
      .finally(() => pending.delete(entry.hash));
    pending.set(entry.hash, job);
  }
  return job;
}
