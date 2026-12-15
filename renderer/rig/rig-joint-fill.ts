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
    const faces = shapes.map(shape => {
        const points = boxCorners(shape, space);
        const edges = [1, 2, 4].map(i => points[i].clone().sub(points[0]));
        const areas = edges.map((_, i) => Math.abs(new Vector3().crossVectors(edges[(i + 1) % 3], edges[(i + 2) % 3]).y));
        const axis = areas.indexOf(Math.max(...areas)), bit = 1 << axis;
        const positive = (edges[axis].y > 0) === parent;
        const face = points.filter((_, i) => Boolean(i & bit) === positive);
        const bounds = new Box3().setFromPoints(face);
        return { face, bounds, at: bounds.getCenter(new Vector3()) };
    });
    let best: Vector3[] | undefined, distance = Infinity, level = 0;
    for (const { face, bounds, at } of faces) {
        const d = bounds.min.distanceToSquared(section.min) + bounds.max.distanceToSquared(section.max);
        if (d >= distance || Math.abs(at.y - center.y) > Math.max(size.x, size.z) / 2
            || center.x <= bounds.min.x || center.x >= bounds.max.x || center.z <= bounds.min.z || center.z >= bounds.max.z) continue;
        const ordered: Vector3[] = [];
        for (const p of face) ordered[Number(p.x > at.x) + 2 * Number(p.z > at.z)] = p;
        if ([0, 1, 2, 3].every(i => ordered[i])) { best = ordered; distance = d; level = at.y; }
    }
    if (!best) return best;
    // An arm built from displays side by side (a 2x2 grid of tiles, say) ends in all of their faces, not one: the face grows in its own
    // plane over the others ending about as far, within the section, so the fill spans the whole arm instead of one tile.
    const origin = best[0], a = best[1].clone().sub(origin), b = best[2].clone().sub(origin), normal = new Vector3().crossVectors(a, b);
    const da = new Vector3().crossVectors(b, normal), db = new Vector3().crossVectors(normal, a);
    da.divideScalar(a.dot(da)); db.divideScalar(b.dot(db));
    let [s0, s1, t0, t1] = [0, 1, 0, 1];
    for (const { face, bounds, at } of faces) {
        if (Math.abs(at.y - level) > Math.max(size.x, size.z) / 10 || bounds.max.x <= section.min.x || bounds.min.x >= section.max.x
            || bounds.max.z <= section.min.z || bounds.min.z >= section.max.z) continue;
        for (const p of face) {
            const q = new Vector3(Math.min(Math.max(p.x, section.min.x), section.max.x), p.y, Math.min(Math.max(p.z, section.min.z), section.max.z)).sub(origin);
            const s = q.dot(da), t = q.dot(db);
            s0 = Math.min(s0, s); s1 = Math.max(s1, s); t0 = Math.min(t0, t); t1 = Math.max(t1, t);
        }
    }
    const at = (s: number, t: number) => origin.clone().addScaledVector(a, s).addScaledVector(b, t);
    return [at(s0, t0), at(s1, t0), at(s0, t1), at(s1, t1)];
}

/** A tile's part of the kept range [from, to] of the section, at least a sliver wide: a tile where nothing opens lies flat at the open part's edge. */
function clip([from, to]: number[], min: number, max: number, start: number, size: number): number[] {
    const low = (min - start) / size, high = (max - start) / size, sliver = 1e-3 * (high - low);
    const a = Math.min(Math.max(from, low), high - sliver), b = Math.max(Math.min(to, high), low + sliver);
    return [Math.min(a, b - sliver), Math.max(b, a + sliver)];
}

/**
 * The child's end of the opening as one prism from the parent's face: every corner runs the same way, the way the corners that open
 * run (weighted by how far they open past the parent's face, `forward` being the parent's bone), as far along it as its own run
 * reaches. Layers cut from one prism keep their sides in its four planes, so no step shows from one layer to the next; whatever else
 * differs between the arms' faces (size, offset, the bend's pivot off their meeting plane) shows once, at the child's seam.
 */
export function jointPrismEnd(parent: Vector3[], child: Vector3[], forward: Vector3): Vector3[] {
    const runs = parent.map((p, i) => child[i].clone().sub(p)), opens = runs.map(run => run.dot(forward));
    // While the opening is small next to the face, the faces' offsets steer the runs more than the bend does: an even share along the bend
    // (halfway between the parent's bone and the child's face) holds the way there, fading out as a corner opens past a fifth of the face,
    // so the way turns smoothly as the bend starts. (The runs themselves as that share let a flush joint's closing corners cancel its
    // opening ones; the faces' slight offsets then tipped the way over and the prism fell short of the child's face.)
    const margin = 0.2 * Math.max(...parent.map(p => p.distanceTo(parent[0]))), even = (margin * Math.max(0, 1 - Math.max(...opens) / margin)) ** 2;
    // Both faces list their corners alike, so their normals turn together (past a right angle the child's faces back along the bone).
    const normal = (quad: Vector3[]) => quad[1].clone().sub(quad[0]).cross(quad[2].clone().sub(quad[0]));
    const mid = forward.clone().addScaledVector(normal(child).normalize(), Math.sign(normal(parent).dot(forward)) || 1).normalize();
    const reach = runs.reduce((sum, run) => sum + run.length(), 0);
    const way = runs.reduce((sum, run, i) => sum.addScaledVector(run, Math.max(0, opens[i]) ** 2), mid.multiplyScalar(even * reach)).normalize();
    return parent.map((p, i) => p.clone().addScaledVector(way, runs[i].dot(way)));
}

/**
 * Fits a modeled layer to its share [first, last] of the opening between the arms, which runs straight from each corner of the parent
 * arm's face to its corner at the child's end (`crossSection`: one prism, see jointPrismEnd). A layer cannot bend, so it is a prism
 * along the path of the corners that open most, so its outer edge runs exactly from one cut to the next, and its section is the least
 * that holds both cuts slid along that path (for a plain bend the cuts are its diagonals). Each layer so holds both of its cuts whole,
 * and the layers meet without a notch. Only the part of the section the bend opens is kept: where it closes the arms overlap and hide
 * it. `hinge` is the bend's axis (unit); along it and square to it the layer is `inset` (a fraction of the section's width) narrower
 * on each side, so where a neighbour or an arm overlaps it their side faces do not fight.
 * `tile` (a display of a layer built side by side, in the section's frame) fits only its own part of the section, so a layer bent across
 * a corner follows the uneven opening tile by tile; the result then maps the tile's box.
 */
export function fitJointLayer(section: Box3, first: number, last: number, crossSection: (t: number) => Vector3[], hinge: Vector3, inset: number, tile = section): Matrix4 | undefined {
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
    // Where nothing opens (the arms overlap all round) the layer lies flat over the whole section, hidden between the arms' faces, rather
    // than switching to another fill (that switch jumped by a fifth of the arm) or shrinking to a corner: the game interpolates scale
    // between ticks, so a piece closing to a corner left the joint open for the tick before.
    const closed = Math.max(...measures.flat()) <= 0;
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
    const keptA = closed ? [0, 1] : kept([[0, 1], [2, 3]]), keptC = closed ? [0, 1] : kept([[0, 2], [1, 3]]);
    const size = section.getSize(new Vector3()), [a0, a1] = clip(keptA, tile.min.x, tile.max.x, section.min.x, size.x);
    const [c0, c1] = clip(keptC, tile.min.z, tile.max.z, section.min.z, size.z);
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
    const corner = (cut: Vector3[]) => cut.reduce((sum, p, i) => sum.addScaledVector(p, weights[i] / total), new Vector3());
    const [start, end] = cuts.map(corner);
    // The caps lie halfway between the two cuts; where the share barely opens, the layer stays thin rather than turning inside out.
    const thickness = end.clone().sub(start);
    // A tile that barely opens leans less with it, and lies flat where nothing opens (there its cuts cross, which says nothing of a lean);
    // what is open across it stays whole (thinning that too left the first few degrees of a flush joint open).
    if (tile !== section) {
        const across = thickness.dot(facing);
        thickness.addScaledVector(facing, -across).multiplyScalar(Math.min(1, Math.max(0, most / margin))).addScaledVector(facing, across);
    }
    const open = Math.min(1, Math.max(0, thickness.dot(facing) / margin));
    const lift = 1e-6 - thickness.dot(facing);
    if (lift > 0) thickness.addScaledVector(facing, lift);
    const slope = Math.max(thickness.dot(facing), 0.3 * thickness.length());
    // The layer holds both cuts whole, so the runs between their corners stay filled.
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
    // Narrowed along the hinge and square to it about the middle of the whole layer's kept part, so its tiles keep meeting and no side
    // lies in the plane of a neighbour's (one prism holds them all).
    const whole = [crossSection(first), crossSection(last)].flatMap(quad => keptA.flatMap(a => keptC.map(c => point(quad, a, c))));
    for (const axis of [hinge, normal.clone().cross(hinge).normalize()]) {
        const spread = whole.map(p => p.dot(axis)), low = Math.min(...spread), width = Math.max(...spread) - low;
        // Relative, so a small model's piece is not set back far enough to show the faces behind it (a bright line along the open seam).
        const hair = inset * Math.max(size.x, size.z), narrow = width > 4 * hair ? 1 - 2 * hair / width : 1;
        origin.addScaledVector(axis, (narrow - 1) * (origin.dot(axis) - low - width / 2));
        for (const side of [across, along]) side.addScaledVector(axis, (narrow - 1) * side.dot(axis));
    }
    const scale = tile.getSize(new Vector3());
    return new Matrix4().makeBasis(across.divideScalar(scale.x), thickness.divideScalar(scale.y), along.divideScalar(scale.z)).setPosition(origin)
        .multiply(new Matrix4().makeTranslation(-tile.min.x, -tile.min.y, -tile.min.z));
}
