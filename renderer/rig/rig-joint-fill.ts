import { Box3, Matrix4, Vector3 } from 'three/webgpu';

/** A display's modeled root-space matrix and model box. */
export type RigJointDisplay = { matrix: Matrix4; box: Box3 };

export function boxCorners(shape: RigJointDisplay, space: Matrix4): Vector3[] {
    const matrix = space.clone().multiply(shape.matrix), { min, max } = shape.box;
    return Array.from({ length: 8 }, (_, i) => new Vector3(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).applyMatrix4(matrix));
}

/** The four corners of the rigid arm's end face, in the modeled section frame and in the same order on both arms. */
export function armContact(shapes: RigJointDisplay[], space: Matrix4, section: Box3, parent: boolean): Vector3[] | undefined {
    const center = section.getCenter(new Vector3()), size = section.getSize(new Vector3());
    let best: Vector3[] | undefined, distance = Infinity;
    for (const shape of shapes) {
        const points = boxCorners(shape, space);
        const edges = [1, 2, 4].map(i => points[i].clone().sub(points[0]));
        const areas = edges.map((_, i) => Math.abs(new Vector3().crossVectors(edges[(i + 1) % 3], edges[(i + 2) % 3]).y));
        const axis = areas.indexOf(Math.max(...areas)), bit = 1 << axis;
        const positive = (edges[axis].y > 0) === parent;
        const face = points.filter((_, i) => Boolean(i & bit) === positive);
        const bounds = new Box3().setFromPoints(face), at = bounds.getCenter(new Vector3());
        const d = bounds.min.distanceToSquared(section.min) + bounds.max.distanceToSquared(section.max);
        if (d >= distance || Math.abs(at.y - center.y) > Math.max(size.x, size.z) / 2
            || center.x <= bounds.min.x || center.x >= bounds.max.x || center.z <= bounds.min.z || center.z >= bounds.max.z) continue;
        const ordered: Vector3[] = [];
        for (const p of face) ordered[Number(p.x > at.x) + 2 * Number(p.z > at.z)] = p;
        if ([0, 1, 2, 3].every(i => ordered[i])) { best = ordered; distance = d; }
    }
    return best;
}

/** A tile's part of the kept range [from, to] of the section, at least a sliver wide: a tile where nothing opens lies flat at the open part's edge. */
function clip([from, to]: number[], min: number, max: number, start: number, size: number): number[] {
    const low = (min - start) / size, high = (max - start) / size, sliver = 1e-3 * (high - low);
    const a = Math.min(Math.max(from, low), high - sliver), b = Math.max(Math.min(to, high), low + sliver);
    return [Math.min(a, b - sliver), Math.max(b, a + sliver)];
}

/**
 * Fits a modeled layer to its share [first, last] of the opening between the arms, which runs straight from each corner of the parent
 * arm's face to the same corner of the child's (`crossSection`). A layer cannot bend, so it is a prism along the path of the corners that open most, so its outer edge runs exactly from one cut to
 * the next, and its section is the least that holds both cuts slid along that path (for a plain bend the cuts are its diagonals).
 * Each layer so holds both of its cuts whole, and the layers meet without a notch even across a twisted bend. Only the
 * part of the section the bend opens is kept: where it closes the arms overlap and hide it. `hinge` is the bend's axis (unit); across
 * it the layer is `inset` narrower on each side, so where a neighbour or an arm overlaps it their side faces do not fight.
 * `tile` (a display of a layer built side by side, in the section's frame) fits only its own part of the section, so a layer bent across
 * a corner follows the uneven opening tile by tile; the result then maps the tile's box. `twist` is the layer's share of the twist about
 * the bone (radians, its last cut against its first).
 */
export function fitJointLayer(section: Box3, first: number, last: number, crossSection: (t: number) => Vector3[], hinge: Vector3, inset: number, tile = section, twist = 0): Matrix4 | undefined {
    const normalOf = (quad: Vector3[]) => quad[2].clone().sub(quad[0]).add(quad[3]).sub(quad[1]).cross(quad[1].clone().sub(quad[0]).add(quad[3]).sub(quad[2])).normalize();
    const ends = [crossSection(0), crossSection(1)], normal = normalOf(crossSection(0.5));
    // The part of the section that shows: where the bend pulls the arms' faces apart, or where each arm's corner sticks out clearly beside
    // the other arm. Each measure varies linearly between corners (corner i at a = i & 1, c = i >> 1); their open ranges are joined.
    const margin = 0.03 * ends[0][0].distanceTo(ends[0][3]), faces = ends.map(cap => {
        const u = cap[1].clone().sub(cap[0]), v = cap[2].clone().sub(cap[0]), n = v.clone().cross(u).normalize();
        return { n, u: n.clone().cross(v).normalize(), v: u.cross(n).normalize() };
    });
    const travels = ends[0].map((p, i) => ends[1][i].clone().sub(p));
    const measures = [normal, faces[0].n, faces[1].n].map(axis => travels.map(travel => travel.dot(axis)));
    measures.push(travels.map((travel, i) => Math.min(...faces.map((face, end) =>
        Math.max((end ? -1 : 1) * (i & 1 ? 1 : -1) * travel.dot(face.u), (end ? -1 : 1) * (i & 2 ? 1 : -1) * travel.dot(face.v)))) - margin));
    if (measures.every(gaps => gaps.every(gap => gap <= 0))) return undefined;
    // Along a pair of edges (from corner i to j) each measure is open from an end it opens at to where it closes. The kept range runs
    // over all of them; an end that barely opens (by less than the margin) is let go gradually, so the range moves smoothly with the bend.
    const ease = (gap: number) => Math.min(1, Math.max(0, gap / margin));
    const kept = (edges: number[][]) => {
        const reach: number[] = [], back: number[] = [];
        let first = -Infinity, last = -Infinity;
        for (const gaps of measures) for (const [i, j] of edges) {
            first = Math.max(first, gaps[i]); last = Math.max(last, gaps[j]);
            if (gaps[i] >= 0) reach.push(gaps[j] >= 0 ? 1 : gaps[i] / (gaps[i] - gaps[j]));
            if (gaps[j] >= 0) back.push(gaps[i] >= 0 ? 0 : gaps[i] / (gaps[i] - gaps[j]));
        }
        const far = Math.max(...reach), near = Math.min(...back);
        return [back.length ? near * (1 - ease(first)) : 0, reach.length ? far + (1 - far) * ease(last) : 1];
    };
    const range = (values: number[]) => [Math.min(...values), Math.max(...values)];
    // A tile keeps to its own part of the kept range.
    const size = section.getSize(new Vector3()), [a0, a1] = clip(kept([[0, 1], [2, 3]]), tile.min.x, tile.max.x, section.min.x, size.x);
    const [c0, c1] = clip(kept([[0, 2], [1, 3]]), tile.min.z, tile.max.z, section.min.z, size.z);
    const point = (quad: Vector3[], a: number, c: number) => quad[0].clone().lerp(quad[1], a).lerp(quad[2].clone().lerp(quad[3], a), c);
    const trim = (quad: Vector3[]) => [point(quad, a0, c0), point(quad, a1, c0), point(quad, a0, c1), point(quad, a1, c1)];
    const [from, to] = ends.map(trim);
    const opens = from.map((p, i) => to[i].clone().sub(p).dot(normal));
    if (tile === section && opens.every(open => open <= 0)) return undefined;
    // The caps lean on the corners that open most; a tile where nothing opens leans on the corner nearest to opening (and lies flat at
    // the open part's edge), so the caps move smoothly as that corner starts to open.
    const most = Math.max(...opens), floor = Math.min(0, most) - 0.1 * margin * Math.max(0, 1 - most / margin);
    const weights = opens.map(open => Math.max(0, open - floor) ** 2), total = weights.reduce((sum, weight) => sum + weight, 0);
    const cuts = [trim(crossSection(first)), trim(crossSection(last))];
    const facing = normalOf(cuts[0]).add(normalOf(cuts[1])).normalize();
    // The layer's share of the twist turns its last cut against its first about the bone (`turned` turns cut `i` by `amount` of that
    // about the middle of the whole layer's cut, so tiles turn about the bone too). The layer's path follows the bend alone, as if both
    // cuts were turned halfway, so it does not shear round with one corner.
    const middles = [first, last].map(t => crossSection(t).reduce((sum, p) => sum.add(p), new Vector3()).multiplyScalar(0.25));
    const turned = (i: number, amount: number) => cuts[i].map(p => p.clone().sub(middles[i]).applyAxisAngle(facing, twist * amount).add(middles[i]));
    const corner = (cut: Vector3[]) => cut.reduce((sum, p, i) => sum.addScaledVector(p, weights[i] / total), new Vector3());
    const [start, end] = cuts.map(corner);
    // The caps lie halfway between the two cuts; where the share barely opens, the layer stays thin rather than turning inside out.
    const thickness = end.clone().sub(start);
    // A tile that barely opens thins out with it, and lies flat where nothing opens (there its cuts cross, which says nothing of a thickness).
    if (tile !== section) thickness.multiplyScalar(Math.min(1, Math.max(0, most / margin)));
    const open = Math.min(1, Math.max(0, thickness.dot(facing) / margin));
    // Turning about the bone keeps each point's height along it, so `open` is the same either way; a layer that opens takes the path
    // of the turned cuts.
    if (twist) {
        start.lerp(corner(turned(0, 0.5)), open); end.lerp(corner(turned(1, -0.5)), open);
        thickness.copy(end).sub(start);
        if (tile !== section) thickness.multiplyScalar(Math.min(1, Math.max(0, most / margin)));
    }
    const lift = 1e-6 - thickness.dot(facing);
    if (lift > 0) thickness.addScaledVector(facing, lift);
    const slope = Math.max(thickness.dot(facing), 0.3 * thickness.length());
    // The layer holds both cuts whole, so the runs between their corners stay filled; one that barely opens lies flat on the first cut
    // instead of spreading over a twist that shows nothing.
    cuts[1] = turned(1, open - 1);
    const slid = cuts.flatMap((cut, i) => cut.map(p => { const offset = p.clone().sub(i ? end : start); return offset.addScaledVector(thickness, -offset.dot(facing) / slope); }));
    const edge = (a: number, b: number, c: number, d: number) => [0, 4].reduce((sum, i) => sum.add(slid[i + b]).sub(slid[i + a]).add(slid[i + d]).sub(slid[i + c]), new Vector3()).multiplyScalar(0.25);
    const across = edge(0, 1, 2, 3), along = edge(0, 2, 1, 3), basis = new Matrix4().makeBasis(across, facing, along);
    if (Math.abs(basis.determinant()) < 1e-18) return undefined;
    const inverse = basis.invert(), local = slid.map(p => p.clone().applyMatrix4(inverse));
    const [u0, u1] = range(local.map(p => p.x)), [v0, v1] = range(local.map(p => p.z));
    const origin = start.clone().addScaledVector(across, u0).addScaledVector(along, v0);
    across.multiplyScalar(u1 - u0); along.multiplyScalar(v1 - v0);
    // The caps are square to `facing` while the cuts tilt against them: the layer reaches past its caps to hold both cuts whole, so
    // neighbours leave no wedge between them (a layer that barely opens lets this go and stays thin).
    const [w0, w1] = range([0, 1, ...cuts.flatMap((cut, i) => cut.map(p => i + p.clone().sub(i ? end : start).dot(facing) / slope))]);
    origin.addScaledVector(thickness, w0 * open);
    thickness.multiplyScalar(1 + (w1 - 1 - w0) * open);
    // Narrowed across the hinge about the middle of the whole layer, so its tiles keep meeting.
    const spread = [crossSection(first), crossSection(last)].flat().map(p => p.dot(hinge)), low = Math.min(...spread), width = Math.max(...spread) - low;
    const narrow = width > 4 * inset ? 1 - 2 * inset / width : 1;
    origin.addScaledVector(hinge, (narrow - 1) * (origin.dot(hinge) - low - width / 2));
    for (const side of [across, along]) side.addScaledVector(hinge, (narrow - 1) * side.dot(hinge));
    const scale = tile.getSize(new Vector3());
    return new Matrix4().makeBasis(across.divideScalar(scale.x), thickness.divideScalar(scale.y), along.divideScalar(scale.z)).setPosition(origin)
        .multiply(new Matrix4().makeTranslation(-tile.min.x, -tile.min.y, -tile.min.z));
}
