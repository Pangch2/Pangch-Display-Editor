import { loadedObjectGroup as root } from '../load-project/display/display-instancing';
import { animationData, animationSession } from '../animation/animation-state';
import { ticksPerSecond, type AnimationParticle } from '../animation/animation-data';
import { validateAnimationParticle } from '../animation/animation-particles';
import { particleArgumentTemplate, particleColorSnbt, particleOptionFields, particleOptionValue, parseParticleArgument, particleRegistrations, particleTypeNames,
    setParticleOption, type OptionField } from '../particle/particle-engine';
import { stringifySnbt } from '../export/snbt';
import { openParticlePicker } from './animation-particle-picker';
import { partSelectTitle, renderEventKeyRow, syncPartSelect } from './animation-event-row';

type Edit = (action: () => void) => void;
const particleType = (argument: string) => /^\s*(?:minecraft:)?([a-z0-9_]+)/.exec(argument)?.[1] ?? '';
const optionLabels: Record<string, string> = { color: '색', from_color: '시작 색', to_color: '끝 색', scale: '크기', power: '세기', roll: '회전', delay: '지연(틱)',
    target: '목표', duration: '지속(틱)', water_blocks: '물 블록 수', burst_impulse_base: '분출 세기', destination: '목적지', arrival_in_ticks: '도착(틱)',
    block_state: '블록', item: '아이템' };
const numberAttributes: Partial<Record<OptionField, string>> = { scale: 'min="0.01" max="4" step="0.01"', float: 'step="any"', int: 'step="1"', positive: 'min="1" step="1"' };
/** Inputs for one option of the selected type; `data-option` names the codec key. */
function optionInputs(key: string, kind: OptionField): string {
    const label = optionLabels[key] ?? key, attributes = `class="pde-input" data-option="${key}" title="${key}"`;
    if (kind === 'rgb' || kind === 'argb') return `<label>${label} <input type="color" ${attributes} aria-label="파티클 ${label}"></label>`
        + (kind === 'argb' ? `<label>${label} 불투명도 <input type="number" min="0" max="1" step="0.01" data-alpha ${attributes} aria-label="파티클 ${label} 불투명도"></label>` : '');
    if (kind === 'vec3') return ['X', 'Y', 'Z'].map((axis, index) =>
        `<label>${label} ${axis} <input type="number" step="any" data-axis="${index}" ${attributes} aria-label="파티클 ${label} ${axis}"></label>`).join('');
    if (kind === 'any') return `<label>${label} <input spellcheck="false" maxlength="1024" ${attributes} aria-label="파티클 ${label}"></label>`;
    return `<label>${label} <input type="number" ${numberAttributes[kind]} ${attributes} aria-label="파티클 ${label}"></label>`;
}
const decimal = (value: number) => Number.isInteger(value) ? value.toFixed(1) : String(value);
const hex = (color: number) => `#${(color & 0xffffff).toString(16).padStart(6, '0')}`;
const vectorInputs = (field: 'pos' | 'delta', label: string) => ['X', 'Y', 'Z'].map((axis, index) =>
    `<label>${label} ${axis} <input class="pde-input" data-particle="${field}" data-axis="${index}" type="number" step="any" aria-label="파티클 ${label} ${axis}"></label>`).join('');

/** The 파티클 timeline row and its inspector section; a selected particle key is edited there. parts: [id, name] of the parts a key can follow; a new key goes on selectedPart. */
export function initAnimationParticleEditor(inspector: HTMLElement, edit: Edit, seek: (tick: number) => void, parts: () => [string, string][],
    selectedPart: () => [string, string] | undefined) {
    let selected: number | undefined;
    const section = document.createElement('div');
    section.className = 'animation-inspector-section animation-particle-tools';
    section.dataset.tab = 'particles';
    section.setAttribute('role', 'group'); section.setAttribute('aria-label', '파티클');
    section.innerHTML = `<strong>파티클</strong>
        <button id="animation-particle-add" type="button" title="현재 틱에 /particle 명령을 실행하는 키를 추가합니다. 선택한 오브젝트가 있으면 거기에 붙이고, 선택한 파티클 키가 있으면 그 설정을 복사합니다.">파티클 키 추가</button>
        <div class="animation-key-values animation-particle-values" hidden><span>선택 파티클 키</span>
            <label>틱 <input class="pde-input" data-particle="tick" type="number" min="0" step="1" aria-label="파티클 틱"></label>
            <label>지속(틱) <input class="pde-input" data-particle="duration" type="number" min="0" max="100000" step="1" aria-label="파티클 지속 틱"
                title="이 틱 수 동안 매 게임 틱마다 파티클을 다시 뿌립니다. 타임라인 막대의 오른쪽 끝을 끌어도 바뀝니다."></label>
            <label>파티클 <input class="pde-input" data-particle="particle" list="animation-particle-types" spellcheck="false" maxlength="2048"
                aria-label="파티클 이름과 옵션" title="/particle 명령의 파티클 인자. 예: flame, dust{color:[1,0,0],scale:1}"></label>
            <button type="button" data-particle-pick title="마인크래프트 파티클 목록에서 검색해 고릅니다.">파티클 목록에서 선택…</button>
            <div class="animation-particle-options" role="group" aria-label="파티클 옵션"></div>
            <label>붙일 파츠 <select data-particle-attach aria-label="파티클을 붙일 파츠" title="${partSelectTitle}"></select></label>
            ${vectorInputs('pos', '위치')}${vectorInputs('delta', '범위')}
            <label title="범위 X Y Z를 월드 축 대신 붙인 파츠의 회전을 따라 적용합니다(크기 제외). 파츠가 비스듬하면 데이터팩에는 파티클마다 명령이 하나씩(틱당 최대 256개) 들어갑니다."><input type="checkbox" data-particle-local>범위 로컬 좌표</label>
            <label>속도 <input class="pde-input" data-particle="speed" type="number" min="0" step="any" aria-label="파티클 속도"></label>
            <label>개수 <input class="pde-input" data-particle="count" type="number" min="0" step="1" aria-label="파티클 개수" title="0이면 범위 × 속도 방향으로 1개를 쏩니다."></label>
            <small class="animation-particle-note"></small>
            <button type="button" data-particle-delete>파티클 키 삭제</button>
        </div>
        <datalist id="animation-particle-types">${particleTypeNames.map(name => `<option value="${name}"></option>`).join('')}</datalist>`;
    inspector.append(section);
    const values = section.querySelector<HTMLElement>('.animation-particle-values')!;
    const note = section.querySelector<HTMLElement>('.animation-particle-note')!;
    const optionsBox = section.querySelector<HTMLElement>('.animation-particle-options')!;
    const attach = section.querySelector<HTMLSelectElement>('[data-particle-attach]')!;
    const local = section.querySelector<HTMLInputElement>('[data-particle-local]')!;
    const addButton = section.querySelector<HTMLButtonElement>('#animation-particle-add')!;
    const particles = () => animationData(root)?.particles ?? [];
    const current = () => selected === undefined ? undefined : particles()[selected];
    // Sorted by tick so the timeline and the pack list them in order; the edited key stays selected.
    const commit = (particle: AnimationParticle) => {
        validateAnimationParticle(particle);
        const clip = animationData(root)!;
        clip.particles!.sort((a, b) => a.tick - b.tick);
        selected = clip.particles!.indexOf(particle);
    };
    const add = (tick: number) => edit(() => {
        const clip = animationData(root)!, source = current(), target = selectedPart()?.[0];
        const particle: AnimationParticle = source ? { ...structuredClone(source), tick }
            : { tick, particle: 'flame', pos: [0, 0, 0], delta: [0, 0, 0], speed: 0, count: 1 };
        if (target) particle.attach = target;
        (clip.particles ??= []).push(particle);
        commit(particle);
    });
    const remove = () => edit(() => {
        const clip = animationData(root)!;
        if (selected === undefined || !clip.particles?.[selected]) return;
        clip.particles.splice(selected, 1);
        if (!clip.particles.length) delete clip.particles;
        selected = undefined;
    });
    addButton.onclick = () => add(animationSession(root).tick);
    section.querySelector<HTMLButtonElement>('[data-particle-delete]')!.onclick = remove;
    section.querySelector<HTMLButtonElement>('[data-particle-pick]')!.onclick = () => {
        const index = selected, type = particleType(current()?.particle ?? '');
        // Picking the type already set keeps its options; another type starts from its required defaults.
        openParticlePicker(type, picked => edit(() => {
            const particle = index === undefined ? undefined : particles()[index];
            if (!particle || picked === particleType(particle.particle)) return;
            particle.particle = particleArgumentTemplate(picked);
            commit(particle);
        }));
    };
    attach.onchange = () => edit(() => {
        const particle = current();
        if (!particle) return;
        if (attach.value) particle.attach = attach.value; else delete particle.attach;
        commit(particle);
    });
    local.onchange = () => edit(() => {
        const particle = current();
        if (!particle) return;
        if (local.checked) particle.localDelta = true; else delete particle.localDelta;
        commit(particle);
    });
    for (const input of section.querySelectorAll<HTMLInputElement>('[data-particle]')) {
        input.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); input.blur(); } };
        input.onchange = () => edit(() => {
            const particle = current();
            if (!particle) return;
            const field = input.dataset.particle as keyof AnimationParticle, text = input.value.trim();
            if (field === 'particle') particle.particle = text;
            else if (text === '' || !Number.isFinite(Number(text))) throw new Error('숫자를 입력해 주세요.');
            else if (field === 'pos' || field === 'delta') particle[field][Number(input.dataset.axis)] = Number(text);
            else (particle as Record<string, unknown>)[field] = Number(text);
            commit(particle);
        });
    }

    // One change writes that option back into the particle argument; the other options keep what was written.
    optionsBox.onchange = event => {
        const input = event.target as HTMLInputElement, key = input.dataset.option;
        if (!key) return;
        edit(() => {
            const particle = current();
            if (!particle) return;
            const kind = particleOptionFields(particleType(particle.particle)).find(field => field.key === key)!.kind;
            const inputs = [...optionsBox.querySelectorAll<HTMLInputElement>(`[data-option="${key}"]`)];
            const number = (element: HTMLInputElement) => {
                const value = Number(element.value.trim());
                if (element.value.trim() === '' || !Number.isFinite(value)) throw new Error('숫자를 입력해 주세요.');
                return value;
            };
            let value: string;
            if (kind === 'rgb' || kind === 'argb') {
                const rgb = Number.parseInt(inputs.find(element => element.type === 'color')!.value.slice(1), 16);
                const alphaInput = inputs.find(element => element.dataset.alpha !== undefined);
                const alpha = alphaInput ? Math.round(Math.min(1, Math.max(0, number(alphaInput))) * 255) : 255;
                value = particleColorSnbt((alpha << 24 | rgb) >>> 0, kind === 'argb');
            } else if (kind === 'vec3') value = `[${inputs.map(element => decimal(number(element))).join(',')}]`;
            else if (kind === 'any') {
                const text = input.value.trim();
                // A plain id like minecraft:stone is written as a string; {…} or […] is written as SNBT.
                value = /^[{["']/.test(text) ? text : JSON.stringify(text);
            } else value = kind === 'int' || kind === 'positive' ? String(number(input)) : decimal(number(input));
            particle.particle = setParticleOption(particle.particle, key, value);
            commit(particle);
        });
    };
    optionsBox.onkeydown = event => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) { event.preventDefault(); event.target.blur(); }
    };
    function syncOptions(argument: string): void {
        const type = particleType(argument), fields = particleOptionFields(type);
        if (optionsBox.dataset.type !== type) {
            optionsBox.dataset.type = type;
            optionsBox.innerHTML = fields.map(field => optionInputs(field.key, field.kind)).join('');
        }
        optionsBox.hidden = !fields.length;
        let parsed: Record<string, unknown>;
        try { parsed = parseParticleArgument(argument) as Record<string, unknown>; } catch { return; }
        for (const input of optionsBox.querySelectorAll<HTMLInputElement>('[data-option]')) {
            if (document.activeElement === input) continue;
            const key = input.dataset.option!, kind = fields.find(field => field.key === key)!.kind;
            const value = parsed[key.replace(/_(\w)/g, (_, letter: string) => letter.toUpperCase())];
            if (kind === 'any') {
                const raw = particleOptionValue(argument, key);
                input.value = raw === undefined ? '' : typeof raw === 'string' ? raw : stringifySnbt(raw);
            } else if (kind === 'rgb' || kind === 'argb') {
                const color = typeof value === 'number' ? value : 0xffffffff;
                input.value = input.dataset.alpha === undefined ? hex(color) : String(Math.round((color >>> 24) / 255 * 100) / 100);
            } else if (kind === 'vec3') input.value = String((value as number[] | undefined)?.[Number(input.dataset.axis)] ?? 0);
            else input.value = value === undefined ? '' : String(value);
        }
    }

    function sync(): void {
        if (selected !== undefined && !particles()[selected]) selected = undefined;
        const target = selectedPart();
        addButton.textContent = target ? `파티클 키 추가 → ${target[1]}` : '파티클 키 추가';
        const particle = current();
        values.hidden = !particle;
        if (!particle) return;
        for (const input of section.querySelectorAll<HTMLInputElement>('[data-particle]')) {
            if (document.activeElement === input) continue;
            const field = input.dataset.particle as keyof AnimationParticle, value = particle[field];
            input.value = String(Array.isArray(value) ? value[Number(input.dataset.axis)] : value ?? 0);
        }
        syncOptions(particle.particle);
        syncPartSelect(attach, parts(), particle.attach);
        // The root's axes are the world's, so the option only matters on a part.
        local.disabled = !particle.attach;
        local.checked = !!particle.attach && !!particle.localDelta;
        note.textContent = particleRegistrations[particleType(particle.particle)] ? particle.attach ? `${particle.localDelta ? '위치와 범위는' : '위치는'} 붙인 파츠의 로컬 좌표입니다.` : '위치는 모델 루트 기준(~x ~y ~z)입니다.' : '이 파티클은 미리보기를 지원하지 않습니다. 내보내기에는 포함됩니다.';
    }

    // One row per key, in tick order; the attached part's name follows the particle's.
    const renderRow = (index: number, pixelsPerTick: number) => {
        const particle = particles()[index], part = particle.attach && parts().find(([id]) => id === particle.attach)?.[1];
        return renderEventKeyRow({ label: `${particleType(particle.particle)}${part ? ` · ${part}` : ''}`, detail: particle.particle, noun: '파티클',
            tick: particle.tick, end: particle.tick + (particle.duration ?? 0), selected: index === selected, pixelsPerTick, rate: animationData(root)?.tickRate ?? ticksPerSecond,
            select: () => { selected = index; seek(particle.tick); }, add, remove: () => { selected = index; remove(); },
            change: (tick, end) => edit(() => {
                if (!particles().includes(particle)) return;
                particle.tick = tick; particle.duration = end! - tick;
                commit(particle);
            }) });
    };

    return { sync, renderRow, remove, count: () => particles().length };
}
