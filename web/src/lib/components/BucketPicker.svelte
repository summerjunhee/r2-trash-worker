<script lang="ts">
	import { tick } from 'svelte';
	import CaretDown from 'phosphor-svelte/lib/CaretDown';
	import Check from 'phosphor-svelte/lib/Check';
	import X from 'phosphor-svelte/lib/X';

	interface Props {
		buckets: string[];
		value: string[];
		// 하나만 고르는 모드(파일 관리자). 고르면 목록이 닫히고 선택한 이름이 필드에 남는다.
		multiple?: boolean;
		// "모든 버킷"을 뜻하는 값. 이 값을 고르면 개별 선택은 잠긴다(여러 개 고르는 모드에서만).
		all?: string;
		inputId: string;
		// 버킷 목록을 불러오는 중이면 입력을 막고 안내한다
		loading?: boolean;
		invalid?: boolean;
		describedby?: string;
		onchange?: (value: string[]) => void;
	}

	let {
		buckets,
		value = $bindable([]),
		multiple = true,
		all = '*',
		inputId,
		loading = false,
		invalid = false,
		describedby,
		onchange
	}: Props = $props();

	const uid = $props.id();
	const listId = `${uid}-list`;
	const helpId = `${uid}-help`;
	const ALL_LABEL = '모든 버킷';

	let open = $state(false);
	let query = $state('');
	let active = $state(0);
	let root = $state<HTMLElement>();
	let input = $state<HTMLInputElement>();
	let list = $state<HTMLElement>();

	const everyBucket = $derived(value.includes(all));
	const labelOf = (id: string) => (id === all ? ALL_LABEL : id);

	const items = $derived.by(() => {
		const q = query.trim().toLowerCase();
		const names = q ? buckets.filter((b) => b.toLowerCase().includes(q)) : buckets;
		return multiple && (!q || ALL_LABEL.includes(q)) ? [all, ...names] : names;
	});

	const isOn = (id: string) => value.includes(id);
	const isLocked = (id: string) => everyBucket && id !== all;

	function change(next: string[]) {
		value = next;
		onchange?.(next);
	}

	function toggle(id: string) {
		if (!multiple) {
			change([id]);
			query = '';
			open = false;
			return;
		}
		if (isLocked(id)) return;
		if (id === all) return change(everyBucket ? [] : [all]);
		change(isOn(id) ? value.filter((b) => b !== id) : [...value, id]);
		if (query) clearSearch(id);
	}

	// 고른 뒤에는 검색어를 지운다. 강조는 방금 고른 항목에 둬서 Enter 를 한 번 더 눌러도
	// 맨 위의 "모든 버킷"이 잘못 선택되지 않게 한다.
	async function clearSearch(picked: string) {
		query = '';
		await tick();
		active = Math.max(0, items.indexOf(picked));
	}

	function show() {
		if (open || loading) return;
		open = true;
		active = 0;
		// 좁은 화면에서는 위쪽 바와 아래쪽 탭 바에 가려지지 않게 필드를 위로 올린다
		if (innerWidth < 1024) root?.scrollIntoView({ block: 'start', behavior: 'smooth' });
	}

	function onkeydown(event: KeyboardEvent) {
		const last = items.length - 1;
		switch (event.key) {
			case 'ArrowDown':
				event.preventDefault();
				if (!open) show();
				else active = Math.min(active + 1, last);
				break;
			case 'ArrowUp':
				event.preventDefault();
				if (!open) show();
				else active = Math.max(active - 1, 0);
				break;
			case 'Home':
			case 'End':
				if (open) {
					event.preventDefault();
					active = event.key === 'Home' ? 0 : last;
				}
				break;
			case 'Enter':
				// 폼이 같이 제출되지 않게 막고, 열려 있으면 고른다
				event.preventDefault();
				if (!open) show();
				else if (items[active] !== undefined) toggle(items[active]!);
				break;
			case 'Escape':
				if (open) {
					event.preventDefault();
					event.stopPropagation();
					open = false;
				}
				break;
			case 'Backspace':
				if (multiple && query === '' && value.length) change(value.slice(0, -1));
				break;
			case 'Tab':
				open = false;
				break;
		}
	}

	function outside(event: PointerEvent) {
		if (open && root && !root.contains(event.target as Node)) open = false;
	}

	// 고르지 않고 닫아도 검색어를 남기지 않는다
	$effect(() => {
		if (!open) query = '';
	});

	// 검색어가 바뀌면 첫 결과로 돌아가고, 키보드로 움직이면 보이는 곳으로 스크롤한다
	$effect(() => {
		void query;
		active = 0;
	});

	$effect(() => {
		if (!open) return;
		void active;
		tick().then(() => list?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' }));
	});

	const shown = $derived(items.filter((id) => id !== all).length);
</script>

<svelte:window onpointerdown={outside} />

<div class="picker" bind:this={root}>
	<!-- 목록은 도움말이 아니라 이 필드를 기준으로 붙는다 -->
	<div class="anchor">
	<!-- 필드 어디를 눌러도 입력창으로 들어간다 -->
	<div
		class="box"
		class:single={!multiple}
		class:invalid
		class:busy={loading}
		role="presentation"
		onpointerdown={(e) => {
			if (e.target === input) return;
			e.preventDefault();
			input?.focus();
			open ? (open = false) : show();
		}}
	>
		{#each multiple ? value : [] as id (id)}
			<span class="tag">
				<span class:mono={id !== all} class="tag-name">{labelOf(id)}</span>
				<button
					class="tag-remove"
					type="button"
					aria-label="{labelOf(id)} 선택 해제"
					onpointerdown={(e) => e.stopPropagation()}
					onclick={() => {
						change(value.filter((b) => b !== id));
						input?.focus();
					}}
				>
					<X size={12} weight="bold" aria-hidden="true" />
				</button>
			</span>
		{/each}

		<input
			id={inputId}
			bind:this={input}
			bind:value={query}
			role="combobox"
			type="text"
			autocomplete="off"
			autocapitalize="off"
			spellcheck="false"
			aria-expanded={open}
			aria-controls={listId}
			aria-autocomplete="list"
			aria-haspopup="listbox"
			aria-activedescendant={open && items[active] !== undefined ? `${uid}-opt-${active}` : undefined}
			aria-invalid={invalid ? 'true' : undefined}
			aria-describedby={[helpId, describedby].filter(Boolean).join(' ')}
			placeholder={loading ? '버킷 목록을 불러오는 중' : !multiple ? (value[0] ?? '버킷 이름으로 검색') : value.length ? '' : '버킷 이름으로 검색'}
			disabled={loading}
			onfocus={show}
			oninput={show}
			{onkeydown}
		/>

		<span class="caret" class:open aria-hidden="true"><CaretDown size={16} weight="bold" /></span>
	</div>

	{#if open}
		<ul
			id={listId}
			class="menu"
			role="listbox"
			aria-label="버킷 목록"
			aria-multiselectable={multiple}
			bind:this={list}
			onpointerdown={(e) => e.preventDefault()}
		>
			{#each items as id, index (id)}
				<!-- 키보드 조작은 입력창이 맡고 항목은 aria-activedescendant 로 가리킨다(콤보박스 패턴) -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<li
					id="{uid}-opt-{index}"
					class="option"
					role="option"
					aria-selected={isOn(id)}
					aria-disabled={isLocked(id) ? 'true' : undefined}
					data-active={index === active}
					onclick={() => toggle(id)}
					onpointermove={() => (active = index)}
				>
					<span class:mono={id !== all} class:all={id === all}>{labelOf(id)}</span>
					{#if isOn(id)}<Check size={16} weight="bold" aria-hidden="true" />{/if}
				</li>
			{:else}
				<li class="none" role="presentation">'{query.trim()}'와 일치하는 버킷이 없습니다. 이름을 다시 확인해 주세요.</li>
			{/each}
		</ul>
	{/if}
	</div>

	<p id={helpId} class="help">
		{#if loading}
			버킷 목록을 불러오는 중입니다.
		{:else if buckets.length === 0}
			불러온 버킷이 없습니다. 목록을 다시 불러오거나 R2 키 설정을 확인해 주세요.
		{:else if !multiple}
			검색해서 버킷을 바꿀 수 있습니다. 전체 {buckets.length}개 버킷.
		{:else if everyBucket}
			모든 버킷이 선택되어 개별 선택은 잠겨 있습니다. 칩의 x를 눌러 해제하면 다시 고를 수 있습니다.
		{:else if value.length}
			{value.length}개 선택됨. 더 고르려면 검색해서 추가하세요.
		{:else}
			검색해서 여러 개를 고를 수 있습니다. 전체 {buckets.length}개 버킷.
		{/if}
	</p>
	<p class="sr-only" role="status">{open ? `${shown}개 버킷이 검색되었습니다` : ''}</p>
</div>

<style>
	.picker {
		position: relative;
		scroll-margin-top: 5.5rem;
	}

	.anchor {
		position: relative;
	}

	.box {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.35rem;
		min-height: 2.5rem;
		padding: 0.3rem 2.1rem 0.3rem 0.5rem;
		border-radius: var(--radius-control);
		background: var(--surface-2);
		cursor: text;
		transition: background-color 160ms var(--ease);
	}

	.box:hover:not(.busy) {
		background: var(--surface-3);
	}

	.box.busy {
		opacity: 0.6;
		cursor: progress;
	}

	.box:focus-within {
		outline: 2px solid var(--accent);
		outline-offset: 2px;
	}

	.box input {
		flex: 1 1 9rem;
		min-width: 6rem;
		min-height: 1.9rem;
		border: 0;
		background: transparent;
		color: var(--text);
		outline: 0;
	}

	.box input::placeholder {
		color: var(--text-3);
	}

	/* 하나만 고르는 모드에서는 플레이스홀더 자리에 지금 고른 버킷 이름을 보여 준다 */
	.box.single input::placeholder {
		color: var(--text);
		font-family: var(--font-mono);
		font-size: 0.8125rem;
		font-weight: 600;
	}

	/* 선택된 버킷. 줄이 넘치면 줄바꿈하고 이름은 줄이지 않는다 */
	.tag {
		display: inline-flex;
		align-items: center;
		gap: 0.15rem;
		max-width: 100%;
		padding: 0.1rem 0.15rem 0.1rem 0.6rem;
		border-radius: var(--radius-pill);
		background: var(--accent-soft);
		color: var(--accent-ink);
		font-size: 0.75rem;
		font-weight: 600;
	}

	.tag-name {
		min-width: 0;
	}

	.tag-remove {
		display: grid;
		place-items: center;
		flex: none;
		width: 1.5rem;
		height: 1.5rem;
		border: 0;
		border-radius: var(--radius-pill);
		background: transparent;
		color: inherit;
		cursor: pointer;
		transition: background-color 160ms var(--ease);
	}

	.tag-remove:hover {
		background: color-mix(in oklch, var(--accent-soft) 70%, var(--accent));
	}

	.caret {
		position: absolute;
		top: 0.7rem;
		right: 0.75rem;
		color: var(--text-2);
		pointer-events: none;
		transition: transform 200ms var(--ease);
	}

	.caret.open {
		transform: rotate(180deg);
	}

	/* 아래쪽 탭 바(z 20)보다 낮게 둔다. 목록은 화면 높이의 절반을 넘지 않는다 */
	.menu {
		position: absolute;
		inset-inline: 0;
		top: calc(100% + 0.35rem);
		z-index: 10;
		max-height: min(18rem, 50dvh);
		margin: 0;
		padding: 0.3rem;
		overflow-y: auto;
		overscroll-behavior: contain;
		list-style: none;
		border-radius: var(--radius-panel);
		background: var(--surface);
		box-shadow: var(--shadow);
		scrollbar-width: thin;
	}

	.option {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		min-height: 2.5rem;
		padding: 0 0.7rem;
		border-radius: var(--radius-control);
		color: var(--text);
		cursor: pointer;
	}

	.option[data-active='true'] {
		background: var(--surface-2);
	}

	.option[aria-selected='true'] {
		color: var(--accent-ink);
		font-weight: 600;
	}

	.option[aria-disabled='true'] {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.all {
		font-weight: 600;
	}

	.none {
		padding: 1rem 0.7rem;
		color: var(--text-2);
		font-size: 0.8125rem;
		line-height: 1.55;
	}

	.help {
		margin-top: 0.4rem;
		color: var(--text-2);
		font-size: 0.8125rem;
		line-height: 1.55;
		text-wrap: pretty;
	}

	@media (pointer: coarse) {
		.option {
			min-height: 2.75rem;
		}

		.tag-remove {
			width: 2rem;
			height: 2rem;
		}
	}
</style>
