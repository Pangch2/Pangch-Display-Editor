declare interface AssetContentResult {
  success: boolean;
  content: unknown;
  error?: string;
}

declare interface HardcodedContentResult {
  success: boolean;
  content: unknown;
  error?: string;
}

declare interface LoadingIconResult {
  success: boolean;
  dataUrl?: string;
  error?: string;
}

declare type PainterAssetKind = 'brush' | 'palette';

// Chromium EyeDropper API (not in TypeScript's DOM lib).
declare class EyeDropper {
  open(options?: { signal?: AbortSignal }): Promise<{ sRGBHex: string }>;
}

declare interface MinecraftSkinResult {
  success: boolean;
  png?: Uint8Array;
  username?: string;
  model?: 'classic' | 'slim';
  usedFallback?: boolean;
  error?: string;
}

declare interface IpcApi {
  setActiveProject(id: string): void;
  forgetProjectSavePath(id: string): void;
  rememberProjectSavePath(id: string, file: File, name: string, driveLink?: import('./save/google-drive').DriveLink): void;
  saveProject(id: string, name: string, data: Uint8Array, saveAs?: boolean): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
  setAutoSaveProjects(projects: { id: string; name: string; revision: number }[]): void;
  autoSaveProject(id: string, name: string, data: Uint8Array, maximum: number): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
  getAutoSaveDirectory(): Promise<string>;
  openAutoSaveDirectory(): Promise<{ success: boolean; error?: string }>;
  openMinecraftEula(): Promise<{ success: boolean; error?: string }>;
  saveMcfunction(name: string, commands: string[]): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
  saveDatapack(name: string, data: Uint8Array, folder: boolean, lastPath?: string, directory?: string): Promise<{ success: boolean; canceled?: boolean; path?: string; error?: string }>;
  decompressPdeProject(data: Uint8Array): Promise<Uint8Array>;
  writeProjectClipboard(data: Uint8Array): Promise<void>;
  readProjectClipboard(): Promise<Uint8Array<ArrayBuffer> | undefined>;
  readClipboardText(): Promise<string>;
  getCursorClientPoint(): Promise<{ x: number; y: number }>;
  googleDrive: {
    state(projectId: string): Promise<import('./save/google-drive').DriveState>;
    login(projectId: string): Promise<import('./save/google-drive').DriveState>;
    cancelLogin(): Promise<{ success: boolean; error?: string }>;
    logout(): Promise<import('./save/google-drive').DriveState>;
    open(id: string, name: string): Promise<{ success: boolean; error?: string; data?: Uint8Array<ArrayBuffer>; link?: import('./save/google-drive').DriveLink }>;
    save(projectId: string, data: Uint8Array, name: string): Promise<{ success: boolean; canceled?: boolean; error?: string }>;
  };
  headTextures: import('./player-head-service/head-texture-types').HeadTextureApi;
  getAssetContent(path: string): Promise<AssetContentResult>;
  getMinecraftSoundAsset(name: string): Promise<AssetContentResult>;
  saveIconAtlas(name: 'block-atlas.png' | 'item-atlas.png', data: Uint8Array): Promise<{ success: boolean; error?: string }>;
  hasSpriteAtlas(name: string): Promise<{ success: boolean; exists: boolean; error?: string }>;
  saveSpriteAtlas(name: string, data: Uint8Array, manifest: unknown): Promise<{ success: boolean; error?: string }>;
  listSpriteAtlases(): Promise<{ success: boolean; atlases: string[]; error?: string }>;
  listAssetFiles(path: string): Promise<{ success: boolean; files: string[]; error?: string }>;
  getHardcodedContent(path: string): Promise<HardcodedContentResult>;
  getLoadingIcon?: () => Promise<LoadingIconResult>;
  getPdeMemoryUsage(): Promise<number>;
  resetPdeData(scope: 'cache' | 'assets'): Promise<{ success: boolean; error?: string }>;
forceGarbageCollection(): Promise<{ success: boolean; error?: string }>;
listKeyMappingPresets(): Promise<{ success: boolean; presets: string[]; error?: string }>;
reorderKeyMappingPresets(names: string[]): Promise<{ success: boolean; error?: string }>;
loadKeyMappingPreset(name: string): Promise<{ success: boolean; mapping?: Record<string, string[]>; error?: string }>;
saveKeyMappingPreset(name: string, mapping: Record<string, string[]>): Promise<{ success: boolean; error?: string }>;
deleteKeyMappingPreset(name: string): Promise<{ success: boolean; error?: string }>;
  listPainterAssets(kind: PainterAssetKind): Promise<{ success: boolean; items: string[]; error?: string }>;
  loadPainterAsset(kind: PainterAssetKind, name: string): Promise<{ success: boolean; data?: unknown; error?: string }>;
  savePainterAsset(kind: PainterAssetKind, name: string, data: unknown): Promise<{ success: boolean; error?: string }>;
  deletePainterAsset(kind: PainterAssetKind, name: string): Promise<{ success: boolean; error?: string }>;
  getMinecraftSkin(username: string): Promise<MinecraftSkinResult>;
  on?: (channel: string, listener: (...args: unknown[]) => void) => void;
  removeAllListeners?: (channel: string) => void;
  send?: (channel: string, ...args: unknown[]) => void;
}

declare interface Window {
  ipcApi: IpcApi;
}
