import { Quaternion, Vector3, type Camera, type Group, type Object3D } from 'three/webgpu';
import { ParticleRandom, type ParticleOptions } from '../particle/particle';
import { ParticleWorld, loadParticleResources, parseParticleArgument } from '../particle/particle-engine';
import { ParticleMesh } from '../particle/particle-mesh';
import { animationGameTick as gameTick, animationLoopPeriod as loopPeriod, checkAnimationParticle, ticksPerSecond, type AnimationClip, type AnimationParticle } from './animation-data';
import { animationData, animationProjectData, animationSession } from './animation-state';

const number = (value: number) => String(Number(value.toFixed(6)));

/** Checks a particle key the way the game parses /particle, so an exported pack always loads. */
export function validateAnimationParticle(particle: AnimationParticle): ParticleOptions {
    checkAnimationParticle(particle);
    return parseParticleArgument(particle.particle);
}

/** The /particle command of a key, run as the root (`execute at @s` puts it at the root, as the editor origin is). */
export function animationParticleCommand(particle: AnimationParticle): string {
    validateAnimationParticle(particle);
    return `particle ${particle.particle.trim()} ${particle.pos.map(value => `~${value ? number(value) : ''}`).join(' ')} `
        + `${particle.delta.map(number).join(' ')} ${number(particle.speed)} ${particle.count}`;
}

/** Each game tick's /particle commands of a clip. */
export function animationParticleCommands(clip: AnimationClip): Map<number, string[]> {
    const commands = new Map<number, string[]>();
    for (const particle of clip.particles ?? []) {
        const tick = gameTick(particle.tick, clip.tickRate ?? ticksPerSecond);
        commands.set(tick, [...commands.get(tick) ?? [], animationParticleCommand(particle)]);
    }
    return commands;
}

type Spawn = { tick: number; particle: AnimationParticle; options: ParticleOptions };
let mesh: ParticleMesh | undefined, providers: Awaited<ReturnType<typeof loadParticleResources>>['providers'] | undefined;
let parent: Object3D | undefined, loading = false;
let simulation: { world: ParticleWorld; signature: string; tick: number; spawns: Spawn[]; period?: number } | undefined;
const optionsCache = new Map<string, ParticleOptions | null>();
const cameraRotation = new Quaternion(), cameraPosition = new Vector3();

export function initAnimationParticles(scene: Object3D): void { parent = scene; }

function options(particle: AnimationParticle): ParticleOptions | null {
    let value = optionsCache.get(particle.particle);
    if (value === undefined) {
        try { value = parseParticleArgument(particle.particle); } catch { value = null; }
        if (optionsCache.size > 256) optionsCache.clear();
        optionsCache.set(particle.particle, value);
    }
    return value;
}

function step(world: ParticleWorld, tick: number, spawns: Spawn[], period?: number): void {
    world.random = new ParticleRandom(Math.imul(tick + 1, 0x9e3779b1));
    // Packets of a server tick are handled before the client's ParticleEngine.tick, which adds what they spawned.
    for (const { tick: start, particle, options } of spawns) {
        if (tick === start || period && tick > start && (tick - start) % period === 0) world.spawn(options, particle.pos, particle.delta, particle.speed, particle.count);
    }
    world.tick();
}

/** Runs the active clip's particle keys up to the previewed time and draws them; called every frame. */
export function updateAnimationParticles(root: Group, camera: Camera): void {
    const session = animationSession(root), data = animationProjectData(root), clip = animationData(root);
    if (!session.enabled || !data || !clip?.particles?.length) {
        simulation = undefined;
        if (mesh) mesh.group.visible = false;
        return;
    }
    if (!mesh || !providers) {
        if (!loading && parent) {
            loading = true;
            void loadParticleResources().then(resources => {
                mesh = new ParticleMesh(resources.texture); providers = resources.providers;
                parent!.add(mesh.group);
            }, error => console.error('Particle preview unavailable:', error));
        }
        return;
    }
    const rate = clip.tickRate ?? ticksPerSecond, time = Math.max(0, (session.playbackSeconds ?? session.tick / rate) * ticksPerSecond);
    const target = Math.floor(time), period = loopPeriod(data, clip);
    const signature = JSON.stringify([clip.id, clip.particles, rate, period]);
    // Scrubbing back or far ahead replays from 60 s before, so a time always shows the same particles.
    if (!simulation || simulation.signature !== signature || target < simulation.tick || target - simulation.tick > 100) {
        const spawns = clip.particles.flatMap(particle => {
            const parsed = options(particle);
            return parsed ? [{ tick: gameTick(particle.tick, rate), particle, options: parsed }] : [];
        });
        simulation = { world: new ParticleWorld(providers), signature, tick: Math.max(0, target - 1200) - 1, spawns, period };
    }
    while (simulation.tick < target) step(simulation.world, ++simulation.tick, simulation.spawns, simulation.period);
    camera.getWorldQuaternion(cameraRotation);
    mesh.begin();
    simulation.world.extract(mesh, { position: camera.getWorldPosition(cameraPosition).toArray() as [number, number, number], rotation: cameraRotation }, time - target);
    mesh.finish();
    mesh.group.visible = true;
}
