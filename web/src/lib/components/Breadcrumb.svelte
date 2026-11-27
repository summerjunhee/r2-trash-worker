<script lang="ts">
	import CaretRight from 'phosphor-svelte/lib/CaretRight';

	let { bucket, prefix, onopen }: { bucket: string; prefix: string; onopen: (prefix: string) => void } = $props();

	// "a/b/c/" -> [{ name: 'a', prefix: 'a/' }, { name: 'b', prefix: 'a/b/' }, ...]
	const trail = $derived(
		prefix
			.split('/')
			.filter(Boolean)
			.map((name, index, all) => ({ name, prefix: `${all.slice(0, index + 1).join('/')}/` }))
	);
</script>

<nav class="crumbs" aria-label="현재 폴더 경로">
	<ol>
		<li>
			{#if trail.length}
				<button type="button" class="mono" onclick={() => onopen('')}>{bucket}</button>
			{:else}
				<span id="crumb-current" class="mono current" tabindex="-1" aria-current="page">{bucket}</span>
			{/if}
		</li>
		{#each trail as crumb, index (crumb.prefix)}
			<li>
				<CaretRight size={14} aria-hidden="true" />
				{#if index < trail.length - 1}
					<button type="button" class="mono" onclick={() => onopen(crumb.prefix)}>{crumb.name}</button>
				{:else}
					<span id="crumb-current" class="mono current" tabindex="-1" aria-current="page">{crumb.name}</span>
				{/if}
			</li>
		{/each}
	</ol>
</nav>

<style>
	ol {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.15rem 0.1rem;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	li {
		display: inline-flex;
		align-items: center;
		gap: 0.1rem;
		min-width: 0;
		color: var(--text-3);
	}

	button,
	.current {
		display: inline-flex;
		align-items: center;
		min-height: 2rem;
		padding: 0 0.5rem;
		border: 0;
		border-radius: var(--radius-control);
		background: transparent;
		color: var(--text-2);
		font-weight: 500;
		overflow-wrap: anywhere;
		text-align: left;
	}

	button {
		cursor: pointer;
		transition:
			background-color 160ms var(--ease),
			color 160ms var(--ease);
	}

	button:hover {
		background: var(--surface-3);
		color: var(--text);
	}

	/* 지금 있는 폴더. 눌러지지 않는 글자라 청록 대신 진한 글자색과 굵기로 구분한다 */
	.current {
		color: var(--text);
		font-weight: 700;
	}

	@media (pointer: coarse) {
		button,
		.current {
			min-height: 2.5rem;
		}
	}
</style>
