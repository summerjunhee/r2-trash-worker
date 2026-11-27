<script lang="ts">
	import { splitPath } from '../format';

	let { path }: { path: string } = $props();

	const parts = $derived(splitPath(path));
</script>

<span class="path mono"><span class="dir">{parts.dir}</span><strong>{parts.name}</strong></span>

<style>
	.dir {
		color: var(--text-3);
	}

	strong {
		font-weight: 600;
		color: var(--text);
	}
</style>
