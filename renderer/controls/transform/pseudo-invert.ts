import { Matrix3, Matrix4, Vector3 } from 'three/webgpu';

/**
 * In-place invert(); a flattened affine matrix (determinant 0) gets its pseudo-inverse instead of three.js's
 * all-zero matrix, so world points map back to finite local ones (the collapsed axis reads 0) rather than NaN.
 */
export function pseudoInvert(matrix: Matrix4): Matrix4 {
    if (matrix.determinant() !== 0) return matrix.invert();
    const transpose = new Matrix3().setFromMatrix4(matrix).transpose();
    const gram = transpose.clone().multiply(new Matrix3().setFromMatrix4(matrix));
    const g = gram.elements;
    const trace = g[0] + g[4] + g[8];
    // Sum of AᵀA's 2×2 principal minors: positive while two axes survive (a plane), ~0 for a line or a point.
    const minors = g[0] * g[4] - g[1] * g[3] + g[0] * g[8] - g[2] * g[6] + g[4] * g[8] - g[5] * g[7];
    // Exact limit of (AᵀA + εI)⁻¹Aᵀ as ε → 0: (trace·I − AᵀA)Aᵀ / minors on a plane, Aᵀ / trace on a line, 0 at a point.
    let inverse: Matrix3;
    if (minors > 1e-12 * trace * trace) {
        gram.multiplyScalar(-1);
        g[0] += trace;
        g[4] += trace;
        g[8] += trace;
        inverse = gram.multiply(transpose).multiplyScalar(1 / minors);
    } else inverse = transpose.multiplyScalar(trace ? 1 / trace : 0);
    const e = matrix.elements;
    const [x, y, z] = [e[12], e[13], e[14]];
    matrix.setFromMatrix3(inverse);
    return matrix.setPosition(-(e[0] * x + e[4] * y + e[8] * z), -(e[1] * x + e[5] * y + e[9] * z), -(e[2] * x + e[6] * y + e[10] * z));
}

const largestCross = ([a, b, c]: Vector3[]): Vector3 =>
    [a.clone().cross(b), b.clone().cross(c), c.clone().cross(a)].reduce((p, q) => (q.lengthSq() > p.lengthSq() ? q : p)).normalize();

/**
 * In place: a matrix flattened onto a plane gets `thickness` (world units) along the plane's normal, so it can be
 * inverted, e.g. by three.js's raycast, which otherwise turns the ray into NaN and misses. Others are left unchanged.
 */
export function thickenFlatMatrix(matrix: Matrix4, thickness = 1e-6): Matrix4 {
    if (matrix.determinant() !== 0) return matrix;
    const e = matrix.elements;
    // A + thickness · normal · axisᵀ, with the plane's normal (world) and the collapsed local axis (A · axis = 0).
    const normal = largestCross([0, 4, 8].map(i => new Vector3(e[i], e[i + 1], e[i + 2])));
    const axis = largestCross([0, 1, 2].map(i => new Vector3(e[i], e[i + 4], e[i + 8])));
    for (let column = 0; column < 3; column++) for (let row = 0; row < 3; row++) {
        e[column * 4 + row] += thickness * normal.getComponent(row) * axis.getComponent(column);
    }
    return matrix;
}
