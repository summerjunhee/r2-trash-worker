<script lang="ts">
	import File from 'phosphor-svelte/lib/File';
	import FileCode from 'phosphor-svelte/lib/FileCode';
	import FileImage from 'phosphor-svelte/lib/FileImage';
	import FileText from 'phosphor-svelte/lib/FileText';
	import { kindOf } from '../format';

	let { name, contentType = null }: { name: string; contentType?: string | null } = $props();

	const kind = $derived(kindOf(name, contentType));
</script>

<span class="glyph" aria-hidden="true">
	{#if kind === 'image'}
		<FileImage size={20} aria-hidden="true" />
	{:else if kind === 'code'}
		<FileCode size={20} aria-hidden="true" />
	{:else if kind === 'text'}
		<FileText size={20} aria-hidden="true" />
	{:else}
		<File size={20} aria-hidden="true" />
	{/if}
</span>

<style>
	.glyph {
		display: grid;
		flex: none;
		place-items: center;
		width: 2.5rem;
		height: 2.5rem;
		border-radius: var(--radius-control);
		background: var(--surface-2);
		color: var(--text-2);
	}
</style>
