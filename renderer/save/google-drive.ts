import { dialog, ipcMain, safeStorage, type BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { browserLogin } from '../player-head-service/browser-login.js';
import { accountFilePath, readAccountFile, writeAccountFile } from '../player-head-service/minecraft-account.js';
import { secureStorage } from '../player-head-service/mineskin-key-store.js';
import { compressPdeProjectAsync, type ProjectSaveResult } from './project-file-store.js';

const accountFile = 'pde-google-account.json';
const filesUrl = 'https://www.googleapis.com/drive/v3/files';
const uploadUrl = 'https://www.googleapis.com/upload/drive/v3/files';
const folderType = 'application/vnd.google-apps.folder';
const transferTimeout = 600000;

export type DriveFile = { id: string; name: string; modifiedTime: string; md5Checksum?: string; trashed?: boolean };
/** The Drive file a project was opened from or last saved to; md5 is of the content PDE last saw there. */
export type DriveLink = { id: string; name: string; md5: string };
/** fileName: the Drive file the asked-about project saves to. */
export type DriveState = { success: boolean; error?: string; email?: string; files?: DriveFile[]; fileName?: string };
type Session = { refreshToken: string; email: string };

const md5 = (data: Uint8Array): string => createHash('md5').update(data).digest('hex');

async function send(url: string, init: RequestInit): Promise<Response> {
    try { return await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(30000) }); }
    catch (error) {
        if (error instanceof TypeError || (error as Error).name === 'TimeoutError') throw new Error('구글에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.');
        throw error;
    }
}

export class GoogleDrive {
    private session?: Session;
    private access?: { token: string; expiresAt: number };
    private links = new Map<string, DriveLink>();
    private ready?: Promise<void>;
    private loginController?: AbortController;
    private folderId?: string;
    private findingFolder?: Promise<string>;

    constructor(private credentialsPath: string, private confirmOverwrite: (file: DriveFile) => Promise<boolean>) {}

    private restore(): Promise<void> {
        return this.ready ??= (async () => {
            const stored = await readAccountFile<{ encrypted: string }>(accountFile);
            if (!stored) return;
            await secureStorage();
            this.session = JSON.parse((await safeStorage.decryptStringAsync(Buffer.from(stored.encrypted, 'base64'))).result);
        })().catch(error => { this.ready = undefined; throw error; });
    }

    private async credentials(): Promise<{ client_id: string; client_secret: string }> {
        const file = await fs.readFile(this.credentialsPath, 'utf8').then(JSON.parse, () => undefined);
        if (typeof file?.installed?.client_id !== 'string') throw new Error('구글 로그인 설정(hardcoded/google-oauth.json)이 없습니다. README의 구글 드라이브 설정을 확인해 주세요.');
        return { client_id: file.installed.client_id, client_secret: file.installed.client_secret ?? '' };
    }

    private async tokens(parameters: Record<string, string>, signal?: AbortSignal): Promise<{ refresh_token?: string }> {
        const response = await send('https://oauth2.googleapis.com/token', {
            method: 'POST', body: new URLSearchParams({ ...await this.credentials(), ...parameters }), signal
        });
        const body = await response.json() as { access_token: string; expires_in: number; refresh_token?: string; error?: string };
        if (!response.ok) throw Object.assign(new Error(`구글 로그인 실패 (${body.error ?? `HTTP ${response.status}`})`), { code: body.error });
        this.access = { token: body.access_token, expiresAt: Date.now() + body.expires_in * 1000 - 60000 };
        return body;
    }

    private async accessToken(): Promise<string> {
        if (!this.access || Date.now() >= this.access.expiresAt) {
            if (!this.session) throw new Error('구글 드라이브에 로그인해 주세요.');
            try { await this.tokens({ grant_type: 'refresh_token', refresh_token: this.session.refreshToken }); }
            catch (error) {
                if ((error as { code?: string }).code !== 'invalid_grant') throw error;
                await this.forgetAccount();
                throw new Error('구글 로그인이 만료되었습니다. 파일 → 구글 드라이브에서 다시 로그인해 주세요.');
            }
        }
        return this.access!.token;
    }

    private async request(url: string, init: RequestInit = {}, retry = true): Promise<Response> {
        const response = await send(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${await this.accessToken()}` } });
        if (response.ok) return response;
        if (response.status === 401 && retry) {
            this.access = undefined;
            return this.request(url, init, false);
        }
        const detail = await response.json().then(body => (body as { error?: { message?: string } }).error?.message, () => undefined);
        throw Object.assign(new Error(`구글 드라이브 요청 실패 (HTTP ${response.status})${detail ? `: ${detail}` : ''}`), { status: response.status });
    }

    private async json<T>(url: string, init?: RequestInit): Promise<T> {
        return await (await this.request(url, init)).json() as T;
    }

    /** A file or folder PDE can still use; undefined when it was deleted or trashed. */
    private async file(id: string): Promise<DriveFile | undefined> {
        try {
            const file = await this.json<DriveFile>(`${filesUrl}/${encodeURIComponent(id)}?fields=id,name,md5Checksum,modifiedTime,trashed`);
            return file.trashed ? undefined : file;
        } catch (error) {
            if ((error as { status?: number }).status === 404) return undefined;
            throw error;
        }
    }

    private async search(q: string, orderBy: string): Promise<DriveFile[]> {
        // shortcut: only the first 1000 matches, follow nextPageToken when someone keeps more projects than that.
        const query = new URLSearchParams({ q, orderBy, pageSize: '1000', fields: 'files(id,name,md5Checksum,modifiedTime)' });
        return (await this.json<{ files: DriveFile[] }>(`${filesUrl}?${query}`)).files;
    }

    /** The PDE folder, created when missing. The drive.file scope only shows folders this app made. */
    private folder(): Promise<string> {
        return this.findingFolder ??= (async () => {
            // Search can lag behind a folder that was just created, so the known one is checked by id.
            if (this.folderId && await this.file(this.folderId)) return this.folderId;
            const [found] = await this.search(`name = 'PDE' and mimeType = '${folderType}' and trashed = false`, 'createdTime');
            return this.folderId = (found ?? await this.json<DriveFile>(filesUrl, {
                method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify({ name: 'PDE', mimeType: folderType })
            })).id;
        })().finally(() => { this.findingFolder = undefined; });
    }

    private async list(folder: string): Promise<DriveFile[]> {
        return (await this.search(`'${folder}' in parents and trashed = false`, 'modifiedTime desc')).filter(file => /\.pde$/i.test(file.name));
    }

    private async forgetAccount(): Promise<void> {
        await fs.rm(accountFilePath(accountFile), { force: true });
        this.session = this.access = this.folderId = undefined;
    }

    get email(): string | undefined { return this.session?.email; }

    linkedName(projectId: string): string | undefined { return this.links.get(projectId)?.name; }

    /** Without a link the project saves to disk again. */
    link(projectId: string, link?: DriveLink): void {
        if (link && [link.id, link.name, link.md5].every(value => typeof value === 'string' && value)) this.links.set(projectId, link);
        else this.links.delete(projectId);
    }

    async state(projectId: string): Promise<Omit<DriveState, 'success'>> {
        await this.restore();
        return this.session ? { email: this.session.email, files: await this.list(await this.folder()), fileName: this.linkedName(projectId) } : {};
    }

    async login(): Promise<void> {
        if (this.loginController) throw new Error('이미 로그인하고 있습니다.');
        const controller = this.loginController = new AbortController();
        const timeout = setTimeout(() => controller.abort(new Error('로그인 시간이 초과되었습니다. 다시 시도해 주세요.')), 180000);
        try {
            const { client_id } = await this.credentials();
            const login = await browserLogin('https://accounts.google.com/o/oauth2/v2/auth',
                { client_id, scope: 'https://www.googleapis.com/auth/drive.file', prompt: 'select_account' }, controller.signal);
            const { refresh_token: refreshToken } = await this.tokens({ grant_type: 'authorization_code', ...login }, controller.signal);
            const { user } = await this.json<{ user: { emailAddress: string } }>('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { signal: controller.signal });
            if (!refreshToken || !user?.emailAddress) throw new Error('구글 로그인 응답이 올바르지 않습니다.');
            const session = { refreshToken, email: user.emailAddress };
            await secureStorage();
            const encrypted = (await safeStorage.encryptStringAsync(JSON.stringify(session))).toString('base64');
            controller.signal.throwIfAborted();
            await writeAccountFile(accountFile, { encrypted });
            this.session = session;
        } finally {
            clearTimeout(timeout);
            this.loginController = undefined;
            if (!this.session) this.access = undefined;
        }
    }

    cancelLogin(): void {
        this.loginController?.abort(new Error('로그인이 취소되었습니다.'));
    }

    /** Only forgets this device's login: revoking the grant would log the user out of PDE on every other device too. */
    async logout(): Promise<void> {
        await this.forgetAccount();
        this.links.clear();
    }

    async open(id: string, name: string): Promise<{ data: Uint8Array; link: DriveLink }> {
        const response = await this.request(`${filesUrl}/${encodeURIComponent(id)}?alt=media`, { signal: AbortSignal.timeout(transferTimeout) });
        const data = new Uint8Array(await response.arrayBuffer());
        return { data, link: { id, name, md5: md5(data) } };
    }

    async save(projectId: string, data: Uint8Array, fileName: string): Promise<ProjectSaveResult> {
        try {
            if (typeof projectId !== 'string' || typeof fileName !== 'string' || !(data instanceof Uint8Array) || !data.length) throw new Error('Invalid project save data');
            const name = `${fileName.trim().replace(/\.pde$/i, '') || 'project'}.pde`;
            const link = this.links.get(projectId);
            const folder = await this.folder();
            const current = (link?.name === name ? await this.file(link.id) : undefined) ?? (await this.list(folder)).find(file => file.name === name);
            // Another project's file, or this one changed on another device.
            const unchanged = !!current && link?.id === current.id && link.md5 === current.md5Checksum;
            if (current && !unchanged && !await this.confirmOverwrite(current)) return { success: false, canceled: true };
            const bytes = await compressPdeProjectAsync(data);
            const start = await this.request(`${uploadUrl}${current ? `/${encodeURIComponent(current.id)}` : ''}?uploadType=resumable`, {
                method: current ? 'PATCH' : 'POST',
                headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/octet-stream' },
                body: JSON.stringify(current ? {} : { name, parents: [folder] })
            });
            const session = start.headers.get('location');
            if (!session) throw new Error('구글 드라이브 업로드를 시작하지 못했습니다.');
            // shortcut: one PUT without resuming, send 256 KiB-multiple chunks when large projects fail on slow connections.
            const { id } = await this.json<DriveFile>(session, { method: 'PUT', body: new Uint8Array(bytes), signal: AbortSignal.timeout(transferTimeout) });
            this.links.set(projectId, { id, name, md5: md5(bytes) });
            return { success: true };
        } catch (error) {
            return { success: false, error: error instanceof Error ? error.message : String(error) };
        }
    }
}

export function registerGoogleDrive(win: BrowserWindow, credentialsPath: string): GoogleDrive {
    const drive = new GoogleDrive(credentialsPath, async file => (await dialog.showMessageBox(win, {
        type: 'warning', title: '구글 드라이브', buttons: ['덮어쓰기', '취소'], defaultId: 1, cancelId: 1,
        message: `구글 드라이브의 '${file.name}' 파일을 덮어쓸까요?`,
        detail: `같은 이름의 다른 프로젝트이거나, 이 파일을 연 뒤에 다른 곳에서 수정되었습니다.\n마지막 수정: ${new Date(file.modifiedTime).toLocaleString('ko-KR')}`
    })).response === 0);
    const handle = (channel: string, action: (...args: any[]) => Promise<object>) => ipcMain.handle(channel, async (event, ...args) => {
        if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return { success: false, error: 'Invalid Google Drive sender' };
        try { return { success: true, ...await action(...args) }; }
        catch (error) { return { success: false, error: error instanceof Error ? error.message : String(error), email: drive.email }; }
    });
    handle('google-drive-state', id => drive.state(id));
    handle('google-drive-login', async id => { await drive.login(); return drive.state(id); });
    handle('google-drive-login-cancel', async () => { drive.cancelLogin(); return {}; });
    handle('google-drive-logout', async () => { await drive.logout(); return {}; });
    handle('google-drive-open', (id, name) => drive.open(id, name));
    handle('google-drive-save', (id, data, name) => drive.save(id, data, name));
    return drive;
}
