import { CanvasTexture, NearestFilter, SRGBColorSpace } from 'three/webgpu';
import { getAssetBytes } from '../asset-manager';
import { ensureSpriteAtlases } from '../load-project/scene/sprite-atlas';
import { SnbtLiteral, parseSnbt, snbtNumber, stringifySnbt, type SnbtValue } from '../export/snbt';
import { ParticleRandom, SpriteSet, argb, type Particle, type ParticleCamera, type ParticleLevel, type ParticleOptions, type ParticleProvider,
    type ParticleRegistration, type ParticleSprite, type QuadSink } from './particle';
import { fireSmokeParticles } from './providers/fire-smoke-particles';
import { magicParticles } from './providers/magic-particles';
import { waterParticles } from './providers/water-particles';

// Option fields each 26.3 particle type's codec reads (net.minecraft.core.particles.ParticleTypes); every other type is a SimpleParticleType.
export type OptionField = 'rgb' | 'argb' | 'scale' | 'float' | 'int' | 'positive' | 'vec3' | 'any';
const optionFields: Record<string, Record<string, [OptionField, boolean]>> = {
    dust: { color: ['rgb', true], scale: ['scale', true] },
    dust_color_transition: { from_color: ['rgb', true], to_color: ['rgb', true], scale: ['scale', true] },
    effect: { color: ['rgb', false], power: ['float', false] }, instant_effect: { color: ['rgb', false], power: ['float', false] },
    entity_effect: { color: ['argb', true] }, tinted_leaves: { color: ['argb', true] }, flash: { color: ['argb', true] },
    dragon_breath: { power: ['float', false] }, sculk_charge: { roll: ['float', true] }, shriek: { delay: ['int', true] },
    trail: { target: ['vec3', true], color: ['rgb', true], duration: ['positive', true] },
    geyser: { water_blocks: ['positive', true] }, geyser_plume: { water_blocks: ['positive', true] },
    geyser_base: { water_blocks: ['positive', true], burst_impulse_base: ['float', true] }, geyser_poof: { water_blocks: ['positive', true], burst_impulse_base: ['float', true] },
    vibration: { destination: ['any', true], arrival_in_ticks: ['positive', true] },
    block: { block_state: ['any', true] }, block_marker: { block_state: ['any', true] }, falling_dust: { block_state: ['any', true] },
    dust_pillar: { block_state: ['any', true] }, block_crumble: { block_state: ['any', true] }, item: { item: ['any', true] },
};
/** Every particle type of Minecraft 26.3, in registry order. */
export const particleTypeNames = ('angry_villager block block_marker bubble sulfur_bubbles noxious_gas noxious_gas_cloud geyser geyser_base geyser_poof geyser_plume cloud '
    + 'copper_fire_flame crit damage_indicator dragon_breath dripping_lava falling_lava landing_lava dripping_water falling_water dust dust_color_transition effect '
    + 'elder_guardian enchanted_hit enchant end_rod entity_effect explosion_emitter explosion gust small_gust gust_emitter_large gust_emitter_small sonic_boom '
    + 'falling_dust firework fishing flame infested cherry_leaves pale_oak_leaves red_poplar_leaves orange_poplar_leaves yellow_poplar_leaves tinted_leaves sculk_soul '
    + 'sculk_charge sculk_charge_pop soul_fire_flame soul flash happy_villager composter heart instant_effect item vibration trail pause_mob_growth reset_mob_growth '
    + 'item_slime item_cobweb item_snowball large_smoke lava mycelium note poof portal rain smoke white_smoke sneeze spit squid_ink sweep_attack totem_of_undying '
    + 'underwater splash witch bubble_pop current_down bubble_column_up nautilus dolphin campfire_cosy_smoke campfire_signal_smoke dripping_honey falling_honey '
    + 'landing_honey falling_nectar falling_spore_blossom ash crimson_spore warped_spore spore_blossom_air dripping_obsidian_tear falling_obsidian_tear '
    + 'landing_obsidian_tear reverse_portal white_ash small_flame snowflake dripping_dripstone_lava falling_dripstone_lava dripping_dripstone_water '
    + 'falling_dripstone_water glow_squid_ink glow wax_on wax_off electric_spark scrape shriek egg_crack dust_plume trial_spawner_detection '
    + 'trial_spawner_detection_ominous vault_connection dust_pillar ominous_spawning raid_omen trial_omen block_crumble firefly sulfur_cube_goo').split(' ');
const particleTypes = new Set(particleTypeNames);
export const particleRegistrations: Record<string, ParticleRegistration> = { ...fireSmokeParticles, ...magicParticles, ...waterParticles };

function readColor(value: SnbtValue, alpha: boolean): number {
    const number = snbtNumber(value);
    if (number !== undefined && Number.isInteger(number)) return number >>> 0;
    const list = Array.isArray(value) ? value.map(entry => snbtNumber(entry)) : [];
    if (list.length !== (alpha ? 4 : 3) || list.some(entry => entry === undefined)) throw new Error(`색은 정수 또는 [${alpha ? 'r, g, b, a' : 'r, g, b'}] 실수 목록이어야 합니다.`);
    return argb.colorFromFloat(alpha ? list[3]! : 1, list[0]!, list[1]!, list[2]!);
}

const argumentPattern = /^\s*(?:minecraft:)?([a-z0-9_]+)\s*(\{[\s\S]*\})?\s*$/;
function optionCompound(nbt: string | undefined): Record<string, SnbtValue> {
    const compound = nbt ? parseSnbt(nbt) : {};
    if (typeof compound !== 'object' || Array.isArray(compound) || compound instanceof SnbtLiteral) throw new Error('파티클 옵션은 {키:값} 형식이어야 합니다.');
    return compound;
}

/** The options a type's codec reads, in codec order. */
export function particleOptionFields(type: string): { key: string; kind: OptionField; required: boolean }[] {
    return Object.entries(optionFields[type] ?? {}).map(([key, [kind, required]]) => ({ key, kind, required }));
}

/** One option of an argument as written, or undefined when it is unset. */
export function particleOptionValue(argument: string, key: string): SnbtValue | undefined {
    const match = argumentPattern.exec(argument);
    return match ? optionCompound(match[2])[key] : undefined;
}

/** The argument with option `key` set to an SNBT value (undefined removes it); the other options keep what was written. */
export function setParticleOption(argument: string, key: string, value: string | undefined): string {
    const match = argumentPattern.exec(argument);
    if (!match) throw new Error(`알 수 없는 파티클입니다: ${argument.trim() || '(빈 값)'}`);
    const compound = optionCompound(match[2]);
    if (value === undefined) delete compound[key];
    else compound[key] = parseSnbt(value);
    return Object.keys(compound).length ? match[1] + stringifySnbt(compound) : match[1];
}

/** A color as an SNBT float list; each channel is the shortest decimal the game's floor(v * 255) turns back into the same 8 bits. */
export function particleColorSnbt(color: number, alpha: boolean): string {
    const channel = (bits: number) => {
        for (let digits = 1; digits <= 6; digits++) for (const round of [Math.round, Math.ceil]) {
            const value = round(bits / 255 * 10 ** digits) / 10 ** digits;
            if (argb.as8BitChannel(value) === bits) return Number.isInteger(value) ? value.toFixed(1) : String(value);
        }
        throw new Error(`색 채널을 표현할 수 없습니다: ${bits}`);
    };
    const channels = [argb.red(color), argb.green(color), argb.blue(color), ...alpha ? [argb.alpha(color)] : []];
    return `[${channels.map(channel).join(',')}]`;
}

/** Parses the particle argument of /particle (e.g. `dust{color:[1,0,0],scale:1}`) as the 26.3 command would, so a pack never holds a command the game rejects. */
export function parseParticleArgument(source: string): ParticleOptions {
    const match = argumentPattern.exec(source);
    if (!match || !particleTypes.has(match[1])) throw new Error(`알 수 없는 파티클입니다: ${source.trim() || '(빈 값)'}`);
    const [, type, nbt] = match, fields = optionFields[type], options: ParticleOptions = { type };
    const values = optionCompound(nbt);
    if (!fields) return options;
    for (const [key, [kind, required]] of Object.entries(fields)) {
        const value = values[key];
        if (value === undefined) { if (required) throw new Error(`${type} 파티클에는 ${key} 옵션이 필요합니다.`); continue; }
        const name = key.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase()) as keyof ParticleOptions;
        if (kind === 'any') continue;
        if (kind === 'rgb' || kind === 'argb') { (options as Record<string, unknown>)[name] = readColor(value, kind === 'argb'); continue; }
        if (kind === 'vec3') {
            const list = Array.isArray(value) ? value.map(entry => snbtNumber(entry)) : [];
            if (list.length !== 3 || list.some(entry => entry === undefined)) throw new Error(`${key}는 [x, y, z] 목록이어야 합니다.`);
            options.target = list as [number, number, number];
            continue;
        }
        const number = snbtNumber(value);
        if (number === undefined || !Number.isFinite(number)) throw new Error(`${key}는 숫자여야 합니다.`);
        if (kind === 'scale' && (number < 0.01 || number > 4)) throw new Error(`${key}는 0.01 ~ 4 사이여야 합니다.`);
        if ((kind === 'int' || kind === 'positive') && !Number.isInteger(number)) throw new Error(`${key}는 정수여야 합니다.`);
        if (kind === 'positive' && number <= 0) throw new Error(`${key}는 1 이상이어야 합니다.`);
        (options as Record<string, unknown>)[name] = number;
    }
    if (type === 'effect' || type === 'instant_effect') { options.color ??= 0xffffffff; options.power ??= 1; }
    if (type === 'dragon_breath') options.power ??= 1;
    return options;
}

// Values a picked type starts with, so its command parses; the user edits them in the particle field.
const optionDefaults: Record<string, string> = { from_color: '[1.0,0.0,0.0]', to_color: '[0.0,0.0,1.0]', scale: '1.0', roll: '0.0', delay: '0', target: '[0.0,0.0,0.0]',
    duration: '20', water_blocks: '1', burst_impulse_base: '0.0', destination: '{type:"minecraft:block",pos:[0,0,0]}', arrival_in_ticks: '20',
    block_state: '"minecraft:stone"', item: '{id:"minecraft:stone"}' };
/** `type` with its required options filled in, e.g. `dust{color:[1.0,0.0,0.0],scale:1.0}`. */
export function particleArgumentTemplate(type: string): string {
    const required = Object.entries(optionFields[type] ?? {}).filter(([, [, needed]]) => needed);
    if (!required.length) return type;
    return `${type}{${required.map(([key, [kind]]) => `${key}:${key === 'color' ? kind === 'argb' ? '[1.0,1.0,1.0,1.0]' : '[1.0,0.0,0.0]' : optionDefaults[key]}`).join(',')}}`;
}

/** icons: each type's first sprite, for the particle picker. */
export type ParticleResources = { providers: Map<string, ParticleProvider>; texture: CanvasTexture; icons: Map<string, ParticleSprite> };
let resources: Promise<ParticleResources> | undefined;
/** The particles atlas (sprite-atlases/particles) and each type's provider bound to its sprite set, as ParticleResources.reload does. */
export function loadParticleResources(): Promise<ParticleResources> {
    return resources ??= (async () => {
        await ensureSpriteAtlases();
        const [png, manifestBytes] = await Promise.all([getAssetBytes('sprite-atlases/particles.png'), getAssetBytes('sprite-atlases/particles.json')]);
        const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as { width: number; height: number; sprites: { id: string; x: number; y: number; width: number; height: number }[] };
        const bitmap = await createImageBitmap(new Blob([png as BlobPart], { type: 'image/png' }));
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width; canvas.height = bitmap.height;
        const context = canvas.getContext('2d', { willReadFrequently: true })!;
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        const sprites = new Map(manifest.sprites.map(({ id, x, y, width, height }): [string, ParticleSprite] => {
            let translucent = false;
            for (let row = y; row < y + height && !translucent; row++) for (let column = x; column < x + width; column++) {
                const alpha = pixels[(row * canvas.width + column) * 4 + 3];
                if (alpha > 0 && alpha < 255) { translucent = true; break; }
            }
            return [id, { u0: x / manifest.width, u1: (x + width) / manifest.width, v0: y / manifest.height, v1: (y + height) / manifest.height, translucent }];
        }));
        const providers = new Map<string, ParticleProvider>(), icons = new Map<string, ParticleSprite>();
        await Promise.all(particleTypeNames.map(async name => {
            const textures = await getAssetBytes(`assets/minecraft/particles/${name}.json`, false)
                .then(bytes => (JSON.parse(new TextDecoder().decode(bytes)) as { textures?: string[] }).textures ?? [], () => []);
            const set = textures.map(id => sprites.get(id.includes(':') ? id : `minecraft:${id}`)).filter((sprite): sprite is ParticleSprite => !!sprite);
            if (textures.length && set.length !== textures.length) console.warn(`Missing particle sprites for ${name}`);
            if (set[0]) icons.set(name, set[0]);
            const register = particleRegistrations[name];
            if (register) providers.set(name, register(new SpriteSet(set)));
        }));
        const texture = new CanvasTexture(canvas);
        texture.flipY = false;
        texture.magFilter = texture.minFilter = NearestFilter;
        texture.generateMipmaps = false;
        texture.colorSpace = SRGBColorSpace;
        return { providers, texture, icons };
    })().catch(error => { resources = undefined; throw error; });
}

const reservoirStart = 12288;
export const maxParticles = 16384;
/** A ParticleEngine in an empty world: providers spawn into it, it ticks them in game ticks and draws them into a QuadSink. */
export class ParticleWorld implements ParticleLevel {
    random = new ParticleRandom(0);
    gameTime = 0;
    private particles: Particle[] = [];
    private toAdd: Particle[] = [];
    private limits = new Map<string, number>();
    constructor(private readonly providers: Map<string, ParticleProvider>) {}
    createRandom(): ParticleRandom { return new ParticleRandom(this.random.nextInt32()); }
    addParticle(options: ParticleOptions, x: number, y: number, z: number, xd: number, yd: number, zd: number): void {
        const particle = this.providers.get(options.type)?.(options, this, x, y, z, xd, yd, zd, this.random);
        if (!particle) return;
        const limit = particle.getParticleLimit();
        if (limit) {
            if ((this.limits.get(limit.id) ?? 0) >= limit.limit) return;
            this.limits.set(limit.id, (this.limits.get(limit.id) ?? 0) + 1);
        }
        this.toAdd.push(particle);
    }
    /** ClientPacketListener.handleParticleEvent for a /particle command (RandomizationType.DEFAULT). */
    spawn(options: ParticleOptions, [x, y, z]: number[], [dx, dy, dz]: number[], speed: number, count: number): void {
        if (count === 0) { this.addParticle(options, x, y, z, speed * dx, speed * dy, speed * dz); return; }
        // shortcut: the game runs every iteration but keeps at most 16384 particles, so the preview stops there.
        for (let index = 0; index < Math.min(count, maxParticles); index++) {
            const r = this.random;
            this.addParticle(options, x + r.nextGaussian() * dx, y + r.nextGaussian() * dy, z + r.nextGaussian() * dz,
                r.nextGaussian() * speed, r.nextGaussian() * speed, r.nextGaussian() * speed);
        }
    }
    /** One game tick of ParticleEngine.tick: existing particles first, then the ones spawned since the last tick. */
    tick(): void {
        this.gameTime++;
        this.particles = this.particles.filter(particle => {
            particle.tick();
            if (particle.isAlive()) return true;
            const limit = particle.getParticleLimit();
            if (limit) this.limits.set(limit.id, this.limits.get(limit.id)! - 1);
            return false;
        });
        for (const particle of this.toAdd) {
            const size = this.particles.length, free = (maxParticles - size) / (maxParticles - reservoirStart);
            if (size >= maxParticles || size >= reservoirStart && this.random.nextFloat() >= free * free) {
                const limit = particle.getParticleLimit();
                if (limit) this.limits.set(limit.id, this.limits.get(limit.id)! - 1);
            } else this.particles.push(particle);
        }
        this.toAdd = [];
    }
    extract(sink: QuadSink, camera: ParticleCamera, partialTickTime: number): void {
        for (const particle of this.particles) particle.extract(sink, camera, partialTickTime);
    }
    get size(): number { return this.particles.length; }
}
