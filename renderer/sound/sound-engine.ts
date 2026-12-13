import { Quaternion, Vector3, type Camera } from 'three/webgpu';
import type { SoundSourceName } from '../animation/animation-data';

/** One entry of a sounds.json event (client.resources.sounds.Sound); an `event` entry points at another event. */
export type SoundEntry = { name: string; volume: number; pitch: number; weight: number; stream: boolean; attenuationDistance: number; event: boolean };
export type SoundEvents = Map<string, SoundEntry[]>;
/** The file one play resolves to, with the volume and pitch its chain of events multiplies in. */
export type ChosenSound = { file: string; volume: number; pitch: number; stream: boolean; attenuationDistance: number };
/** A /playsound as one player hears it; position is in scene space, as the root's ~ ~ ~ is the origin. */
export type PlaySound = { sound: string; source: SoundSourceName; position: [number, number, number]; volume: number; pitch: number; minVolume: number };

const withoutNamespace = (id: string) => id.replace(/^minecraft:/, '');

/** sounds.json read as SoundEventRegistrationSerializer does; ids and names drop the minecraft: namespace. */
export function parseSoundEvents(json: unknown): SoundEvents {
    if (!json || typeof json !== 'object') throw new Error('sounds.json 형식이 잘못되었습니다.');
    const events: SoundEvents = new Map();
    for (const [id, registration] of Object.entries(json as Record<string, { sounds?: unknown[] }>)) {
        events.set(id, (registration?.sounds ?? []).map((sound): SoundEntry => {
            if (typeof sound === 'string') return { name: withoutNamespace(sound), volume: 1, pitch: 1, weight: 1, stream: false, attenuationDistance: 16, event: false };
            const entry = sound as Record<string, unknown>;
            return { name: withoutNamespace(String(entry.name)), volume: Number(entry.volume ?? 1), pitch: Number(entry.pitch ?? 1), weight: Number(entry.weight ?? 1),
                stream: entry.stream === true, attenuationDistance: Number(entry.attenuation_distance ?? 16), event: entry.type === 'event' };
        }));
    }
    return events;
}

// An event entry weighs as much as the whole event it points at (SoundManager.Preparations); the depth cap stops a reference cycle.
function entryWeight(events: SoundEvents, entry: SoundEntry, depth: number): number {
    if (!entry.event) return entry.weight;
    const target = events.get(entry.name);
    return target && depth < 16 ? eventWeight(events, target, depth + 1) : 0;
}
const eventWeight = (events: SoundEvents, entries: SoundEntry[], depth: number) => entries.reduce((sum, entry) => sum + entryWeight(events, entry, depth), 0);

/** WeighedSoundEvents.getSound: one weighted draw per event in the chain; undefined is the game's empty sound, which plays nothing. */
export function chooseSound(events: SoundEvents, id: string, nextInt: (bound: number) => number, depth = 0): ChosenSound | undefined {
    const entries = events.get(withoutNamespace(id));
    const total = entries && depth <= 16 ? eventWeight(events, entries, depth) : 0;
    if (!entries?.length || !total) return undefined;
    let index = nextInt(total);
    for (const entry of entries) {
        index -= entryWeight(events, entry, depth);
        if (index >= 0) continue;
        if (!entry.event) return { file: entry.name, volume: entry.volume, pitch: entry.pitch, stream: entry.stream, attenuationDistance: entry.attenuationDistance };
        const inner = chooseSound(events, entry.name, nextInt, depth + 1);
        return inner && { ...inner, volume: inner.volume * entry.volume, pitch: inner.pitch * entry.pitch, stream: inner.stream || entry.stream };
    }
    return undefined;
}

/** Every file an event can play, through the events it points at. */
export function soundEventFiles(events: SoundEvents, id: string, depth = 0): string[] {
    const files = (events.get(withoutNamespace(id)) ?? []).flatMap(entry => !entry.event ? [entry.name] : depth < 16 ? soundEventFiles(events, entry.name, depth + 1) : []);
    return [...new Set(files)];
}

async function soundAsset(name: string): Promise<Uint8Array> {
    const result = await window.ipcApi.getMinecraftSoundAsset(name);
    if (!result.success || !(result.content instanceof Uint8Array)) throw new Error(result.error ?? `사운드를 불러오지 못했습니다: ${name}`);
    return result.content;
}

let events: Promise<SoundEvents> | undefined;
/** The vanilla sound events, from the asset index's sounds.json. */
export function loadSoundEvents(): Promise<SoundEvents> {
    return events ??= soundAsset('minecraft/sounds.json').then(bytes => parseSoundEvents(JSON.parse(new TextDecoder().decode(bytes))))
        .catch(error => { events = undefined; throw error; });
}

let context: AudioContext | undefined;
const audio = () => {
    context ??= new AudioContext();
    if (context.state === 'suspended') void context.resume();
    return context;
};
const buffers = new Map<string, Promise<AudioBuffer>>(), playing = new Set<AudioBufferSourceNode>();
function soundBuffer(file: string, stream: boolean): Promise<AudioBuffer> {
    const cached = buffers.get(file);
    if (cached) return cached;
    const buffer = soundAsset(`minecraft/sounds/${file}.ogg`).then(bytes => audio().decodeAudioData(bytes.slice().buffer));
    // shortcut: a streamed sound (music, discs) decodes whole and is not kept; stream it through a media element if long tracks get slow.
    if (stream) return buffer;
    buffers.set(file, buffer);
    buffer.catch(() => buffers.delete(file));
    if (buffers.size > 256) buffers.delete(buffers.keys().next().value!);
    return buffer;
}

/** Downloads and decodes every file an event can play, so its first play is not late. */
export async function preloadSoundEvent(id: string): Promise<void> {
    const all = await loadSoundEvents();
    await Promise.all(soundEventFiles(all, id).map(file => all.get(withoutNamespace(id)) && soundBuffer(file, false).catch(() => undefined)));
}

const ear: [number, number, number] = [0, 0, 0], forward = new Vector3(), up = new Vector3(), rotation = new Quaternion(), position = new Vector3();
/** The camera is the player's ears (the OpenAL listener); called every frame. */
export function updateSoundListener(camera: Camera): void {
    camera.getWorldPosition(position).toArray(ear);
    if (!context) return;
    camera.getWorldDirection(forward);
    up.set(0, 1, 0).applyQuaternion(camera.getWorldQuaternion(rotation));
    const listener = context.listener;
    [listener.positionX.value, listener.positionY.value, listener.positionZ.value] = ear;
    [listener.forwardX.value, listener.forwardY.value, listener.forwardZ.value] = forward.toArray();
    [listener.upX.value, listener.upY.value, listener.upZ.value] = up.toArray();
}

/** Where the listener is now, for a preview played at the ears. */
export const soundListenerPosition = (): [number, number, number] => [...ear];

/** /playsound to the player at the camera: PlaySoundCommand's range check, then SoundEngine.play of a randomly chosen file. */
export async function playSoundCommand(command: PlaySound): Promise<void> {
    let position = command.position, volume = command.volume;
    const delta = position.map((value, axis) => value - ear[axis]), distance = Math.hypot(...delta);
    // Past 16 blocks (volume × 16 above volume 1) the player hears minVolume from 2 blocks toward the sound, or nothing.
    if (distance > (volume > 1 ? 16 * volume : 16)) {
        if (command.minVolume <= 0) return;
        position = ear.map((value, axis) => value + delta[axis] / distance * 2) as [number, number, number];
        volume = command.minVolume;
    }
    // The packet's seed picks the file; a fresh seed per play makes each play a random variant.
    const sound = chooseSound(await loadSoundEvents(), command.sound, bound => Math.floor(Math.random() * bound));
    if (!sound) return;
    // The file's volume and pitch multiply in; volume is clamped to 0..1 and pitch to 0.5..2 (category volumes are 100% here).
    const instanceVolume = volume * sound.volume, gain = Math.min(Math.max(instanceVolume, 0), 1);
    if (gain === 0) return;
    const buffer = await soundBuffer(sound.file, sound.stream), output = audio();
    const source = new AudioBufferSourceNode(output, { buffer, playbackRate: Math.min(Math.max(command.pitch * sound.pitch, 0.5), 2) });
    const level = new GainNode(output, { gain });
    source.connect(level);
    // OpenAL spatializes only mono buffers: linear falloff from full at the source to silent at max(volume, 1) × attenuation_distance.
    if (buffer.numberOfChannels === 1) level.connect(new PannerNode(output, { distanceModel: 'linear', panningModel: 'equalpower', refDistance: 0, rolloffFactor: 1,
        maxDistance: Math.max(instanceVolume, 1) * sound.attenuationDistance, positionX: position[0], positionY: position[1], positionZ: position[2] })).connect(output.destination);
    else level.connect(output.destination);
    playing.add(source);
    source.onended = () => playing.delete(source);
    source.start();
}

/** Stops every sound the preview started. */
export function stopSounds(): void {
    for (const source of playing) source.stop();
    playing.clear();
}
