<script lang="ts">
	import Desktop from 'phosphor-svelte/lib/Desktop';
	import Moon from 'phosphor-svelte/lib/Moon';
	import Sun from 'phosphor-svelte/lib/Sun';
	import { theme, type ThemeChoice } from '../theme.svelte';

	const options: { value: ThemeChoice; label: string; icon: typeof Sun }[] = [
		{ value: 'system', label: '시스템 설정 따르기', icon: Desktop },
		{ value: 'light', label: '라이트', icon: Sun },
		{ value: 'dark', label: '다크', icon: Moon }
	];
</script>

<div class="toggle" role="group" aria-label="화면 테마">
	{#each options as option (option.value)}
		{@const Icon = option.icon}
		<button
			type="button"
			aria-pressed={theme.choice === option.value}
			aria-label={option.label}
			title={option.label}
			onclick={() => theme.set(option.value)}
		>
			<Icon size={16} aria-hidden="true" />
		</button>
	{/each}
</div>

<style>
	.toggle {
		display: inline-flex;
		gap: 0.15rem;
		padding: 0.2rem;
		border-radius: var(--radius-control);
		background: var(--surface-3);
	}

	button {
		display: grid;
		place-items: center;
		width: 2.1rem;
		height: 2.1rem;
		border: 0;
		border-radius: 8px;
		background: transparent;
		color: var(--text-2);
		cursor: pointer;
		transition:
			background-color 160ms var(--ease),
			color 160ms var(--ease);
	}

	button:hover {
		color: var(--text);
	}

	button[aria-pressed='true'] {
		background: var(--surface);
		color: var(--text);
		box-shadow: var(--shadow);
	}

	@media (pointer: coarse) {
		button {
			width: 2.5rem;
			height: 2.5rem;
		}
	}
</style>
