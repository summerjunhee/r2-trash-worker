<script lang="ts">
	import { fly } from 'svelte/transition';
	import Check from 'phosphor-svelte/lib/Check';
	import Warning from 'phosphor-svelte/lib/Warning';
	import X from 'phosphor-svelte/lib/X';
	import { toasts } from '../toast.svelte';
</script>

<div class="host" role="status" aria-live="polite">
	{#each toasts.items as toast (toast.id)}
		<div class="toast panel" class:warn={toast.tone === 'warn'} class:error={toast.tone === 'error'} transition:fly={{ y: 12, duration: 200 }}>
			<span class="icon" aria-hidden="true">
				{#if toast.tone === 'ok'}
					<Check size={16} weight="bold" />
				{:else}
					<Warning size={16} weight="bold" />
				{/if}
			</span>
			<p>{toast.text}</p>
			{#if toast.action}
				<a class="btn btn-soft" href={toast.action.href}>{toast.action.label}</a>
			{/if}
			<button class="btn btn-quiet btn-icon" type="button" aria-label="알림 닫기" onclick={() => toasts.dismiss(toast.id)}>
				<X size={16} aria-hidden="true" />
			</button>
		</div>
	{/each}
</div>

<style>
	.host {
		position: fixed;
		inset-inline: 0;
		bottom: calc(var(--toast-offset, 1rem) + env(safe-area-inset-bottom));
		z-index: 40;
		display: grid;
		justify-items: center;
		gap: 0.5rem;
		padding-inline: 1rem;
		pointer-events: none;
	}

	.toast {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		max-width: min(36rem, 100%);
		padding: 0.5rem 0.5rem 0.5rem 0.9rem;
		pointer-events: auto;
	}

	p {
		flex: 1;
		min-width: 0;
		font-size: 0.875rem;
		overflow-wrap: anywhere;
	}

	.icon {
		display: grid;
		flex: none;
		place-items: center;
		width: 1.6rem;
		height: 1.6rem;
		border-radius: var(--radius-pill);
		background: var(--accent-soft);
		color: var(--accent-ink);
	}

	.warn .icon {
		background: var(--warn-soft);
		color: var(--warn-ink);
	}

	.error .icon {
		background: var(--danger-soft);
		color: var(--danger-ink);
	}
</style>
