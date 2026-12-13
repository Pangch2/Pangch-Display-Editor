import { argb, BaseAshSmokeParticle, mth, NoRenderParticle, ParticleCamera, ParticleLayer, ParticleLevel, ParticleRegistration, ParticleSprite, QuadSink,
    SimpleAnimatedParticle, SingleQuadParticle, SpriteSet } from '../particle';

// Ports of the fire, smoke, explosion and gust particles of net.minecraft.client.particle (Minecraft 26.3).

abstract class RisingParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xd: number, yd: number, zd: number, sprite: ParticleSprite) {
        super(level, x, y, z, xd, yd, zd, sprite);
        this.friction = 0.96;
        this.xd = this.xd * 0.01 + xd;
        this.yd = this.yd * 0.01 + yd;
        this.zd = this.zd * 0.01 + zd;
        this.x += (this.random.nextFloat() - this.random.nextFloat()) * 0.05;
        this.y += (this.random.nextFloat() - this.random.nextFloat()) * 0.05;
        this.z += (this.random.nextFloat() - this.random.nextFloat()) * 0.05;
        this.lifetime = Math.trunc(8 / (this.random.nextFloat() * 0.8 + 0.2)) + 4;
    }
}

class FlameParticle extends RisingParticle {
    protected getLayer(): ParticleLayer { return 'opaque'; }
    move(xa: number, ya: number, za: number): void { this.x += xa; this.y += ya; this.z += za; }
    getQuadSize(a: number): number {
        const s = (this.age + a) / this.lifetime;
        return this.quadSize * (1 - s * s * 0.5);
    }
    static readonly Provider: ParticleRegistration = sprite => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new FlameParticle(level, x, y, z, xAux, yAux, zAux, sprite.get(random));
    static readonly SmallFlameProvider: ParticleRegistration = sprite => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new FlameParticle(level, x, y, z, xAux, yAux, zAux, sprite.get(random)).scale(0.5);
}

class EmissiveRisingParticle extends RisingParticle {
    private readonly sprites: SpriteSet;
    protected isGlowing = false;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xd: number, yd: number, zd: number, sprites: SpriteSet) {
        super(level, x, y, z, xd, yd, zd, sprites.first());
        this.sprites = sprites;
        this.scale(1.5);
        this.setSpriteFromAge(sprites);
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    tick(): void { super.tick(); this.setSpriteFromAge(this.sprites); }
    static readonly Provider: ParticleRegistration = sprite => (_options, level, x, y, z, xAux, yAux, zAux) => {
        const particle = new EmissiveRisingParticle(level, x, y, z, xAux, yAux, zAux, sprite);
        particle.setAlpha(1);
        return particle;
    };
    static readonly EmissiveProvider: ParticleRegistration = sprite => (_options, level, x, y, z, xAux, yAux, zAux) => {
        const particle = new EmissiveRisingParticle(level, x, y, z, xAux, yAux, zAux, sprite);
        particle.setAlpha(1);
        particle.isGlowing = true;
        return particle;
    };
}

class SmokeParticle extends BaseAshSmokeParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, scale: number, sprites: SpriteSet) {
        super(level, x, y, z, 0.1, 0.1, 0.1, xa, ya, za, scale, sprites, 0.3, 8, -0.1, true);
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new SmokeParticle(level, x, y, z, xAux, yAux, zAux, 1, sprites);
}

class LargeSmokeParticle extends SmokeParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, xa, ya, za, 2.5, sprites);
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new LargeSmokeParticle(level, x, y, z, xAux, yAux, zAux, sprites);
}

class WhiteSmokeParticle extends BaseAshSmokeParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, scale: number, sprites: SpriteSet) {
        super(level, x, y, z, 0.1, 0.1, 0.1, xa, ya, za, scale, sprites, 0.3, 8, -0.1, true);
        this.rCol = 0.7294118;
        this.gCol = 0.69411767;
        this.bCol = 0.7607843;
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new WhiteSmokeParticle(level, x, y, z, xAux, yAux, zAux, 1, sprites);
}

class AshParticle extends BaseAshSmokeParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, scale: number, sprites: SpriteSet) {
        super(level, x, y, z, 0.1, -0.1, 0.1, xa, ya, za, scale, sprites, 0.5, 20, 0.1, false);
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z) => new AshParticle(level, x, y, z, 0, 0, 0, 1, sprites);
}

class WhiteAshParticle extends BaseAshSmokeParticle {
    static readonly COLOR_RGB24 = 12235202;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, scale: number, sprites: SpriteSet) {
        super(level, x, y, z, 0.1, -0.1, 0.1, xa, ya, za, scale, sprites, 0, 20, 0.0125, false);
        this.rCol = argb.red(WhiteAshParticle.COLOR_RGB24) / 255;
        this.gCol = argb.green(WhiteAshParticle.COLOR_RGB24) / 255;
        this.bCol = argb.blue(WhiteAshParticle.COLOR_RGB24) / 255;
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const xa = random.nextFloat() * -1.9 * random.nextFloat() * 0.1;
        const ya = random.nextFloat() * -0.5 * random.nextFloat() * 0.1 * 5;
        const za = random.nextFloat() * -1.9 * random.nextFloat() * 0.1;
        return new WhiteAshParticle(level, x, y, z, xa, ya, za, 1, sprites);
    };
}

class CampfireSmokeParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, isSignalFire: boolean, sprite: ParticleSprite) {
        super(level, x, y, z, sprite);
        this.scale(3);
        this.setSize(0.25, 0.25);
        this.lifetime = isSignalFire ? this.random.nextInt(50) + 280 : this.random.nextInt(50) + 80;
        this.gravity = 3.0e-6;
        this.xd = xa;
        this.yd = ya + this.random.nextFloat() / 500;
        this.zd = za;
    }
    tick(): void {
        this.xo = this.x; this.yo = this.y; this.zo = this.z;
        if (this.age++ < this.lifetime && !(this.alpha <= 0)) {
            this.xd += this.random.nextFloat() / 5000 * (this.random.nextBoolean() ? 1 : -1);
            this.zd += this.random.nextFloat() / 5000 * (this.random.nextBoolean() ? 1 : -1);
            this.yd -= this.gravity;
            this.move(this.xd, this.yd, this.zd);
            if (this.age >= this.lifetime - 60 && this.alpha > 0.01) this.alpha -= 0.015;
        } else this.remove();
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    static readonly CosyProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new CampfireSmokeParticle(level, x, y, z, xAux, yAux, zAux, false, sprites.get(random));
        particle.setAlpha(0.9);
        return particle;
    };
    static readonly SignalProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux, random) => {
        const particle = new CampfireSmokeParticle(level, x, y, z, xAux, yAux, zAux, true, sprites.get(random));
        particle.setAlpha(0.95);
        return particle;
    };
}

class LavaParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, sprite: ParticleSprite) {
        super(level, x, y, z, 0, 0, 0, sprite);
        this.gravity = 0.75;
        this.friction = 0.999;
        this.xd *= 0.8;
        this.yd *= 0.8;
        this.zd *= 0.8;
        this.yd = this.random.nextFloat() * 0.4 + 0.05;
        this.quadSize *= this.random.nextFloat() * 2 + 0.2;
        this.lifetime = Math.trunc(16 / (this.random.nextFloat() * 0.8 + 0.2));
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    getQuadSize(a: number): number {
        const s = (this.age + a) / this.lifetime;
        return this.quadSize * (1 - s * s);
    }
    tick(): void {
        super.tick();
        if (!this.removed) {
            const odds = this.age / this.lifetime;
            if (this.random.nextFloat() > odds) this.level.addParticle({ type: 'smoke' }, this.x, this.y, this.z, this.xd, this.yd, this.zd);
        }
    }
    static readonly Provider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => new LavaParticle(level, x, y, z, sprite.get(random));
}

class ExplodeParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, sprites.first());
        this.gravity = -0.1;
        this.friction = 0.9;
        this.sprites = sprites;
        this.xd = xa + (this.random.nextFloat() * 2 - 1) * 0.05;
        this.yd = ya + (this.random.nextFloat() * 2 - 1) * 0.05;
        this.zd = za + (this.random.nextFloat() * 2 - 1) * 0.05;
        const col = this.random.nextFloat() * 0.3 + 0.7;
        this.rCol = col; this.gCol = col; this.bCol = col;
        this.quadSize = 0.1 * (this.random.nextFloat() * this.random.nextFloat() * 6 + 1);
        this.lifetime = Math.trunc(16 / (this.random.nextFloat() * 0.8 + 0.2)) + 2;
        this.setSpriteFromAge(sprites);
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    tick(): void { super.tick(); this.setSpriteFromAge(this.sprites); }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new ExplodeParticle(level, x, y, z, xAux, yAux, zAux, sprites);
}

class SpitParticle extends ExplodeParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, xa, ya, za, sprites);
        this.gravity = 0.5;
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new SpitParticle(level, x, y, z, xAux, yAux, zAux, sprites);
}

class PlayerCloudParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, 0, 0, 0, sprites.first());
        this.friction = 0.96;
        this.sprites = sprites;
        this.xd *= 0.1;
        this.yd *= 0.1;
        this.zd *= 0.1;
        this.xd += xa;
        this.yd += ya;
        this.zd += za;
        const col = 1 - this.random.nextFloat() * 0.3;
        this.rCol = col; this.gCol = col; this.bCol = col;
        this.quadSize *= 1.875;
        const baseLifetime = Math.trunc(8 / (this.random.nextFloat() * 0.8 + 0.3));
        this.lifetime = Math.trunc(Math.max(baseLifetime * 2.5, 1));
        this.hasPhysics = false;
        this.setSpriteFromAge(sprites);
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    getQuadSize(a: number): number { return this.quadSize * mth.clamp((this.age + a) / this.lifetime * 32, 0, 1); }
    tick(): void {
        super.tick();
        // The empty world has no player, so getNearestPlayer is always null and the cloud never sinks to one.
        if (!this.removed) this.setSpriteFromAge(this.sprites);
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new PlayerCloudParticle(level, x, y, z, xAux, yAux, zAux, sprites);
    static readonly SneezeProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) => {
        const particle = new PlayerCloudParticle(level, x, y, z, xAux, yAux, zAux, sprites);
        particle.setColor(0.22, 1, 0.53);
        particle.setAlpha(0.4);
        return particle;
    };
}

class SnowflakeParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, sprites.first());
        this.gravity = 0.225;
        this.friction = 1;
        this.sprites = sprites;
        this.xd = xa + (this.random.nextFloat() * 2 - 1) * 0.05;
        this.yd = ya + (this.random.nextFloat() * 2 - 1) * 0.05;
        this.zd = za + (this.random.nextFloat() * 2 - 1) * 0.05;
        this.quadSize = 0.1 * (this.random.nextFloat() * this.random.nextFloat() * 1 + 1);
        this.lifetime = Math.trunc(16 / (this.random.nextFloat() * 0.8 + 0.2)) + 2;
        this.setSpriteFromAge(sprites);
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    tick(): void {
        super.tick();
        this.setSpriteFromAge(this.sprites);
        this.xd *= 0.95;
        this.yd *= 0.9;
        this.zd *= 0.95;
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) => {
        const snowflakeParticle = new SnowflakeParticle(level, x, y, z, xAux, yAux, zAux, sprites);
        snowflakeParticle.setColor(0.923, 0.964, 0.999);
        return snowflakeParticle;
    };
}

class DustPlumeParticle extends BaseAshSmokeParticle {
    static readonly COLOR_RGB24 = 12235202;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, scale: number, sprites: SpriteSet) {
        super(level, x, y, z, 0.7, 0.6, 0.7, xa, ya + 0.15, za, scale, sprites, 0.5, 7, 0.5, false);
        const colorShift = this.random.nextFloat() * 0.2;
        this.rCol = argb.red(DustPlumeParticle.COLOR_RGB24) / 255 - colorShift;
        this.gCol = argb.green(DustPlumeParticle.COLOR_RGB24) / 255 - colorShift;
        this.bCol = argb.blue(DustPlumeParticle.COLOR_RGB24) / 255 - colorShift;
    }
    tick(): void {
        this.gravity = 0.88 * this.gravity;
        this.friction = 0.92 * this.friction;
        super.tick();
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new DustPlumeParticle(level, x, y, z, xAux, yAux, zAux, 1, sprites);
}

class EndRodParticle extends SimpleAnimatedParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, sprites, 0.0125);
        this.xd = xa;
        this.yd = ya;
        this.zd = za;
        this.quadSize *= 0.75;
        this.lifetime = 60 + this.random.nextInt(12);
        this.setFadeColor(15916745);
        this.setSpriteFromAge(sprites);
    }
    move(xa: number, ya: number, za: number): void { this.x += xa; this.y += ya; this.z += za; }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new EndRodParticle(level, x, y, z, xAux, yAux, zAux, sprites);
}

class TotemParticle extends SimpleAnimatedParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, sprites, 1.25);
        this.friction = 0.6;
        this.xd = xa;
        this.yd = ya;
        this.zd = za;
        this.quadSize *= 0.75;
        this.lifetime = 60 + this.random.nextInt(12);
        this.setSpriteFromAge(sprites);
        if (this.random.nextInt(4) === 0) this.setColor(0.6 + this.random.nextFloat() * 0.2, 0.6 + this.random.nextFloat() * 0.3, this.random.nextFloat() * 0.2);
        else this.setColor(0.1 + this.random.nextFloat() * 0.2, 0.4 + this.random.nextFloat() * 0.3, this.random.nextFloat() * 0.2);
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new TotemParticle(level, x, y, z, xAux, yAux, zAux, sprites);
}

/** FireworkParticles.SparkParticle */
class SparkParticle extends SimpleAnimatedParticle {
    // shortcut: trail sparks need ParticleEngine.add, which ParticleLevel lacks, and only FireworkParticles.Starter (not ported) sets trail or twinkle; port setTrail and the trail tick with Starter.
    private twinkle = false;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprites: SpriteSet) {
        super(level, x, y, z, sprites, 0.1);
        this.xd = xa;
        this.yd = ya;
        this.zd = za;
        this.quadSize *= 0.75;
        this.lifetime = 48 + this.random.nextInt(12);
        this.setSpriteFromAge(sprites);
    }
    setTwinkle(twinkle: boolean): void { this.twinkle = twinkle; }
    extract(sink: QuadSink, camera: ParticleCamera, partialTickTime: number): void {
        if (!this.twinkle || this.age < Math.trunc(this.lifetime / 3) || Math.trunc((this.age + this.lifetime) / 3) % 2 === 0) super.extract(sink, camera, partialTickTime);
    }
    static readonly SparkProvider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) => {
        const particle = new SparkParticle(level, x, y, z, xAux, yAux, zAux, sprites);
        particle.setAlpha(0.99);
        return particle;
    };
}

/** FireworkParticles.OverlayParticle */
class OverlayParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, sprite: ParticleSprite) {
        super(level, x, y, z, sprite);
        this.lifetime = 4;
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    extract(sink: QuadSink, camera: ParticleCamera, partialTickTime: number): void {
        this.setAlpha(0.6 - (this.age + partialTickTime - 1) * 0.25 * 0.5);
        super.extract(sink, camera, partialTickTime);
    }
    getQuadSize(a: number): number { return 7.1 * Math.sin((this.age + a - 1) * 0.25 * Math.PI); }
    static readonly FlashProvider: ParticleRegistration = sprite => (options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new OverlayParticle(level, x, y, z, sprite.get(random));
        particle.setColor(argb.red(options.color) / 255, argb.green(options.color) / 255, argb.blue(options.color) / 255);
        particle.setAlpha(argb.alpha(options.color) / 255);
        return particle;
    };
}

class HugeExplosionParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, size: number, sprites: SpriteSet) {
        super(level, x, y, z, 0, 0, 0, sprites.first());
        this.lifetime = 6 + this.random.nextInt(4);
        const col = this.random.nextFloat() * 0.6 + 0.4;
        this.rCol = col; this.gCol = col; this.bCol = col;
        this.quadSize = 2 * (1 - size * 0.5);
        this.sprites = sprites;
        this.setSpriteFromAge(sprites);
    }
    tick(): void {
        this.xo = this.x; this.yo = this.y; this.zo = this.z;
        if (this.age++ >= this.lifetime) this.remove();
        else this.setSpriteFromAge(this.sprites);
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux) => new HugeExplosionParticle(level, x, y, z, xAux, sprites);
}

class HugeExplosionSeedParticle extends NoRenderParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number) {
        super(level, x, y, z, 0, 0, 0);
        this.lifetime = 8;
    }
    tick(): void {
        for (let i = 0; i < 6; ++i) {
            const xx = this.x + (this.random.nextDouble() - this.random.nextDouble()) * 4;
            const yy = this.y + (this.random.nextDouble() - this.random.nextDouble()) * 4;
            const zz = this.z + (this.random.nextDouble() - this.random.nextDouble()) * 4;
            this.level.addParticle({ type: 'explosion' }, xx, yy, zz, this.age / this.lifetime, 0, 0);
        }
        ++this.age;
        if (this.age === this.lifetime) this.remove();
    }
    static readonly Provider: ParticleRegistration = _sprites => (_options, level, x, y, z) => new HugeExplosionSeedParticle(level, x, y, z);
}

class SonicBoomParticle extends HugeExplosionParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, size: number, sprites: SpriteSet) {
        super(level, x, y, z, size, sprites);
        this.lifetime = 16;
        this.quadSize = 1.5;
        this.setSpriteFromAge(sprites);
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux) => new SonicBoomParticle(level, x, y, z, xAux, sprites);
}

class AttackSweepParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, size: number, sprites: SpriteSet) {
        super(level, x, y, z, 0, 0, 0, sprites.first());
        this.sprites = sprites;
        this.lifetime = 4;
        const col = this.random.nextFloat() * 0.6 + 0.4;
        this.rCol = col; this.gCol = col; this.bCol = col;
        this.quadSize = 1 - size * 0.5;
        this.setSpriteFromAge(sprites);
    }
    tick(): void {
        this.xo = this.x; this.yo = this.y; this.zo = this.z;
        if (this.age++ >= this.lifetime) this.remove();
        else this.setSpriteFromAge(this.sprites);
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux) => new AttackSweepParticle(level, x, y, z, xAux, sprites);
}

class GustParticle extends SingleQuadParticle {
    private readonly sprites: SpriteSet;
    constructor(level: ParticleLevel, x: number, y: number, z: number, sprites: SpriteSet) {
        super(level, x, y, z, sprites.first());
        this.sprites = sprites;
        this.setSpriteFromAge(sprites);
        this.lifetime = 12 + this.random.nextInt(4);
        this.quadSize = 1;
        this.setSize(1, 1);
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    tick(): void {
        if (this.age++ >= this.lifetime) this.remove();
        else this.setSpriteFromAge(this.sprites);
    }
    static readonly Provider: ParticleRegistration = sprites => (_options, level, x, y, z) => new GustParticle(level, x, y, z, sprites);
    static readonly SmallProvider: ParticleRegistration = sprites => (_options, level, x, y, z) => new GustParticle(level, x, y, z, sprites).scale(0.15);
}

class GustSeedParticle extends NoRenderParticle {
    // Java's field is named scale; renamed because it would clash with Particle.scale().
    private readonly seedScale: number;
    private readonly tickDelayInBetween: number;
    constructor(level: ParticleLevel, x: number, y: number, z: number, scale: number, lifetime: number, tickDelayInBetween: number) {
        super(level, x, y, z, 0, 0, 0);
        this.seedScale = scale;
        this.lifetime = lifetime;
        this.tickDelayInBetween = tickDelayInBetween;
    }
    tick(): void {
        if (this.age % (this.tickDelayInBetween + 1) === 0) {
            for (let i = 0; i < 3; ++i) {
                const x = this.x + (this.random.nextDouble() - this.random.nextDouble()) * this.seedScale;
                const y = this.y + (this.random.nextDouble() - this.random.nextDouble()) * this.seedScale;
                const z = this.z + (this.random.nextDouble() - this.random.nextDouble()) * this.seedScale;
                this.level.addParticle({ type: 'gust' }, x, y, z, this.age / this.lifetime, 0, 0);
            }
        }
        if (this.age++ === this.lifetime) this.remove();
    }
    static Provider(scale: number, lifetime: number, tickDelayInBetween: number): ParticleRegistration {
        return _sprites => (_options, level, x, y, z) => new GustSeedParticle(level, x, y, z, scale, lifetime, tickDelayInBetween);
    }
}

export const fireSmokeParticles: Record<string, ParticleRegistration> = {
    flame: FlameParticle.Provider,
    soul_fire_flame: FlameParticle.Provider,
    copper_fire_flame: FlameParticle.Provider,
    small_flame: FlameParticle.SmallFlameProvider,
    sculk_soul: EmissiveRisingParticle.EmissiveProvider,
    soul: EmissiveRisingParticle.Provider,
    smoke: SmokeParticle.Provider,
    large_smoke: LargeSmokeParticle.Provider,
    white_smoke: WhiteSmokeParticle.Provider,
    ash: AshParticle.Provider,
    white_ash: WhiteAshParticle.Provider,
    campfire_cosy_smoke: CampfireSmokeParticle.CosyProvider,
    campfire_signal_smoke: CampfireSmokeParticle.SignalProvider,
    lava: LavaParticle.Provider,
    poof: ExplodeParticle.Provider,
    spit: SpitParticle.Provider,
    cloud: PlayerCloudParticle.Provider,
    sneeze: PlayerCloudParticle.SneezeProvider,
    snowflake: SnowflakeParticle.Provider,
    dust_plume: DustPlumeParticle.Provider,
    end_rod: EndRodParticle.Provider,
    totem_of_undying: TotemParticle.Provider,
    firework: SparkParticle.SparkProvider,
    flash: OverlayParticle.FlashProvider,
    explosion: HugeExplosionParticle.Provider,
    explosion_emitter: HugeExplosionSeedParticle.Provider,
    sonic_boom: SonicBoomParticle.Provider,
    sweep_attack: AttackSweepParticle.Provider,
    gust: GustParticle.Provider,
    small_gust: GustParticle.SmallProvider,
    gust_emitter_large: GustSeedParticle.Provider(3, 7, 0),
    gust_emitter_small: GustSeedParticle.Provider(1, 3, 2),
};
