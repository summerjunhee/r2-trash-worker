<script lang="ts">
	import { shortId } from '../format';

	let { id }: { id: string } = $props();
</script>

<span class="vid mono" title="파일 ID {id}">{shortId(id)}</span>

<style>
	.vid {
		padding: 0.05rem 0.45rem;
		border-radius: var(--radius-pill);
		background: var(--surface-3);
		color: var(--text);
		font-size: 0.75rem;
		font-weight: 600;
		white-space: nowrap;
		user-select: all;
	}
</style>
