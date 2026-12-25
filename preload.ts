const { contextBridge, ipcRenderer, webUtils } = require('electron');

type AssetEventChannel = 'assets-downloaded' | 'assets-download-failed' | 'assets-progress';
type AtlasName = 'block-atlas.png' | 'item-atlas.png';
type PainterAssetType = 'brush' | 'palette';

// 렌더러 프로세스의 window 객체에 안전하게 API 노출
contextBridge.exposeInMainWorld('ipcApi', {
  setActiveProject: (id: string) => ipcRenderer.send('active-project-changed', id),
  forgetProjectSavePath: (id: string) => ipcRenderer.send('forget-project-save-path', id),
  // The path comes from the File itself, never a string the page chose.
  rememberProjectSavePath: (id: string, file: File, name: string, driveLink?: unknown) => ipcRenderer.send('remember-project-save-path', id, file instanceof File ? webUtils.getPathForFile(file) : '', name, driveLink),
  saveProject: (id: string, name: string, data: Uint8Array, saveAs = false) => ipcRenderer.invoke('save-project', id, name, data, saveAs),
  setAutoSaveProjects: (projects: { id: string; name: string; revision: number }[]) => ipcRenderer.send('set-auto-save-projects', projects),
  autoSaveProject: (id: string, name: string, data: Uint8Array, maximum: number) => ipcRenderer.invoke('auto-save-project', id, name, data, maximum),
  getAutoSaveDirectory: () => ipcRenderer.invoke('get-auto-save-directory'),
  openAutoSaveDirectory: () => ipcRenderer.invoke('open-auto-save-directory'),
  openMinecraftEula: () => ipcRenderer.invoke('open-minecraft-eula'),
  saveMcfunction: (name: string, commands: string[]) => ipcRenderer.invoke('save-mcfunction', name, commands),
  saveDatapack: (name: string, data: Uint8Array, folder: boolean, lastPath?: string, directory?: string) => ipcRenderer.invoke('save-datapack', name, data, folder, lastPath, directory),
  decompressPdeProject:(data: Uint8Array) => ipcRenderer.invoke('decompress-pde-project', data),
  writeProjectClipboard: (data: Uint8Array) => ipcRenderer.invoke('write-project-clipboard', data),
  readProjectClipboard: () => ipcRenderer.invoke('read-project-clipboard'),
  readClipboardText: () => ipcRenderer.invoke('read-clipboard-text'),
  getCursorClientPoint: () => ipcRenderer.invoke('get-cursor-client-point'),
  googleDrive: {
    state: (projectId: string) => ipcRenderer.invoke('google-drive-state', projectId),
    login: (projectId: string) => ipcRenderer.invoke('google-drive-login', projectId),
    cancelLogin: () => ipcRenderer.invoke('google-drive-login-cancel'),
    logout: () => ipcRenderer.invoke('google-drive-logout'),
    open: (id: string, name: string) => ipcRenderer.invoke('google-drive-open', id, name),
    save: (projectId: string, data: Uint8Array, name: string) => ipcRenderer.invoke('google-drive-save', projectId, data, name)
  },
  headTextures: {
    mineSkinKeys: () => ipcRenderer.invoke('head-mineskin-keys'),
    addMineSkinKey: () => ipcRenderer.invoke('head-mineskin-add'),
    updateMineSkinKey: (id: string, key: string) => ipcRenderer.invoke('head-mineskin-update', id, key),
    removeMineSkinKey: (id: string) => ipcRenderer.invoke('head-mineskin-remove', id),
    account: () => ipcRenderer.invoke('head-account-state'),
    login: () => ipcRenderer.invoke('head-account-login'),
    cancelLogin: () => ipcRenderer.invoke('head-account-login-cancel'),
    logout: (uuid: string) => ipcRenderer.invoke('head-account-logout', uuid),
    setEnabled: (uuid: string, enabled: boolean) => ipcRenderer.invoke('head-account-enabled', uuid, enabled),
    start: (sources: string[]) => ipcRenderer.invoke('head-texture-start', sources),
    cancel: () => ipcRenderer.invoke('head-texture-cancel'),
    retryRestore: () => ipcRenderer.invoke('head-texture-restore-retry'),
    setInputLocked: (locked: boolean) => ipcRenderer.invoke('head-texture-input-lock', locked),
    state: () => ipcRenderer.invoke('head-texture-state'),
    subscribe: (callback: (event: unknown) => void) => {
      const listener = (_event: unknown, value: unknown) => callback(value);
      ipcRenderer.on('head-texture-event', listener);
      return () => ipcRenderer.removeListener('head-texture-event', listener);
    }
  },
  // Main -> Renderer (수신)
  on: (channel: AssetEventChannel, callback: (...args: unknown[]) => void) => {
    const validChannels = ['assets-downloaded', 'assets-download-failed', 'assets-progress'];
    if (validChannels.includes(channel)) {
      // 유효한 채널에 대해서만 콜백 등록
      ipcRenderer.on(channel, (_event: unknown, ...args: unknown[]) => callback(...args));
    }
  },
  // Renderer -> Main (송신)
  send: (channel: 'download-assets' | 'log-atlas-generation-time', data?: unknown) => {
    const validChannels = ['download-assets', 'log-atlas-generation-time'];
    if (validChannels.includes(channel)) {
      ipcRenderer.send(channel, data);
    }
  },
  // Renderer -> Main (양방향 통신, 요청-응답)
  getAssetContent: (assetPath: string) => {
    if (typeof assetPath !== 'string') {
      return Promise.reject(new TypeError('assetPath must be a string.'));
    }
    return ipcRenderer.invoke('get-asset-content', assetPath);
  },
  getMinecraftSoundAsset: (name: string) => ipcRenderer.invoke('get-minecraft-sound-asset', name),
  saveIconAtlas: (name: AtlasName, data: Uint8Array) => ipcRenderer.invoke('save-icon-atlas', name, data),
  hasSpriteAtlas: (name: string) => ipcRenderer.invoke('has-sprite-atlas', name),
  saveSpriteAtlas: (name: string, data: Uint8Array, manifest: unknown) => ipcRenderer.invoke('save-sprite-atlas', name, data, manifest),
  listSpriteAtlases: () => ipcRenderer.invoke('list-sprite-atlases'),
  listAssetFiles: (assetPath: string) => ipcRenderer.invoke('list-asset-files', assetPath),
  // Read static files bundled with the app under the hardcoded/ folder
  getHardcodedContent: (relPath: string) => {
    if (typeof relPath !== 'string') {
      return Promise.reject(new TypeError('relPath must be a string.'));
    }
    return ipcRenderer.invoke('get-hardcoded-content', relPath);
  },
  getLoadingIcon: () => ipcRenderer.invoke('get-loading-icon'),
  getRequiredPrefixes: () => ipcRenderer.invoke('get-required-prefixes'),
  getPdeMemoryUsage: () => ipcRenderer.invoke('get-pde-memory-usage'),
  resetPdeData: (scope: 'cache' | 'assets') => {
    if (!['cache', 'assets'].includes(scope)) return Promise.reject(new TypeError('Invalid reset scope.'));
    return ipcRenderer.invoke('reset-pde-data', scope);
  },
  forceGarbageCollection: () => ipcRenderer.invoke('force-garbage-collection'),
  listKeyMappingPresets: () => ipcRenderer.invoke('list-key-mapping-presets'),
  reorderKeyMappingPresets: (names: string[]) => ipcRenderer.invoke('reorder-key-mapping-presets', names),
  loadKeyMappingPreset: (name: string) => ipcRenderer.invoke('load-key-mapping-preset', name),
  saveKeyMappingPreset: (name: string, mapping: Record<string, string[]>) => ipcRenderer.invoke('save-key-mapping-preset', name, mapping),
  deleteKeyMappingPreset: (name: string) => ipcRenderer.invoke('delete-key-mapping-preset', name),
  listPainterAssets: (kind: PainterAssetType) => ipcRenderer.invoke('list-painter-assets', kind),
  loadPainterAsset: (kind: PainterAssetType, name: string) => ipcRenderer.invoke('load-painter-asset', kind, name),
  savePainterAsset: (kind: PainterAssetType, name: string, data: unknown) => ipcRenderer.invoke('save-painter-asset', kind, name, data),
  deletePainterAsset: (kind: PainterAssetType, name: string) => ipcRenderer.invoke('delete-painter-asset', kind, name),
  getMinecraftSkin: (username: string) => ipcRenderer.invoke('get-minecraft-skin', username),
  // 리스너 정리 (메모리 누수 방지)
  removeAllListeners: (channel: AssetEventChannel) => {
    const validChannels = ['assets-downloaded', 'assets-download-failed'];
    if (validChannels.includes(channel)) {
        ipcRenderer.removeAllListeners(channel);
    }
  }
});
