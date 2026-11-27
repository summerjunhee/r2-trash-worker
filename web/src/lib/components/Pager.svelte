<script lang="ts">
	import CaretLeft from 'phosphor-svelte/lib/CaretLeft';
	import CaretRight from 'phosphor-svelte/lib/CaretRight';

	// 한 블록(보통 10페이지)의 번호를 보여 준다. 번호는 블록 안에서 바로 이동하고,
	// 이전과 다음은 앞뒤 블록(1~10 다음은 11~20)으로 넘어간다.
	let {
		first,
		count,
		current,
		pageSize,
		hasPrev,
		hasNext,
		busy = false,
		onpage,
		onprev,
		onnext
	}: {
		first: number;
		count: number;
		current: number;
		pageSize: number;
		hasPrev: boolean;
		hasNext: boolean;
		busy?: boolean;
		onpage: (page: number) => void;
		onprev: () => void;
		onnext: () => void;
	} = $props();

	const pages = $derived(Array.from({ length: count }, (_, i) => first + i));
</script>

<nav class="pager" aria-label="페이지 이동">
	<button
		class="btn btn-soft step prev"
		type="button"
		disabled={!hasPrev || busy}
		aria-label="이전 페이지 묶음, {first - 1}페이지로"
		onclick={onprev}
	>
		<CaretLeft size={16} weight="bold" aria-hidden="true" />
		<span>이전</span>
	</button>

	<ol class="nums">
		{#each pages as page (page)}
			<li>
				<button
					class="pg"
					type="button"
					aria-label="{page} 페이지"
					aria-current={page === current ? 'page' : undefined}
					disabled={busy && page !== current}
					onclick={() => page !== current && onpage(page)}
				>
					{page}
				</button>
			</li>
		{/each}
	</ol>

	<button
		class="btn btn-soft step next"
		type="button"
		disabled={!hasNext || busy}
		aria-label="다음 페이지 묶음, {first + count}페이지로"
		onclick={onnext}
	>
		<span>다음</span>
		<CaretRight size={16} weight="bold" aria-hidden="true" />
	</button>

	<p class="size num" role="status">{current} 페이지 · 한 페이지에 {pageSize}개</p>
</nav>

<style>
	.pager {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		grid-template-areas:
			'prev nums next'
			'size size size';
		align-items: center;
		gap: 0.6rem 0.75rem;
		margin-top: 1.25rem;
	}

	.prev {
		grid-area: prev;
	}

	.next {
		grid-area: next;
	}

	.nums {
		grid-area: nums;
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 0.25rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.pg {
		display: grid;
		place-items: center;
		min-width: 2.25rem;
		height: 2.25rem;
		padding: 0 0.4rem;
		border: 0;
		border-radius: var(--radius-control);
		background: transparent;
		color: var(--text-2);
		font-size: 0.875rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		cursor: pointer;
		transition:
			background-color 160ms var(--ease),
			color 160ms var(--ease);
	}

	.pg:hover:not(:disabled):not([aria-current='page']) {
		background: var(--surface-3);
		color: var(--text);
	}

	.pg:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	/* 지금 보고 있는 페이지: 청록 바탕과 굵은 글씨(색만으로 알리지 않는다) */
	.pg[aria-current='page'] {
		background: var(--accent-soft);
		color: var(--accent-ink);
		font-weight: 700;
		cursor: default;
	}

	.size {
		grid-area: size;
		margin: 0;
		color: var(--text-3);
		font-size: 0.75rem;
		text-align: center;
	}

	@media (pointer: coarse) {
		.pg {
			min-width: 2.75rem;
			height: 2.75rem;
		}
	}

	/* 좁은 화면: 번호는 5개씩 두 줄, 이전과 다음은 그 아래 양쪽에 둔다 */
	@media (max-width: 719px) {
		.pager {
			grid-template-columns: 1fr 1fr;
			grid-template-areas:
				'nums nums'
				'prev next'
				'size size';
		}

		.nums {
			display: grid;
			grid-template-columns: repeat(5, minmax(0, 1fr));
			gap: 0.4rem;
		}

		.pg {
			width: 100%;
			height: 2.75rem;
			background: var(--surface);
			box-shadow: var(--shadow);
		}

		.pg[aria-current='page'] {
			background: var(--accent-soft);
		}

		.prev {
			justify-self: start;
		}

		.next {
			justify-self: end;
		}
	}
</style>
