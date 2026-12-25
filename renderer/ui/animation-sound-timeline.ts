import { loadedObjectGroup as root } from '../load-project/display/display-instancing';
import { animationData, animationEventPlacementAt, animationSession } from '../animation/animation-state';
import { checkAnimationSound, soundSources, ticksPerSecond, type AnimationSound, type SoundSourceName } from '../animation/animation-data';
import { loadSoundEvents, playSoundCommand, preloadSoundEvent, soundEventFiles, soundListenerPosition, type SoundEvents } from '../sound/sound-engine';
import { openSearchPicker } from './common/search-picker';
import { preloadAnimationSounds } from '../animation/animation-sounds';
import { partSelectTitle, renderEventKeyRow, syncPartSelect } from './animation-event-row';

type Edit = (action: () => void) => void;
const sourceLabels: Record<SoundSourceName, string> = { master: '주 음량', music: '음악', record: '주크박스/소리 블록', weather: '날씨', block: '블록',
    hostile: '적대적 생물', neutral: '우호적 생물', player: '플레이어', ambient: '주변 환경', voice: '음성/말', ui: 'UI' };
const soundName = (id: string) => id.replace(/^minecraft:/, '');
const report = (error: unknown) => console.error('Sound preview failed:', error);

/** The 사운드 timeline row and its inspector section; a selected /playsound key is edited there. parts: [id, name] of the parts a key can follow; a new key goes on selectedPart. */
export function initAnimationSoundEditor(inspector: HTMLElement, edit: Edit, seek: (tick: number) => void, parts: () => [string, string][],
    selectedPart: () => [string, string] | undefined) {
    let selected: number | undefined, events: SoundEvents | undefined, loading = false;
    const section = document.createElement('div');
    section.className = 'animation-inspector-section animation-sound-tools';
    section.dataset.tab = 'sounds';
    section.setAttribute('role', 'group'); section.setAttribute('aria-label', '사운드');
    section.innerHTML = `<strong>사운드</strong>
        <button id="animation-sound-add" type="button" title="현재 틱에 /playsound 명령을 실행하는 키를 추가합니다. 선택한 오브젝트가 있으면 거기에 붙이고, 선택한 사운드 키가 있으면 그 설정을 복사합니다.">사운드 키 추가</button>
        <div class="animation-key-values animation-sound-values" hidden><span>선택 사운드 키</span>
            <label>틱 <input class="pde-input" data-sound="tick" type="number" min="0" step="1" aria-label="사운드 틱"></label>
            <label>사운드 <input class="pde-input" data-sound="sound" spellcheck="false" maxlength="256" aria-label="사운드 ID"
                title="/playsound의 사운드 이벤트 ID. 예: entity.zombie.ambient"></label>
            <button type="button" data-sound-pick title="마인크래프트 사운드 목록에서 검색해 고릅니다.">사운드 목록에서 선택…</button>
            <label>카테고리 <select data-sound="source" aria-label="사운드 카테고리">${soundSources.map(source => `<option value="${source}">${source} (${sourceLabels[source]})</option>`).join('')}</select></label>
            ${['X', 'Y', 'Z'].map((axis, index) => `<label>위치 ${axis} <input class="pde-input" data-sound="pos" data-axis="${index}" type="number" step="any" aria-label="사운드 위치 ${axis}"></label>`).join('')}
            <label>붙일 파츠 <select data-sound-attach aria-label="사운드를 붙일 파츠" title="${partSelectTitle}"></select></label>
            <label>볼륨 <input class="pde-input" data-sound="volume" type="number" min="0" step="0.1" aria-label="사운드 볼륨" title="1보다 크면 소리는 커지지 않고 들리는 거리가 16 × 볼륨 블록으로 늘어납니다."></label>
            <label>피치 <input class="pde-input" data-sound="pitch" type="number" min="0" max="2" step="0.05" aria-label="사운드 피치" title="재생 속도. 사운드 자체의 피치와 곱한 뒤 0.5 ~ 2로 제한됩니다."></label>
            <label>최소 볼륨 <input class="pde-input" data-sound="minVolume" type="number" min="0" max="1" step="0.05" aria-label="사운드 최소 볼륨" title="들리는 거리 밖의 플레이어가 2블록 앞에서 듣는 볼륨. 0이면 들리지 않습니다."></label>
            <small class="animation-sound-note"></small>
            <button type="button" data-sound-play title="현재 카메라 위치에서 이 키의 /playsound를 실행한 것처럼 들려줍니다.">미리 듣기</button>
            <button type="button" data-sound-delete>사운드 키 삭제</button>
        </div>`;
    inspector.append(section);
    const values = section.querySelector<HTMLElement>('.animation-sound-values')!;
    const note = section.querySelector<HTMLElement>('.animation-sound-note')!;
    const attach = section.querySelector<HTMLSelectElement>('[data-sound-attach]')!;
    const addButton = section.querySelector<HTMLButtonElement>('#animation-sound-add')!;
    const sounds = () => animationData(root)?.sounds ?? [];
    const current = () => selected === undefined ? undefined : sounds()[selected];
    // Sorted by tick so the timeline and the pack list them in order; the edited key stays selected.
    const commit = (sound: AnimationSound) => {
        checkAnimationSound(sound);
        const clip = animationData(root)!;
        clip.sounds!.sort((a, b) => a.tick - b.tick);
        selected = clip.sounds!.indexOf(sound);
        void preloadSoundEvent(sound.sound).catch(() => undefined);
    };
    const add = (tick: number) => edit(() => {
        const clip = animationData(root)!, source = current(), target = selectedPart()?.[0];
        const sound: AnimationSound = source ? { ...structuredClone(source), tick }
            : { tick, sound: 'entity.experience_orb.pickup', source: 'master', pos: [0, 0, 0], volume: 1, pitch: 1, minVolume: 0 };
        if (target) sound.attach = target;
        (clip.sounds ??= []).push(sound);
        commit(sound);
    });
    const remove = () => edit(() => {
        const clip = animationData(root)!;
        if (selected === undefined || !clip.sounds?.[selected]) return;
        clip.sounds.splice(selected, 1);
        if (!clip.sounds.length) delete clip.sounds;
        selected = undefined;
    });
    const play = (sound: Pick<AnimationSound, 'sound' | 'source' | 'volume' | 'pitch' | 'minVolume'>, position: [number, number, number]) =>
        void playSoundCommand({ ...sound, position }).catch(report);
    addButton.onclick = () => add(animationSession(root).tick);
    section.querySelector<HTMLButtonElement>('[data-sound-delete]')!.onclick = remove;
    section.querySelector<HTMLButtonElement>('[data-sound-play]')!.onclick = () => { const sound = current(); if (sound) play(sound, animationEventPlacementAt(root, sound).pos); };
    attach.onchange = () => edit(() => {
        const sound = current();
        if (!sound) return;
        if (attach.value) sound.attach = attach.value; else delete sound.attach;
        commit(sound);
    });
    section.querySelector<HTMLButtonElement>('[data-sound-pick]')!.onclick = () => {
        const index = selected;
        openSearchPicker({ title: '사운드', placeholder: '검색 (예: zombie, explode)', current: soundName(current()?.sound ?? ''), layout: 'list',
            items: loadSoundEvents().then(all => [...all.keys()].sort().map(name => ({ name, title: `${name} · 무작위 변형 ${soundEventFiles(all, name).length}개` }))),
            play: name => play({ sound: name, source: 'master', volume: 1, pitch: 1, minVolume: 0 }, soundListenerPosition()),
            select: picked => edit(() => {
                const sound = index === undefined ? undefined : sounds()[index];
                if (!sound) return;
                sound.sound = picked;
                commit(sound);
            }) });
    };
    for (const input of section.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-sound]')) {
        input.onkeydown = event => { if ((event as KeyboardEvent).key === 'Enter') { event.preventDefault(); input.blur(); } };
        input.onchange = () => edit(() => {
            const sound = current();
            if (!sound) return;
            const field = input.dataset.sound as keyof AnimationSound, text = input.value.trim();
            if (field === 'sound') sound.sound = text;
            else if (field === 'source') sound.source = text as SoundSourceName;
            else if (text === '' || !Number.isFinite(Number(text))) throw new Error('숫자를 입력해 주세요.');
            else if (field === 'pos') sound.pos[Number(input.dataset.axis)] = Number(text);
            else (sound as Record<string, unknown>)[field] = Number(text);
            commit(sound);
        });
    }

    function sync(): void {
        // Loaded before playback reaches them, so the first play does not stall.
        preloadAnimationSounds(animationData(root));
        if (selected !== undefined && !sounds()[selected]) selected = undefined;
        const target = selectedPart();
        addButton.textContent = target ? `사운드 키 추가 → ${target[1]}` : '사운드 키 추가';
        const sound = current();
        values.hidden = !sound;
        if (!sound) return;
        syncPartSelect(attach, parts(), sound.attach);
        for (const input of section.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-sound]')) {
            if (document.activeElement === input) continue;
            const value = sound[input.dataset.sound as keyof AnimationSound];
            input.value = String(Array.isArray(value) ? value[Number(input.dataset.axis)] : value);
        }
        if (!events && !loading) {
            loading = true;
            void loadSoundEvents().then(loaded => { events = loaded; sync(); }, error => { loading = false; note.textContent = `사운드 목록을 불러오지 못했습니다: ${error instanceof Error ? error.message : error}`; });
        }
        if (!events) { if (loading) note.textContent = '사운드 목록을 불러오는 중…'; return; }
        const variants = soundEventFiles(events, sound.sound).length, range = sound.volume > 1 ? 16 * sound.volume : 16;
        note.textContent = !variants ? '바닐라에 없는 사운드라 미리 들을 수 없습니다. 내보내기에는 포함됩니다.'
            : `재생할 때마다 변형 ${variants}개 중 하나가 무작위로 나옵니다. ${Number(range.toFixed(2))}블록 안에서 들립니다${sound.minVolume > 0 ? `(밖에서는 볼륨 ${sound.minVolume})` : ''}.`;
    }

    // One row per key, in tick order; the attached part's name follows the sound's.
    const renderRow = (index: number, pixelsPerTick: number) => {
        const sound = sounds()[index], part = sound.attach && parts().find(([id]) => id === sound.attach)?.[1];
        return renderEventKeyRow({ label: `${soundName(sound.sound)}${part ? ` · ${part}` : ''}`, detail: `${sound.sound} (${sound.source})`, noun: '사운드',
            tick: sound.tick, selected: index === selected, pixelsPerTick, rate: animationData(root)?.tickRate ?? ticksPerSecond,
            select: () => { selected = index; seek(sound.tick); }, add, remove: () => { selected = index; remove(); },
            change: tick => edit(() => {
                if (!sounds().includes(sound)) return;
                sound.tick = tick;
                commit(sound);
            }) });
    };

    return { sync, renderRow, remove, count: () => sounds().length };
}
