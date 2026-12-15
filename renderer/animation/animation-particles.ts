import { Quaternion, Vector3, type Camera, type Group, type Scene, type WebGPURenderer } from 'three/webgpu';
import { ParticleRandom, type ParticleOptions } from '../particle/particle';
import { ParticleWorld, loadParticleResources, parseParticleArgument } from '../particle/particle-engine';
import { ParticleMesh } from '../particle/particle-mesh';
import { animationEventPosition, animationParticleTicks, animationLoopPeriod as loopPeriod, checkAnimationParticle, ticksPerSecond, type AnimationClip, type AnimationParticle } from './animation-data';
import { animationData, animationPoseAt, animationProjectData, animationSession, type AnimationPose } from './animation-state';

const number = (value: number) => String(Number(value.toFixed(6)));

/** Checks a particle key the way the game parses /particle, so an exported pack always loads. */
export function validateAnimationParticle(particle: AnimationParticle): ParticleOptions {
    checkAnimationParticle(particle);
    return parseParticleArgument(particle.particle);
}

/** The /particle command of a key, run as the root (`execute at @s` puts it at the root, as the editor origin is); pos: where it plays from the root. */
export function animationParticleCommand(particle: AnimationParticle, pos = particle.pos): string {
    validateAnimationParticle(particle);
    return `particle ${particle.particle.trim()} ${pos.map(value => `~${value ? number(value) : ''}`).join(' ')} `
        + `${particle.delta.map(number).join(' ')} ${number(particle.speed)} ${particle.count}`;
}

/** Each game tick's /particle commands of a clip; a lasting key plays every game tick of its duration, where `position` says it is at that clip tick. */
export function animationParticleCommands(clip: AnimationClip, position: (particle: AnimationParticle, tick: number) => [number, number, number] = particle => particle.pos): Map<number, string[]> {
    const commands = new Map<number, string[]>();
    for (const particle of clip.particles ?? []) for (const [tick, at] of animationParticleTicks(particle, clip.tickRate ?? ticksPerSecond)) {
        commands.set(tick, [...commands.get(tick) ?? [], animationParticleCommand(particle, position(particle, at))]);
    }
    return commands;
}

/** A key's play at game tick `tick`, from where its part is at clip tick `at`. */
type Spawn = { tick: number; particle: AnimationParticle; options: ParticleOptions; at: number };
let mesh: ParticleMesh | undefined, providers: Awaited<ReturnType<typeof loadParticleResources>>['providers'] | undefined;
let parent: Scene | undefined, loading = false;
// spawns: by game tick, or by tick within the loop period when the clip loops.
let simulation: { world: ParticleWorld; signature: string; tick: number; spawns: Map<number, Spawn[]>; period?: number } | undefined;
// Where attached keys play, by key and clip tick: worked out when a key first plays there and kept until the keys or the parts change.
let positions: { signature: string; byKey: Map<AnimationParticle, Map<number, [number, number, number]>>; pose?: { tick: number; pose: AnimationPose } } | undefined;
const optionsCache = new Map<string, ParticleOptions | null>();
// Attached keys follow their parts, which any edit can move.
let generation = 0;
for (const type of ['pde:history-recorded', 'pde:after-history-change', 'pde:history-restored', 'pde:animation-changed', 'pde:rig-changed']) window.addEventListener(type, () => generation++);
const cameraRotation = new Quaternion(), cameraPosition = new Vector3();

export function initAnimationParticles(scene: Scene): void { parent = scene; }

function options(particle: AnimationParticle): ParticleOptions | null {
    let value = optionsCache.get(particle.particle);
    if (value === undefined) {
        try { value = parseParticleArgument(particle.particle); } catch { value = null; }
        if (optionsCache.size > 256) optionsCache.clear();
        optionsCache.set(particle.particle, value);
    }
    return value;
}

function position(root: Group, particle: AnimationParticle, at: number): [number, number, number] {
    if (!particle.attach || !positions) return particle.pos;
    let byTick = positions.byKey.get(particle);
    if (!byTick) positions.byKey.set(particle, byTick = new Map());
    let pos = byTick.get(at);
    if (!pos) {
        // Keys playing at one tick share its pose.
        if (positions.pose?.tick !== at) positions.pose = { tick: at, pose: animationPoseAt(root, at) };
        byTick.set(at, pos = animationEventPosition(particle, positions.pose.pose));
    }
    return pos;
}

function step(root: Group, world: ParticleWorld, tick: number, spawns: Map<number, Spawn[]>, period?: number): void {
    world.random = new ParticleRandom(Math.imul(tick + 1, 0x9e3779b1));
    // Packets of a server tick are handled before the client's ParticleEngine.tick, which adds what they spawned.
    for (const { tick: start, particle, options, at } of spawns.get(period ? tick % period : tick) ?? []) {
        if (tick >= start) world.spawn(options, position(root, particle, at), particle.delta, particle.speed, particle.count);
    }
    world.tick();
}

/** Runs the active clip's particle keys up to the previewed time and draws them; called every frame. */
export function updateAnimationParticles(root: Group, camera: Camera, renderer: WebGPURenderer): void {
    const session = animationSession(root), data = animationProjectData(root), clip = animationData(root);
    if (!session.enabled || !data || !clip?.particles?.length) {
        simulation = undefined;
        if (mesh) mesh.group.visible = false;
        return;
    }
    if (!mesh || !providers) {
        if (!loading && parent) {
            loading = true;
            const scene = parent;
            void loadParticleResources().then(async resources => {
                const next = new ParticleMesh(resources.texture);
                // Both layers' pipelines are built here rather than in the frame that first draws a particle.
                next.begin();
                for (const layer of ['opaque', 'translucent'] as const) next.add(layer, 0, 0, 0, cameraRotation, 0, 0, 0, 0, 0, 1, 1, 1, 1);
                next.finish();
                await renderer.compileAsync(next.group, camera, scene).catch(error => console.warn('Particle precompile failed:', error));
                next.begin(); next.finish();
                mesh = next; providers = resources.providers;
                scene.add(next.group);
            }, error => console.error('Particle preview unavailable:', error));
        }
        return;
    }
    const rate = clip.tickRate ?? ticksPerSecond, time = Math.max(0, (session.playbackSeconds ?? session.tick / rate) * ticksPerSecond);
    const target = Math.floor(time), period = loopPeriod(data, clip);
    const signature = JSON.stringify([clip.id, clip.particles, rate, period, clip.particles.some(particle => particle.attach) && generation]);
    if (positions?.signature !== signature) positions = { signature, byKey: new Map() };
    // Scrubbing back or far ahead replays from 60 s before, so a time always shows the same particles.
    if (!simulation || simulation.signature !== signature || target < simulation.tick || target - simulation.tick > 100) {
        const spawns = new Map<number, Spawn[]>();
        for (const particle of clip.particles) {
            const parsed = options(particle);
            if (parsed) for (const [tick, at] of animationParticleTicks(particle, rate)) {
                const bucket = period ? tick % period : tick;
                let list = spawns.get(bucket);
                if (!list) spawns.set(bucket, list = []);
                list.push({ tick, particle, options: parsed, at });
            }
        }
        simulation = { world: new ParticleWorld(providers), signature, tick: Math.max(0, target - 1200) - 1, spawns, period };
    }
    while (simulation.tick < target) step(root, simulation.world, ++simulation.tick, simulation.spawns, simulation.period);
    camera.getWorldQuaternion(cameraRotation);
    mesh.begin();
    simulation.world.extract(mesh, { position: camera.getWorldPosition(cameraPosition).toArray() as [number, number, number], rotation: cameraRotation }, time - target);
    mesh.finish();
    mesh.group.visible = true;
}
