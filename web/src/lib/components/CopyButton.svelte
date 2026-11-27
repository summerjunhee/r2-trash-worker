<script lang="ts">
	import Check from 'phosphor-svelte/lib/Check';
	import Copy from 'phosphor-svelte/lib/Copy';
	import { toasts } from '../toast.svelte';

	let { text, label, done = '복사했습니다' }: { text: string; label: string; done?: string } = $props();

	let copied = $state(false);
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function copy() {
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			toasts.push({ tone: 'error', text: '복사하지 못했습니다. 직접 선택해서 복사해 주세요.' });
			return;
		}
		copied = true;
		toasts.push({ tone: 'ok', text: done }, 3000);
		clearTimeout(timer);
		timer = setTimeout(() => (copied = false), 1800);
	}
</script>

<button class="btn btn-tonal copy" type="button" aria-label={label} onclick={copy}>
	{#if copied}<Check size={18} weight="bold" aria-hidden="true" />{:else}<Copy size={18} weight="bold" aria-hidden="true" />{/if}
	<span>{copied ? '복사됨' : '복사'}</span>
</button>

<style>
	.copy {
		flex: none;
	}
</style>
