import { BaseAshSmokeParticle, NoRenderParticle, SingleQuadParticle, mth } from '../particle';
import type { ParticleLayer, ParticleLevel, ParticleOptions, ParticleRegistration, ParticleSprite, SpriteSet } from '../particle';

type Fluid = 'empty' | 'water' | 'lava';
// World queries answered for the editor's empty overworld: air everywhere, no fluid, empty collision shapes.
const fluidAt = (_x: number, _y: number, _z: number): Fluid => 'empty';
const fluidHeightAt = (_x: number, _y: number, _z: number) => 0;
const collisionTopAt = (_x: number, _y: number, _z: number) => -Infinity;
const tint = <T extends SingleQuadParticle>(particle: T, r: number, g: number, b: number): T => { particle.setColor(r, g, b); return particle; };

class DripParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, private readonly type: Fluid, sprite: ParticleSprite) {
        super(level, x, y, z, sprite);
        this.setSize(0.01, 0.01);
        this.gravity = 0.06;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    tick(): void {
        this.xo = this.x; this.yo = this.y; this.zo = this.z;
        this.preMoveUpdate();
        if (this.removed) return;
        this.yd -= this.gravity;
        this.move(this.xd, this.yd, this.zd);
        this.postMoveUpdate();
        if (this.removed) return;
        this.xd *= 0.98; this.yd *= 0.98; this.zd *= 0.98;
        if (this.type !== 'empty' && fluidAt(this.x, this.y, this.z) === this.type && this.y < Math.floor(this.y) + fluidHeightAt(this.x, this.y, this.z)) this.remove();
    }
    protected preMoveUpdate(): void { if (this.lifetime-- <= 0) this.remove(); }
    protected postMoveUpdate(): void {}

    static readonly waterHangProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        tint(new DripHangParticle(level, x, y, z, 'water', { type: 'falling_water' }, sprite.get(random)), 0.2, 0.3, 1);
    static readonly waterFallProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        tint(new FallAndLandParticle(level, x, y, z, 'water', { type: 'splash' }, sprite.get(random)), 0.2, 0.3, 1);
    static readonly lavaHangProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        new CoolingDripHangParticle(level, x, y, z, 'lava', { type: 'falling_lava' }, sprite.get(random));
    static readonly lavaFallProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        tint(new FallAndLandParticle(level, x, y, z, 'lava', { type: 'landing_lava' }, sprite.get(random)), 1, 0.2857143, 0.083333336);
    static readonly lavaLandProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        tint(new DripLandParticle(level, x, y, z, 'lava', sprite.get(random)), 1, 0.2857143, 0.083333336);
    static readonly honeyHangProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new DripHangParticle(level, x, y, z, 'empty', { type: 'falling_honey' }, sprite.get(random));
        particle.gravity *= 0.01;
        particle.lifetime = 100;
        return tint(particle, 0.622, 0.508, 0.082);
    };
    static readonly honeyFallProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new HoneyFallAndLandParticle(level, x, y, z, 'empty', { type: 'landing_honey' }, sprite.get(random));
        particle.gravity = 0.01;
        return tint(particle, 0.582, 0.448, 0.082);
    };
    static readonly honeyLandProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new DripLandParticle(level, x, y, z, 'empty', sprite.get(random));
        particle.lifetime = Math.trunc(128 / (random.nextFloat() * 0.8 + 0.2));
        return tint(particle, 0.522, 0.408, 0.082);
    };
    static readonly dripstoneWaterHangProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        tint(new DripHangParticle(level, x, y, z, 'water', { type: 'falling_dripstone_water' }, sprite.get(random)), 0.2, 0.3, 1);
    static readonly dripstoneWaterFallProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        tint(new DripstoneFallAndLandParticle(level, x, y, z, 'water', { type: 'splash' }, sprite.get(random)), 0.2, 0.3, 1);
    static readonly dripstoneLavaHangProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        new CoolingDripHangParticle(level, x, y, z, 'lava', { type: 'falling_dripstone_lava' }, sprite.get(random));
    static readonly dripstoneLavaFallProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        tint(new DripstoneFallAndLandParticle(level, x, y, z, 'lava', { type: 'landing_lava' }, sprite.get(random)), 1, 0.2857143, 0.083333336);
    static readonly nectarFallProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new FallingParticle(level, x, y, z, 'empty', sprite.get(random));
        particle.lifetime = Math.trunc(16 / (random.nextFloat() * 0.8 + 0.2));
        particle.gravity = 0.007;
        return tint(particle, 0.92, 0.782, 0.72);
    };
    static readonly sporeBlossomFallProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new FallingParticle(level, x, y, z, 'empty', sprite.get(random));
        particle.lifetime = Math.trunc(64 / mth.randomBetween(particle.random, 0.1, 0.9));
        particle.gravity = 0.005;
        return tint(particle, 0.32, 0.5, 0.22);
    };
    static readonly obsidianTearHangProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new DripHangParticle(level, x, y, z, 'empty', { type: 'falling_obsidian_tear' }, sprite.get(random));
        particle.gravity *= 0.01;
        particle.lifetime = 100;
        return tint(particle, 0.51171875, 0.03125, 0.890625);
    };
    static readonly obsidianTearFallProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new FallAndLandParticle(level, x, y, z, 'empty', { type: 'landing_obsidian_tear' }, sprite.get(random));
        particle.gravity = 0.01;
        return tint(particle, 0.51171875, 0.03125, 0.890625);
    };
    static readonly obsidianTearLandProvider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) => {
        const particle = new DripLandParticle(level, x, y, z, 'empty', sprite.get(random));
        particle.lifetime = Math.trunc(28 / (random.nextFloat() * 0.8 + 0.2));
        return tint(particle, 0.51171875, 0.03125, 0.890625);
    };
}

class DripHangParticle extends DripParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, type: Fluid, private readonly fallingParticle: ParticleOptions, sprite: ParticleSprite) {
        super(level, x, y, z, type, sprite);
        this.gravity *= 0.02;
        this.lifetime = 40;
    }
    protected preMoveUpdate(): void {
        if (this.lifetime-- <= 0) {
            this.remove();
            this.level.addParticle(this.fallingParticle, this.x, this.y, this.z, this.xd, this.yd, this.zd);
        }
    }
    protected postMoveUpdate(): void { this.xd *= 0.02; this.yd *= 0.02; this.zd *= 0.02; }
}

class CoolingDripHangParticle extends DripHangParticle {
    protected preMoveUpdate(): void {
        this.rCol = 1;
        this.gCol = 16 / (40 - this.lifetime + 16);
        this.bCol = 4 / (40 - this.lifetime + 8);
        super.preMoveUpdate();
    }
}

// Declared before FallAndLandParticle (Java declares it after) because a TS class must exist before it is extended.
class FallingParticle extends DripParticle {
    protected postMoveUpdate(): void { if (this.onGround) this.remove(); }
}

class FallAndLandParticle extends FallingParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, type: Fluid, protected readonly landParticle: ParticleOptions, sprite: ParticleSprite) {
        super(level, x, y, z, type, sprite);
        this.lifetime = Math.trunc(64 / (this.random.nextFloat() * 0.8 + 0.2));
    }
    protected postMoveUpdate(): void {
        if (this.onGround) {
            this.remove();
            this.level.addParticle(this.landParticle, this.x, this.y, this.z, 0, 0, 0);
        }
    }
}

// shortcut: the editor plays no sounds, so the landing BEEHIVE_DRIP sound (and its volume roll) is skipped; add it here if previews get audio.
class HoneyFallAndLandParticle extends FallAndLandParticle {}

// shortcut: no sounds, so POINTED_DRIPSTONE_DRIP_WATER/LAVA (and its volume roll) is skipped; add it here if previews get audio.
class DripstoneFallAndLandParticle extends FallAndLandParticle {}

class DripLandParticle extends DripParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, type: Fluid, sprite: ParticleSprite) {
        super(level, x, y, z, type, sprite);
        this.lifetime = Math.trunc(16 / (this.random.nextFloat() * 0.8 + 0.2));
    }
}

class WaterDropParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, sprite: ParticleSprite) {
        super(level, x, y, z, 0, 0, 0, sprite);
        this.xd *= 0.3;
        this.yd = this.random.nextFloat() * 0.2 + 0.1;
        this.zd *= 0.3;
        this.setSize(0.01, 0.01);
        this.gravity = 0.06;
        this.lifetime = Math.trunc(8 / (this.random.nextFloat() * 0.8 + 0.2));
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    tick(): void {
        this.xo = this.x; this.yo = this.y; this.zo = this.z;
        if (this.lifetime-- <= 0) { this.remove(); return; }
        this.yd -= this.gravity;
        this.move(this.xd, this.yd, this.zd);
        this.xd *= 0.98; this.yd *= 0.98; this.zd *= 0.98;
        if (this.onGround) {
            if (this.random.nextFloat() < 0.5) this.remove();
            this.xd *= 0.7; this.zd *= 0.7;
        }
        const offset = Math.max(collisionTopAt(this.x, this.y, this.z), fluidHeightAt(this.x, this.y, this.z));
        if (offset > 0 && this.y < Math.floor(this.y) + offset) this.remove();
    }
    static readonly provider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        new WaterDropParticle(level, x, y, z, sprite.get(random));
}

class SplashParticle extends WaterDropParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprite: ParticleSprite) {
        super(level, x, y, z, sprite);
        this.gravity = 0.04;
        if (ya === 0 && (xa !== 0 || za !== 0)) { this.xd = xa; this.yd = 0.1; this.zd = za; }
    }
    static readonly provider: ParticleRegistration = sprite => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new SplashParticle(level, x, y, z, xAux, yAux, zAux, sprite.get(random));
}

class WakeParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, private readonly sprites: SpriteSet) {
        super(level, x, y, z, 0, 0, 0, sprites.first());
        this.xd *= 0.3;
        this.yd = this.random.nextFloat() * 0.2 + 0.1;
        this.zd *= 0.3;
        this.setSize(0.01, 0.01);
        this.lifetime = Math.trunc(8 / (this.random.nextFloat() * 0.8 + 0.2));
        this.setSpriteFromAge(sprites);
        this.gravity = 0;
        this.xd = xa; this.yd = ya; this.zd = za;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    tick(): void {
        this.xo = this.x; this.yo = this.y; this.zo = this.z;
        const life = 60 - this.lifetime;
        if (this.lifetime-- <= 0) { this.remove(); return; }
        this.yd -= this.gravity;
        this.move(this.xd, this.yd, this.zd);
        this.xd *= 0.98; this.yd *= 0.98; this.zd *= 0.98;
        const size = life * 0.001;
        this.setSize(size, size);
        this.setSprite(this.sprites.get(life % 4, 4));
    }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new WakeParticle(level, x, y, z, xAux, yAux, zAux, sprites);
}

class BubbleParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprite: ParticleSprite) {
        super(level, x, y, z, sprite);
        this.setSize(0.02, 0.02);
        this.quadSize *= this.random.nextFloat() * 0.6 + 0.2;
        this.xd = xa * 0.2 + (this.random.nextFloat() * 2 - 1) * 0.02;
        this.yd = ya * 0.2 + (this.random.nextFloat() * 2 - 1) * 0.02;
        this.zd = za * 0.2 + (this.random.nextFloat() * 2 - 1) * 0.02;
        this.lifetime = Math.trunc(8 / (this.random.nextFloat() * 0.8 + 0.2));
    }
    tick(): void {
        this.xo = this.x; this.yo = this.y; this.zo = this.z;
        if (this.lifetime-- <= 0) { this.remove(); return; }
        this.yd += 0.002;
        this.move(this.xd, this.yd, this.zd);
        this.xd *= 0.85; this.yd *= 0.85; this.zd *= 0.85;
        if (fluidAt(this.x, this.y, this.z) !== 'water') this.remove();
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    static readonly provider: ParticleRegistration = sprite => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new BubbleParticle(level, x, y, z, xAux, yAux, zAux, sprite.get(random));
}

class BubbleColumnUpParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, sprite: ParticleSprite) {
        super(level, x, y, z, sprite);
        this.gravity = -0.125;
        this.friction = 0.85;
        this.setSize(0.02, 0.02);
        this.quadSize *= this.random.nextFloat() * 0.6 + 0.2;
        this.xd = xa * 0.2 + (this.random.nextFloat() * 2 - 1) * 0.02;
        this.yd = ya * 0.2 + (this.random.nextFloat() * 2 - 1) * 0.02;
        this.zd = za * 0.2 + (this.random.nextFloat() * 2 - 1) * 0.02;
        this.lifetime = Math.trunc(40 / (this.random.nextFloat() * 0.8 + 0.2));
    }
    tick(): void {
        super.tick();
        if (!this.removed && fluidAt(this.x, this.y, this.z) !== 'water') this.remove();
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    static readonly provider: ParticleRegistration = sprite => (_options, level, x, y, z, xAux, yAux, zAux, random) =>
        new BubbleColumnUpParticle(level, x, y, z, xAux, yAux, zAux, sprite.get(random));
}

class BubblePopParticle extends SingleQuadParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, private readonly sprites: SpriteSet) {
        super(level, x, y, z, sprites.first());
        this.lifetime = 4;
        this.gravity = 0.008;
        this.xd = xa; this.yd = ya; this.zd = za;
        this.setSpriteFromAge(sprites);
    }
    tick(): void {
        this.xo = this.x; this.yo = this.y; this.zo = this.z;
        if (this.age++ >= this.lifetime) { this.remove(); return; }
        this.yd -= this.gravity;
        this.move(this.xd, this.yd, this.zd);
        this.setSpriteFromAge(this.sprites);
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new BubblePopParticle(level, x, y, z, xAux, yAux, zAux, sprites);
}

class WaterCurrentDownParticle extends SingleQuadParticle {
    private angle = 0;
    constructor(level: ParticleLevel, x: number, y: number, z: number, sprite: ParticleSprite) {
        super(level, x, y, z, sprite);
        this.lifetime = Math.trunc(this.random.nextFloat() * 60) + 30;
        this.hasPhysics = false;
        this.xd = 0; this.yd = -0.05; this.zd = 0;
        this.setSize(0.02, 0.02);
        this.quadSize *= this.random.nextFloat() * 0.6 + 0.2;
        this.gravity = 0.002;
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    tick(): void {
        this.xo = this.x; this.yo = this.y; this.zo = this.z;
        if (this.age++ >= this.lifetime) { this.remove(); return; }
        this.xd += 0.6 * Math.cos(this.angle);
        this.zd += 0.6 * Math.sin(this.angle);
        this.xd *= 0.07;
        this.zd *= 0.07;
        this.move(this.xd, this.yd, this.zd);
        if (fluidAt(this.x, this.y, this.z) !== 'water' || this.onGround) this.remove();
        this.angle += 0.08;
    }
    static readonly provider: ParticleRegistration = sprite => (_options, level, x, y, z, _xAux, _yAux, _zAux, random) =>
        new WaterCurrentDownParticle(level, x, y, z, sprite.get(random));
}

class SulfurBubbleParticle extends SingleQuadParticle {
    private readonly yStart: number;
    private readonly yEnd: number;
    private readonly sizeStart: number;
    private yPrev: number;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, za: number, sprite: ParticleSprite) {
        super(level, x, y, z, sprite);
        this.gravity = -0.04;
        this.friction = 0.85;
        this.setSize(0.02, 0.02);
        this.xd = xa * 0.2 + (this.random.nextFloat() * 2 - 1) * 0.02;
        this.zd = za * 0.2 + (this.random.nextFloat() * 2 - 1) * 0.02;
        this.sizeStart = 0.02 + 0.02 * this.random.nextFloat();
        this.quadSize = this.sizeStart;
        this.lifetime = 2147483647;
        this.yStart = this.yo;
        this.yEnd = this.yo + 4 - 1;
        this.yPrev = y;
    }
    tick(): void {
        super.tick();
        // isSourceOfType(WATER): the empty world has no water at all.
        if (!this.removed && fluidAt(this.x, this.y, this.z) !== 'water') this.remove();
        if (!this.removed && this.y >= this.yEnd) this.remove();
        if (!this.removed && this.y <= this.yPrev) this.remove();
        this.xd += this.randomHorizontalWiggling();
        this.zd += this.randomHorizontalWiggling();
        this.move(this.xd, 0, this.zd);
        const travelProgress = (this.y - this.yStart) / (this.yEnd - this.yStart);
        this.quadSize = this.sizeStart + travelProgress * (0.15 - this.sizeStart);
        this.yPrev = this.y;
    }
    private randomHorizontalWiggling(): number { return this.random.nextFloat() * 0.003 * (this.random.nextBoolean() ? 1 : -1) * 0.5; }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    static readonly provider: ParticleRegistration = sprite => (_options, level, x, y, z, xAux, yAux, _zAux, random) =>
        new SulfurBubbleParticle(level, x, y, z, xAux, yAux, sprite.get(random));
}

class NoxiousGasParticle extends BaseAshSmokeParticle {
    private readonly fadeOutStartingPoint: number;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, scale: number, sprites: SpriteSet) {
        super(level, x, y, z, 0.1, 0.1, 0.1, xa, ya, za, scale, sprites, 0.3, 5, -0.02, true);
        this.rCol = 1; this.gCol = 1; this.bCol = 1;
        this.lifetime = Math.trunc(6 / (this.random.nextFloat() * 0.5 + 0.5) * scale);
        this.fadeOutStartingPoint = this.lifetime / 2;
    }
    tick(): void {
        super.tick();
        if (this.age > this.fadeOutStartingPoint) {
            const framesSinceFadeOutStart = this.age - this.fadeOutStartingPoint;
            this.setAlpha((this.lifetime - framesSinceFadeOutStart) / this.lifetime);
        }
    }
    protected getLayer(): ParticleLayer { return 'translucent'; }
    static readonly provider: ParticleRegistration = sprites => (_options, level, x, y, z, xAux, yAux, zAux) =>
        new NoxiousGasParticle(level, x, y, z, xAux, yAux, zAux, 3, sprites);
}

class NoxiousGasCloudParticle extends NoRenderParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number) {
        super(level, x, y, z);
        this.lifetime = 20;
    }
    tick(): void {
        super.tick();
        if (this.age % 2 !== 0) return;
        const sourceBlock: [number, number, number] = [Math.floor(this.x), Math.floor(this.y), Math.floor(this.z)];
        const particlePos = NoxiousGasCloudParticle.pickRandomParticleSpawnPoint(this.level, sourceBlock);
        if (canBeReachedByNoxiousGas(sourceBlock, particlePos)) NoxiousGasCloudParticle.spawnNoxiousGasParticle(this.level, particlePos);
    }
    private static pickRandomParticleSpawnPoint(level: ParticleLevel, centerBlock: [number, number, number]): [number, number, number] {
        const random = level.random;
        let dx = random.nextFloat() - 0.5, dz = random.nextFloat() - 0.5;
        const length = Math.sqrt(dx * dx + dz * dz);
        if (length < 1e-5) { dx = 0; dz = 0; } else { dx /= length; dz /= length; }
        const distance = random.nextFloat() * 3;
        return [centerBlock[0] + 0.5 + dx * distance, centerBlock[1] + 0.5 - 0.25, centerBlock[2] + 0.5 + dz * distance];
    }
    // addAlwaysVisibleParticle: same as addParticle at default particle settings.
    private static spawnNoxiousGasParticle(level: ParticleLevel, pos: [number, number, number]): void {
        level.addParticle({ type: 'noxious_gas' }, pos[0], pos[1], pos[2], 0, 0, 0);
    }
    static readonly provider: ParticleRegistration = _sprites => (_options, level, x, y, z) => new NoxiousGasCloudParticle(level, x, y, z);
}

// PotentSulfurBlockEntity.canBeReachedByNoxiousGas: within 3 blocks and a water source one block below the spawn point (never, in the empty world).
// shortcut: the geyser-passable and line-of-sight checks are skipped since the water check already fails; port them if the preview gains blocks.
function canBeReachedByNoxiousGas(sourceBlock: [number, number, number], pos: [number, number, number]): boolean {
    const dx = pos[0] - (sourceBlock[0] + 0.5), dy = pos[1] - (sourceBlock[1] + 0.5), dz = pos[2] - (sourceBlock[2] + 0.5);
    return dx * dx + dy * dy + dz * dz <= 9 && fluidAt(pos[0], pos[1] - 1, pos[2]) === 'water';
}

class GeyserBaseParticle extends BaseAshSmokeParticle {
    constructor(level: ParticleLevel, x: number, y: number, z: number, xAux: number, yAux: number, zAux: number, waterBlocks: number, burstImpulseBase: number, sprites: SpriteSet) {
        const burstImpulse = burstImpulseBase + 0.25 * waterBlocks;
        const size = 3 + 0.125 * waterBlocks;
        super(level, x, y, z, burstImpulse, burstImpulse, burstImpulse, xAux, yAux, zAux, size, sprites, 0, 0, 0, true);
        this.friction = 0.725;
        this.rCol = 1; this.gCol = 1; this.bCol = 1;
        this.yd = Math.abs(this.yd);
        const lifetimeFactor = 0.8 + 0.2 * level.random.nextFloat();
        this.lifetime = Math.trunc(25 * lifetimeFactor);
    }
    static readonly provider: ParticleRegistration = sprites => (options, level, x, y, z, xAux, yAux, zAux, random) => {
        const randomX = x + (random.nextFloat() - 0.5) * 0.5;
        const randomY = y + (random.nextFloat() - 0.5) * 0.5 + 0.2;
        const randomZ = z + (random.nextFloat() - 0.5) * 0.5;
        return new GeyserBaseParticle(level, randomX, randomY, randomZ, xAux, yAux, zAux, options.waterBlocks, options.burstImpulseBase, sprites);
    };
}

class GeyserEruptionParticle extends NoRenderParticle {
    private readonly waterBlocks: number;
    private readonly plumeParticle: ParticleOptions;
    private readonly baseParticle: ParticleOptions;
    private readonly poofParticle: ParticleOptions;
    constructor(level: ParticleLevel, x: number, y: number, z: number, private readonly xa: number, private readonly ya: number, private readonly za: number, options: ParticleOptions) {
        super(level, x, y, z);
        this.waterBlocks = options.waterBlocks;
        this.lifetime = 20;
        this.plumeParticle = { type: 'geyser_plume', waterBlocks: this.waterBlocks };
        this.baseParticle = { type: 'geyser_base', waterBlocks: this.waterBlocks, burstImpulseBase: 1.5 };
        this.poofParticle = { type: 'geyser_poof', waterBlocks: this.waterBlocks, burstImpulseBase: 2 };
    }
    tick(): void {
        super.tick();
        if (this.age % 2 === 0) for (let i = 0; i < 2; ++i) this.level.addParticle(this.baseParticle, this.x, this.y, this.z, this.xa, this.ya, this.za);
        for (let i = 0; i < this.waterBlocks + 2; ++i) this.level.addParticle(this.plumeParticle, this.x, this.y, this.z, this.xa, this.ya, this.za);
        if (this.age % 10 === 0) for (let i = 0; i < 20; ++i) this.level.addParticle(this.poofParticle, this.x, this.y, this.z, this.xa, this.ya, this.za);
    }
    static readonly provider: ParticleRegistration = _sprites => (options, level, x, y, z, xAux, yAux, zAux) =>
        new GeyserEruptionParticle(level, x, y, z, xAux, yAux, zAux, options);
}

class GeyserPlumeParticle extends SingleQuadParticle {
    private readonly startY: number;
    private readonly maxY: number;
    private readonly initialPropulsion: number;
    private readonly horizontalSprayX: number;
    private readonly horizontalSprayZ: number;
    private readonly minSize: number;
    private readonly maxSize: number;
    private done = false;
    constructor(level: ParticleLevel, x: number, y: number, z: number, xa: number, ya: number, za: number, options: ParticleOptions, private readonly sprites: SpriteSet) {
        super(level, x, y, z, xa, ya, za, sprites.first());
        const plumeHeight = 5 * Math.max(1, options.waterBlocks);
        this.hasPhysics = true;
        this.speedUpWhenYMotionIsBlocked = true;
        this.lifetime = plumeHeight * 5;
        this.yd = 0;
        this.startY = y;
        this.maxY = this.startY + plumeHeight - 1;
        this.horizontalSprayX = (level.random.nextFloat() - 0.5) * 0.2;
        this.horizontalSprayZ = (level.random.nextFloat() - 0.5) * 0.2;
        this.friction = 1;
        this.initialPropulsion = (options.waterBlocks === 1 ? 1.5 : 1) * plumeHeight * 1.45;
        this.gravity = -this.initialPropulsion;
        const initiallyRandomizedSize = this.quadSize * 0.75;
        this.minSize = initiallyRandomizedSize * (2 + plumeHeight / 8);
        this.maxSize = initiallyRandomizedSize * (3 + plumeHeight / 8);
        this.quadSize = this.minSize;
        this.setSpriteFromAge(sprites);
    }
    tick(): void {
        super.tick();
        if (!this.done && (this.yd < 0 || this.y > this.maxY || this.y === this.yo)) {
            this.lifetime = Math.min(this.lifetime, this.age + 5);
            this.friction = 0;
            this.done = true;
        }
        const yProgressLinear = mth.clamp((this.y - this.startY) / (this.maxY - this.startY), 0, 1);
        const yProgressExponential = Math.pow(yProgressLinear, 3);
        this.gravity = this.initialPropulsion * yProgressExponential * 0.12;
        this.xd = yProgressLinear * this.horizontalSprayX;
        this.zd = yProgressLinear * this.horizontalSprayZ;
        this.setSpriteFromAge(this.sprites);
        this.quadSize = this.minSize + yProgressLinear * (this.maxSize - this.minSize);
    }
    protected getLayer(): ParticleLayer { return 'opaque'; }
    static readonly provider: ParticleRegistration = sprites => (options, level, x, y, z, xAux, yAux, zAux, random) => {
        const randomX = x + (random.nextFloat() - 0.5) * 0.2;
        const randomY = y + random.nextFloat();
        const randomZ = z + (random.nextFloat() - 0.5) * 0.2;
        return new GeyserPlumeParticle(level, randomX, randomY, randomZ, xAux, yAux, zAux, options, sprites);
    };
}

export const waterParticles: Record<string, ParticleRegistration> = {
    dripping_lava: DripParticle.lavaHangProvider,
    falling_lava: DripParticle.lavaFallProvider,
    landing_lava: DripParticle.lavaLandProvider,
    dripping_water: DripParticle.waterHangProvider,
    falling_water: DripParticle.waterFallProvider,
    dripping_honey: DripParticle.honeyHangProvider,
    falling_honey: DripParticle.honeyFallProvider,
    landing_honey: DripParticle.honeyLandProvider,
    falling_nectar: DripParticle.nectarFallProvider,
    falling_spore_blossom: DripParticle.sporeBlossomFallProvider,
    dripping_obsidian_tear: DripParticle.obsidianTearHangProvider,
    falling_obsidian_tear: DripParticle.obsidianTearFallProvider,
    landing_obsidian_tear: DripParticle.obsidianTearLandProvider,
    dripping_dripstone_water: DripParticle.dripstoneWaterHangProvider,
    falling_dripstone_water: DripParticle.dripstoneWaterFallProvider,
    dripping_dripstone_lava: DripParticle.dripstoneLavaHangProvider,
    falling_dripstone_lava: DripParticle.dripstoneLavaFallProvider,
    rain: WaterDropParticle.provider,
    splash: SplashParticle.provider,
    fishing: WakeParticle.provider,
    bubble: BubbleParticle.provider,
    bubble_column_up: BubbleColumnUpParticle.provider,
    bubble_pop: BubblePopParticle.provider,
    current_down: WaterCurrentDownParticle.provider,
    sulfur_bubbles: SulfurBubbleParticle.provider,
    noxious_gas: NoxiousGasParticle.provider,
    noxious_gas_cloud: NoxiousGasCloudParticle.provider,
    geyser: GeyserEruptionParticle.provider,
    geyser_base: GeyserBaseParticle.provider,
    geyser_poof: GeyserBaseParticle.provider,
    geyser_plume: GeyserPlumeParticle.provider,
};
