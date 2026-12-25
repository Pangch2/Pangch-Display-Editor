import { Quaternion, Vector3, type Camera, type Group, type Scene, type WebGPURenderer } from 'three/webgpu';
import { ParticleRandom, type ParticleOptions } from '../particle/particle';
import { ParticleWorld, loadParticleResources, maxParticles, parseParticleArgument } from '../particle/particle-engine';
import { ParticleMesh } from '../particle/particle-mesh';
import { animationEventPlacement, animationParticleTicks, animationLoopPeriod as loopPeriod, checkAnimationParticle, ticksPerSecond, type AnimationClip, type AnimationEventPlacement, type AnimationParticle } from './animation-data';
import { animationData, animationPoseAt, animationProjectData, animationSession, type AnimationPose } from './animation-state';

const number = (value: number) => String(Number(value.toFixed(6)));

/** Checks a particle key the way the game parses /particle, so an exported pack always loads. */
export function validateAnimationParticle(particle: AnimationParticle): ParticleOptions {
    checkAnimationParticle(particle);
    return parseParticleArgument(particle.particle);
}

/** One /particle command's position from the root, range along the root's axes, and count. */
type Play = Pick<AnimationParticle, 'pos' | 'delta' | 'count'>;
const maxLocalPlays = 256;
/** The /particle commands that play a key once. The game only spreads particles along the world axes, so a local range turned off them
 * is written as single points drawn here. */
export function animationParticlePlays({ delta, count, localDelta }: AnimationParticle, { pos, rotation }: AnimationEventPlacement, random: ParticleRandom): Play[] {
    if (!localDelta || !rotation) return [{ pos, delta, count }];
    const turn = (x: number, y: number, z: number) => new Vector3(x, y, z).applyQuaternion(rotation);
    // With count 0, delta is the direction the one particle flies in.
    if (!count) return [{ pos, delta: turn(...delta).toArray(), count }];
    const axes = [turn(delta[0], 0, 0), turn(0, delta[1], 0), turn(0, 0, delta[2])];
    const covariance = (a: number, b: number) => axes.reduce((sum, axis) => sum + axis.getComponent(a) * axis.getComponent(b), 0);
    // The turned range still lies along the world axes (within about half a degree), so one command draws it.
    if (Math.max(...[[0, 1], [0, 2], [1, 2]].map(([a, b]) => Math.abs(covariance(a, b)))) <= .01 * Math.max(...delta.map(value => value * value))) {
        return [{ pos, delta: [Math.sqrt(covariance(0, 0)), Math.sqrt(covariance(1, 1)), Math.sqrt(covariance(2, 2))], count }];
    }
    // shortcut: at most 256 points per play, more particles share them; raise it if dense ranges look clumped.
    const plays = Math.min(count, maxLocalPlays), center = new Vector3(...pos);
    return Array.from({ length: plays }, (_, index): Play => ({
        pos: turn(delta[0] * random.nextGaussian(), delta[1] * random.nextGaussian(), delta[2] * random.nextGaussian()).add(center).toArray(),
        delta: [0, 0, 0], count: Math.floor((count + index) / plays) }));
}

/** Each game tick's /particle commands of a clip, run as the root (`execute at @s` puts them at the root, as the editor origin is);
 * a lasting key plays every game tick of its duration, where `placement` says it is at that clip tick. */
export function animationParticleCommands(clip: AnimationClip, placement: (particle: AnimationParticle, tick: number) => AnimationEventPlacement = particle => particle): Map<number, string[]> {
    const commands = new Map<number, string[]>(), random = new ParticleRandom(0);
    for (const particle of clip.particles ?? []) {
        validateAnimationParticle(particle);
        for (const [tick, at] of animationParticleTicks(particle, clip.tickRate ?? ticksPerSecond)) {
            commands.set(tick, [...commands.get(tick) ?? [], ...animationParticlePlays(particle, placement(particle, at), random).map(({ pos, delta, count }) =>
                `particle ${particle.particle.trim()} ${pos.map(value => `~${value ? number(value) : ''}`).join(' ')} ${delta.map(number).join(' ')} ${number(particle.speed)} ${count}`)]);
        }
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
let placements: { signature: string; byKey: Map<AnimationParticle, Map<number, AnimationEventPlacement>>; pose?: { tick: number; pose: AnimationPose } } | undefined;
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

function placement(root: Group, particle: AnimationParticle, at: number): AnimationEventPlacement {
    if (!particle.attach || !placements) return particle;
    let byTick = placements.byKey.get(particle);
    if (!byTick) placements.byKey.set(particle, byTick = new Map());
    let value = byTick.get(at);
    if (!value) {
        // Keys playing at one tick share its pose.
        if (placements.pose?.tick !== at) placements.pose = { tick: at, pose: animationPoseAt(root, at) };
        byTick.set(at, value = animationEventPlacement(particle, placements.pose.pose));
    }
    return value;
}

function step(root: Group, world: ParticleWorld, tick: number, spawns: Map<number, Spawn[]>, period?: number): void {
    world.random = new ParticleRandom(Math.imul(tick + 1, 0x9e3779b1));
    // Packets of a server tick are handled before the client's ParticleEngine.tick, which adds what they spawned.
    for (const { tick: start, particle, options, at } of spawns.get(period ? tick % period : tick) ?? []) {
        if (tick < start) continue;
        // Capped here too, as a local range splits the count over several spawns.
        const capped = { ...particle, count: Math.min(particle.count, maxParticles) };
        for (const { pos, delta, count } of animationParticlePlays(capped, placement(root, particle, at), world.random)) world.spawn(options, pos, delta, particle.speed, count);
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
    if (placements?.signature !== signature) placements = { signature, byKey: new Map() };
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
