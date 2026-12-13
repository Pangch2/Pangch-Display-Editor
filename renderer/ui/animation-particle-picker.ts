import { loadParticleResources, particleRegistrations, particleTypeNames } from '../particle/particle-engine';
import { openSearchPicker } from './common/search-picker';

let iconUrls: Promise<Map<string, string>> | undefined;
/** Each type's first sprite cut from the particles atlas, as an image URL. */
function loadIcons(): Promise<Map<string, string>> {
    return iconUrls ??= loadParticleResources().then(({ texture, icons }) => {
        const atlas = texture.image as HTMLCanvasElement, canvas = document.createElement('canvas'), context = canvas.getContext('2d')!;
        return new Map([...icons].map(([name, sprite]) => {
            const x = sprite.u0 * atlas.width, y = sprite.v0 * atlas.height;
            canvas.width = (sprite.u1 - sprite.u0) * atlas.width; canvas.height = (sprite.v1 - sprite.v0) * atlas.height;
            context.drawImage(atlas, x, y, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
            return [name, canvas.toDataURL()];
        }));
    }).catch(error => { iconUrls = undefined; throw error; });
}

/** The searchable list of every particle type, with its sprite; `select` gets the picked type name. */
export function openParticlePicker(current: string, select: (type: string) => void): void {
    const icons = loadIcons().catch(error => { console.error('Particle icons unavailable:', error); return new Map<string, string>(); });
    openSearchPicker({ title: '파티클', placeholder: '검색 (예: flame, dust)', current, layout: 'icons', select,
        items: icons.then(urls => [...particleTypeNames].sort().map(name => ({ name, icon: urls.get(name), muted: !particleRegistrations[name],
            title: particleRegistrations[name] ? name : `${name} · 미리보기 미지원 (내보내기에는 포함)` }))) });
}
