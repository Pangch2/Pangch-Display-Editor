import { app, BrowserWindow, Menu, ipcMain, dialog, shell, screen } from 'electron';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs/promises';
import { zstdDecompressSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { trimProcessWorkingSets } from './memory-cleanup.js';
import { minecraftAssetPrefixes as requiredPrefixes, unzipMinecraftFiles, writeMinecraftAssets } from './minecraft-assets.js';
import { downloadMinecraftFiles } from './minecraft-download.js';
import { readMinecraftSoundAsset } from './minecraft-sounds.js';
import { initHeadTextureService } from './renderer/player-head-service/head-texture-service.js';
import { ProjectFileStore } from './renderer/save/project-file-store.js';
import { AutoSaveFileStore } from './renderer/save/auto/auto-save-file-store.js';
import { saveMcfunctionFile } from './renderer/save/mcfunction-file-store.js';
import { saveDatapackFile } from './renderer/save/datapack-file-store.js';
import { registerProjectClipboard } from './renderer/save/project-clipboard.js';
import { registerGoogleDrive, type DriveLink } from './renderer/save/google-drive.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CACHE_DIR = path.join(app.getPath('userData'), 'pde-asset-cache-v1');
const autoSaveDirectory = path.join(CACHE_DIR, 'auto-save');
const ASSET_CACHE_READY_PATH = path.join(CACHE_DIR, '.assets-complete');
const registryCacheId = 'server-jar-v3';
const SPRITE_ATLAS_DIR = path.join(CACHE_DIR, 'sprite-atlases');
const KEY_MAPPING_DIR = path.join(CACHE_DIR, 'key-mapping');
const KEY_MAPPING_ORDER_PATH = path.join(KEY_MAPPING_DIR, '.order');
const BRUSH_DIR = path.join(CACHE_DIR, 'brush');
const clientUrl = 'https://piston-data.mojang.com/v1/objects/b8967e09e2fa0ef9919b7affbaced5fb2598c2a8/client.jar';
const serverUrl = 'https://piston-data.mojang.com/v1/objects/5beed0a6d37bae91cc6553a71298a7c3db0af5e8/server.jar';
// ko_kr.json from the clientUrl version's asset index (26.4-snapshot-8, index 36); update it with clientUrl.
const koreanLangUrl = 'https://resources.download.minecraft.net/70/702c1dc221325d7c88ef585e13b9fd2995f364f1';
const KOREAN_LANG_PATH = path.join(CACHE_DIR, 'assets', 'minecraft', 'lang', 'ko_kr.json');
// When packaged, __dirname points to app.asar contents. Files added via build.files are inside asar by default.
// For reading hardcoded JSON at runtime, prefer resolved path within the asar; when unpacked dev, use __dirname.
const APP_ROOT = path.dirname(__dirname);
const HARDCODED_DIR = path.join(APP_ROOT, 'hardcoded');
const blockColors = ['white', 'light_gray', 'gray', 'black', 'brown', 'red', 'orange', 'yellow', 'lime', 'green', 'cyan', 'light_blue', 'blue', 'purple', 'magenta', 'pink'];
const candleCakeVariants = ['candle_cake', ...blockColors.map(color => `${color}_candle_cake`)];
const testBlockVariants = ['start', 'log', 'fail', 'accept'].map(mode => `test_block[mode=${mode}]`);
const lightVariants = Array.from({ length: 16 }, (_, index) => `light[level=${15 - index}]`);

type ConstantPoolEntry = [number, string | number, number?] | undefined;
type CreativeTab = { name?: string; icon?: string; items: string[] };
type RegistryList = {
  items: string[];
  blocks: string[];
  tabs?: CreativeTab[];
};

const registryNameOverrides: Record<string, string> = {
  dry_short_grass: 'short_dry_grass',
  dry_tall_grass: 'tall_dry_grass',
  cut_standstone_slab: 'cut_sandstone_slab',
  potted_azalea: 'potted_azalea_bush',
  potted_flowering_azalea: 'potted_flowering_azalea_bush'
};

function registryName(fieldName: string): string {
  const name = fieldName.toLowerCase();
  return registryNameOverrides[name] ?? name;
}

function expandStatefulBlocks(names: string[]): string[] {
  return [...new Set(names.flatMap(name =>
    name === 'candle_cake' ? candleCakeVariants
      : name === 'test_block' ? testBlockVariants
        : name === 'light' ? lightVariants
          : [name]
  ))];
}

async function includeHardcodedRegistryItems(registry: RegistryList): Promise<void> {
  const modelNames = (await fs.readdir(path.join(HARDCODED_DIR, 'models', 'block')))
    .filter(name => name.endsWith('.json'))
    .map(name => name.slice(0, -5));
  const itemNames = (await Promise.all(modelNames.map(async name => {
    try {
      await fs.access(path.join(CACHE_DIR, 'assets', 'minecraft', 'items', `${name}.json`));
      return name;
    } catch {
      return null;
    }
  }))).filter((name): name is string => !!name);
  registry.items = [...new Set([...registry.items, ...itemNames].map(registryName))]
    .filter(name => !name.startsWith('test_block[') && !name.startsWith('light['))
    .filter(name => !isRegistryExcluded(name, 'item'));
  registry.blocks = [...new Set(registry.blocks.map(registryName))];
  const blockItemNames = (await Promise.all(registry.items.map(async name => {
    try {
      await fs.access(path.join(CACHE_DIR, 'assets', 'minecraft', 'blockstates', `${name}.json`));
      return name;
    } catch {
      return null;
    }
  }))).filter((name): name is string => !!name);
  const itemOrder = new Map(registry.items.map((name, index) => [name, index]));
  registry.blocks = [...new Set([...registry.blocks, ...itemNames, ...blockItemNames])]
    .filter(name => !isRegistryExcluded(name, 'block'))
    .sort((a, b) => (itemOrder.get(a) ?? Infinity) - (itemOrder.get(b) ?? Infinity));
  registry.blocks = expandStatefulBlocks(registry.blocks);
}

const registryExcludes = {
  item: new Set(['air', '*_air', 'moving_piston', '*_wall_sign', '*_wall_hanging_sign', 'player_head', 'bubble_column', '*_wall_head','*_wall_skull', 'wool', 'end_portal', 'end_gateway']),
  block: new Set(['air', '*_air', 'moving_piston', '*_wall_sign', '*_wall_hanging_sign', 'player_head', 'water', 'lava', 'barrier', 'bubble_column', '*_wall_head', '*_wall_skull', 'wool'])
};

function isRegistryExcluded(id: string, registry: keyof typeof registryExcludes): boolean {
  return [...registryExcludes[registry]].some(exclude => exclude.startsWith('*') ? id.endsWith(exclude.slice(1)) : id === exclude);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type MinecraftProfile = { id: string; name: string };

async function fetchMinecraftSkin(username: string): Promise<{ png: Uint8Array; username: string; model: 'classic' | 'slim' } | null> {
  const lookup = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(username)}`);
  if (lookup.status === 204 || lookup.status === 404) return null;
  if (!lookup.ok) throw new Error(`Mojang 이름 조회 실패 (${lookup.status})`);
  const account = await lookup.json() as MinecraftProfile;
  const profileResponse = await fetch(`https://sessionserver.mojang.com/session/minecraft/profile/${account.id}`);
  if (!profileResponse.ok) throw new Error(`Mojang 프로필 조회 실패 (${profileResponse.status})`);
  const profile = await profileResponse.json() as { properties?: Array<{ name: string; value: string }> };
  const encoded = profile.properties?.find(property => property.name === 'textures')?.value;
  if (!encoded) throw new Error('Minecraft 스킨 정보를 찾을 수 없습니다.');
  const texture = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as { textures?: { SKIN?: { url?: string; metadata?: { model?: string } } } };
  const skin = texture.textures?.SKIN;
  if (!skin?.url) throw new Error('Minecraft 스킨 URL을 찾을 수 없습니다.');
  const image = await fetch(skin.url.replace(/^http:/, 'https:'));
  if (!image.ok) throw new Error(`Minecraft 스킨 다운로드 실패 (${image.status})`);
  return { png: new Uint8Array(await image.arrayBuffer()), username: account.name, model: skin.metadata?.model === 'slim' ? 'slim' : 'classic' };
}

function keyMappingPresetPath(name: string): string {
  const normalized = name.trim();
  if (!normalized || normalized.length > 100 || /[<>:"/\\|?*\u0000-\u001f]|[. ]$/u.test(normalized)
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(normalized)) throw new Error('Invalid preset name.');
  return path.join(KEY_MAPPING_DIR, `${normalized}.json`);
}

function isKeyMapping(value: unknown): value is Record<string, string[]> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every(keys => Array.isArray(keys) && keys.every(key => typeof key === 'string'));
}

type PainterAssetKind = 'brush' | 'palette';

function painterAssetPath(kind: PainterAssetKind, name: string): string {
  if (!['brush', 'palette'].includes(kind)) throw new Error('Invalid painter asset kind.');
  const normalized = name.trim();
  if (!normalized || normalized.length > 100 || /[<>:"/\\|?*\u0000-\u001f]|[. ]$/u.test(normalized)
    || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(normalized)) throw new Error('Invalid painter asset name.');
  return path.join(BRUSH_DIR, kind === 'palette' ? 'palette' : '', `${normalized}.json`);
}

function isRgba(value: unknown): value is [number, number, number, number] {
  return Array.isArray(value) && value.length === 4
    && value.every(channel => Number.isInteger(channel) && channel >= 0 && channel <= 255);
}

function isPainterAsset(kind: PainterAssetKind, name: string, value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  if (kind === 'palette') {
    return Array.isArray(data.colors) && data.colors.length === 64
      && data.colors.every(color => color === null || isRgba(color));
  }
  return data.name === name && Number.isSafeInteger(data.width) && Number(data.width) >= 1
    && Number.isSafeInteger(data.height) && Number(data.height) >= 1
    && Array.isArray(data.pixels) && data.pixels.length === Number(data.width) * Number(data.height)
    && data.pixels.every(pixel => pixel === null || isRgba(pixel));
}

async function pathExists(filePath: string): Promise<boolean> {
  return fs.access(filePath).then(() => true, () => false);
}

async function downloadKoreanLang(): Promise<void> {
  const response = await fetch(koreanLangUrl);
  if (!response.ok) throw new Error(`ko_kr.json download failed (${response.status})`);
  const data = Buffer.from(await response.arrayBuffer());
  if (createHash('sha1').update(data).digest('hex') !== koreanLangUrl.slice(-40)) throw new Error('ko_kr.json checksum mismatch.');
  await fs.mkdir(path.dirname(KOREAN_LANG_PATH), { recursive: true });
  await fs.writeFile(KOREAN_LANG_PATH, data);
}

function weatheringCopperNames(name: string, methods: string[], hasItem: (name: string) => boolean): string[] {
  const prefixes = methods.includes('unaffected')
    ? [methods.includes('waxed') ? 'waxed_' : '']
    : methods.includes('waxed')
      ? ['waxed_', 'waxed_exposed_', 'waxed_weathered_', 'waxed_oxidized_']
      : methods.includes('weathering')
        ? ['', 'exposed_', 'weathered_', 'oxidized_']
        : ['', 'exposed_', 'weathered_', 'oxidized_', 'waxed_', 'waxed_exposed_', 'waxed_weathered_', 'waxed_oxidized_'];
  // Weathered copper blocks drop the suffix: exposed_copper, not exposed_copper_block.
  return prefixes.map(prefix => `${prefix}${name}`)
    .map(item => hasItem(item) ? item : item.replace(/(exposed|weathered|oxidized)_copper_block$/, '$1_copper'))
    .filter(hasItem);
}

if (process.env.NODE_ENV === 'development') {
  console.assert(registryName('POTTED_AZALEA') === 'potted_azalea_bush', 'Registry name override failed.');
  console.assert(
    expandStatefulBlocks(['stone', 'test_block']).join(',') ===
      'stone,test_block[mode=start],test_block[mode=log],test_block[mode=fail],test_block[mode=accept]',
    'Test block variant expansion failed.'
  );
  console.assert(
    expandStatefulBlocks([...testBlockVariants, 'test_block']).join(',') === testBlockVariants.join(','),
    'Stateful block expansion must not create duplicates.'
  );
  console.assert(
    expandStatefulBlocks(['light']).join(',') === Array.from({ length: 16 }, (_, index) => `light[level=${15 - index}]`).join(','),
    'Light block variant expansion failed.'
  );
  console.assert(
    expandStatefulBlocks(['candle_cake']).join(',') === candleCakeVariants.join(','),
    'Candle cake color expansion failed.'
  );
  console.assert(
    weatheringCopperNames('copper_chest', ['forEach'], name => !name.startsWith('waxed_oxidized_')).join(',') ===
      'copper_chest,exposed_copper_chest,weathered_copper_chest,oxidized_copper_chest,waxed_copper_chest,waxed_exposed_copper_chest,waxed_weathered_copper_chest',
    'Weathering copper item expansion failed.'
  );
}

function extractRegistryNames(classBytes: Uint8Array, registry: keyof typeof registryExcludes): string[] {
  const view = new DataView(classBytes.buffer, classBytes.byteOffset, classBytes.byteLength);
  let offset = 0;
  const u1 = () => view.getUint8(offset++);
  const u2 = () => (offset += 2, view.getUint16(offset - 2));
  const u4 = () => (offset += 4, view.getUint32(offset - 4));

  if (u4() !== 0xcafebabe) throw new Error(`Invalid ${registry} registry class.`);
  u2();
  u2();
  const utf8 = new Map<number, string>();
  for (let i = 1, count = u2(); i < count; i++) {
    const tag = u1();
    if (tag === 1) {
      const length = u2();
      utf8.set(i, new TextDecoder().decode(classBytes.subarray(offset, offset + length)));
      offset += length;
    } else if (tag === 3 || tag === 4) offset += 4;
    else if (tag === 5 || tag === 6) { offset += 8; i++; }
    else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) offset += 2;
    else if ([9, 10, 11, 12, 17, 18].includes(tag)) offset += 4;
    else if (tag === 15) offset += 3;
    else throw new Error(`Unsupported class constant tag: ${tag}`);
  }

  const skipAttributes = () => {
    for (let i = 0, count = u2(); i < count; i++) {
      u2();
      const length = u4();
      offset += length;
    }
  };
  u2();
  u2();
  u2();
  const interfaceCount = u2();
  offset += interfaceCount * 2;

  const descriptorSuffix = registry === 'item' ? 'Item;' : 'Block;';
  const names: string[] = [];
  for (let i = 0, count = u2(); i < count; i++) {
    const access = u2();
    const name = utf8.get(u2());
    const descriptor = utf8.get(u2());
    skipAttributes();
    if ((access & 0x19) === 0x19 && name && descriptor?.endsWith(descriptorSuffix)) {
      const id = registryName(name);
      if (!isRegistryExcluded(id, registry)) names.push(id);
    }
  }
  if (!names.includes('stone')) throw new Error(`${registry} registry was not found in the server jar.`);
  return names.sort();
}

function extractCreativeItems(classBytes: Uint8Array, hasItem = (_name: string) => true): { tabs: CreativeTab[]; items: string[]; blocks: string[]; coloredItems: string[] } {
  const view = new DataView(classBytes.buffer, classBytes.byteOffset, classBytes.byteLength);
  let offset = 0;
  const u1 = () => view.getUint8(offset++);
  const u2 = () => (offset += 2, view.getUint16(offset - 2));
  const u4 = () => (offset += 4, view.getUint32(offset - 4));

  if (u4() !== 0xcafebabe) throw new Error('Invalid CreativeModeTabs.class');
  u2();
  u2();

  const pool: ConstantPoolEntry[] = new Array(u2());
  for (let i = 1; i < pool.length; i++) {
    const tag = u1();
    if (tag === 1) {
      const length = u2();
      pool[i] = [tag, new TextDecoder().decode(classBytes.subarray(offset, offset + length))];
      offset += length;
    } else if (tag === 3 || tag === 4) {
      offset += 4;
    } else if (tag === 5 || tag === 6) {
      offset += 8;
      i++;
    } else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) {
      pool[i] = [tag, u2()];
    } else if ([9, 10, 11, 12, 17, 18].includes(tag)) {
      pool[i] = [tag, u2(), u2()];
    } else if (tag === 15) {
      offset += 3;
    } else {
      throw new Error(`Unsupported class constant tag: ${tag}`);
    }
  }

  const utf8 = (index: number): string | undefined => {
    const value = pool[index]?.[1];
    return typeof value === 'string' ? value : undefined;
  };
  const field = (index: number): { owner?: string; name?: string; descriptor?: string } | null => {
    const entry = pool[index];
    if (entry?.[0] !== 9) return null;
    return {
      owner: utf8(Number(pool[Number(entry[1])]?.[1])),
      name: utf8(Number(pool[Number(entry[2])]?.[1])),
      descriptor: utf8(Number(pool[Number(entry[2])]?.[2]))
    };
  };
  const memberMethodName = (index: number): string | undefined => {
    const entry = pool[index];
    return entry && (entry[0] === 10 || entry[0] === 11)
      ? utf8(Number(pool[Number(entry[2])]?.[1]))
      : undefined;
  };
  const skipAttributes = () => {
    for (let i = 0, count = u2(); i < count; i++) {
      u2();
      const length = u4();
      offset += length;
    }
  };

  u2();
  u2();
  u2();
  const interfaceCount = u2();
  offset += interfaceCount * 2;
  // Each tab has a ResourceKey field, declared in tab order.
  const tabKeys: string[] = [];
  for (let i = 0, count = u2(); i < count; i++) {
    u2();
    const fieldName = utf8(u2());
    if (utf8(u2()) === 'Lnet/minecraft/resources/ResourceKey;' && fieldName) tabKeys.push(fieldName.toLowerCase());
    skipAttributes();
  }

  let tabs: CreativeTab[] = [];
  const lambdas: { index: number; isIcon: boolean; icon?: string; items: string[] }[] = [];
  const allBlocks = new Set<string>();
  const coloredItems = new Set<string>();
  const copperFamilies: string[] = [];
  for (let i = 0, count = u2(); i < count; i++) {
    u2();
    const methodName = utf8(u2());
    const methodDescriptor = utf8(u2());
    let code: Uint8Array | null = null;
    for (let j = 0, attributeCount = u2(); j < attributeCount; j++) {
      const attributeName = utf8(u2());
      const length = u4();
      if (attributeName === 'Code') {
        const end = offset + length;
        u2();
        u2();
        code = classBytes.subarray(offset + 4, offset + 4 + view.getUint32(offset));
        offset = end;
      } else {
        offset += length;
      }
    }
    if (!code) continue;

    const ordered: string[] = [];
    const seen = new Set<string>();
    let firstRef: string | undefined;
    for (let cursor = 0; cursor < code.length - 2; cursor++) {
      if (code[cursor] !== 0xb2) continue;
      const ref = field((code[cursor + 1] << 8) | code[cursor + 2]);
      if (!ref?.name) continue;
      const name = registryName(ref.name);
      if (!firstRef && (ref.owner === 'net/minecraft/world/item/Items' || ref.owner === 'net/minecraft/world/level/block/Blocks')) {
        // A color collection icon picks its color with the next call, e.g. WOOL.cyan().
        const color = ref.descriptor?.endsWith('/ColorCollection;') && code[cursor + 3] === 0xb6
          ? memberMethodName((code[cursor + 4] << 8) | code[cursor + 5])?.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`) : undefined;
        firstRef = color ? `${color}_${name}` : name;
      }
      if (ref.owner === 'net/minecraft/world/item/Items') {
        const isColorCollection = ref.descriptor?.endsWith('/ColorCollection;');
        const isWeatheringCopperCollection = ref.descriptor?.endsWith('/WeatheringCopperCollection;');
        if (methodName === 'copperBlockFamilies' && isWeatheringCopperCollection) copperFamilies.push(name);
        const methods: string[] = [];
        for (let look = cursor + 3; look < code.length - 2; look++) {
          if (code[look] === 0xb2 && field((code[look + 1] << 8) | code[look + 2])) break;
          if (code[look] === 0xb6 || code[look] === 0xb9) {
            const called = memberMethodName((code[look + 1] << 8) | code[look + 2]);
            if (called) methods.push(called);
          }
        }
        const names = isColorCollection
          ? blockColors.map(color => `${color}_${name.replace(/^dyed_/, '')}`)
          : isWeatheringCopperCollection
            ? weatheringCopperNames(name, methods, hasItem)
            : [name];
        names.forEach(itemName => {
          if (!seen.has(itemName)) ordered.push(itemName);
          seen.add(itemName);
          if (isColorCollection) coloredItems.add(itemName);
          if (isWeatheringCopperCollection) allBlocks.add(itemName);
        });
      } else if (ref.owner === 'net/minecraft/world/level/block/Blocks') {
        allBlocks.add(name);
      }
    }
    const lambdaIndex = /^lambda\$bootstrap\$(\d+)$/.exec(methodName ?? '')?.[1];
    if (lambdaIndex) {
      lambdas.push({ index: Number(lambdaIndex), isIcon: methodDescriptor === '()Lnet/minecraft/world/item/ItemStack;', icon: firstRef, items: ordered });
    } else if (ordered.length && /^generate.+Tab$/.test(methodName ?? '')) {
      tabs.push({
        name: methodName!.slice(8, -3).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase(),
        items: ordered
      });
    }
  }

  if (tabs.length === 0) {
    // Tabs are built in lambdas: each tab's icon lambda, then its item lambdas, numbered in tab order.
    lambdas.sort((a, b) => a.index - b.index);
    for (const lambda of lambdas) {
      if (lambda.isIcon) tabs.push({ name: tabKeys[tabs.length], icon: lambda.icon, items: [] });
      else tabs[tabs.length - 1]?.items.push(...lambda.items);
    }
    if (tabs.length !== tabKeys.length) tabs.forEach(tab => { delete tab.name; });
    // Hotbar, search and inventory list no items of their own.
    tabs = tabs.filter(tab => tab.items.length).map(tab => ({ ...tab, items: [...new Set(tab.items)] }));
  }
  const buildingBlocks = tabs.find(tab => tab.name === 'building_blocks') ?? tabs.find(tab => tab.items.includes('netherite_block'));
  if (buildingBlocks && copperFamilies.length) {
    const copperItems = [
      ...copperFamilies.flatMap(name => weatheringCopperNames(name, ['weathering'], hasItem)),
      ...copperFamilies.flatMap(name => weatheringCopperNames(name, ['waxed'], hasItem))
    ];
    buildingBlocks.items.splice(buildingBlocks.items.indexOf('netherite_block') + 1, 0, ...copperItems);
    copperItems.forEach(name => allBlocks.add(name));
  }
  const orderedItems = [...new Set(tabs.flatMap(tab => tab.items))];
  if (tabs.length === 0 || orderedItems.length === 0) throw new Error('Creative tab item order was not found.');
  return { tabs, items: orderedItems, blocks: [...allBlocks], coloredItems: [...coloredItems] };
}

function createWindow() {
  const iconPath = app.isPackaged
    ? path.join(APP_ROOT, 'resources', 'Pangch-Face.ico')
    : 'resources/Pangch-Face.ico';

  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    icon: iconPath,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      experimentalFeatures: true
    }
  });

  win.webContents.session.webRequest.onHeadersReceived((details, callback) => {
    const newHeaders = {
      ...details.responseHeaders,
      'Cross-Origin-Opener-Policy': ['same-origin'],
      'Cross-Origin-Embedder-Policy': ['require-corp']
    };
    callback({ responseHeaders: newHeaders });
  });
  
  if (process.env.NODE_ENV === 'development') {
    win.loadURL('http://localhost:5173');
    win.webContents.openDevTools();
  
    win.webContents.on('before-input-event', (event, input) => {
      if (event.defaultPrevented) return;
      if (input.key === 'F12' && input.type === 'keyDown') {
        win.webContents.toggleDevTools();
        event.preventDefault();
      }
    });
  
  } else {
    win.loadFile(path.join(APP_ROOT, 'renderer-dist', 'index.html'));
  }

  Menu.setApplicationMenu(null);
  const resetSkinGenerator = initHeadTextureService(win);

  const projectFiles = new ProjectFileStore();
  const googleDrive = registerGoogleDrive(win, path.join(HARDCODED_DIR, 'google-oauth.json'));
  const autoSaveFiles = new AutoSaveFileStore(autoSaveDirectory);
  ipcMain.handle('get-auto-save-directory', event => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('Invalid auto-save sender');
    return autoSaveDirectory;
  });
  ipcMain.handle('open-auto-save-directory', async event => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return { success: false, error: 'Invalid auto-save sender' };
    try {
      await fs.mkdir(autoSaveDirectory, { recursive: true });
      const error = await shell.openPath(autoSaveDirectory);
      return error ? { success: false, error } : { success: true };
    } catch (error) { return { success: false, error: errorMessage(error) }; }
  });
  ipcMain.handle('open-minecraft-eula', async event => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return { success: false, error: 'Invalid EULA sender' };
    try {
      await shell.openExternal('https://www.minecraft.net/ko-kr/eula');
      return { success: true };
    } catch (error) { return { success: false, error: errorMessage(error) }; }
  });
  ipcMain.on('set-auto-save-projects', (event, projects: { id: string; name: string; revision: number }[]) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return;
    try { autoSaveFiles.setProjects(projects); } catch (error) { console.error(error); }
  });
  ipcMain.handle('auto-save-project', (event, id: string, name: string, data: Uint8Array, maximum: number) => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) return { success: false, error: 'Invalid auto-save sender' };
    return autoSaveFiles.save(id, name, data, maximum);
  });
  registerProjectClipboard(win.webContents);
  ipcMain.handle('get-cursor-client-point', event => {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw new Error('Invalid color picker sender');
    const cursor = screen.getCursorScreenPoint();
    const content = win.getContentBounds();
    const zoom = win.webContents.getZoomFactor();
    return { x: (cursor.x - content.x) / zoom, y: (cursor.y - content.y) / zoom };
  });
  ipcMain.handle('decompress-pde-project', (event, data: Uint8Array) => {
    if (event.sender !== win.webContents) throw new Error('Invalid project decompress sender');
    if (!(data instanceof Uint8Array) || data.length < 5
      || data[0] !== 0x28 || data[1] !== 0xb5 || data[2] !== 0x2f || data[3] !== 0xfd) {
      throw new Error('Invalid PDE project: expected Zstd data');
    }
    return zstdDecompressSync(data);
  });
  ipcMain.on('active-project-changed', (event, id: string) => {
    if (event.sender !== win.webContents) return;
    try { projectFiles.setActiveProject(id); } catch (error) { console.error(error); }
  });
  ipcMain.on('remember-project-save-path', (event, id: string, filePath: string, name: string, driveLink?: DriveLink) => {
    if (event.sender !== win.webContents || typeof id !== 'string') return;
    projectFiles.rememberProject(id, filePath, name);
    googleDrive.link(id, driveLink);
  });
  ipcMain.on('forget-project-save-path', (event, id: string) => {
    if (event.sender !== win.webContents || typeof id !== 'string') return;
    projectFiles.forgetProject(id);
    googleDrive.link(id);
  });
  ipcMain.handle('save-project', async (event, id: string, name: string, data: Uint8Array, saveAs = false) => {
    if (event.sender !== win.webContents) return { success: false, error: 'Invalid project save sender' };
    const driveName = saveAs ? undefined : googleDrive.linkedName(id);
    if (driveName) return googleDrive.save(id, data, driveName);
    const result = await projectFiles.save(id, name, data, async (defaultName, directory) => {
      const result = await dialog.showSaveDialog(win, {
        title: saveAs ? 'PDE 프로젝트 다른 이름으로 저장' : 'PDE 프로젝트 저장',
        defaultPath: directory ? path.join(directory, `${defaultName}.pde`) : `${defaultName}.pde`,
        filters: [{ name: 'PDE 프로젝트', extensions: ['pde'] }]
      });
      return result.canceled ? undefined : result.filePath;
    }, saveAs);
    if (result.success) googleDrive.link(id);
    return result;
  });

  ipcMain.handle('save-mcfunction', (event, name: string, commands: string[]) => {
    if (event.sender !== win.webContents) return { success: false, error: 'Invalid mcfunction save sender' };
    return saveMcfunctionFile(name, commands, async defaultName => {
      const result = await dialog.showSaveDialog(win, {
        title: 'mcfunction 저장', defaultPath: `${defaultName}.mcfunction`,
        filters: [{ name: 'Minecraft Function', extensions: ['mcfunction'] }]
      });
      return result.canceled ? undefined : result.filePath;
    });
  });

  ipcMain.handle('save-datapack', (event, name: string, data: Uint8Array, folder: boolean, lastPath?: string, directory?: string) => {
    if (event.sender !== win.webContents) return { success: false, error: 'Invalid datapack save sender' };
    return saveDatapackFile(name, data, folder === true, async defaultName => {
      if (directory) {
        if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('저장할 폴더의 절대 경로를 입력해 주세요.');
        if (!(await fs.stat(directory).catch(() => undefined))?.isDirectory()) throw new Error('저장 폴더를 찾을 수 없습니다. 경로를 확인해 주세요.');
      } else if (typeof lastPath === 'string' && path.isAbsolute(lastPath)) {
        directory = path.dirname(lastPath);
      }
      if (folder === true) {
        const result = await dialog.showOpenDialog(win, { title: `데이터팩 폴더(${defaultName})를 만들 위치`, defaultPath: directory, properties: ['openDirectory', 'createDirectory'] });
        return result.canceled ? undefined : result.filePaths[0];
      }
      const result = await dialog.showSaveDialog(win, {
        title: '애니메이션 데이터팩 저장', defaultPath: directory ? path.join(directory, `${defaultName}.zip`) : `${defaultName}.zip`,
        filters: [{ name: 'Minecraft Data Pack', extensions: ['zip'] }]
      });
      return result.canceled ? undefined : result.filePath;
    });
  });

  ipcMain.handle('get-asset-content',async (_event, assetPath: string) => {
    const fullPath = path.join(CACHE_DIR, assetPath);
    try {
      const resolvedPath = path.resolve(fullPath);
      if (!resolvedPath.startsWith(path.resolve(CACHE_DIR))) {
        throw new Error('Access denied: Asset path is outside the cache directory.');
      }
      const content = await fs.readFile(fullPath);
      return { success: true, content };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('get-minecraft-sound-asset', async (_event, name: unknown) => {
    try {
      return { success: true, content: await readMinecraftSoundAsset(CACHE_DIR, name) };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('get-minecraft-skin', async (_event, username: string) => {
    try {
      const normalized = typeof username === 'string' ? username.trim() : '';
      if (!/^[A-Za-z0-9_]{3,16}$/.test(normalized)) throw new Error('닉네임은 영문, 숫자, 밑줄 3–16자여야 합니다.');
      const direct = await fetchMinecraftSkin(normalized);
      const usedFallback = !direct && normalized.toLowerCase() !== 'pangch';
      const result = direct ?? (usedFallback ? await fetchMinecraftSkin('Pangch') : null);
      if (!result) throw new Error('Minecraft 닉네임을 찾을 수 없습니다.');
      return { success: true, ...result, usedFallback };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('get-pde-memory-usage', () =>
    app.getAppMetrics().reduce((total, metric) => total + metric.memory.workingSetSize, 0) * 1024
  );

  ipcMain.handle('reset-pde-data', async (_event, scope: 'cache' | 'assets') => {
    let resumeSkinGenerator: (() => void) | undefined;
    try {
      if (scope === 'assets') {
        await Promise.all([
          fs.rm(path.join(CACHE_DIR, 'assets'), { recursive: true, force: true }),
          fs.rm(ASSET_CACHE_READY_PATH, { force: true }),
          fs.rm(path.join(CACHE_DIR, 'item-block-list.json'), { force: true }),
          fs.rm(path.join(CACHE_DIR, 'block-atlas.png'), { force: true }),
          fs.rm(path.join(CACHE_DIR, 'item-atlas.png'), { force: true }),
          fs.rm(SPRITE_ATLAS_DIR, { recursive: true, force: true })
        ]);
      } else if (scope === 'cache') {
        resumeSkinGenerator = await resetSkinGenerator();
        await Promise.all([
          win.webContents.session.clearCache(),
          win.webContents.session.clearStorageData(),
          fs.rm(KEY_MAPPING_DIR, { recursive: true, force: true }),
          fs.rm(BRUSH_DIR, { recursive: true, force: true })
        ]);
      } else {
        throw new Error('Invalid reset scope.');
      }
      setTimeout(() => {
        app.relaunch();
        app.exit(0);
      }, 100);
      return { success: true };
    } catch (error) {
      resumeSkinGenerator?.();
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('force-garbage-collection', async () => {
    try {
      await win.webContents.executeJavaScript(`
        if (typeof globalThis.gc !== 'function') throw new Error('GC is not available.');
        globalThis.gc();
      `);
      await trimProcessWorkingSets(app.getAppMetrics().map(metric => metric.pid));
      return { success: true };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('list-key-mapping-presets', async () => {
    try {
      await fs.mkdir(KEY_MAPPING_DIR, { recursive: true });
      const files = await fs.readdir(KEY_MAPPING_DIR);
      const savedOrder: unknown = await fs.readFile(KEY_MAPPING_ORDER_PATH, 'utf8').then(JSON.parse, () => []);
      const order = Array.isArray(savedOrder) ? savedOrder.filter((name): name is string => typeof name === 'string') : [];
      const rank = new Map(order.map((name, index) => [name, index]));
      const presets = files.filter(file => file.endsWith('.json')).map(file => file.slice(0, -5)).sort((a, b) =>
        (rank.get(a) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b));
      return { success: true, presets };
    } catch (error) {
      return { success: false, presets: [], error: errorMessage(error) };
    }
  });

  ipcMain.handle('reorder-key-mapping-presets', async (_event, names: unknown) => {
    try {
      if (!Array.isArray(names) || names.some(name => typeof name !== 'string') || new Set(names).size !== names.length) {
        throw new Error('Invalid preset order.');
      }
      names.forEach(keyMappingPresetPath);
      await fs.mkdir(KEY_MAPPING_DIR, { recursive: true });
      await fs.writeFile(KEY_MAPPING_ORDER_PATH, JSON.stringify(names), 'utf8');
      return { success: true };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('load-key-mapping-preset', async (_event, name: string) => {
    try {
      const mapping: unknown = JSON.parse(await fs.readFile(keyMappingPresetPath(name), 'utf8'));
      if (!isKeyMapping(mapping)) throw new Error('Invalid key mapping preset.');
      return { success: true, mapping };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('save-key-mapping-preset', async (_event, name: string, mapping: unknown) => {
    try {
      if (!isKeyMapping(mapping)) throw new Error('Invalid key mapping preset.');
      await fs.mkdir(KEY_MAPPING_DIR, { recursive: true });
      await fs.writeFile(keyMappingPresetPath(name), JSON.stringify(mapping, null, 2), 'utf8');
      return { success: true };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('delete-key-mapping-preset', async (_event, name: string) => {
    try {
      await fs.unlink(keyMappingPresetPath(name));
      return { success: true };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('list-painter-assets', async (_event, kind: PainterAssetKind) => {
    try {
      if (!['brush', 'palette'].includes(kind)) throw new Error('Invalid painter asset kind.');
      const directory = path.dirname(painterAssetPath(kind, 'placeholder'));
      await fs.mkdir(directory, { recursive: true });
      const items = (await fs.readdir(directory)).filter(file => file.endsWith('.json'))
        .map(file => file.slice(0, -5)).sort((a, b) => a.localeCompare(b));
      return { success: true, items };
    } catch (error) {
      return { success: false, items: [], error: errorMessage(error) };
    }
  });

  ipcMain.handle('load-painter-asset', async (_event, kind: PainterAssetKind, name: string) => {
    try {
      const data: unknown = JSON.parse(await fs.readFile(painterAssetPath(kind, name), 'utf8'));
      if (!isPainterAsset(kind, name, data)) throw new Error('Invalid painter asset.');
      return { success: true, data };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('save-painter-asset', async (_event, kind: PainterAssetKind, name: string, data: unknown) => {
    try {
      const filePath = painterAssetPath(kind, name);
      if (!isPainterAsset(kind, name, data)) throw new Error('Invalid painter asset.');
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
      return { success: true };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('delete-painter-asset', async (_event, kind: PainterAssetKind, name: string) => {
    try {
      await fs.unlink(painterAssetPath(kind, name));
      return { success: true };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('save-icon-atlas', async (_event, name: string, data: Uint8Array) => {
    try {
      if (!['block-atlas.png', 'item-atlas.png'].includes(name)) throw new Error('Invalid atlas name.');
      if (!(data instanceof Uint8Array)) throw new TypeError('Atlas data must be a Uint8Array.');
      await fs.writeFile(path.join(CACHE_DIR, name), data);
      return { success: true };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  const validateSpriteAtlasName = (name: unknown): string => {
    if (typeof name !== 'string' || !/^[a-z0-9_]+$/.test(name)) throw new Error('Invalid sprite atlas name.');
    return name;
  };

  ipcMain.handle('has-sprite-atlas', async (_event, name: unknown) => {
    try {
      const safeName = validateSpriteAtlasName(name);
      const [hasImage, hasManifest] = await Promise.all([
        pathExists(path.join(SPRITE_ATLAS_DIR, `${safeName}.png`)),
        pathExists(path.join(SPRITE_ATLAS_DIR, `${safeName}.json`))
      ]);
      return { success: true, exists: hasImage && hasManifest };
    } catch (error) {
      return { success: false, exists: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('save-sprite-atlas', async (_event, name: unknown, data: Uint8Array, manifest: unknown) => {
    try {
      const safeName = validateSpriteAtlasName(name);
      if (!(data instanceof Uint8Array)) throw new TypeError('Sprite atlas data must be a Uint8Array.');
      if (!manifest || typeof manifest !== 'object') throw new TypeError('Sprite atlas manifest must be an object.');
      await fs.mkdir(SPRITE_ATLAS_DIR, { recursive: true });
      await Promise.all([
        fs.writeFile(path.join(SPRITE_ATLAS_DIR, `${safeName}.png`), data),
        fs.writeFile(path.join(SPRITE_ATLAS_DIR, `${safeName}.json`), JSON.stringify(manifest), 'utf8')
      ]);
      return { success: true };
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('list-sprite-atlases', async () => {
    try {
      await fs.mkdir(SPRITE_ATLAS_DIR, { recursive: true });
      const files = await fs.readdir(SPRITE_ATLAS_DIR);
      const fileSet = new Set(files);
      const atlases = files
        .filter(file => file.endsWith('.png') && fileSet.has(`${file.slice(0, -4)}.json`))
        .map(file => file.slice(0, -4))
        .sort((left, right) => left.localeCompare(right));
      return { success: true, atlases };
    } catch (error) {
      return { success: false, atlases: [], error: errorMessage(error) };
    }
  });

  ipcMain.handle('list-asset-files', async (_event, assetPath: unknown) => {
    try {
      if (typeof assetPath !== 'string') throw new TypeError('Asset path must be a string.');
      const safePath = assetPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (!/^assets\/minecraft\/(?:atlases|textures)(?:\/|$)/.test(safePath) || safePath.split('/').includes('..')) {
        throw new Error('Invalid asset directory.');
      }
      const fullPath = path.resolve(CACHE_DIR, safePath);
      const assetRoot = path.resolve(CACHE_DIR, 'assets', 'minecraft');
      const relative = path.relative(assetRoot, fullPath);
      if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Asset directory is outside the cache.');
      const entries = await fs.readdir(fullPath, { recursive: true });
      return {
        success: true,
        files: entries.map(entry => path.relative(CACHE_DIR, path.join(fullPath, entry)).replace(/\\/g, '/'))
      };
    } catch (error) {
      return { success: false, files: [], error: errorMessage(error) };
    }
  });

  ipcMain.on('log-atlas-generation-time', (_event, duration: number) => {
    if (Number.isFinite(duration)) console.log(`Icon atlases generated in ${Math.round(duration)}ms`);
  });

  // Serve local hardcoded files from the packaged app directory
  ipcMain.handle('get-hardcoded-content', async (_event, relPath: string) => {
    try {
      const safeRel = relPath.replace(/\\/g, '/');
      const fullPath = path.join(HARDCODED_DIR, safeRel);
      const resolvedPath = path.resolve(fullPath);
      if (!resolvedPath.startsWith(path.resolve(HARDCODED_DIR))) {
        throw new Error('Access denied: Path is outside the hardcoded directory.');
      }
      const content = await fs.readFile(resolvedPath);
      return { success: true, content };
    } catch (error) {
      //console.error(`Failed to read hardcoded file '${relPath}':`, error.code || error.message);
      return { success: false, error: errorMessage(error) };
    }
  });

  ipcMain.handle('get-required-prefixes', () => {
    return requiredPrefixes;
  });

  ipcMain.on('download-assets', async (event) => {
    const assetsPath = path.join(CACHE_DIR, 'assets');
    const registryPath = path.join(CACHE_DIR, 'item-block-list.json');
    try {
      await fs.mkdir(CACHE_DIR, { recursive: true });
      const startTime = Date.now();
      const [hasAssetsMarker, hasFontAssets, hasRegistry, requiredAssetsReady] = await Promise.all([
        pathExists(ASSET_CACHE_READY_PATH),
        pathExists(path.join(CACHE_DIR, 'assets/minecraft/font/include/default.json')),
        fs.readFile(registryPath, 'utf8').then(content => {
          const registry = JSON.parse(content);
          return registry.registry === registryCacheId && Array.isArray(registry.items) && Array.isArray(registry.blocks);
        }).catch(() => false),
        Promise.all(requiredPrefixes.map(prefix => pathExists(path.join(CACHE_DIR, prefix)))).then(results => results.every(Boolean))
      ]);
      const hasAssets = hasAssetsMarker && hasFontAssets && requiredAssetsReady;
      if (!hasAssets || !hasRegistry) event.sender.send('assets-progress', '팽치가 모장에서 뛰어오는중');
      const [, , serverClasses] = await Promise.all([
        // Korean names only feed block/item search, so a failed download must not block startup.
        pathExists(KOREAN_LANG_PATH).then(exists => exists ? null : downloadKoreanLang())
          .catch(error => console.error('Korean item names unavailable:', error)),
        hasAssets ? null : downloadMinecraftFiles(clientUrl, name => requiredPrefixes.some(prefix => name.startsWith(prefix)))
          .then(async files => {
            event.sender.send('assets-progress', '팽치가 블럭을 쌓는중');
            await writeMinecraftAssets(files, CACHE_DIR);
            await fs.writeFile(ASSET_CACHE_READY_PATH, clientUrl);
          }),
        hasRegistry ? null : downloadMinecraftFiles(serverUrl, name => /^META-INF\/versions\/.+\/server-.+\.jar$/.test(name))
          .then(async serverBundle => {
            console.log('item-block-list.json not found. Downloading server registry...');
            const bundledServer = Object.values(serverBundle)[0];
            if (!bundledServer) throw new Error('Bundled server jar was not found.');
            return unzipMinecraftFiles(bundledServer, name => [
              'net/minecraft/world/item/CreativeModeTabs.class',
              'net/minecraft/world/item/Items.class',
              'net/minecraft/world/level/block/Blocks.class'
            ].includes(name));
          })
      ]);

      if (serverClasses) {
        event.sender.send('assets-progress', '팽치가 블럭 아이템 리스트를 배껴적는중');
        const itemAssetNames = new Set(
          (await fs.readdir(path.join(assetsPath, 'minecraft', 'items')))
            .filter(name => name.endsWith('.json'))
            .map(name => name.slice(0, -5))
        );
        const blockStateNames = new Set(
          (await fs.readdir(path.join(assetsPath, 'minecraft', 'blockstates')))
            .filter(name => name.endsWith('.json'))
            .map(name => name.slice(0, -5))
        );
        const registryStart = Date.now();
        const itemRegistry = extractRegistryNames(serverClasses['net/minecraft/world/item/Items.class'], 'item');
        const blockRegistry = extractRegistryNames(serverClasses['net/minecraft/world/level/block/Blocks.class'], 'block');
        const creativeItems = extractCreativeItems(
          serverClasses['net/minecraft/world/item/CreativeModeTabs.class'],
          name => itemAssetNames.has(name)
        );
        itemRegistry.push(...creativeItems.coloredItems);
        blockRegistry.push(...creativeItems.coloredItems.filter(name => blockStateNames.has(name)));
        const searchItems = new Set(creativeItems.items);
        const searchOrder = new Map(creativeItems.items.map((name, index) => [name, index]));
        const bySearchOrder = (a: string, b: string) => (searchOrder.get(a) ?? Infinity) - (searchOrder.get(b) ?? Infinity);
        const items = [...creativeItems.items, ...[...new Set(itemRegistry)].filter(name => !searchItems.has(name))];
        const blocks = [...new Set([...blockRegistry, ...creativeItems.blocks])].sort(bySearchOrder);
        const registry: RegistryList = {
          items,
          blocks,
          tabs: creativeItems.tabs
        };
        await includeHardcodedRegistryItems(registry);
        // Registry order determines atlas cells; rebuild atlases with the corrected lists.
        await Promise.all(['item-atlas.png', 'block-atlas.png'].map(name =>
          fs.rm(path.join(CACHE_DIR, name), { force: true })
        ));
        await fs.writeFile(
          path.join(CACHE_DIR, 'item-block-list.json'),
          JSON.stringify({ registry: registryCacheId, ...registry })
        );
        console.log(`item-block-list.json generated in ${Date.now() - registryStart}ms`);
      } else {
        const cachedRegistry = await fs.readFile(registryPath, 'utf8');
        const registry = JSON.parse(cachedRegistry) as RegistryList;
        if (!Array.isArray(registry.items) || !Array.isArray(registry.blocks)) throw new Error('Cached registry is invalid.');
        await includeHardcodedRegistryItems(registry);
        const normalizedRegistry = JSON.stringify({ registry: registryCacheId, items: registry.items, blocks: registry.blocks, tabs: registry.tabs });
        if (normalizedRegistry !== cachedRegistry) await fs.writeFile(registryPath, normalizedRegistry);
      }
      const totalTime = Date.now() - startTime;
      console.log(`Asset cache ready in ${(totalTime / 1000).toFixed(2)}s`);
      event.sender.send('assets-downloaded', []);
    } catch (error) {
      console.error('Asset download and caching failed:', error);
      event.sender.send('assets-download-failed', errorMessage(error));
    }
  });

  ipcMain.handle('get-loading-icon', async () => {
    try {
      const iconPath = app.isPackaged
        ? path.join(process.resourcesPath, 'Pangch-Face.ico')
        : path.join(APP_ROOT, 'resources', 'Pangch-Face.ico');
      const iconBuffer = await fs.readFile(iconPath);
      const dataUrl = `data:image/x-icon;base64,${iconBuffer.toString('base64')}`;
      return { success: true, dataUrl };
    } catch (error) {
      console.error('Failed to read loading icon:', error);
      return { success: false, error: errorMessage(error) };
    }
  });
}

app.commandLine.appendSwitch('enable-features', 'WebGPU');
app.commandLine.appendSwitch('js-flags', '--expose-gc');
app.whenReady().then(createWindow);
