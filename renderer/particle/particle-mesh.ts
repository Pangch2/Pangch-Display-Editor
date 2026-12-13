import { BufferAttribute, BufferGeometry, Color, Group, Mesh, MeshBasicNodeMaterial, type Quaternion, type Texture } from 'three/webgpu';
import { attribute, texture as textureNode, uv } from 'three/tsl';
import type { ParticleLayer, QuadSink } from './particle';

// QuadParticleRenderState.renderRotatedQuad corners and UVs, two triangles per quad.
const corners = [[1, -1, 1, 1], [1, 1, 1, 0], [-1, 1, 0, 0], [-1, -1, 0, 1]] as const;
const linear = new Color();

/** Particle quads drawn like core/particle: texture × vertex color, discard below alpha 0.1, depth written; translucent quads blend. */
class LayerMesh {
    readonly mesh: Mesh<BufferGeometry, MeshBasicNodeMaterial>;
    private capacity = 0;
    private positions = new Float32Array(0);
    private uvs = new Float32Array(0);
    private colors = new Float32Array(0);
    count = 0;
    constructor(atlas: Texture, translucent: boolean) {
        const material = new MeshBasicNodeMaterial({ transparent: translucent, depthWrite: true, alphaTest: 0.1 });
        material.colorNode = textureNode(atlas, uv()).mul(attribute('color', 'vec4'));
        this.mesh = new Mesh(new BufferGeometry(), material);
        this.mesh.frustumCulled = false;
        this.mesh.matrixAutoUpdate = false;
    }
    private grow(size: number): void {
        this.capacity = Math.max(size, this.capacity * 2, 256);
        const positions = new Float32Array(this.capacity * 12), uvs = new Float32Array(this.capacity * 8), colors = new Float32Array(this.capacity * 16);
        positions.set(this.positions); uvs.set(this.uvs); colors.set(this.colors);
        this.positions = positions; this.uvs = uvs; this.colors = colors;
        const index = new Uint32Array(this.capacity * 6);
        for (let quad = 0; quad < this.capacity; quad++) index.set([quad * 4, quad * 4 + 1, quad * 4 + 2, quad * 4, quad * 4 + 2, quad * 4 + 3], quad * 6);
        this.mesh.geometry.dispose();
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', new BufferAttribute(positions, 3));
        geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
        geometry.setAttribute('color', new BufferAttribute(colors, 4));
        geometry.setIndex(new BufferAttribute(index, 1));
        this.mesh.geometry = geometry;
    }
    add(x: number, y: number, z: number, rotation: Quaternion, scale: number, u0: number, u1: number, v0: number, v1: number,
        alpha: number, r: number, g: number, b: number): void {
        if (this.count >= this.capacity) this.grow(this.count + 1);
        // ARGB.colorFromFloat stores 8-bit channels; the shader multiplies in sRGB, three.js in linear.
        linear.setRGB(channel(r), channel(g), channel(b)).convertSRGBToLinear();
        const { x: qx, y: qy, z: qz, w: qw } = rotation, a = channel(alpha);
        corners.forEach(([nx, ny, cornerU, cornerV], corner) => {
            // Vector3f(nx, ny, 0).rotate(rotation).mul(scale).add(x, y, z)
            const tx = 2 * (qy * 0 - qz * ny), ty = 2 * (qz * nx - qx * 0), tz = 2 * (qx * ny - qy * nx);
            const vertex = this.count * 4 + corner;
            this.positions.set([x + (nx + qw * tx + qy * tz - qz * ty) * scale, y + (ny + qw * ty + qz * tx - qx * tz) * scale,
                z + (0 + qw * tz + qx * ty - qy * tx) * scale], vertex * 3);
            this.uvs.set([cornerU ? u1 : u0, cornerV ? v1 : v0], vertex * 2);
            this.colors.set([linear.r, linear.g, linear.b, a], vertex * 4);
        });
        this.count++;
    }
    finish(): void {
        const geometry = this.mesh.geometry;
        geometry.setDrawRange(0, this.count * 6);
        this.mesh.visible = this.count > 0;
        if (!this.count) return;
        for (const name of ['position', 'uv', 'color']) geometry.getAttribute(name).needsUpdate = true;
    }
}
const channel = (value: number) => Math.min(255, Math.max(0, Math.floor(value * 255))) / 255;

export class ParticleMesh implements QuadSink {
    readonly group = new Group();
    private readonly layers: Record<ParticleLayer, LayerMesh>;
    constructor(atlas: Texture) {
        this.layers = { opaque: new LayerMesh(atlas, false), translucent: new LayerMesh(atlas, true) };
        this.group.name = 'pde-particles';
        this.group.add(this.layers.opaque.mesh, this.layers.translucent.mesh);
    }
    begin(): void { this.layers.opaque.count = this.layers.translucent.count = 0; }
    add(layer: ParticleLayer, x: number, y: number, z: number, rotation: Quaternion, scale: number, u0: number, u1: number, v0: number, v1: number,
        alpha: number, r: number, g: number, b: number): void {
        this.layers[layer].add(x, y, z, rotation, scale, u0, u1, v0, v1, alpha, r, g, b);
    }
    finish(): void { this.layers.opaque.finish(); this.layers.translucent.finish(); }
}
