<script lang="ts">
	import CaretRight from 'phosphor-svelte/lib/CaretRight';
	import type { Snippet } from 'svelte';
	import type { TrashEntry } from '../api';
	import { clock } from '../clock.svelte';
	import { ago, exact, fileIdOf } from '../format';
	import FileGlyph from './FileGlyph.svelte';
	import PathLabel from './PathLabel.svelte';
	import VersionId from './VersionId.svelte';

	// 같은 파일의 보관본들을 한 줄로 묶는다. 보관본은 최신이 위에 온다.
	let {
		label,
		versions,
		open,
		ontoggle,
		children
	}: {
		label: string;
		versions: TrashEntry[];
		open: boolean;
		ontoggle: () => void;
		children: Snippet;
	} = $props();

	const newest = $derived(versions[0]!);
</script>

<div class="group">
	<div class="head">
		<button class="toggle" type="button" aria-expanded={open} onclick={ontoggle}>
			<span class="caret" class:open aria-hidden="true"><CaretRight size={16} weight="bold" /></span>
			<FileGlyph name={label} contentType={newest.contentType} />
			<span class="text">
				<PathLabel path={label} />
				<span class="meta">
					<strong>보관본 {versions.length}개</strong>
					<VersionId id={fileIdOf(newest)} />
					<span class="num">최근 {exact(newest.trashedAt)} ({ago(newest.trashedAt, clock.now)})</span>
				</span>
			</span>
		</button>
	</div>

	{#if open}
		<div class="versions">{@render children()}</div>
	{/if}
</div>

<style>
	.group {
		min-width: 0;
	}

	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem;
		padding-right: 1rem;
	}

	.toggle {
		display: flex;
		flex: 1 1 14rem;
		align-items: center;
		gap: 0.8rem;
		min-width: 0;
		padding: 0.7rem 1rem;
		border: 0;
		border-radius: var(--radius-panel);
		background: transparent;
		color: var(--text);
		text-align: left;
		cursor: pointer;
		transition: background-color 160ms var(--ease);
	}

	.toggle:hover {
		background: var(--surface-2);
	}

	.caret {
		display: grid;
		flex: none;
		color: var(--text-2);
		transition: transform 200ms var(--ease);
	}

	.caret.open {
		transform: rotate(90deg);
	}

	.text {
		display: grid;
		gap: 0.3rem;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.7rem;
		color: var(--text-2);
		font-size: 0.8125rem;
	}

	.meta strong {
		color: var(--accent-ink);
		font-weight: 600;
	}

	.versions {
		display: grid;
		gap: 0.15rem;
		margin: 0.15rem 0 0.5rem 1.5rem;
	}
</style>
