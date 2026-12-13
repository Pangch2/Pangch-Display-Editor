import { Quaternion } from 'three/webgpu';

// Ports of net.minecraft.client.particle.Particle and SingleQuadParticle (Minecraft 26.3, read from resources/client).
// The editor has no world: every particle stands in an empty overworld at noon (air everywhere, no fluids, sky light 15),
// so collisions never happen and every quad is drawn at full light.

export type ParticleLayer = 'opaque' | 'translucent';
/** A sprite of the particles atlas; translucent when a pixel has alpha strictly between 0 and 255 (SpriteContents transparency). */
export type ParticleSprite = { u0: number; u1: number; v0: number; v1: number; translucent: boolean };
/** The parsed particle argument of /particle; fields follow the option codecs in net.minecraft.core.particles. Colors are packed ints as the codecs store them. */
export type ParticleOptions = { type: string; color?: number; fromColor?: number; toColor?: number; scale?: number; power?: number; roll?: number;
    delay?: number; target?: [number, number, number]; duration?: number; waterBlocks?: number; burstImpulseBase?: number };
export type ParticleCamera = { position: [number, number, number]; rotation: Quaternion };
export interface QuadSink {
    add(layer: ParticleLayer, x: number, y: number, z: number, rotation: Quaternion, scale: number,
        u0: number, u1: number, v0: number, v1: number, alpha: number, r: number, g: number, b: number): void;
}
export interface ParticleLevel {
    /** ClientLevel.random; also the RandomSource handed to providers. */
    readonly random: ParticleRandom;
    /** Game ticks since the preview started. */
    readonly gameTime: number;
    addParticle(options: ParticleOptions, x: number, y: number, z: number, xd: number, yd: number, zd: number): void;
    /** A fresh RandomSource for a new particle (RandomSource.create()). */
    createRandom(): ParticleRandom;
}
export type ParticleProvider = (options: ParticleOptions, level: ParticleLevel, x: number, y: number, z: number,
    xd: number, yd: number, zd: number, random: ParticleRandom) => Particle | null;
/** SpriteParticleRegistration: a provider bound to the particle's sprite set (assets/minecraft/particles/<name>.json). */
export type ParticleRegistration = (sprites: SpriteSet) => ParticleProvider;

/** RandomSource with the same methods and distributions; seeded so a preview replays identically. */
export class ParticleRandom {
    private state: number;
    private gaussian: number | undefined;
    constructor(seed: number) { this.state = seed | 0; }
    nextInt32(): number {
        let t = this.state = (this.state + 0x6d2b79f5) | 0;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return (t ^ (t >>> 14)) | 0;
    }
    nextFloat(): number { return (this.nextInt32() >>> 8) / 16777216; }
    nextDouble(): number { return ((this.nextInt32() >>> 6) * 134217728 + (this.nextInt32() >>> 5)) / 9007199254740992; }
    /** nextInt(bound) in [0, bound), or nextInt(origin, bound) in [origin, bound). */
    nextInt(bound: number, end?: number): number {
        if (end !== undefined) return bound + this.nextInt(end - bound);
        if (bound <= 0) throw new Error('Bound must be positive');
        return Math.floor(this.nextDouble() * bound);
    }
    nextIntBetweenInclusive(min: number, max: number): number { return min + this.nextInt(max - min + 1); }
    nextBoolean(): boolean { return this.nextInt32() < 0; }
    nextGaussian(): number {
        if (this.gaussian !== undefined) { const value = this.gaussian; this.gaussian = undefined; return value; }
        let x: number, y: number, s: number;
        do { x = 2 * this.nextDouble() - 1; y = 2 * this.nextDouble() - 1; s = x * x + y * y; } while (s >= 1 || s === 0);
        const scale = Math.sqrt(-2 * Math.log(s) / s);
        this.gaussian = y * scale;
        return x * scale;
    }
    triangle(mean: number, spread: number): number { return mean + spread * (this.nextDouble() - this.nextDouble()); }
}

/** net.minecraft.util.Mth helpers the particles use; sin/cos are exact rather than table lookups. */
export const mth = {
    lerp: (t: number, a: number, b: number) => a + t * (b - a),
    clamp: (value: number, min: number, max: number) => Math.min(Math.max(value, min), max),
    inverseLerp: (value: number, min: number, max: number) => (value - min) / (max - min),
    clampedLerp: (t: number, a: number, b: number) => t < 0 ? a : t > 1 ? b : a + t * (b - a),
    square: (value: number) => value * value,
    randomBetween: (random: ParticleRandom, min: number, max: number) => min + random.nextFloat() * (max - min),
    nextFloat: (random: ParticleRandom, min: number, max: number) => min >= max ? min : random.nextFloat() * (max - min) + min,
    nextDouble: (random: ParticleRandom, min: number, max: number) => min >= max ? min : random.nextDouble() * (max - min) + min,
    equal: (a: number, b: number) => Math.abs(b - a) < 1e-5,
    PI: Math.PI,
    DEG_TO_RAD: Math.PI / 180,
};

/** net.minecraft.util.ARGB on packed 32-bit colors. */
export const argb = {
    alpha: (color: number) => color >>> 24,
    red: (color: number) => color >> 16 & 0xff,
    green: (color: number) => color >> 8 & 0xff,
    blue: (color: number) => color & 0xff,
    color: (a: number, r: number, g: number, b: number) => ((a & 0xff) << 24 | (r & 0xff) << 16 | (g & 0xff) << 8 | b & 0xff) >>> 0,
    as8BitChannel: (value: number) => Math.floor(Math.fround(Math.fround(value) * 255)),
    colorFromFloat: (a: number, r: number, g: number, b: number) => argb.color(argb.as8BitChannel(a), argb.as8BitChannel(r), argb.as8BitChannel(g), argb.as8BitChannel(b)),
    vector3fFromRGB24: (color: number): [number, number, number] => [argb.red(color) / 255, argb.green(color) / 255, argb.blue(color) / 255],
};

export class SpriteSet {
    constructor(readonly sprites: ParticleSprite[]) {}
    /** get(index, max) picks by age; get(random) picks one at random. */
    get(random: ParticleRandom): ParticleSprite;
    get(index: number, max: number): ParticleSprite;
    get(value: number | ParticleRandom, max?: number): ParticleSprite {
        if (typeof value !== 'number') return this.sprites[value.nextInt(this.sprites.length)];
        return this.sprites[Math.trunc(value * (this.sprites.length - 1) / max!)];
    }
    first(): ParticleSprite { return this.sprites[0]; }
}

/** Particle.LifetimeAlpha */
export class LifetimeAlpha {
    static readonly ALWAYS_OPAQUE = new LifetimeAlpha(1, 1, 0, 1);
    constructor(readonly startAlpha: number, readonly endAlpha: number, readonly startAtNormalizedAge: number, readonly endAtNormalizedAge: number) {}
    isOpaque(): boolean { return this.startAlpha >= 1 && this.endAlpha >= 1; }
    currentAlphaForAge(age: number, lifetime: number, partialTickTime: number): number {
        if (mth.equal(this.startAlpha, this.endAlpha)) return this.startAlpha;
        const time = mth.inverseLerp((age + partialTickTime) / lifetime, this.startAtNormalizedAge, this.endAtNormalizedAge);
        return mth.clampedLerp(time, this.startAlpha, this.endAlpha);
    }
}

export type ParticleLimit = { id: string; limit: number };

export abstract class Particle {
    protected readonly level: ParticleLevel;
    xo: number; yo: number; zo: number;
    x = 0; y = 0; z = 0;
    xd = 0; yd = 0; zd = 0;
    protected onGround = false;
    protected hasPhysics = true;
    protected stoppedByCollision = false;
    protected removed = false;
    protected bbWidth = 0.6;
    protected bbHeight = 1.8;
    protected readonly random: ParticleRandom;
    age = 0;
    lifetime: number;
    protected gravity = 0;
    protected friction = 0.98;
    protected speedUpWhenYMotionIsBlocked = false;

    /** Particle(level, x, y, z), or with xa/ya/za the constructor that randomizes them into a starting speed. */
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa?: number, ya?: number, za?: number) {
        this.level = level;
        this.random = level.createRandom();
        this.setSize(0.2, 0.2);
        this.setPos(x, y, z);
        this.xo = x; this.yo = y; this.zo = z;
        this.lifetime = Math.trunc(4 / (this.random.nextFloat() * 0.9 + 0.1));
        if (xa === undefined) return;
        this.xd = xa + (this.random.nextFloat() * 2 - 1) * 0.4;
        this.yd = ya! + (this.random.nextFloat() * 2 - 1) * 0.4;
        this.zd = za! + (this.random.nextFloat() * 2 - 1) * 0.4;
        const speed = (this.random.nextFloat() + this.random.nextFloat() + 1) * 0.15;
        const dd = Math.sqrt(this.xd * this.xd + this.yd * this.yd + this.zd * this.zd);
        this.xd = this.xd / dd * speed * 0.4;
        this.yd = this.yd / dd * speed * 0.4 + 0.1;
        this.zd = this.zd / dd * speed * 0.4;
    }

    setPower(power: number): this {
        this.xd *= power;
        this.yd = (this.yd - 0.1) * power + 0.1;
        this.zd *= power;
        return this;
    }
    setParticleSpeed(xd: number, yd: number, zd: number): void { this.xd = xd; this.yd = yd; this.zd = zd; }
    scale(scale: number): this { this.setSize(0.2 * scale, 0.2 * scale); return this; }
    setLifetime(lifetime: number): void { this.lifetime = lifetime; }
    getLifetime(): number { return this.lifetime; }

    tick(): void {
        this.xo = this.x; this.yo = this.y; this.zo = this.z;
        if (this.age++ >= this.lifetime) { this.remove(); return; }
        this.yd -= 0.04 * this.gravity;
        this.move(this.xd, this.yd, this.zd);
        if (this.speedUpWhenYMotionIsBlocked && this.y === this.yo) { this.xd *= 1.1; this.zd *= 1.1; }
        this.xd *= this.friction; this.yd *= this.friction; this.zd *= this.friction;
        if (this.onGround) { this.xd *= 0.7; this.zd *= 0.7; }
    }

    remove(): void { this.removed = true; }
    isAlive(): boolean { return !this.removed; }
    protected setSize(width: number, height: number): void { this.bbWidth = width; this.bbHeight = height; }
    setPos(x: number, y: number, z: number): void { this.x = x; this.y = y; this.z = z; }

    // shortcut: no world to collide with, so a hasPhysics particle never lands or stops; add blocks here if the editor gains a floor.
    move(xa: number, ya: number, za: number): void {
        if (this.stoppedByCollision) return;
        this.x += xa; this.y += ya; this.z += za;
        this.onGround = false;
    }

    getParticleLimit(): ParticleLimit | undefined { return undefined; }
    /** Particles drawn as quads override this; NO_RENDER particles draw nothing. */
    extract(_sink: QuadSink, _camera: ParticleCamera, _partialTickTime: number): void {}
}

/** NoRenderParticle: an emitter that only spawns other particles. */
export class NoRenderParticle extends Particle {}

const facing = new Quaternion(), zAxisRoll = new Quaternion();
export abstract class SingleQuadParticle extends Particle {
    quadSize: number;
    rCol = 1; gCol = 1; bCol = 1; alpha = 1;
    roll = 0; oRoll = 0;
    sprite: ParticleSprite;

    /** (level, x, y, z, sprite), or (level, x, y, z, xa, ya, za, sprite) for the speed-randomizing constructor. */
    constructor(level: ParticleLevel, x: number, y: number, z: number, ...rest: [sprite: ParticleSprite] | [xa: number, ya: number, za: number, sprite: ParticleSprite]) {
        const speed = rest.length === 1 ? undefined : rest;
        super(level, x, y, z, speed?.[0], speed?.[1], speed?.[2]);
        this.sprite = rest[rest.length - 1] as ParticleSprite;
        this.quadSize = 0.1 * (this.random.nextFloat() * 0.5 + 0.5) * 2;
    }

    getFacingCameraMode(): 'xyz' | 'y' { return 'xyz'; }

    extract(sink: QuadSink, camera: ParticleCamera, partialTickTime: number): void {
        const rotation = facing.copy(camera.rotation);
        // LOOKAT_Y keeps the yaw: (0, y, 0, w) of the camera rotation, which JOML normalizes when it rotates.
        if (this.getFacingCameraMode() === 'y') rotation.set(0, rotation.y, 0, rotation.w).normalize();
        if (this.roll !== 0) rotation.multiply(zAxisRoll.set(0, 0, Math.sin(mth.lerp(partialTickTime, this.oRoll, this.roll) / 2), Math.cos(mth.lerp(partialTickTime, this.oRoll, this.roll) / 2)));
        this.extractRotatedQuad(sink, rotation, mth.lerp(partialTickTime, this.xo, this.x), mth.lerp(partialTickTime, this.yo, this.y),
            mth.lerp(partialTickTime, this.zo, this.z), partialTickTime);
    }

    protected extractRotatedQuad(sink: QuadSink, rotation: Quaternion, x: number, y: number, z: number, partialTickTime: number): void {
        sink.add(this.getLayer(), x, y, z, rotation, this.getQuadSize(partialTickTime), this.getU0(), this.getU1(), this.getV0(), this.getV1(),
            this.alpha, this.rCol, this.gCol, this.bCol);
    }

    getQuadSize(_partialTickTime: number): number { return this.quadSize; }
    scale(scale: number): this { this.quadSize *= scale; return super.scale(scale); }
    setSpriteFromAge(sprites: SpriteSet): void { if (!this.removed) this.setSprite(sprites.get(this.age, this.lifetime)); }
    protected setSprite(sprite: ParticleSprite): void { this.sprite = sprite; }
    protected getU0(): number { return this.sprite.u0; }
    protected getU1(): number { return this.sprite.u1; }
    protected getV0(): number { return this.sprite.v0; }
    protected getV1(): number { return this.sprite.v1; }
    /** SingleQuadParticle.Layer: OPAQUE / TRANSLUCENT, or bySprite (the sprite's own transparency). */
    protected abstract getLayer(): ParticleLayer;
    setColor(r: number, g: number, b: number): void { this.rCol = r; this.gCol = g; this.bCol = b; }
    protected setAlpha(alpha: number): void { this.alpha = alpha; }
}

export abstract class BaseAshSmokeParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, dirX: number, dirY: number, dirZ: number, xa: number, ya: number, za: number,
        scale: number, sprites: SpriteSet, colorRandom: number, maxLifetime: number, gravity: number, hasPhysics: boolean) {
        super(level, x, y, z, 0, 0, 0, sprites.first());
        this.friction = 0.96;
        this.gravity = gravity;
        this.speedUpWhenYMotionIsBlocked = true;
        this.sprites = sprites;
        this.xd = this.xd * dirX + xa;
        this.yd = this.yd * dirY + ya;
        this.zd = this.zd * dirZ + za;
        const col = this.random.nextFloat() * colorRandom;
        this.rCol = this.gCol = this.bCol = col;
        this.quadSize *= 0.75 * scale;
        this.lifetime = Math.max(Math.trunc(maxLifetime / (this.random.nextFloat() * 0.8 + 0.2) * scale), 1);
        this.setSpriteFromAge(sprites);
        this.hasPhysics = hasPhysics;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    getQuadSize(partialTickTime: number): number { return this.quadSize * mth.clamp((this.age + partialTickTime) / this.lifetime * 32, 0, 1); }
    tick(): void { super.tick(); this.setSpriteFromAge(this.sprites); }
}

export abstract class SimpleAnimatedParticle extends SingleQuadParticle {
    protected readonly sprites: SpriteSet;
    private fadeR = 0; private fadeG = 0; private fadeB = 0;
    private hasFade = false;
    constructor(level: ParticleLevel, x: number, y: number, z: number, sprites: SpriteSet, gravity: number) {
        super(level, x, y, z, sprites.first());
        this.friction = 0.91;
        this.gravity = gravity;
        this.sprites = sprites;
    }
    /** SimpleAnimatedParticle.setColor(int rgb) */
    setColorRgb(rgb: number): void { this.setColor((rgb >> 16 & 0xff) / 255, (rgb >> 8 & 0xff) / 255, (rgb & 0xff) / 255); }
    setFadeColor(rgb: number): void {
        this.fadeR = (rgb >> 16 & 0xff) / 255; this.fadeG = (rgb >> 8 & 0xff) / 255; this.fadeB = (rgb & 0xff) / 255;
        this.hasFade = true;
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    tick(): void {
        super.tick();
        this.setSpriteFromAge(this.sprites);
        if (this.age > Math.trunc(this.lifetime / 2)) {
            this.setAlpha(1 - (this.age - Math.trunc(this.lifetime / 2)) / this.lifetime);
            if (this.hasFade) {
                this.rCol += (this.fadeR - this.rCol) * 0.2;
                this.gCol += (this.fadeG - this.gCol) * 0.2;
                this.bCol += (this.fadeB - this.bCol) * 0.2;
            }
        }
    }
}

/** Layer.bySprite for particles whose layer follows their sprite. */
export function layerBySprite(sprite: ParticleSprite): ParticleLayer { return sprite.translucent ? 'translucent' : 'opaque'; }
