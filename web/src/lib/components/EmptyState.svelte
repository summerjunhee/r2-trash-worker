<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		title,
		text,
		icon,
		actions
	}: { title: string; text: string; icon: Snippet; actions?: Snippet } = $props();
</script>

<section class="empty panel">
	<span class="badge" aria-hidden="true">{@render icon()}</span>
	<h2>{title}</h2>
	<p>{text}</p>
	{#if actions}
		<div class="actions">{@render actions()}</div>
	{/if}
</section>

<style>
	.empty {
		display: grid;
		justify-items: center;
		gap: 0.5rem;
		padding: 3rem 1.5rem;
		text-align: center;
	}

	.badge {
		display: grid;
		place-items: center;
		width: 3rem;
		height: 3rem;
		margin-bottom: 0.35rem;
		border-radius: var(--radius-panel);
		background: var(--accent-soft);
		color: var(--accent-ink);
	}

	h2 {
		font-size: 1.0625rem;
		font-weight: 650;
		letter-spacing: -0.015em;
	}

	p {
		max-width: 34ch;
		color: var(--text-2);
		text-wrap: pretty;
	}

	.actions {
		margin-top: 0.75rem;
	}
</style>
