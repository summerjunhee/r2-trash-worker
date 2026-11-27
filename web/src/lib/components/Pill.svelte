<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		tone = 'neutral',
		children
	}: { tone?: 'neutral' | 'accent' | 'warn' | 'danger'; children: Snippet } = $props();
</script>

<span
	class="pill"
	class:pill-accent={tone === 'accent'}
	class:pill-warn={tone === 'warn'}
	class:pill-danger={tone === 'danger'}
>
	{@render children()}
</span>
