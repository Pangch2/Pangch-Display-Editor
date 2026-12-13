import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { constants, zstdCompressSync } from 'node:zlib';

export type ProjectSaveResult = { success: boolean; canceled?: boolean; path?: string; error?: string };

const zstdOptions = { params: { [constants.ZSTD_c_compressionLevel]: 3, [constants.ZSTD_c_checksumFlag]: 1 } };

export function compressPdeProject(data: Uint8Array): Buffer<ArrayBuffer> {
    return zstdCompressSync(data, zstdOptions);
}

// The sync call on a worker: zlib's async zstd stream frames the same data differently (and appends an empty frame).
const compressWorker = `const { parentPort, workerData } = require('node:worker_threads');
parentPort.postMessage(require('node:zlib').zstdCompressSync(workerData.data, workerData.options));`;

/** compressPdeProject's bytes, off the main process thread so a large project doesn't freeze the window. */
export function compressPdeProjectAsync(data: Uint8Array): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const worker = new Worker(compressWorker, { eval: true, workerData: { data, options: zstdOptions } });
        worker.once('message', (result: Uint8Array) => resolve(Buffer.from(result.buffer, result.byteOffset, result.byteLength)));
        worker.once('error', reject);
        worker.once('exit', code => reject(new Error(`zstd worker exited (${code})`)));
    });
}

export class ProjectFileStore {
    private paths = new Map<string, { path: string; name: string }>();
    private activeProjectId: string | undefined;
    private revision = 0;
    private saving = false;

    setActiveProject(id: string): void {
        if (typeof id !== 'string' || !id || id.length > 128) throw new Error('Invalid project ID');
        this.activeProjectId = id;
        this.revision++;
    }

    /** Remembers the .pde a project was opened from so a normal save replaces it; other paths are forgotten. */
    rememberProject(id: string, filePath: unknown, name: unknown): void {
        if (typeof filePath === 'string' && typeof name === 'string' && path.isAbsolute(filePath)
            && path.extname(filePath).toLowerCase() === '.pde') this.paths.set(id, { path: filePath, name });
        else this.paths.delete(id);
    }

    forgetProject(id: string): void {
        this.paths.delete(id);
        if (id === this.activeProjectId) {
            this.activeProjectId = undefined;
            this.revision++;
        }
    }

    async save(id: string, name: string, data: Uint8Array, choosePath: (name: string, directory?: string) => Promise<string | undefined>, saveAs = false): Promise<ProjectSaveResult> {
        if (this.saving || id !== this.activeProjectId) return { success: false, canceled: true };
        if (typeof name !== 'string' || !(data instanceof Uint8Array) || data.length === 0) return { success: false, error: 'Invalid project save data' };
        this.saving = true;
        const revision = this.revision;
        let temporaryPath: string | undefined;
        try {
            // A renamed project asks again, starting in the folder of its current file.
            const known = this.paths.get(id);
            const selected = !saveAs && known?.name === name ? known.path
                : await choosePath(name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'project', known && path.dirname(known.path));
            if (!selected || revision !== this.revision) return { success: false, canceled: true };
            const target = path.extname(selected).toLowerCase() === '.pde' ? selected : selected + '.pde';
            const compressed = compressPdeProject(data);
            temporaryPath = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
            const file = await fs.open(temporaryPath, 'wx');
            try { await file.writeFile(compressed); await file.sync(); } finally { await file.close(); }
            if (revision !== this.revision) return { success: false, canceled: true };
            await fs.rename(temporaryPath, target);
            temporaryPath = undefined;
            this.paths.set(id, { path: target, name });
            return { success: true, path: target };
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        } finally {
            if (temporaryPath) await fs.unlink(temporaryPath).catch(() => {});
            this.saving = false;
        }
    }
}
