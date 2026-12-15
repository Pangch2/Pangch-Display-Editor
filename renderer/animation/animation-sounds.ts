import { playSoundCommand, preloadSoundEvent } from '../sound/sound-engine';
import { animationGameTick, animationLoopPeriod, checkAnimationSound, ticksPerSecond, type AnimationClip, type AnimationData, type AnimationSound } from './animation-data';

const number = (value: number) => String(Number(value.toFixed(6)));

/** The /playsound command of a key for every player, run as the root (`execute at @s` puts ~ ~ ~ at the root, as the editor origin is); pos: where it plays from the root. */
export function animationSoundCommand(sound: AnimationSound, pos = sound.pos): string {
    checkAnimationSound(sound);
    return `playsound ${sound.sound} ${sound.source} @a ${pos.map(value => `~${value ? number(value) : ''}`).join(' ')} `
        + `${number(sound.volume)} ${number(sound.pitch)} ${number(sound.minVolume)}`;
}

/** Each game tick's /playsound commands of a clip, each where `position` says it plays from the root. */
export function animationSoundCommands(clip: AnimationClip, position: (sound: AnimationSound) => [number, number, number] = sound => sound.pos): Map<number, string[]> {
    const commands = new Map<number, string[]>();
    for (const sound of clip.sounds ?? []) {
        const tick = animationGameTick(sound.tick, clip.tickRate ?? ticksPerSecond);
        commands.set(tick, [...commands.get(tick) ?? [], animationSoundCommand(sound, position(sound))]);
    }
    return commands;
}

/** The keys whose game tick playback passed in (from, to] seconds; a loop passes them again every period. */
export function soundKeysBetween(data: AnimationData, clip: AnimationClip, from: number, to: number): AnimationSound[] {
    const rate = clip.tickRate ?? ticksPerSecond, period = animationLoopPeriod(data, clip), start = from * ticksPerSecond, end = to * ticksPerSecond;
    return (clip.sounds ?? []).filter(sound => {
        const at = animationGameTick(sound.tick, rate);
        return end >= at && (period ? at + Math.floor((end - at) / period) * period : at) > start;
    });
}

const preloaded = new Set<string>();
/** Starts downloading and decoding a clip's sounds (and the audio output), so its first play neither stalls nor starts late. */
export function preloadAnimationSounds(clip: AnimationClip | undefined): void {
    for (const { sound } of clip?.sounds ?? []) if (!preloaded.has(sound)) {
        preloaded.add(sound);
        void preloadSoundEvent(sound).catch(() => preloaded.delete(sound));
    }
}
/** Plays the active clip's sound keys that playback passed between two times (seconds), each where `position` says it plays from the root. */
export function playAnimationSounds(data: AnimationData | undefined, clip: AnimationClip | undefined, from: number, to: number,
    position: (sound: AnimationSound) => [number, number, number] = sound => sound.pos): void {
    if (!data || !clip?.sounds?.length || !(to > from)) return;
    preloadAnimationSounds(clip);
    for (const sound of soundKeysBetween(data, clip, from, to)) void playSoundCommand({ ...sound, position: position(sound) }).catch(error => console.error('Sound preview failed:', error));
}
