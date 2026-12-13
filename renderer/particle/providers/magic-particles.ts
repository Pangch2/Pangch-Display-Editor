import { Euler, Quaternion, Vector3 } from 'three/webgpu';
import { LifetimeAlpha, ParticleRandom, SimpleAnimatedParticle, SingleQuadParticle, argb, mth } from '../particle';
import type { ParticleCamera, ParticleLayer, ParticleLevel, ParticleOptions, ParticleRegistration, ParticleSprite, QuadSink, SpriteSet } from '../particle';

// Ports of the dust, spell, crit, heart, note, portal, suspended, glow, ink, breath, fly-towards, leaves, sculk and shriek particles (Minecraft 26.3).

/** Mth.lerpInt + ARGB.srgbLerp */
const lerpInt = (alpha: number, p0: number, p1: number) => p0 + Math.floor(alpha * (p1 - p0));
const srgbLerp = (alpha: number, p0: number, p1: number) => argb.color(lerpInt(alpha, argb.alpha(p0), argb.alpha(p1)), lerpInt(alpha, argb.red(p0), argb.red(p1)),
    lerpInt(alpha, argb.green(p0), argb.green(p1)), lerpInt(alpha, argb.blue(p0), argb.blue(p1)));
const toRadians = (degrees: number) => degrees * Math.PI / 180;

class DustParticleBase extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xAux: number, yAux: number, zAux: number, options: ParticleOptions, sprites: SpriteSet) {
        super(level, x, y, z, xAux, yAux, zAux, sprites.first());
        this.friction = 0.96;
        this.speedUpWhenYMotionIsBlocked = true;
        this.sprites = sprites;
        this.xd *= 0.1;
        this.yd *= 0.1;
        this.zd *= 0.1;
        this.quadSize *= 0.75 * options.scale;
        const baseLifetime = Math.trunc(8 / (this.random.nextDouble() * 0.8 + 0.2));
        this.lifetime = Math.trunc(Math.max(baseLifetime * options.scale, 1));
        this.setSpriteFromAge(sprites);
    }
    protected randomizeColor(color: number, baseFactor: number): number { return (this.random.nextFloat() * 0.2 + 0.8) * color * baseFactor; }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    getQuadSize(a: number): number { return this.quadSize * mth.clamp((this.age + a) / this.lifetime * 32, 0, 1); }
    tick(): void { super.tick(); this.setSpriteFromAge(this.sprites); }
}

class DustParticle extends DustParticleBase {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xAux: number, yAux: number, zAux: number, options: ParticleOptions, sprites: SpriteSet) {
        super(level, x, y, z, xAux, yAux, zAux, options, sprites);
        const baseFactor = this.random.nextFloat() * 0.4 + 0.6;
        const color = argb.vector3fFromRGB24(options.color);
        this.rCol = this.randomizeColor(color[0], baseFactor);
        this.gCol = this.randomizeColor(color[1], baseFactor);
        this.bCol = this.randomizeColor(color[2], baseFactor);
    }
    static readonly provider: ParticleRegistration = sprites => (options, level, x, y, z, xAux, yAux, zAux) =>
        new DustParticle(level, x, y, z, xAux, yAux, zAux, options, sprites);
}

class DustColorTransitionParticle extends DustParticleBase {
    private readonly fromColor: number[];
    private readonly toColor: number[];
    constructor(level: ParticleLevel, x: number, y: number, z: number, xAux: number, yAux: number, zAux: number, options: ParticleOptions, sprites: SpriteSet) {
        super(level, x, y, z, xAux, yAux, zAux, options, sprites);
        const baseFactor = this.random.nextFloat() * 0.4 + 0.6;
        this.fromColor = argb.vector3fFromRGB24(options.fromColor).map(c => this.randomizeColor(c, baseFactor));
        this.toColor = argb.vector3fFromRGB24(options.toColor).map(c => this.randomizeColor(c, baseFactor));
    }
    private lerpColors(partialTickTime: number): void {
        const a = (this.age + partialTickTime) / (this.lifetime + 1);
        this.rCol = mth.lerp(a, this.fromColor[0], this.toColor[0]);
        this.gCol = mth.lerp(a, this.fromColor[1], this.toColor[1]);
        this.bCol = mth.lerp(a, this.fromColor[2], this.toColor[2]);
    }
    extract(sink: QuadSink, camera: ParticleCamera, partialTickTime: number): void {
        this.lerpColors(partialTickTime);
        super.extract(sink, camera, partialTickTime);
    }
    static readonly provider: ParticleRegistration = sprites => (options, level, x, y, z, xAux, yAux, zAux) =>
        new DustColorTransitionParticle(level, x, y, z, xAux, yAux, zAux, options, sprites);
}

class SpellParticle extends SingleQuadParticle {
    // fixed seed instead of RandomSource.create()'s clock seed; like the game's, the stream is shared and never reset between previews
    private static readonly RANDOM = new ParticleRandom(0);
    private readonly sprites: SpriteSet;
    private originalAlpha = 1;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, 0.5 - SpellParticle.RANDOM.nextDouble(), ya, 0.5 - SpellParticle.RANDOM.nextDouble(), sprites.first());
        this.friction = 0.96;
        this.gravity = -0.1;
        this.speedUpWhenYMotionIsBlocked = true;
        this.sprites = sprites;
        this.yd *= 0.2;
        if (xa === 0 && za === 0) {
            this.xd *= 0.1;
            this.zd *= 0.1;
        }
        this.quadSize *= 0.75;
        this.lifetime = Math.trunc(8 / (this.random.nextFloat() * 0.8 + 0.2));
        this.hasPhysics = false;
        this.setSpriteFromAge(sprites);
        // isCloseToScopingPlayer() is always false: the editor has no player
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    tick(): void {
        super.tick();
        this.setSpriteFromAge(this.sprites);
        this.alpha = mth.lerp(0.05, this.alpha, this.originalAlpha);
    }
    protected setAlpha(alpha: number): void { super.setAlpha(alpha); this.originalAlpha = alpha; }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new SpellParticle(level, x, y, z, xAux, yAux, zAux, sprites);
    static readonly mobEffectProvider: ParticleRegistration = sprites => (options, level, x, y, z, xAux, yAux, zAux) => {
        const particle = new SpellParticle(level, x, y, z, xAux, yAux, zAux, sprites);
        particle.setColor(argb.red(options.color) / 255, argb.green(options.color) / 255, argb.blue(options.color) / 255);
        particle.setAlpha(argb.alpha(options.color) / 255);
        return particle;
    };
    static readonly witchProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new SpellParticle(level, x, y, z, xAux, yAux, zAux, sprites);
        const randBrightness = random.nextFloat() * 0.5 + 0.35;
        particle.setColor(1 * randBrightness, 0 * randBrightness, 1 * randBrightness);
        return particle;
    };
    static readonly instantProvider: ParticleRegistration = sprites => (options, level, x, y, z, xAux, yAux, zAux) => {
        const particle = new SpellParticle(level, x, y, z, xAux, yAux, zAux, sprites);
        particle.setColor(argb.red(options.color) / 255, argb.green(options.color) / 255, argb.blue(options.color) / 255);
        particle.setPower(options.power);
        return particle;
    };
}

class CritParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprite: ParticleSprite) {
        super(level, x, y, z, 0, 0, 0, sprite);
        this.friction = 0.7;
        this.gravity = 0.5;
        this.xd *= 0.1;
        this.yd *= 0.1;
        this.zd *= 0.1;
        this.xd += xa * 0.4;
        this.yd += ya * 0.4;
        this.zd += za * 0.4;
        const col = this.random.nextFloat() * 0.3 + 0.6;
        this.rCol = col;
        this.gCol = col;
        this.bCol = col;
        this.quadSize *= 0.75;
        this.lifetime = Math.max(Math.trunc(6 / (this.random.nextFloat() * 0.8 + 0.6)), 1);
        this.hasPhysics = false;
        this.tick();
    }
    getQuadSize(a: number): number { return this.quadSize * mth.clamp((this.age + a) / this.lifetime * 32, 0, 1); }
    tick(): void {
        super.tick();
        this.gCol *= 0.96;
        this.bCol *= 0.9;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new CritParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
    static readonly magicProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new CritParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
        particle.rCol *= 0.3;
        particle.gCol *= 0.8;
        return particle;
    };
    static readonly damageIndicatorProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new CritParticle(level, x, y, z, xAux, yAux + 1, zAux, sprites.get(random));
        particle.setLifetime(20);
        return particle;
    };
}

class HeartParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, sprite: ParticleSprite) {
        super(level, x, y, z, 0, 0, 0, sprite);
        this.speedUpWhenYMotionIsBlocked = true;
        this.friction = 0.86;
        this.xd *= 0.01;
        this.yd *= 0.01;
        this.zd *= 0.01;
        this.yd += 0.1;
        this.quadSize *= 1.5;
        this.lifetime = 16;
        this.hasPhysics = false;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    getQuadSize(a: number): number { return this.quadSize * mth.clamp((this.age + a) / this.lifetime * 32, 0, 1); }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        new HeartParticle(level, x, y, z, sprites.get(random));
    static readonly angryVillagerProvider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new HeartParticle(level, x, y + 0.5, z, sprites.get(random));
        particle.setColor(1, 1, 1);
        return particle;
    };
}

class NoteParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, color: number, sprite: ParticleSprite) {
        super(level, x, y, z, 0, 0, 0, sprite);
        this.friction = 0.66;
        this.speedUpWhenYMotionIsBlocked = true;
        this.xd *= 0.01;
        this.yd *= 0.01;
        this.zd *= 0.01;
        this.yd += 0.2;
        this.rCol = Math.max(0, Math.sin((color + 0) * (Math.PI * 2)) * 0.65 + 0.35);
        this.gCol = Math.max(0, Math.sin((color + 0.33333334) * (Math.PI * 2)) * 0.65 + 0.35);
        this.bCol = Math.max(0, Math.sin((color + 0.6666667) * (Math.PI * 2)) * 0.65 + 0.35);
        this.quadSize *= 1.5;
        this.lifetime = 6;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    getQuadSize(a: number): number { return this.quadSize * mth.clamp((this.age + a) / this.lifetime * 32, 0, 1); }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, _yAux, _zAux, random) =>
        new NoteParticle(level, x, y, z, xAux, sprites.get(random));
}

class PortalParticle extends SingleQuadParticle {
    private readonly xStart: number;
    private readonly yStart: number;
    private readonly zStart: number;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xd: number, yd: number, zd: number, sprite: ParticleSprite) {
        super(level, x, y, z, sprite);
        this.xd = xd;
        this.yd = yd;
        this.zd = zd;
        this.x = x;
        this.y = y;
        this.z = z;
        this.xStart = this.x;
        this.yStart = this.y;
        this.zStart = this.z;
        this.quadSize = 0.1 * (this.random.nextFloat() * 0.2 + 0.5);
        const br = this.random.nextFloat() * 0.6 + 0.4;
        this.rCol = br * 0.9;
        this.gCol = br * 0.3;
        this.bCol = br;
        this.lifetime = Math.trunc(this.random.nextFloat() * 10) + 40;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    move(xa: number, ya: number, za: number): void { this.setPos(this.x + xa, this.y + ya, this.z + za); }
    getQuadSize(a: number): number {
        let s = (this.age + a) / this.lifetime;
        s = 1 - s;
        s *= s;
        s = 1 - s;
        return this.quadSize * s;
    }
    tick(): void {
        this.xo = this.x;
        this.yo = this.y;
        this.zo = this.z;
        if (this.age++ >= this.lifetime) {
            this.remove();
        } else {
            let pos = this.age / this.lifetime;
            const a = pos;
            pos = -pos + pos * pos * 2;
            pos = 1 - pos;
            this.x = this.xStart + this.xd * pos;
            this.y = this.yStart + this.yd * pos + (1 - a);
            this.z = this.zStart + this.zd * pos;
        }
    }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new PortalParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
}

class ReversePortalParticle extends PortalParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xd: number, yd: number, zd: number, sprite: ParticleSprite) {
        super(level, x, y, z, xd, yd, zd, sprite);
        this.quadSize *= 1.5;
        this.lifetime = Math.trunc(this.random.nextFloat() * 2) + 60;
    }
    getQuadSize(a: number): number {
        const s = 1 - (this.age + a) / (this.lifetime * 1.5);
        return this.quadSize * s;
    }
    tick(): void {
        this.xo = this.x;
        this.yo = this.y;
        this.zo = this.z;
        if (this.age++ >= this.lifetime) {
            this.remove();
        } else {
            const speedMultiplier = this.age / this.lifetime;
            this.x += this.xd * speedMultiplier;
            this.y += this.yd * speedMultiplier;
            this.z += this.zd * speedMultiplier;
        }
    }
    static readonly reversePortalProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new ReversePortalParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
}

class SuspendedTownParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprite: ParticleSprite) {
        super(level, x, y, z, xa, ya, za, sprite);
        const br = this.random.nextFloat() * 0.1 + 0.2;
        this.rCol = br;
        this.gCol = br;
        this.bCol = br;
        this.setSize(0.02, 0.02);
        this.quadSize *= this.random.nextFloat() * 0.6 + 0.5;
        this.xd *= 0.02;
        this.yd *= 0.02;
        this.zd *= 0.02;
        this.lifetime = Math.trunc(20 / (this.random.nextFloat() * 0.8 + 0.2));
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    move(xa: number, ya: number, za: number): void { this.setPos(this.x + xa, this.y + ya, this.z + za); }
    tick(): void {
        this.xo = this.x;
        this.yo = this.y;
        this.zo = this.z;
        if (this.lifetime-- <= 0) {
            this.remove();
        } else {
            this.move(this.xd, this.yd, this.zd);
            this.xd *= 0.99;
            this.yd *= 0.99;
            this.zd *= 0.99;
        }
    }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new SuspendedTownParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
    static readonly happyVillagerProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new SuspendedTownParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
        particle.setColor(1, 1, 1);
        return particle;
    };
    static readonly composterFillProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new SuspendedTownParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
        particle.setColor(1, 1, 1);
        particle.setLifetime(3 + level.random.nextInt(5));
        return particle;
    };
    static readonly dolphinSpeedProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new SuspendedTownParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
        particle.setColor(0.3, 0.5, 1);
        particle.setAlpha(1 - random.nextFloat() * 0.7);
        particle.setLifetime(Math.trunc(particle.getLifetime() / 2));
        return particle;
    };
    static readonly eggCrackProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new SuspendedTownParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
        particle.setColor(1, 1, 1);
        return particle;
    };
}

class SuspendedParticle extends SingleQuadParticle {
    /** (level, x, y, z, sprite) or (level, x, y, z, xd, yd, zd, sprite) */
    constructor(level: ParticleLevel, x: number, y: number, z: number, ...rest: [sprite: ParticleSprite] | [xd: number, yd: number, zd: number, sprite: ParticleSprite]) {
        super(level, x, y - 0.125, z, ...rest);
        this.setSize(0.01, 0.01);
        this.quadSize *= this.random.nextFloat() * 0.6 + (rest.length === 1 ? 0.2 : 0.6);
        this.lifetime = Math.trunc(16 / (this.random.nextFloat() * 0.8 + 0.2));
        this.hasPhysics = false;
        this.friction = 1;
        this.gravity = 0;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    static readonly underwaterProvider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new SuspendedParticle(level, x, y, z, sprites.get(random));
        particle.setColor(0.4, 0.4, 0.7);
        return particle;
    };
    static readonly sporeBlossomAirProvider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new (class extends SuspendedParticle {
            getParticleLimit() { return { id: 'spore_blossom', limit: 1000 }; }
        })(level, x, y, z, 0, -0.8, 0, sprites.get(random));
        particle.lifetime = random.nextIntBetweenInclusive(500, 1000);
        particle.gravity = 0.01;
        particle.setColor(0.32, 0.5, 0.22);
        return particle;
    };
    static readonly crimsonSporeProvider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const xa = random.nextGaussian() * 1e-6;
        const ya = random.nextGaussian() * 1e-4;
        const za = random.nextGaussian() * 1e-6;
        const particle = new SuspendedParticle(level, x, y, z, xa, ya, za, sprites.get(random));
        particle.setColor(0.9, 0.4, 0.5);
        return particle;
    };
    static readonly warpedSporeProvider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const ya = random.nextFloat() * -1.9 * random.nextFloat() * 0.1;
        const particle = new SuspendedParticle(level, x, y, z, 0, ya, 0, sprites.get(random));
        particle.setColor(0.1, 0.1, 0.3);
        particle.setSize(0.001, 0.001);
        return particle;
    };
}

class GlowParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, xa, ya, za, sprites.first());
        this.friction = 0.96;
        this.speedUpWhenYMotionIsBlocked = true;
        this.sprites = sprites;
        this.quadSize *= 0.75;
        this.hasPhysics = false;
        this.setSpriteFromAge(sprites);
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    tick(): void { super.tick(); this.setSpriteFromAge(this.sprites); }
    static readonly glowSquidProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const glowParticle = new GlowParticle(level, x, y, z, 0.5 - random.nextDouble(), yAux, 0.5 - random.nextDouble(), sprites);
        if (random.nextBoolean()) glowParticle.setColor(0.6, 1, 0.8);
        else glowParticle.setColor(0.08, 0.4, 0.4);
        glowParticle.yd *= 0.2;
        if (xAux === 0 && zAux === 0) {
            glowParticle.xd *= 0.1;
            glowParticle.zd *= 0.1;
        }
        glowParticle.setLifetime(Math.trunc(8 / (random.nextDouble() * 0.8 + 0.2)));
        return glowParticle;
    };
    static readonly waxOnProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const glowParticle = new GlowParticle(level, x, y, z, 0, 0, 0, sprites);
        glowParticle.setColor(0.91, 0.55, 0.08);
        glowParticle.setParticleSpeed(xAux * 0.01 / 2, yAux * 0.01, zAux * 0.01 / 2);
        glowParticle.setLifetime(random.nextInt(30) + 10);
        return glowParticle;
    };
    static readonly waxOffProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const glowParticle = new GlowParticle(level, x, y, z, 0, 0, 0, sprites);
        glowParticle.setColor(1, 0.9, 1);
        glowParticle.setParticleSpeed(xAux * 0.01 / 2, yAux * 0.01, zAux * 0.01 / 2);
        glowParticle.setLifetime(random.nextInt(30) + 10);
        return glowParticle;
    };
    static readonly electricSparkProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const glowParticle = new GlowParticle(level, x, y, z, 0, 0, 0, sprites);
        glowParticle.setColor(1, 0.9, 1);
        glowParticle.setParticleSpeed(xAux * 0.25, yAux * 0.25, zAux * 0.25);
        glowParticle.setLifetime(random.nextInt(2) + 2);
        return glowParticle;
    };
    static readonly scrapeProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const glowParticle = new GlowParticle(level, x, y, z, 0, 0, 0, sprites);
        if (random.nextBoolean()) glowParticle.setColor(0.29, 0.58, 0.51);
        else glowParticle.setColor(0.43, 0.77, 0.62);
        glowParticle.setParticleSpeed(xAux * 0.01, yAux * 0.01, zAux * 0.01);
        glowParticle.setLifetime(random.nextInt(30) + 10);
        return glowParticle;
    };
}

class SquidInkParticle extends SimpleAnimatedParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, color: number, sprites: SpriteSet) {
        super(level, x, y, z, sprites, 0);
        this.friction = 0.92;
        this.quadSize = 0.5;
        this.setAlpha(1);
        this.setColor(argb.red(color) / 255, argb.green(color) / 255, argb.blue(color) / 255);
        this.lifetime = Math.trunc(this.quadSize * 12 / (this.random.nextFloat() * 0.8 + 0.2));
        this.setSpriteFromAge(sprites);
        this.hasPhysics = false;
        this.xd = xa;
        this.yd = ya;
        this.zd = za;
    }
    tick(): void {
        super.tick();
        if (!this.removed) {
            this.setSpriteFromAge(this.sprites);
            if (this.age > Math.trunc(this.lifetime / 2)) this.setAlpha(1 - (this.age - Math.trunc(this.lifetime / 2)) / this.lifetime);
            this.yd -= 0.0074; // the block here is always air
        }
    }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new SquidInkParticle(level, x, y, z, xAux, yAux, zAux, -16777216, sprites);
    static readonly glowInkProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new SquidInkParticle(level, x, y, z, xAux, yAux, zAux, argb.colorFromFloat(1, 0.2, 0.8, 0.6), sprites);
}

class DragonBreathParticle extends SingleQuadParticle {
    private hasHitGround = false;
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, sprites.first());
        this.friction = 0.96;
        this.xd = xa;
        this.yd = ya;
        this.zd = za;
        this.rCol = mth.nextFloat(this.random, 0.7176471, 0.8745098);
        this.gCol = mth.nextFloat(this.random, 0, 0);
        this.bCol = mth.nextFloat(this.random, 0.8235294, 0.9764706);
        this.quadSize *= 0.75;
        this.lifetime = Math.trunc(20 / (this.random.nextFloat() * 0.8 + 0.2));
        this.hasPhysics = false;
        this.sprites = sprites;
        this.setSpriteFromAge(sprites);
    }
    tick(): void {
        this.xo = this.x;
        this.yo = this.y;
        this.zo = this.z;
        if (this.age++ >= this.lifetime) {
            this.remove();
        } else {
            this.setSpriteFromAge(this.sprites);
            if (this.onGround) {
                this.yd = 0;
                this.hasHitGround = true;
            }
            if (this.hasHitGround) this.yd += 0.002;
            this.move(this.xd, this.yd, this.zd);
            if (this.y === this.yo) {
                this.xd *= 1.1;
                this.zd *= 1.1;
            }
            this.xd *= this.friction;
            this.zd *= this.friction;
            if (this.hasHitGround) this.yd *= this.friction;
        }
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    getQuadSize(a: number): number { return this.quadSize * mth.clamp((this.age + a) / this.lifetime * 32, 0, 1); }
    static readonly provider: ParticleRegistration = sprites => (options, level, x, y, z, xAux, yAux, zAux) => {
        const particle = new DragonBreathParticle(level, x, y, z, xAux, yAux, zAux, sprites);
        particle.setPower(options.power);
        return particle;
    };
}

class FlyTowardsPositionParticle extends SingleQuadParticle {
    private readonly xStart: number;
    private readonly yStart: number;
    private readonly zStart: number;
    private readonly lifetimeAlpha: LifetimeAlpha;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xd: number, yd: number, zd: number, sprite: ParticleSprite,
        lifetimeAlpha = LifetimeAlpha.ALWAYS_OPAQUE) {
        super(level, x, y, z, sprite);
        this.lifetimeAlpha = lifetimeAlpha;
        this.setAlpha(lifetimeAlpha.startAlpha);
        this.xd = xd;
        this.yd = yd;
        this.zd = zd;
        this.xStart = x;
        this.yStart = y;
        this.zStart = z;
        this.xo = x + xd;
        this.yo = y + yd;
        this.zo = z + zd;
        this.x = this.xo;
        this.y = this.yo;
        this.z = this.zo;
        this.quadSize = 0.1 * (this.random.nextFloat() * 0.5 + 0.2);
        const br = this.random.nextFloat() * 0.6 + 0.4;
        this.rCol = 0.9 * br;
        this.gCol = 0.9 * br;
        this.bCol = br;
        this.hasPhysics = false;
        this.lifetime = Math.trunc(this.random.nextFloat() * 10) + 30;
    }
    protected getLayer(): ParticleLayer { return this.lifetimeAlpha.isOpaque() ? 'opaque' : 'translucent'; }
    move(xa: number, ya: number, za: number): void { this.setPos(this.x + xa, this.y + ya, this.z + za); }
    tick(): void {
        this.xo = this.x;
        this.yo = this.y;
        this.zo = this.z;
        if (this.age++ >= this.lifetime) {
            this.remove();
        } else {
            let pos = this.age / this.lifetime;
            pos = 1 - pos;
            let pp = 1 - pos;
            pp *= pp;
            pp *= pp;
            this.x = this.xStart + this.xd * pos;
            this.y = this.yStart + this.yd * pos - pp * 1.2;
            this.z = this.zStart + this.zd * pos;
        }
    }
    extract(sink: QuadSink, camera: ParticleCamera, partialTickTime: number): void {
        this.setAlpha(this.lifetimeAlpha.currentAlphaForAge(this.age, this.lifetime, partialTickTime));
        super.extract(sink, camera, partialTickTime);
    }
    static readonly enchantProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new FlyTowardsPositionParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
    static readonly nautilusProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new FlyTowardsPositionParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random));
    static readonly vaultConnectionProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new FlyTowardsPositionParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random), new LifetimeAlpha(0, 0.6, 0.25, 1));
        particle.scale(1.5);
        return particle;
    };
}

class FlyStraightTowardsParticle extends SingleQuadParticle {
    private readonly xStart: number;
    private readonly yStart: number;
    private readonly zStart: number;
    private readonly startColor: number;
    private readonly endColor: number;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xd: number, yd: number, zd: number, startColor: number, endColor: number, sprite: ParticleSprite) {
        super(level, x, y, z, sprite);
        this.xd = xd;
        this.yd = yd;
        this.zd = zd;
        this.xStart = x;
        this.yStart = y;
        this.zStart = z;
        this.xo = x + xd;
        this.yo = y + yd;
        this.zo = z + zd;
        this.x = this.xo;
        this.y = this.yo;
        this.z = this.zo;
        this.quadSize = 0.1 * (this.random.nextFloat() * 0.5 + 0.2);
        this.hasPhysics = false;
        this.lifetime = Math.trunc(this.random.nextFloat() * 5) + 25;
        this.startColor = startColor;
        this.endColor = endColor;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    move(_xa: number, _ya: number, _za: number): void {}
    tick(): void {
        this.xo = this.x;
        this.yo = this.y;
        this.zo = this.z;
        if (this.age++ >= this.lifetime) {
            this.remove();
        } else {
            const normalizedAge = this.age / this.lifetime;
            const posAlpha = 1 - normalizedAge;
            this.x = this.xStart + this.xd * posAlpha;
            this.y = this.yStart + this.yd * posAlpha;
            this.z = this.zStart + this.zd * posAlpha;
            const color = srgbLerp(normalizedAge, this.startColor, this.endColor);
            this.setColor(argb.red(color) / 255, argb.green(color) / 255, argb.blue(color) / 255);
            this.setAlpha(argb.alpha(color) / 255);
        }
    }
    static readonly ominousSpawnProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new FlyStraightTowardsParticle(level, x, y, z, xAux, yAux, zAux, -12210434, -1, sprites.get(random));
        particle.scale(mth.randomBetween(level.random, 3, 5));
        return particle;
    };
}

class SimpleVerticalParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprite: ParticleSprite, upwards: boolean) {
        super(level, x, y, z, xa, ya, za, sprite);
        this.xd = xa;
        this.zd = za;
        this.yd = ya;
        this.gravity = 0;
        this.yd += upwards ? 0.03 : -0.03;
        this.quadSize *= this.random.nextFloat() * 0.6 + 0.5;
        this.lifetime = 8;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    static readonly pauseMobGrowthProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new SimpleVerticalParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random), false);
    static readonly resetMobGrowthProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new SimpleVerticalParticle(level, x, y, z, xAux, yAux, zAux, sprites.get(random), true);
}

class TrialSpawnerDetectionParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, scale: number, sprites: SpriteSet) {
        super(level, x, y, z, 0, 0, 0, sprites.first());
        this.sprites = sprites;
        this.friction = 0.96;
        this.gravity = -0.1;
        this.speedUpWhenYMotionIsBlocked = true;
        this.xd *= 0;
        this.yd *= 0.9;
        this.zd *= 0;
        this.xd += xa;
        this.yd += ya;
        this.zd += za;
        this.quadSize *= 0.75 * scale;
        this.lifetime = Math.trunc(8 / mth.randomBetween(this.random, 0.5, 1) * scale);
        this.lifetime = Math.max(this.lifetime, 1);
        this.setSpriteFromAge(sprites);
        this.hasPhysics = true;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    getFacingCameraMode(): 'xyz' | 'y' { return 'y'; }
    tick(): void { super.tick(); this.setSpriteFromAge(this.sprites); }
    getQuadSize(a: number): number { return this.quadSize * mth.clamp((this.age + a) / this.lifetime * 32, 0, 1); }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new TrialSpawnerDetectionParticle(level, x, y, z, xAux, yAux, zAux, 1.5, sprites);
}

class FireflyParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprite: ParticleSprite) {
        super(level, x, y, z, xa, ya, za, sprite);
        this.speedUpWhenYMotionIsBlocked = true;
        this.friction = 0.96;
        this.quadSize *= 0.75;
        this.yd *= 0.8;
        this.xd *= 0.8;
        this.zd *= 0.8;
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    tick(): void {
        super.tick();
        // the block here is always air, so the particle never removes itself
        this.setAlpha(FireflyParticle.getFadeAmount(this.getLifetimeProgress(this.age), 0.3, 0.5));
        if (this.random.nextFloat() > 0.95 || this.age === 1) {
            this.setParticleSpeed(-0.05 + 0.1 * this.random.nextFloat(), -0.05 + 0.1 * this.random.nextFloat(), -0.05 + 0.1 * this.random.nextFloat());
        }
    }
    private getLifetimeProgress(currentAge: number): number { return mth.clamp(currentAge / this.lifetime, 0, 1); }
    private static getFadeAmount(lifetimeProgress: number, fadeInTime: number, fadeOutTime: number): number {
        if (lifetimeProgress >= 1 - fadeInTime) return (1 - lifetimeProgress) / fadeInTime;
        return lifetimeProgress <= fadeOutTime ? lifetimeProgress / fadeOutTime : 1;
    }
    static readonly fireflyProvider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, yAux, _zAux, random) => {
        const particle = new FireflyParticle(level, x, y, z, 0.5 - random.nextDouble(), random.nextBoolean() ? yAux : -yAux, 0.5 - random.nextDouble(), sprites.get(random));
        particle.setLifetime(random.nextIntBetweenInclusive(200, 300));
        particle.scale(1.5);
        particle.setAlpha(0);
        return particle;
    };
}

class FallingParticle extends SingleQuadParticle {
    private rotSpeed: number;
    private readonly spinAcceleration: number;
    private readonly windBig: number;
    private readonly swirl: boolean;
    private readonly flowAway: boolean;
    private readonly xaFlowScale: number;
    private readonly zaFlowScale: number;
    private readonly swirlPeriod: number;
    constructor(level: ParticleLevel, x: number, y: number, z: number, sprite: ParticleSprite, fallAcceleration: number, sideAcceleration: number,
        swirl: boolean, flowAway: boolean, scale: number, startVelocity: number) {
        super(level, x, y, z, sprite);
        this.rotSpeed = toRadians(this.random.nextBoolean() ? -30 : 30);
        this.spinAcceleration = toRadians(this.random.nextBoolean() ? -5 : 5);
        this.windBig = sideAcceleration;
        this.swirl = swirl;
        this.flowAway = flowAway;
        this.lifetime = 300;
        this.gravity = fallAcceleration * 1.2 * 0.0025;
        const size = scale * (this.random.nextBoolean() ? 0.05 : 0.075);
        this.quadSize = size;
        this.setSize(size, size);
        this.friction = 1;
        this.yd = -startVelocity;
        const particleRandom = this.random.nextFloat();
        this.xaFlowScale = Math.cos(toRadians(particleRandom * 60)) * this.windBig;
        this.zaFlowScale = Math.sin(toRadians(particleRandom * 60)) * this.windBig;
        this.swirlPeriod = toRadians(1000 + particleRandom * 3000);
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    tick(): void {
        this.xo = this.x;
        this.yo = this.y;
        this.zo = this.z;
        if (this.lifetime-- <= 0) this.remove();
        if (this.removed) return;
        const aliveTicks = 300 - this.lifetime;
        const relativeAge = Math.min(aliveTicks / 300, 1);
        let xa = 0;
        let za = 0;
        if (this.flowAway) {
            xa += this.xaFlowScale * Math.pow(relativeAge, 1.25);
            za += this.zaFlowScale * Math.pow(relativeAge, 1.25);
        }
        if (this.swirl) {
            xa += relativeAge * Math.cos(relativeAge * this.swirlPeriod) * this.windBig;
            za += relativeAge * Math.sin(relativeAge * this.swirlPeriod) * this.windBig;
        }
        this.xd += xa * 0.0025;
        this.zd += za * 0.0025;
        this.yd -= this.gravity;
        this.rotSpeed += this.spinAcceleration / 20;
        this.oRoll = this.roll;
        this.roll += this.rotSpeed / 20;
        this.move(this.xd, this.yd, this.zd);
        if (this.onGround || this.lifetime < 299 && (this.xd === 0 || this.zd === 0)) this.remove();
        if (!this.removed) {
            this.xd *= this.friction;
            this.yd *= this.friction;
            this.zd *= this.friction;
        }
    }
}

class FallingLeavesParticle extends FallingParticle {
    static readonly cherryProvider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        new FallingLeavesParticle(level, x, y, z, sprites.get(random), 0.25, 2, false, true, 1, 0);
    static readonly paleOakProvider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        new FallingLeavesParticle(level, x, y, z, sprites.get(random), 0.07, 10, true, false, 2, 0.021);
    static readonly poplarProvider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        new FallingLeavesParticle(level, x, y, z, sprites.get(random), 0.07, 10, true, false, 2, 0.021);
    static readonly tintedLeavesProvider: ParticleRegistration = sprites => (options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new FallingLeavesParticle(level, x, y, z, sprites.get(random), 0.07, 10, true, false, 2, 0.021);
        particle.setColor(argb.red(options.color) / 255, argb.green(options.color) / 255, argb.blue(options.color) / 255);
        return particle;
    };
}

class SculkChargeParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xd: number, yd: number, zd: number, sprites: SpriteSet) {
        super(level, x, y, z, xd, yd, zd, sprites.first());
        this.friction = 0.96;
        this.sprites = sprites;
        this.scale(1.5);
        this.hasPhysics = false;
        this.setSpriteFromAge(sprites);
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    tick(): void { super.tick(); this.setSpriteFromAge(this.sprites); }
    static readonly provider: ParticleRegistration = sprites => (options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new SculkChargeParticle(level, x, y, z, xAux, yAux, zAux, sprites);
        particle.setAlpha(1);
        particle.setParticleSpeed(xAux, yAux, zAux);
        particle.oRoll = options.roll;
        particle.roll = options.roll;
        particle.setLifetime(random.nextInt(12) + 8);
        return particle;
    };
}

class SculkChargePopParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xd: number, yd: number, zd: number, sprites: SpriteSet) {
        super(level, x, y, z, xd, yd, zd, sprites.first());
        this.friction = 0.96;
        this.sprites = sprites;
        this.scale(1);
        this.hasPhysics = false;
        this.setSpriteFromAge(sprites);
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    tick(): void { super.tick(); this.setSpriteFromAge(this.sprites); }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new SculkChargePopParticle(level, x, y, z, xAux, yAux, zAux, sprites);
        particle.setAlpha(1);
        particle.setParticleSpeed(xAux, yAux, zAux);
        particle.setLifetime(random.nextInt(4) + 6);
        return particle;
    };
}

const shriekRotation = new Quaternion(), shriekEuler = new Euler(), xAxis = new Vector3(1, 0, 0);
class ShriekParticle extends SingleQuadParticle {
    private delay: number;
    constructor(level: ParticleLevel, x: number, y: number, z: number, delay: number, sprite: ParticleSprite) {
        super(level, x, y, z, 0, 0, 0, sprite);
        this.quadSize = 0.85;
        this.delay = delay;
        this.lifetime = 30;
        this.gravity = 0;
        this.xd = 0;
        this.yd = 0.1;
        this.zd = 0;
    }
    getQuadSize(a: number): number { return this.quadSize * mth.clamp((this.age + a) / this.lifetime * 0.75, 0, 1); }
    extract(sink: QuadSink, _camera: ParticleCamera, partialTickTime: number): void {
        if (this.delay > 0) return;
        this.alpha = 1 - mth.clamp((this.age + partialTickTime) / this.lifetime, 0, 1);
        const x = mth.lerp(partialTickTime, this.xo, this.x), y = mth.lerp(partialTickTime, this.yo, this.y), z = mth.lerp(partialTickTime, this.zo, this.z);
        this.extractRotatedQuad(sink, shriekRotation.setFromAxisAngle(xAxis, -1.0472), x, y, z, partialTickTime);
        this.extractRotatedQuad(sink, shriekRotation.setFromEuler(shriekEuler.set(1.0472, -Math.PI, 0, 'YXZ')), x, y, z, partialTickTime);
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    tick(): void {
        if (this.delay > 0) --this.delay;
        else super.tick();
    }
    static readonly provider: ParticleRegistration = sprites => (options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new ShriekParticle(level, x, y, z, options.delay, sprites.get(random));
        particle.setAlpha(1);
        return particle;
    };
}

export const magicParticles: Record<string, ParticleRegistration> = {
    dust: DustParticle.provider,
    dust_color_transition: DustColorTransitionParticle.provider,
    effect: SpellParticle.instantProvider,
    instant_effect: SpellParticle.instantProvider,
    entity_effect: SpellParticle.mobEffectProvider,
    witch: SpellParticle.witchProvider,
    infested: SpellParticle.provider,
    raid_omen: SpellParticle.provider,
    trial_omen: SpellParticle.provider,
    crit: CritParticle.provider,
    damage_indicator: CritParticle.damageIndicatorProvider,
    enchanted_hit: CritParticle.magicProvider,
    heart: HeartParticle.provider,
    angry_villager: HeartParticle.angryVillagerProvider,
    note: NoteParticle.provider,
    portal: PortalParticle.provider,
    reverse_portal: ReversePortalParticle.reversePortalProvider,
    happy_villager: SuspendedTownParticle.happyVillagerProvider,
    composter: SuspendedTownParticle.composterFillProvider,
    mycelium: SuspendedTownParticle.provider,
    dolphin: SuspendedTownParticle.dolphinSpeedProvider,
    egg_crack: SuspendedTownParticle.eggCrackProvider,
    underwater: SuspendedParticle.underwaterProvider,
    spore_blossom_air: SuspendedParticle.sporeBlossomAirProvider,
    crimson_spore: SuspendedParticle.crimsonSporeProvider,
    warped_spore: SuspendedParticle.warpedSporeProvider,
    glow: GlowParticle.glowSquidProvider,
    wax_on: GlowParticle.waxOnProvider,
    wax_off: GlowParticle.waxOffProvider,
    electric_spark: GlowParticle.electricSparkProvider,
    scrape: GlowParticle.scrapeProvider,
    squid_ink: SquidInkParticle.provider,
    glow_squid_ink: SquidInkParticle.glowInkProvider,
    dragon_breath: DragonBreathParticle.provider,
    enchant: FlyTowardsPositionParticle.enchantProvider,
    nautilus: FlyTowardsPositionParticle.nautilusProvider,
    vault_connection: FlyTowardsPositionParticle.vaultConnectionProvider,
    ominous_spawning: FlyStraightTowardsParticle.ominousSpawnProvider,
    pause_mob_growth: SimpleVerticalParticle.pauseMobGrowthProvider,
    reset_mob_growth: SimpleVerticalParticle.resetMobGrowthProvider,
    trial_spawner_detection: TrialSpawnerDetectionParticle.provider,
    trial_spawner_detection_ominous: TrialSpawnerDetectionParticle.provider,
    firefly: FireflyParticle.fireflyProvider,
    cherry_leaves: FallingLeavesParticle.cherryProvider,
    pale_oak_leaves: FallingLeavesParticle.paleOakProvider,
    red_poplar_leaves: FallingLeavesParticle.poplarProvider,
    orange_poplar_leaves: FallingLeavesParticle.poplarProvider,
    yellow_poplar_leaves: FallingLeavesParticle.poplarProvider,
    tinted_leaves: FallingLeavesParticle.tintedLeavesProvider,
    sculk_charge: SculkChargeParticle.provider,
    sculk_charge_pop: SculkChargePopParticle.provider,
    shriek: ShriekParticle.provider,
};
